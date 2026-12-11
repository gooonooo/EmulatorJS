import crypto from "crypto";
import express from "express";
import fs from "fs/promises";
import path from "path";
import { Readable } from "stream";
import { fileURLToPath } from "url";
import {
  ALLOWED_ROM_EXTENSIONS,
  MAX_ROM_BYTES,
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROMS_DIR = path.resolve(__dirname, "roms");
const META_DIR = path.resolve(ROMS_DIR, "_meta");
const DATA_DIR = path.resolve(__dirname, ".data");
const ADMIN_FILE = path.resolve(DATA_DIR, "admin.json");
const ADMIN_META_KEY = "_meta/admin.json";

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

function getS3() {
  return getS3Config(process.env);
}

async function ensureDirs() {
  await fs.mkdir(ROMS_DIR, { recursive: true });
  await fs.mkdir(META_DIR, { recursive: true });
  await fs.mkdir(DATA_DIR, { recursive: true });
}

function constantTimeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPasscode(passcode, salt = crypto.randomBytes(16).toString("hex")) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passcode, salt, 64, (err, derived) => {
      if (err) return reject(err);
      resolve({ salt, hash: derived.toString("hex") });
    });
  });
}

async function readClaimedAdmin() {
  const s3 = getS3();
  if (s3) {
    try {
      const res = await s3Fetch(s3, { method: "GET", key: ADMIN_META_KEY });
      if (!res.ok) return null;
      const parsed = await res.json();
      if (parsed && parsed.salt && parsed.hash) return parsed;
    } catch {
      return null;
    }
    return null;
  }

  try {
    const raw = await fs.readFile(ADMIN_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && parsed.salt && parsed.hash) return parsed;
  } catch {
    return null;
  }
  return null;
}

async function getAdminStatus() {
  const envPasscode = (process.env.ADMIN_PASSCODE || "").trim();
  if (envPasscode) {
    return { configured: true, source: "env" };
  }
  const claimed = await readClaimedAdmin();
  if (claimed) {
    return { configured: true, source: "claimed" };
  }
  return { configured: false, source: "none" };
}

function extractPasscode(req) {
  const auth = req.get("authorization") || "";
  if (auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return (req.get("x-admin-passcode") || "").trim();
}

async function verifyAdminPasscode(passcode) {
  if (!passcode) return false;
  const envPasscode = (process.env.ADMIN_PASSCODE || "").trim();
  if (envPasscode) {
    return constantTimeEqual(passcode, envPasscode);
  }
  const claimed = await readClaimedAdmin();
  if (!claimed) return false;
  const derived = await hashPasscode(passcode, claimed.salt);
  return constantTimeEqual(derived.hash, claimed.hash);
}

function resolveInside(baseDir, filename) {
  const safeName = sanitizeRomFilename(filename);
  if (!safeName) return null;
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return { safeName, resolved };
}

async function readLocalRomMetadata(safeName) {
  const target = resolveInside(META_DIR, `${safeName}.json`);
  if (!target) return {};
  try {
    const raw = await fs.readFile(target.resolved, "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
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
        // Ignore malformed metadata
      }
    })
  );
  return metaMap;
}

// Clean page routes
app.get("/library", (_req, res) => {
  res.sendFile(path.resolve(__dirname, "library.html"));
});
app.get("/play", (_req, res) => {
  res.sendFile(path.resolve(__dirname, "play.html"));
});
app.get("/upload", (_req, res) => {
  res.sendFile(path.resolve(__dirname, "upload.html"));
});
app.get("/demo", (_req, res) => {
  res.sendFile(path.resolve(__dirname, "demo.html"));
});

app.get("/api/admin/status", async (_req, res) => {
  const s3 = getS3();
  const status = await getAdminStatus();
  res.json({
    ...status,
    storageAvailable: true,
    storageType: s3 ? "s3" : "local",
    maxUploadBytes: MAX_ROM_BYTES
  });
});

