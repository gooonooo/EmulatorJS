import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import {
  ALLOWED_ROM_EXTENSIONS,
  buildStorageGameEntry,
  getExtension
} from "../lib/rom-catalog.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const romsDir = path.resolve(rootDir, "roms");
const metaDir = path.resolve(romsDir, "_meta");
const manifestPath = path.resolve(rootDir, "roms-manifest.json");

async function readMetadata(filename) {
  try {
    const raw = await fs.readFile(path.resolve(metaDir, `${filename}.json`), "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function generateManifest() {
  const games = [];
  try {
    const entries = await fs.readdir(romsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(".")) continue;
      const ext = getExtension(entry.name);
      if (!ALLOWED_ROM_EXTENSIONS.has(ext)) continue;
      const meta = await readMetadata(entry.name);
      games.push(buildStorageGameEntry(entry.name, meta));
    }
  } catch {
    // roms/ folder does not exist yet
  }

  games.sort((a, b) => a.title.localeCompare(b.title));
  await fs.writeFile(manifestPath, JSON.stringify({ games }, null, 2) + "\n", "utf8");
  console.log(`Generated roms-manifest.json (${games.length} games)`);
}

generateManifest();
