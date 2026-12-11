import {
  ALLOWED_ROM_EXTENSIONS,
  MAX_ROM_BYTES,
  MAX_WORKER_DIRECT_BYTES,
  SYSTEM_INFO,
  buildStorageGameEntry,
  getExtension,
  inferSystemFromFilename,
  normalizeStorageKey,
  sanitizeRomFilename
} from "./lib/rom-catalog.js";
import {
  createPresignedS3Url,
  getS3Config,
  listS3Objects,
  s3Fetch
} from "./lib/s3-sigv4.js";

const ADMIN_META_KEY = "_meta/admin.json";

const PAGE_REWRITES = {
  "/library": "/library.html",
  "/play": "/play.html",
  "/upload": "/upload.html",
  "/demo": "/demo.html"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function parseRangeHeader(rangeHeader, size) {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=")) return null;
  const [startStr, endStr] = rangeHeader.replace("bytes=", "").split("-");
  const start = startStr ? Number(startStr) : 0;
  const end = endStr ? Math.min(Number(endStr), size - 1) : size - 1;
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) {
    return null;
  }
  return { offset: start, length: end - start + 1, end };
}

function constantTimeEqual(a, b) {
  const strA = String(a);
  const strB = String(b);
  if (strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i += 1) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPasscode(passcode, saltHex) {
  const encoder = new TextEncoder();
  const saltBytes = saltHex
    ? new Uint8Array(saltHex.match(/.{1,2}/g).map((byte) => parseInt(byte, 16)))
    : crypto.getRandomValues(new Uint8Array(16));

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passcode),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: 100000,
      hash: "SHA-256"
    },
    keyMaterial,
    256
  );

  return {
    salt: toHex(saltBytes),
    hash: toHex(new Uint8Array(derived))
  };
}

function getStorageBackend(env) {
  const s3 = getS3Config(env);
  if (s3) return { type: "s3", s3 };
  if (env.ROMS_BUCKET) return { type: "r2", r2: env.ROMS_BUCKET };
  return { type: "static" };
}