app.post("/api/admin/claim", express.json(), async (req, res) => {
  try {
    const current = await getAdminStatus();
    if (current.configured) {
      return res.status(409).json({
        error: "An upload passcode is already configured."
      });
    }

    const passcode = typeof req.body?.passcode === "string" ? req.body.passcode.trim() : "";
    if (passcode.length < 4 || passcode.length > 128) {
      return res.status(400).json({
        error: "Passcode must be between 4 and 128 characters."
      });
    }

    const { salt, hash } = await hashPasscode(passcode);
    const payload = JSON.stringify({ salt, hash, createdAt: new Date().toISOString() }, null, 2);
    const s3 = getS3();

    if (s3) {
      const putRes = await s3Fetch(s3, {
        method: "PUT",
        key: ADMIN_META_KEY,
        headers: { "Content-Type": "application/json", "If-None-Match": "*" },
        body: payload
      });
      if (putRes.status === 412) {
        return res.status(409).json({ error: "An upload passcode is already configured." });
      }
      if (!putRes.ok) {
        return res.status(502).json({ error: "Could not save passcode to S3 storage." });
      }
    } else {
      await ensureDirs();
      await fs.writeFile(ADMIN_FILE, payload, { mode: 0o600, flag: "wx" });
    }
    return res.status(201).json({ ok: true, source: "claimed" });
  } catch (err) {
    if (err && err.code === "EEXIST") {
      return res.status(409).json({ error: "An upload passcode is already configured." });
    }
    return res.status(500).json({ error: "Could not save upload passcode." });
  }
});

app.post("/api/admin/verify", express.json(), async (req, res) => {
  const status = await getAdminStatus();
  if (!status.configured) {
    return res.status(403).json({ error: "Upload passcode has not been set up yet." });
  }
  const passcode = typeof req.body?.passcode === "string"
    ? req.body.passcode.trim()
    : extractPasscode(req);
  const ok = await verifyAdminPasscode(passcode);
  if (!ok) {
    return res.status(401).json({ error: "Incorrect upload passcode." });
  }
  return res.json({ ok: true });
});

app.get("/api/games", async (_req, res) => {
  try {
    const s3 = getS3();
    if (s3) {
      const allObjects = await listS3Objects(s3);
      const metaKeys = allObjects
        .map((obj) => obj.key)
        .filter((k) => k.startsWith("_meta/") && k.endsWith(".json") && k !== ADMIN_META_KEY);
      const metaMap = await readS3MetadataMap(s3, metaKeys);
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
      return res.json({ games, storageAvailable: true, storageType: "s3" });
    }

    await ensureDirs();
    const entries = await fs.readdir(ROMS_DIR, { withFileTypes: true });
    const games = [];

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(".")) continue;
      const ext = getExtension(entry.name);
      if (!ALLOWED_ROM_EXTENSIONS.has(ext)) continue;
      const stat = await fs.stat(path.resolve(ROMS_DIR, entry.name));
      const meta = await readLocalRomMetadata(entry.name);
      games.push(buildStorageGameEntry(entry.name, { ...meta, size: stat.size }));
    }

    games.sort((a, b) => a.title.localeCompare(b.title));
    return res.json({
      games,
      storageAvailable: true,
      storageType: "local"
    });
  } catch {
    return res.status(500).json({ error: "Could not read ROM library." });
  }
});

app.post("/api/roms/presign", express.json(), async (req, res) => {
  const s3 = getS3();
  if (!s3) {
    return res.status(400).json({ error: "Presigned uploads require Backblaze B2 / S3 configuration." });
  }

  const status = await getAdminStatus();
  if (!status.configured) {
    return res.status(403).json({ error: "Set an upload passcode first." });
  }

  const valid = await verifyAdminPasscode(extractPasscode(req));
  if (!valid) {
    return res.status(401).json({ error: "Incorrect upload passcode." });
  }

  const safeName = sanitizeRomFilename(req.body?.filename || "");
  if (!safeName) {
    return res.status(400).json({ error: "Valid ROM filename is required." });
  }

  const ext = getExtension(safeName);
  if (!ALLOWED_ROM_EXTENSIONS.has(ext)) {
    return res.status(400).json({ error: `Unsupported ROM file type (.${ext || "unknown"}).` });
  }

  const size = Number(req.body?.size || 0);
  if (!Number.isFinite(size) || size <= 0 || size > MAX_ROM_BYTES) {
    return res.status(400).json({ error: "ROM file must be non-empty and under 1 GB." });
  }

  const uploadUrl = await createPresignedS3Url(s3, {
    method: "PUT",
    key: safeName,
    expiresSeconds: 900
  });
  return res.json({ uploadUrl, key: safeName, expiresIn: 900 });
});

