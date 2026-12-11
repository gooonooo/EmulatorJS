const systemSelect = document.getElementById("system-select");
const romUrlInput = document.getElementById("rom-url");
const loadUrlButton = document.getElementById("load-url");
const romInput = document.getElementById("rom-file");
const loadButton = document.getElementById("load-game");
const message = document.getElementById("player-message");
const gameTitle = document.getElementById("game-title");
const gameSubtitle = document.getElementById("game-subtitle");
const gameContainer = document.getElementById("game");

const params = new URLSearchParams(window.location.search);

const gameId = params.get("id");
const requestedSystem = params.get("system");
const requestedRom = params.get("rom");
const requestedTitle = params.get("title");

const coreMap = {
  nes: "nes",
  snes: "snes",
  gb: "gb",
  gba: "gba",
  n64: "n64",
  nds: "nds",
  psx: "psx",
  segaMD: "segaMD",
  arcade: "arcade"
};

let emulatorBooted = false;

function inferSystemFromName(nameOrUrl) {
  const clean = (nameOrUrl || "").split("?")[0].split("#")[0].toLowerCase();
  const ext = clean.split(".").pop();
  if (["nes", "fds", "unif", "unf"].includes(ext)) return "nes";
  if (["smc", "fig", "sfc", "swc"].includes(ext)) return "snes";
  if (["gb", "gbc"].includes(ext)) return "gb";
  if (ext === "gba") return "gba";
  if (["z64", "n64", "v64"].includes(ext)) return "n64";
  if (ext === "nds") return "nds";
  if (["md", "gen", "smd", "sg"].includes(ext)) return "segaMD";
  if (["bin", "cue", "chd", "pbp", "iso"].includes(ext)) return "psx";
  return "";
}

function filenameFromUrl(url) {
  try {
    const clean = url.split("?")[0].split("#")[0];
    return decodeURIComponent(clean.split("/").pop() || "Retro Game");
  } catch {
    return "Retro Game";
  }
}

function launchEmulator({ rom, system, name, biosUrl = "" }) {
  if (!coreMap[system]) {
    message.textContent = "Please choose a supported system.";
    return;
  }

  if (emulatorBooted) {
    if (typeof rom === "string") {
      const next = new URLSearchParams({
        rom,
        system,
        title: name || filenameFromUrl(rom)
      });
      window.location.search = next.toString();
    } else {
      message.textContent = "Reloading player to load your new ROM...";
      window.location.reload();
    }
    return;
  }

  emulatorBooted = true;
  gameContainer.innerHTML = "";

  const player = document.createElement("div");
  player.id = "emulator-screen";
  player.style.width = "100%";
  player.style.height = "70vh";
  player.style.minHeight = "340px";

  gameContainer.appendChild(player);

  window.EJS_player = "#emulator-screen";
  window.EJS_core = coreMap[system];
  window.EJS_gameUrl = rom;
  window.EJS_gameName = name || "Retro Game";
  if (biosUrl) {
    window.EJS_biosUrl = biosUrl;
  }
  window.EJS_pathtodata = "../data/";
  window.EJS_startOnLoaded = true;
  window.EJS_volume = 0.5;
  window.EJS_askBeforeExit = false;

  const loader = document.createElement("script");
  loader.src = "../data/loader.js";

  loader.onload = () => {
    message.textContent = `Emulator loaded (${coreMap[system].toUpperCase()}). Starting game...`;
  };

  loader.onerror = () => {
    message.textContent =
      "Could not load local EmulatorJS runtime. Falling back to CDN...";
    window.EJS_pathtodata = "https://cdn.emulatorjs.org/stable/data/";
    const cdnLoader = document.createElement("script");
    cdnLoader.src = "https://cdn.emulatorjs.org/stable/data/loader.js";
    cdnLoader.onerror = () => {
      message.textContent = "Could not load EmulatorJS. Please refresh and try again.";
    };
    document.body.appendChild(cdnLoader);
  };

  document.body.appendChild(loader);
  loadButton.disabled = true;
  if (loadUrlButton) {
    loadUrlButton.textContent = "Switch ROM URL";
  }
  message.textContent = `Loading ${name || "ROM"}...`;
}

loadUrlButton.addEventListener("click", () => {
  const url = romUrlInput.value.trim();
  if (!url) {
    message.textContent = "Please enter a ROM URL first.";
    return;
  }

  const detected = inferSystemFromName(url);
  const system = detected || systemSelect.value;
  if (detected && coreMap[detected]) {
    systemSelect.value = detected;
  }

  const title = filenameFromUrl(url);
  gameTitle.textContent = title;
  launchEmulator({ rom: url, system, name: title });
});

romInput.addEventListener("change", () => {
  const file = romInput.files[0];
  if (!file) return;
  const detected = inferSystemFromName(file.name);
  if (detected && coreMap[detected]) {
    systemSelect.value = detected;
  }
});

loadButton.addEventListener("click", () => {
  const file = romInput.files[0];
  const system = systemSelect.value;

  if (!file) {
    message.textContent = "Please choose a ROM file first.";
    return;
  }

  gameTitle.textContent = file.name;
  launchEmulator({ rom: file, system, name: file.name });
});

// Auto-load catalog game (?id=...) or direct ROM URL (?rom=...)
const catalog = Array.isArray(window.GAMES) ? window.GAMES : [];
const matchedGame = gameId ? catalog.find(g => g.id === gameId) : null;

if (matchedGame) {
  const sys = coreMap[matchedGame.system] ? matchedGame.system : (requestedSystem || "nes");
  systemSelect.value = sys;
  gameTitle.textContent = matchedGame.title || matchedGame.name || gameId;
  document.title = `${gameTitle.textContent} - RetroPlay`;
  if (gameSubtitle) {
    gameSubtitle.textContent = `${matchedGame.console || sys.toUpperCase()} · ${matchedGame.genre || "Classic"}`;
  }

  if (matchedGame.romUrl) {
    romUrlInput.value = matchedGame.romUrl;
    launchEmulator({
      rom: matchedGame.romUrl,
      system: sys,
      name: gameTitle.textContent,
      biosUrl: matchedGame.biosUrl || ""
    });
  } else {
    message.textContent = "No remote ROM URL set for this entry. Paste a URL or upload a file below.";
  }
} else if (requestedRom) {
  const detected = requestedSystem || inferSystemFromName(requestedRom) || "nes";
  if (coreMap[detected]) {
    systemSelect.value = detected;
  }
  const title = requestedTitle || filenameFromUrl(requestedRom);
  gameTitle.textContent = title;
  document.title = `${title} - RetroPlay`;
  romUrlInput.value = requestedRom;
  launchEmulator({
    rom: requestedRom,
    system: systemSelect.value,
    name: title
  });
} else {
  if (requestedSystem && coreMap[requestedSystem]) {
    systemSelect.value = requestedSystem;
  }
  if (gameId) {
    gameTitle.textContent = gameId
      .replace("-demo", "")
      .replaceAll("-", " ")
      .toUpperCase();
  }
}
