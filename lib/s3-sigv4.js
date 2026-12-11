const encoder = new TextEncoder();

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3Key(key) {
  return String(key || "")
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeRfc3986)
    .join("/");
}

async function sha256Hex(data) {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return toHex(hash);
}

async function hmacSha256(keyBytes, message) {
  const rawKey = typeof keyBytes === "string" ? encoder.encode(keyBytes) : keyBytes;
  const key = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(sig);
}

async function getSigningKey(secretAccessKey, dateStamp, region) {
  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, "s3");
  return hmacSha256(kService, "aws4_request");
}

function formatAmzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8)
  };
}

export function getS3Config(env) {
  const endpointRaw = typeof env.S3_ENDPOINT === "string" ? env.S3_ENDPOINT.trim() : "";
  const bucket = typeof env.S3_BUCKET === "string" ? env.S3_BUCKET.trim() : "";
  const accessKeyId = typeof env.S3_ACCESS_KEY_ID === "string" ? env.S3_ACCESS_KEY_ID.trim() : "";
  const secretAccessKey = typeof env.S3_SECRET_ACCESS_KEY === "string" ? env.S3_SECRET_ACCESS_KEY.trim() : "";
  let region = typeof env.S3_REGION === "string" ? env.S3_REGION.trim() : "";

  if (!endpointRaw || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  const endpoint = endpointRaw.startsWith("http") ? endpointRaw.replace(/\/+$/, "") : `https://${endpointRaw.replace(/\/+$/, "")}`;
  const host = new URL(endpoint).host;

  if (!region) {
    const b2Match = host.match(/^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i);
    region = b2Match ? b2Match[1] : "us-east-1";
  }

  return { endpoint, host, bucket, accessKeyId, secretAccessKey, region };
}

export async function s3Fetch(config, {
  method = "GET",
  key = "",
  query = {},
  headers = {},
  body = undefined
} = {}) {
  const { amzDate, dateStamp } = formatAmzDate();
  const encodedKey = key ? `/${encodeS3Key(key)}` : "";
  const canonicalUri = `/${encodeRfc3986(config.bucket)}${encodedKey}`;

  const sortedQueryKeys = Object.keys(query).sort();
  const canonicalQuery = sortedQueryKeys
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(String(query[k]))}`)
    .join("&");

  const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const payloadHash = body instanceof Uint8Array || typeof body === "string"
    ? await sha256Hex(body)
    : EMPTY_SHA256;

  const signedHeaderMap = {
    host: config.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };

  const extraHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || v === null) continue;
    const lower = k.toLowerCase();
    if (lower.startsWith("x-amz-")) {
      signedHeaderMap[lower] = String(v).trim();
    } else {
      extraHeaders[k] = String(v);
    }
  }

  const sortedHeaderNames = Object.keys(signedHeaderMap).sort();
  const canonicalHeaders = sortedHeaderNames
    .map((name) => `${name}:${signedHeaderMap[name]}\n`)
    .join("");
  const signedHeaders = sortedHeaderNames.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join("\n");

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest)
  ].join("\n");

  const signingKey = await getSigningKey(config.secretAccessKey, dateStamp, config.region);
  const signature = toHex(await hmacSha256(signingKey, stringToSign));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const url = `${config.endpoint}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return fetch(url, {
    method,
    headers: {
      ...extraHeaders,
      ...signedHeaderMap,
      Authorization: authorization
    },
    body
  });
}

export async function createPresignedS3Url(config, {
  method = "PUT",
  key,
  expiresSeconds = 900
}) {
  const { amzDate, dateStamp } = formatAmzDate();
  const encodedKey = key ? `/${encodeS3Key(key)}` : "";
  const canonicalUri = `/${encodeRfc3986(config.bucket)}${encodedKey}`;
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;

  const query = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresSeconds),
    "X-Amz-SignedHeaders": "host"
  };

  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(query[k])}`)
    .join("&");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${config.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD"
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest)
  ].join("\n");

  const signingKey = await getSigningKey(config.secretAccessKey, dateStamp, config.region);
  const signature = toHex(await hmacSha256(signingKey, stringToSign));

  return `${config.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function decodeXml(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export async function listS3Objects(config, prefix = "") {
  const objects = [];
  let continuationToken = "";

  do {
    const query = { "list-type": "2", "max-keys": "1000" };
    if (prefix) query.prefix = prefix;
    if (continuationToken) query["continuation-token"] = continuationToken;

    const res = await s3Fetch(config, { method: "GET", query });
    if (!res.ok) {
      throw new Error(`S3 list failed (${res.status})`);
    }
    const xml = await res.text();

    const contentsMatches = xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g);
    for (const match of contentsMatches) {
      const block = match[1];
      const keyMatch = block.match(/<Key>([\s\S]*?)<\/Key>/);
      const sizeMatch = block.match(/<Size>(\d+)<\/Size>/);
      const modMatch = block.match(/<LastModified>([\s\S]*?)<\/LastModified>/);
      if (keyMatch) {
        objects.push({
          key: decodeXml(keyMatch[1]),
          size: sizeMatch ? Number(sizeMatch[1]) : null,
          lastModified: modMatch ? modMatch[1].trim() : null
        });
      }
    }

    const truncatedMatch = xml.match(/<IsTruncated>(true|false)<\/IsTruncated>/i);
    const tokenMatch = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    const isTruncated = truncatedMatch && truncatedMatch[1].toLowerCase() === "true";
    continuationToken = isTruncated && tokenMatch ? decodeXml(tokenMatch[1]) : "";
  } while (continuationToken);

  return objects;
}