async function readClaimedAdmin(backend) {
  if (backend.type === "s3") {
    try {
      const res = await s3Fetch(backend.s3, { method: "GET", key: ADMIN_META_KEY });
      if (!res.ok) return null;
      const parsed = await res.json();
      if (parsed && parsed.salt && parsed.hash) return parsed;
    } catch {
      return null;
    }
    return null;
  }

  if (backend.type === "r2") {
    const obj = await backend.r2.get(ADMIN_META_KEY);
    if (!obj) return null;
    try {
      const parsed = await obj.json();
      if (parsed && parsed.salt && parsed.hash) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

async function getAdminStatus(env, backend) {
  const envPasscode = typeof env.ADMIN_PASSCODE === "string" ? env.ADMIN_PASSCODE.trim() : "";
  if (envPasscode) {
    return { configured: true, source: "env" };
  }
  const claimed = await readClaimedAdmin(backend);
  if (claimed) {
    return { configured: true, source: "claimed" };
  }
  return { configured: false, source: "none" };
}

function extractPasscode(request) {
  const auth = request.headers.get("authorization") || "";
  if (auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return (request.headers.get("x-admin-passcode") || "").trim();
}

async function verifyAdminPasscode(request, env, backend, explicitPasscode) {
  const passcode = explicitPasscode !== undefined ? explicitPasscode : extractPasscode(request);
  if (!passcode) return false;

  const envPasscode = typeof env.ADMIN_PASSCODE === "string" ? env.ADMIN_PASSCODE.trim() : "";
  if (envPasscode) {
    return constantTimeEqual(passcode, envPasscode);
  }

  const claimed = await readClaimedAdmin(backend);
  if (!claimed) return false;
  const derived = await hashPasscode(passcode, claimed.salt);
  return constantTimeEqual(derived.hash, claimed.hash);
}

async function listAllR2Objects(bucket) {
  const objects = [];
  let cursor;
  do {
    const listed = await bucket.list({ cursor, include: ["customMetadata"] });
    objects.push(...listed.objects);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  return objects;
}

async function readS3MetadataMap(s3, metaKeys) {
  const metaMap = new Map();
  await Promise.all(
    metaKeys.map(async (metaKey) => {
      try {
        const res = await s3Fetch(s3, { method: "GET", key: metaKey });
        if (!res.ok) return;
        const parsed = await res.json();
        const romKey = metaKey.slice("_meta/".length, -".json".length);
        metaMap.set(romKey, parsed);
      } catch {
        // Ignore invalid metadata entry
      }
    })
  );
  return metaMap;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const backend = getStorageBackend(env);

    // 1. Admin status / claim / verify
    if (pathname === "/api/admin/status" && request.method === "GET") {
      const status = await getAdminStatus(env, backend);
      return jsonResponse({
        ...status,
        storageAvailable: backend.type !== "static",
        storageType: backend.type,
        maxUploadBytes: backend.type === "s3" ? MAX_ROM_BYTES : MAX_WORKER_DIRECT_BYTES
      });
    }

    if (pathname === "/api/admin/claim" && request.method === "POST") {
      if (backend.type === "static") {
        return jsonResponse({
          error: "Cloud storage (Backblaze B2 / S3 or R2) is not configured on this Worker yet."
        }, 503);
      }

      const status = await getAdminStatus(env, backend);
      if (status.configured) {
        return jsonResponse({ error: "An upload passcode is already configured." }, 409);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body." }, 400);
      }

      const passcode = typeof body?.passcode === "string" ? body.passcode.trim() : "";
      if (passcode.length < 4 || passcode.length > 128) {
        return jsonResponse({ error: "Passcode must be between 4 and 128 characters." }, 400);
      }

      const { salt, hash } = await hashPasscode(passcode);
      const payload = JSON.stringify({ salt, hash, createdAt: new Date().toISOString() });

      if (backend.type === "s3") {
        const putRes = await s3Fetch(backend.s3, {
          method: "PUT",
          key: ADMIN_META_KEY,
          headers: { "Content-Type": "application/json", "If-None-Match": "*" },
          body: payload
        });
        if (putRes.status === 412) {
          return jsonResponse({ error: "An upload passcode is already configured." }, 409);
        }
        if (!putRes.ok) {
          return jsonResponse({ error: "Could not save passcode to S3 storage." }, 502);
        }
      } else {
        const putRes = await backend.r2.put(ADMIN_META_KEY, payload, {
          onlyIf: { etagDoesNotMatch: "*" }
        });
        if (!putRes) {
          return jsonResponse({ error: "An upload passcode is already configured." }, 409);
        }
      }
      return jsonResponse({ ok: true, source: "claimed" }, 201);
    }

    if (pathname === "/api/admin/verify" && request.method === "POST") {
      const status = await getAdminStatus(env, backend);
      if (!status.configured) {
        return jsonResponse({ error: "Upload passcode has not been set up yet." }, 403);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const passcode = typeof body?.passcode === "string" ? body.passcode.trim() : undefined;
      const ok = await verifyAdminPasscode(request, env, backend, passcode);
      if (!ok) {
        return jsonResponse({ error: "Incorrect upload passcode." }, 401);
      }
      return jsonResponse({ ok: true });
    }

    // 2. List ROMs from S3 (Backblaze B2), R2, or static roms-manifest.json
    if (pathname === "/api/games" && request.method === "GET") {
      if (backend.type === "s3") {
        try {
          const allObjects = await listS3Objects(backend.s3);
          const metaKeys = allObjects
            .map((obj) => obj.key)
            .filter((k) => k.startsWith("_meta/") && k.endsWith(".json") && k !== ADMIN_META_KEY);
          const metaMap = await readS3MetadataMap(backend.s3, metaKeys);

          const games = [];
          for (const obj of allObjects) {
            if (!obj.key || obj.key.startsWith("_meta/") || obj.key.startsWith(".")) continue;
            const ext = getExtension(obj.key);
            if (!ALLOWED_ROM_EXTENSIONS.has(ext)) continue;
            const meta = metaMap.get(obj.key) || {};
            games.push(buildStorageGameEntry(obj.key, {
              ...meta,
              size: obj.size,
              uploadedAt: meta.uploadedAt || obj.lastModified,
              featured: true
            }));
          }

          games.sort((a, b) => a.title.localeCompare(b.title));
          return jsonResponse({
            games,
            storageAvailable: true,
            storageType: "s3"
          });
        } catch {
          return jsonResponse({ error: "Could not list ROMs from S3 storage." }, 502);
        }
      }

      if (backend.type === "r2") {
        const objects = await listAllR2Objects(backend.r2);
        const games = [];

        for (const obj of objects) {
          if (!obj.key || obj.key.startsWith("_meta/") || obj.key.startsWith(".")) continue;
          const ext = getExtension(obj.key);
          if (!ALLOWED_ROM_EXTENSIONS.has(ext)) continue;
          const meta = obj.customMetadata || {};
          games.push(buildStorageGameEntry(obj.key, {
            title: meta.title,
            system: meta.system,
            genre: meta.genre,
            size: obj.size,
            uploadedAt: meta.uploadedAt || (obj.uploaded ? obj.uploaded.toISOString() : null),
            featured: true
          }));
        }

        games.sort((a, b) => a.title.localeCompare(b.title));
        return jsonResponse({
          games,
          storageAvailable: true,
          storageType: "r2"
        });
      }

      let staticGames = [];
      try {
        const manifestUrl = new URL("/roms-manifest.json", url.origin);
        const manifestRes = await env.ASSETS.fetch(new Request(manifestUrl));
        if (manifestRes.ok) {
          const manifestData = await manifestRes.json();
          if (Array.isArray(manifestData.games)) {
            staticGames = manifestData.games;
          }
        }
      } catch {
        staticGames = [];
      }
      return jsonResponse({
        games: staticGames,
        storageAvailable: false,
        storageType: "static"
      });
    }

    // 3a. Presigned S3 upload for files up to 1 GB (200+ MB PS1/NDS ROMs)
    if (pathname === "/api/roms/presign" && request.method === "POST") {
      if (backend.type !== "s3") {
        return jsonResponse({ error: "Presigned uploads require Backblaze B2 / S3 storage." }, 400);
      }

      const status = await getAdminStatus(env, backend);
      if (!status.configured) {
        return jsonResponse({ error: "Set an upload passcode first." }, 403);
      }

      const valid = await verifyAdminPasscode(request, env, backend);
      if (!valid) {
        return jsonResponse({ error: "Incorrect upload passcode." }, 401);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body." }, 400);
      }

      const safeName = sanitizeRomFilename(body?.filename || "");
      if (!safeName) {
        return jsonResponse({ error: "Valid ROM filename is required." }, 400);
      }

      const ext = getExtension(safeName);
      if (!ALLOWED_ROM_EXTENSIONS.has(ext)) {
        return jsonResponse({ error: `Unsupported ROM file type (.${ext || "unknown"}).` }, 400);
      }

      const size = Number(body?.size || 0);
      if (!Number.isFinite(size) || size <= 0 || size > MAX_ROM_BYTES) {
        return jsonResponse({ error: "ROM file must be non-empty and under 1 GB." }, 400);
      }

      const uploadUrl = await createPresignedS3Url(backend.s3, {
        method: "PUT",
        key: safeName,
        expiresSeconds: 900
      });

      return jsonResponse({ uploadUrl, key: safeName, expiresIn: 900 });
    }

    // 3b. Save metadata after presigned S3 upload completes
    if (pathname === "/api/roms/complete" && request.method === "POST") {
      if (backend.type !== "s3") {
        return jsonResponse({ error: "Presigned uploads require Backblaze B2 / S3 storage." }, 400);
      }

      const status = await getAdminStatus(env, backend);
      if (!status.configured) {
        return jsonResponse({ error: "Set an upload passcode first." }, 403);
      }

      const valid = await verifyAdminPasscode(request, env, backend);
      if (!valid) {
        return jsonResponse({ error: "Incorrect upload passcode." }, 401);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON body." }, 400);
      }

      const safeName = sanitizeRomFilename(body?.key || body?.filename || "");
      if (!safeName) {
        return jsonResponse({ error: "Valid ROM key is required." }, 400);
      }

      const headRes = await s3Fetch(backend.s3, { method: "HEAD", key: safeName });
      if (!headRes.ok) {
        return jsonResponse({ error: "Uploaded ROM was not found in bucket." }, 404);
      }

      const sizeHeader = Number(headRes.headers.get("content-length") || 0);
      const requestedTitle = String(body?.title || "").trim().slice(0, 120);
      const requestedSystem = String(body?.system || "").trim();
      const requestedGenre = String(body?.genre || "").trim().slice(0, 40);
      const inferredSystem = inferSystemFromFilename(safeName);
      const system = SYSTEM_INFO[requestedSystem] ? requestedSystem : (inferredSystem || "nes");
      const uploadedAt = new Date().toISOString();

      const meta = {
        title: requestedTitle || undefined,
        system,
        genre: requestedGenre || "Arcade",
        uploadedAt
      };

      await s3Fetch(backend.s3, {
        method: "PUT",
        key: `_meta/${safeName}.json`,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(meta)
      });

      const game = buildStorageGameEntry(safeName, {
        ...meta,
        size: sizeHeader || null,
        featured: true
      });
      return jsonResponse({ game }, 201);
    }

    // 3c. Direct upload for R2 or smaller files (< 100 MB)
    if (pathname === "/api/roms" && request.method === "POST") {
      if (backend.type === "static") {
        return jsonResponse({
          error: "Cloud storage (Backblaze B2 / S3 or R2) is not configured on this Worker yet."
        }, 503);
      }

      const status = await getAdminStatus(env, backend);
      if (!status.configured) {
        return jsonResponse({
          error: "Set an upload passcode first before saving ROMs to storage."
        }, 403);
      }

      const valid = await verifyAdminPasscode(request, env, backend);
      if (!valid) {
        return jsonResponse({ error: "Incorrect upload passcode." }, 401);
      }

      const rawFilename = request.headers.get("x-rom-filename") || "";
      const safeName = sanitizeRomFilename(rawFilename);
      if (!safeName) {
        return jsonResponse({ error: "Valid ROM filename is required." }, 400);
      }

      const ext = getExtension(safeName);
      if (!ALLOWED_ROM_EXTENSIONS.has(ext)) {
        return jsonResponse({
          error: `Unsupported ROM file type (.${ext || "unknown"}).`
        }, 400);
      }

      const buffer = await request.arrayBuffer();
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_WORKER_DIRECT_BYTES) {
        return jsonResponse({
          error: "Direct Worker upload must be under 100 MB (use presigned S3 upload for 200+ MB ROMs)."
        }, 400);
      }

      const requestedTitle = (request.headers.get("x-rom-title") || "").trim().slice(0, 120);
      const requestedSystem = (request.headers.get("x-rom-system") || "").trim();
      const requestedGenre = (request.headers.get("x-rom-genre") || "").trim().slice(0, 40);
      const inferredSystem = inferSystemFromFilename(safeName);
      const system = SYSTEM_INFO[requestedSystem] ? requestedSystem : (inferredSystem || "nes");
      const uploadedAt = new Date().toISOString();

      const customMetadata = {
        system,
        genre: requestedGenre || "Arcade",
        uploadedAt
      };
      if (requestedTitle) {
        customMetadata.title = requestedTitle;
      }

      if (backend.type === "s3") {
        const putRes = await s3Fetch(backend.s3, {
          method: "PUT",
          key: safeName,
          headers: { "Content-Type": "application/octet-stream" },
          body: new Uint8Array(buffer)
        });
        if (!putRes.ok) {
          return jsonResponse({ error: "Failed to upload ROM to S3 bucket." }, 502);
        }
        await s3Fetch(backend.s3, {
          method: "PUT",
          key: `_meta/${safeName}.json`,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(customMetadata)
        });
      } else {
        await backend.r2.put(safeName, buffer, {
          httpMetadata: { contentType: "application/octet-stream" },
          customMetadata
        });
      }

      const game = buildStorageGameEntry(safeName, {
        title: requestedTitle || undefined,
        system,
        genre: customMetadata.genre,
        size: buffer.byteLength,
        uploadedAt,
        featured: true
      });
      return jsonResponse({ game }, 201);
    }

    // 4. Delete ROM
    if (pathname.startsWith("/api/roms/") && request.method === "DELETE") {
      if (backend.type === "static") {
        return jsonResponse({ error: "Cloud storage is not configured." }, 503);
      }
      const status = await getAdminStatus(env, backend);
      if (!status.configured) {
        return jsonResponse({ error: "Upload passcode is not configured." }, 403);
      }
      const valid = await verifyAdminPasscode(request, env, backend);
      if (!valid) {
        return jsonResponse({ error: "Incorrect upload passcode." }, 401);
      }

      const rawKey = decodeURIComponent(pathname.slice("/api/roms/".length));
      const safeName = normalizeStorageKey(rawKey);
      if (!safeName) {
        return jsonResponse({ error: "Invalid ROM key." }, 400);
      }

      if (backend.type === "s3") {
        await s3Fetch(backend.s3, { method: "DELETE", key: safeName });
        await s3Fetch(backend.s3, { method: "DELETE", key: `_meta/${safeName}.json` }).catch(() => {});
      } else {
        await backend.r2.delete(safeName);
      }
      return jsonResponse({ deleted: true, key: safeName });
    }

    // 5. Stream ROMs from S3 (Backblaze B2) or R2 with HTTP Range support (200+ MB safe!)
    if (pathname.startsWith("/roms/") && (backend.type === "s3" || backend.type === "r2")) {
      const rawKey = decodeURIComponent(pathname.slice("/roms/".length));
      const safeName = normalizeStorageKey(rawKey);
      if (!safeName) {
        return new Response("Invalid ROM key", { status: 400 });
      }

      if (backend.type === "s3") {
        const rangeHeader = request.headers.get("range");
        const s3Res = await s3Fetch(backend.s3, {
          method: request.method === "HEAD" ? "HEAD" : "GET",
          key: safeName,
          headers: rangeHeader ? { range: rangeHeader } : {}
        });

        if (s3Res.status === 404) {
          return new Response("ROM not found", { status: 404 });
        }
        if (!s3Res.ok && s3Res.status !== 206) {
          return new Response("Failed to stream ROM", { status: 502 });
        }

        const headers = new Headers();
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Accept-Ranges", "bytes");
        headers.set("Cache-Control", "public, max-age=86400");
        const contentLength = s3Res.headers.get("content-length");
        const contentRange = s3Res.headers.get("content-range");
        const etag = s3Res.headers.get("etag");
        if (contentLength) headers.set("Content-Length", contentLength);
        if (contentRange) headers.set("Content-Range", contentRange);
        if (etag) headers.set("ETag", etag);

        return new Response(request.method === "HEAD" ? null : s3Res.body, {
          status: s3Res.status,
          headers
        });
      }

      const headObj = await backend.r2.head(safeName);
      if (!headObj) {
        return new Response("ROM not found", { status: 404 });
      }

      const range = parseRangeHeader(request.headers.get("range"), headObj.size);
      const object = range
        ? await backend.r2.get(safeName, { range: { offset: range.offset, length: range.length } })
        : await backend.r2.get(safeName);

      if (!object) {
        return new Response("ROM not found", { status: 404 });
      }

      const headers = new Headers();
      object.writeHttpMetadata(headers);
      headers.set("etag", object.httpEtag);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Cache-Control", "public, max-age=86400");
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", "application/octet-stream");
      }

      if (range) {
        headers.set("Content-Range", `bytes ${range.offset}-${range.end}/${headObj.size}`);
        headers.set("Content-Length", String(range.length));
        return new Response(request.method === "HEAD" ? null : object.body, {
          status: 206,
          headers
        });
      }

      headers.set("Content-Length", String(headObj.size));
      return new Response(request.method === "HEAD" ? null : object.body, {
        status: 200,
        headers
      });
    }

    // 6. Clean static route rewrites and internal folder protection
    if (pathname.startsWith("/.data") || pathname.startsWith("/roms/_meta")) {
      return new Response("Not found", { status: 404 });
    }

    if (PAGE_REWRITES[pathname]) {
      const rewrittenUrl = new URL(url.toString());
      rewrittenUrl.pathname = PAGE_REWRITES[pathname];
      return env.ASSETS.fetch(new Request(rewrittenUrl, request));
    }

    return env.ASSETS.fetch(request);
  }
};
