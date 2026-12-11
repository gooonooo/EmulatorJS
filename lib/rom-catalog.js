export const SYSTEM_INFO = {
  nes: { label: "NES", icon: "🕹️", extensions: ["nes", "fds", "unif", "unf"] },
  snes: { label: "SNES", icon: "🎮", extensions: ["smc", "fig", "sfc", "swc", "gd3", "gd7", "dx2", "bsx"] },
  gb: { label: "Game Boy", icon: "🎯", extensions: ["gb", "gbc"] },
  gba: { label: "Game Boy Advance", icon: "👾", extensions: ["gba"] },
  n64: { label: "Nintendo 64", icon: "⭐", extensions: ["n64", "z64", "v64"] },
  nds: { label: "Nintendo DS", icon: "📱", extensions: ["nds"] },
  psx: { label: "PlayStation", icon: "💿", extensions: ["bin", "cue", "chd", "pbp", "iso"] },
  segaMD: { label: "Sega Genesis", icon: "⚡", extensions: ["md", "gen", "smd", "sg"] },
  arcade: { label: "Arcade", icon: "🕹️", extensions: ["zip"] }
};

export const ALLOWED_ROM_EXTENSIONS = new Set(
  Object.values(SYSTEM_INFO).flatMap((info) => info.extensions)
);

export const MAX_ROM_BYTES = 1024 * 1024 * 1024; // 1 GB (presigned S3/B2 uploads)
export const MAX_WORKER_DIRECT_BYTES = 100 * 1024 * 1024; // 100 MB (Worker body limit)

export function getExtension(filename) {
  const clean = String(filename || "").split("?")[0].split("#")[0];
  const dot = clean.lastIndexOf(".");
  if (dot <= 0) return "";
  return clean.slice(dot + 1).toLowerCase();
}

export function inferSystemFromFilename(filename) {
  const ext = getExtension(filename);
  for (const [system, info] of Object.entries(SYSTEM_INFO)) {
    if (info.extensions.includes(ext)) {
      return system;
    }
  }
  return "";
}

export function sanitizeRomFilename(filename) {
  const base = String(filename || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .trim();

  const cleaned = base
    .replace(/[^a-zA-Z0-9._, ()-]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || cleaned.includes("..")) {
    return "";
  }
  return cleaned;
}

export function normalizeStorageKey(rawKey) {
  const key = String(rawKey || "").replace(/^\/+/, "").trim();
  if (!key || key.includes("\0") || key.includes("\\")) {
    return "";
  }
  const segments = key.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || seg.startsWith("."))) {
    return "";
  }
  if (segments[0] === "_meta") {
    return "";
  }
  return key;
}

export function formatTitleFromFilename(filename) {
  const base = String(filename || "").split("/").pop() || "Retro Game";
  const withoutExt = base.replace(/\.[^.]+$/, "");
  const withoutTags = withoutExt
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s*\[[^\]]*\]/g, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return withoutTags || withoutExt || "Retro Game";
}

export function slugifyGameId(value) {
  const slug = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "game";
}

export function buildStorageGameEntry(key, metadata = {}) {
  const filename = String(key || "").split("/").pop();
  const inferredSystem = inferSystemFromFilename(filename);
  const system = metadata.system && SYSTEM_INFO[metadata.system]
    ? metadata.system
    : (inferredSystem || "nes");
  const info = SYSTEM_INFO[system] || { label: system.toUpperCase() };

  return {
    id: slugifyGameId(filename),
    key,
    title: metadata.title || formatTitleFromFilename(filename),
    system,
    console: info.label,
    genre: metadata.genre || "Arcade",
    romUrl: `/roms/${encodeURIComponent(key)}`,
    source: "storage",
    size: typeof metadata.size === "number" ? metadata.size : null,
    featured: metadata.featured !== undefined ? Boolean(metadata.featured) : true,
    uploadedAt: metadata.uploadedAt || null
  };
}