app.post("/api/roms/complete", express.json(), async (req, res) => {
  const s3 = getS3();
  if (!s3) {
    return res.status(400).json({ error: "Presigned uploads require Backblaze B2 / S3 configuration." });
  }

  const status = await getAdminStatus();
  if (!status.configured) {
    return res.status(403).json({ error: "Set an upload passcode first." });
  }

  const valid = await verifyAdminPasscode(extractPasscode(req));
  if (!valid) {
    return res.status(401).json({ error: "Incorrect upload passcode." });
  }

  const safeName = sanitizeRomFilename(req.body?.key || req.body?.filename || "");
  if (!safeName) {
    return res.status(400).json({ error: "Valid ROM key is required." });
  }

  const headRes = await s3Fetch(s3, { method: "HEAD", key: safeName });
  if (!headRes.ok) {
    return res.status(404).json({ error: "Uploaded ROM was not found in bucket." });
  }

  const sizeHeader = Number(headRes.headers.get("content-length") || 0);
  const requestedTitle = String(req.body?.title || "").trim().slice(0, 120);
  const requestedSystem = String(req.body?.system || "").trim();
  const requestedGenre = String(req.body?.genre || "").trim().slice(0, 40);
  const inferredSystem = inferSystemFromFilename(safeName);
  const system = SYSTEM_INFO[requestedSystem] ? requestedSystem : (inferredSystem || "nes");

  const meta = {
    title: requestedTitle || undefined,
    system,
    genre: requestedGenre || "Arcade",
    uploadedAt: new Date().toISOString()
  };

  await s3Fetch(s3, {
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
  return res.status(201).json({ game });
});

app.post(
  "/api/roms",
  express.raw({ type: "*/*", limit: MAX_ROM_BYTES }),
  async (req, res) => {
    try {
      const status = await getAdminStatus();
      if (!status.configured) {
        return res.status(403).json({
          error: "Set an upload passcode first before saving ROMs to storage."
        });
      }

      const valid = await verifyAdminPasscode(extractPasscode(req));
      if (!valid) {
        return res.status(401).json({ error: "Incorrect upload passcode." });
      }

      const rawFilename = req.get("x-rom-filename") || "";
      const safeName = sanitizeRomFilename(rawFilename);
      if (!safeName) {
        return res.status(400).json({ error: "Valid ROM filename is required." });
      }

      const ext = getExtension(safeName);
      if (!ALLOWED_ROM_EXTENSIONS.has(ext)) {
        return res.status(400).json({
          error: `Unsupported ROM file type (.${ext || "unknown"}).`
        });
      }

      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (body.length === 0 || body.length > MAX_ROM_BYTES) {
        return res.status(400).json({
          error: "ROM file must be non-empty and under 1 GB."
        });
      }

      const requestedTitle = (req.get("x-rom-title") || "").trim().slice(0, 120);
      const requestedSystem = (req.get("x-rom-system") || "").trim();
      const requestedGenre = (req.get("x-rom-genre") || "").trim().slice(0, 40);
      const inferredSystem = inferSystemFromFilename(safeName);
      const system = SYSTEM_INFO[requestedSystem] ? requestedSystem : (inferredSystem || "nes");

      const meta = {
        title: requestedTitle || undefined,
        system,
        genre: requestedGenre || "Arcade",
        featured: true,
        uploadedAt: new Date().toISOString()
      };

      const s3 = getS3();
      if (s3) {
        const putRes = await s3Fetch(s3, {
          method: "PUT",
          key: safeName,
          headers: { "Content-Type": "application/octet-stream" },
          body
        });
        if (!putRes.ok) {
          return res.status(502).json({ error: "Failed to save ROM to S3 bucket." });
        }
        await s3Fetch(s3, {
          method: "PUT",
          key: `_meta/${safeName}.json`,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(meta)
        });
      } else {
        const target = resolveInside(ROMS_DIR, safeName);
        if (!target) {
          return res.status(400).json({ error: "Invalid ROM filename." });
        }
        await ensureDirs();
        await fs.writeFile(target.resolved, body);
        const metaTarget = resolveInside(META_DIR, `${target.safeName}.json`);
        if (metaTarget) {
          await fs.writeFile(metaTarget.resolved, JSON.stringify(meta, null, 2));
        }
      }

      const game = buildStorageGameEntry(safeName, { ...meta, size: body.length });
      return res.status(201).json({ game });
    } catch {
      return res.status(500).json({ error: "Failed to save ROM to storage." });
    }
  }
);

app.delete("/api/roms/:key", async (req, res) => {
  try {
    const status = await getAdminStatus();
    if (!status.configured) {
      return res.status(403).json({ error: "Upload passcode is not configured." });
    }
    const valid = await verifyAdminPasscode(extractPasscode(req));
    if (!valid) {
      return res.status(401).json({ error: "Incorrect upload passcode." });
    }

    const safeKey = normalizeStorageKey(req.params.key);
    if (!safeKey) {
      return res.status(400).json({ error: "Invalid ROM key." });
    }

    const s3 = getS3();
    if (s3) {
      await s3Fetch(s3, { method: "DELETE", key: safeKey });
      await s3Fetch(s3, { method: "DELETE", key: `_meta/${safeKey}.json` }).catch(() => {});
      return res.json({ deleted: true, key: safeKey });
    }

    const target = resolveInside(ROMS_DIR, safeKey);
    if (!target) {
      return res.status(400).json({ error: "Invalid ROM key." });
    }

    await fs.unlink(target.resolved);
    const metaTarget = resolveInside(META_DIR, `${target.safeName}.json`);
    if (metaTarget) {
      await fs.unlink(metaTarget.resolved).catch(() => {});
    }
    return res.json({ deleted: true, key: target.safeName });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return res.status(404).json({ error: "ROM not found." });
    }
    return res.status(500).json({ error: "Could not delete ROM." });
  }
});

app.get("/roms/:key", async (req, res) => {
  const safeKey = normalizeStorageKey(req.params.key);
  if (!safeKey) {
    return res.status(400).send("Invalid ROM filename");
  }

  const s3 = getS3();
  if (s3) {
    try {
      const rangeHeader = req.get("range");
      const s3Res = await s3Fetch(s3, {
        method: "GET",
        key: safeKey,
        headers: rangeHeader ? { range: rangeHeader } : {}
      });
      if (s3Res.status === 404) {
        return res.status(404).send("ROM not found");
      }
      if (!s3Res.ok && s3Res.status !== 206) {
        return res.status(502).send("Failed to stream ROM");
      }
      res.status(s3Res.status);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=86400");
      const len = s3Res.headers.get("content-length");
      const cr = s3Res.headers.get("content-range");
      if (len) res.setHeader("Content-Length", len);
      if (cr) res.setHeader("Content-Range", cr);
      return Readable.fromWeb(s3Res.body).pipe(res);
    } catch {
      return res.status(502).send("Failed to stream ROM");
    }
  }

  const target = resolveInside(ROMS_DIR, safeKey);
  if (!target) {
    return res.status(400).send("Invalid ROM filename");
  }
  try {
    await fs.access(target.resolved);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", "application/octet-stream");
    return res.sendFile(target.resolved);
  } catch {
    return res.status(404).send("ROM not found");
  }
});

// Block direct exposure of internal .data and _meta directories
app.use((req, res, next) => {
  if (req.path.startsWith("/.data") || req.path.startsWith("/roms/_meta")) {
    return res.status(404).send("Not found");
  }
  return next();
});

app.use(express.static(__dirname, {
  setHeaders: (res) => {
    res.setHeader("Cache-Control", "max-age=0, must-revalidate");
  }
}));

app.use((err, _req, res, _next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "ROM file exceeds the 1 GB upload limit." });
  }
  return res.status(500).json({ error: "Unexpected server error." });
});

app.listen(PORT, HOST, () => {
  console.log(`Dennis & Elvis Arcade server running on http://${HOST}:${PORT}`);
});
