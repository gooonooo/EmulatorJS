const systemSelect = document.getElementById("system-select");
const romUrlInput = document.getElementById("rom-url");
const loadUrlButton = document.getElementById("load-url");
const romInput = document.getElementById("rom-file");
const loadFileButton = document.getElementById("load-game");
const message = document.getElementById("player-message");
const gameTitle = document.getElementById("game-title");
const gameSubtitle = document.getElementById("game-subtitle");
const gameContainer = document.getElementById("game");
const fullscreenButton = document.getElementById("fullscreen-button");
const touchControlsButton = document.getElementById("touch-controls-button");

const isTouchDevice = (() => {
  if (typeof window === "undefined") return false;
  const uaMobile = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || "");
  const coarsePointer = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  const maxTouch = (navigator.maxTouchPoints || 0) > 0;
  return Boolean(uaMobile || coarsePointer || maxTouch);
})();
let virtualGamepadVisible = isTouchDevice;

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

function installPlayerRuntimeGuards() {
  const createNoopSentinel = () => ({
    released: false,
    type: "screen",
    onrelease: null,
    release: async () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  });

  if (typeof window.WakeLock === "function" && window.WakeLock.prototype && typeof window.WakeLock.prototype.request === "function") {
    const originalRequest = window.WakeLock.prototype.request;
    if (!originalRequest.__ejsGuarded) {
      const wrapped = function guardedWakeLockRequest(...args) {
        try {
          return Promise.resolve(originalRequest.apply(this, args)).catch(() => createNoopSentinel());
        } catch {
          return Promise.resolve(createNoopSentinel());
        }
      };
      wrapped.__ejsGuarded = true;
      window.WakeLock.prototype.request = wrapped;
    }
  } else if (navigator.wakeLock && typeof navigator.wakeLock.request === "function" && !navigator.wakeLock.request.__ejsGuarded) {
    const originalRequest = navigator.wakeLock.request.bind(navigator.wakeLock);
    const wrapped = function guardedNavWakeLock(...args) {
      try {
        return Promise.resolve(originalRequest(...args)).catch(() => createNoopSentinel());
      } catch {
        return Promise.resolve(createNoopSentinel());
      }
    };
    wrapped.__ejsGuarded = true;
    try {
      navigator.wakeLock.request = wrapped;
    } catch {
      // Ignore if read-only
    }
  }

  if (!window.__ejsResizeGuardInstalled) {
    window.__ejsResizeGuardInstalled = true;
    window.addEventListener("error", (event) => {
      if (
        typeof event.message === "string" &&
        (event.message.includes("ResizeObserver loop completed with undelivered notifications") ||
          event.message.includes("ResizeObserver loop limit exceeded"))
      ) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    }, true);
  }
}

installPlayerRuntimeGuards();

function isSafeRomUrl(url) {
  if (!url) return false;
  if (url.startsWith("/")) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function inferSystemFromName(nameOrUrl) {
  const clean = String(nameOrUrl || "").split("?")[0].split("#")[0].toLowerCase();
  const ext = clean.split(".").pop();
  if (["nes", "fds", "unif", "unf"].includes(ext)) return "nes";
  if (["smc", "fig", "sfc", "swc", "gd3", "gd7", "dx2", "bsx"].includes(ext)) return "snes";
  if (["gb", "gbc"].includes(ext)) return "gb";
  if (ext === "gba") return "gba";
  if (["z64", "n64", "v64"].includes(ext)) return "n64";
  if (ext === "nds") return "nds";
  if (["md", "gen", "smd", "sg"].includes(ext)) return "segaMD";
  if (["bin", "cue", "chd", "pbp", "iso"].includes(ext)) return "psx";
  if (ext === "zip") return "arcade";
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

function setStatus(text, type = "") {
  message.textContent = text;
  message.className = type ? `status-banner ${type}` : "status-banner";
}

function launchEmulator({ rom, system, name, biosUrl = "" }) {
  if (!coreMap[system]) {
    setStatus("Please choose a supported console first.", "error");
    return;
  }

  if (typeof rom === "string" && !isSafeRomUrl(rom)) {
    setStatus("Invalid ROM URL. Only HTTP(S) or /roms/ paths are supported.", "error");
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
      setStatus("Reloading player for your selected local file...");
      window.location.reload();
    }
    return;
  }

  emulatorBooted = true;
  gameContainer.innerHTML = "";

  const player = document.createElement("div");
  player.id = "emulator-screen";
  player.style.width = "100%";
  player.style.height = "100%";
  gameContainer.appendChild(player);

  window.EJS_player = "#emulator-screen";
  window.EJS_core = coreMap[system];
  window.EJS_gameUrl = rom;
  window.EJS_gameName = name || "Retro Game";
  if (biosUrl && isSafeRomUrl(biosUrl)) {
    window.EJS_biosUrl = biosUrl;
  }
  window.EJS_pathtodata = "https://cdn.emulatorjs.org/stable/data/";
  window.EJS_startOnLoaded = !isTouchDevice;
  window.EJS_fullscreenOnLoaded = isTouchDevice;
  window.EJS_volume = 0.6;
  window.EJS_askBeforeExit = false;
  window.EJS_color = "#f5b942";
  window.EJS_cacheConfig = {
    enabled: true,
    cacheMaxSizeMB: 4096,
    cacheMaxAgeMins: 43200
  };
  window.EJS_ready = () => {
    const emu = window.EJS_emulator;
    if (emu && isTouchDevice) {
      emu.touch = true;
      if (emu.frontend && typeof emu.frontend.setTouchActive === "function") {
        emu.frontend.setTouchActive();
      }
    }
    if (fullscreenButton) fullscreenButton.hidden = false;
    if (touchControlsButton) touchControlsButton.hidden = false;
  };
  window.EJS_onGameStart = () => {
    const emu = window.EJS_emulator;
    if (emu && isTouchDevice) {
      emu.touch = true;
      virtualGamepadVisible = true;
      if (emu.frontend && typeof emu.frontend.showVirtualGamepad === "function") {
        emu.frontend.showVirtualGamepad();
      }
    }
    if (fullscreenButton) fullscreenButton.hidden = false;
    if (touchControlsButton) touchControlsButton.hidden = false;
  };

  const loader = document.createElement("script");
  loader.src = "https://cdn.emulatorjs.org/stable/data/loader.js";

  loader.onload = () => {
    setStatus(
      isTouchDevice
        ? `Ready! Tap Play Now inside the screen to launch ${name || "game"} with touch controls.`
        : `Playing ${name || "game"} (${coreMap[system].toUpperCase()}). Have fun!`,
      "success"
    );
  };

  loader.onerror = () => {
    setStatus("CDN unavailable, falling back to local EmulatorJS runtime...");
    window.EJS_pathtodata = "data/";
    const localLoader = document.createElement("script");
    localLoader.src = "data/loader.js";
    localLoader.onerror = () => {
      setStatus("Could not load EmulatorJS. Please refresh and try again.", "error");
    };
    document.body.appendChild(localLoader);
  };

  document.body.appendChild(loader);
  if (loadFileButton) loadFileButton.disabled = true;
  if (loadUrlButton) loadUrlButton.textContent = "Switch URL";
  if (fullscreenButton) fullscreenButton.hidden = false;
  if (touchControlsButton && isTouchDevice) touchControlsButton.hidden = false;
  setStatus(`Loading ${name || "ROM"}...`);
}

if (fullscreenButton) {
  fullscreenButton.addEventListener("click", () => {
    const emu = window.EJS_emulator;
    if (emu && typeof emu.toggleFullscreen === "function") {
      emu.toggleFullscreen(true);
      return;
    }
    const shell = document.querySelector(".player-shell") || gameContainer;
    if (shell && typeof shell.requestFullscreen === "function") {
      shell.requestFullscreen().catch(() => {});
    }
  });
}

if (touchControlsButton) {
  touchControlsButton.addEventListener("click", () => {
    const emu = window.EJS_emulator;
    if (!emu || !emu.frontend) return;
    virtualGamepadVisible = !virtualGamepadVisible;
    emu.touch = virtualGamepadVisible;
    if (typeof emu.frontend.toggleVirtualGamepad === "function") {
      emu.frontend.toggleVirtualGamepad(virtualGamepadVisible);
    } else if (virtualGamepadVisible && typeof emu.frontend.showVirtualGamepad === "function") {
      emu.frontend.showVirtualGamepad();
    }
  });
}

loadUrlButton.addEventListener("click", () => {
  const url = romUrlInput.value.trim();
  if (!url) {
    setStatus("Please enter a ROM URL first.", "error");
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

loadFileButton.addEventListener("click", () => {
  const file = romInput.files[0];
  const system = systemSelect.value;

  if (!file) {
    setStatus("Please select a ROM file from your device first.", "error");
    return;
  }

  gameTitle.textContent = file.name;
  launchEmulator({ rom: file, system, name: file.name });
});

async function resolveInitialGame() {
  const curated = Array.isArray(window.GAMES) ? window.GAMES : [];
  let storageGames = [];

  try {
    const res = await fetch("/api/games");
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.games)) {
        storageGames = data.games;
      }
    } else {
      throw new Error("API unavailable");
    }
  } catch {
    try {
      const manifestRes = await fetch("roms-manifest.json");
      if (manifestRes.ok) {
        const manifestData = await manifestRes.json();
        if (Array.isArray(manifestData.games)) {
          storageGames = manifestData.games;
        }
      }
    } catch {
      storageGames = [];
    }
  }

  const allGames = [...storageGames, ...curated];
  const matched = gameId ? allGames.find((g) => g.id === gameId) : null;

  if (matched) {
    const sys = coreMap[matched.system] ? matched.system : (requestedSystem || "nes");
    systemSelect.value = sys;
    const title = matched.title || matched.name || gameId;
    gameTitle.textContent = title;
    document.title = `${title} - Dennis & Elvis Arcade`;
    if (gameSubtitle) {
      gameSubtitle.textContent = `${matched.console || sys.toUpperCase()} · ${matched.genre || "Arcade"}`;
    }

    if (matched.romUrl && isSafeRomUrl(matched.romUrl)) {
      romUrlInput.value = matched.romUrl;
      launchEmulator({
        rom: matched.romUrl,
        system: sys,
        name: title,
        biosUrl: matched.biosUrl || ""
      });
    } else {
      setStatus("No ROM URL found for this entry. Paste a URL or pick a local file below.", "error");
    }
    return;
  }

  if (requestedRom && isSafeRomUrl(requestedRom)) {
    const detected = requestedSystem || inferSystemFromName(requestedRom) || "nes";
    if (coreMap[detected]) {
      systemSelect.value = detected;
    }
    const title = requestedTitle || filenameFromUrl(requestedRom);
    gameTitle.textContent = title;
    document.title = `${title} - Dennis & Elvis Arcade`;
    romUrlInput.value = requestedRom;
    launchEmulator({
      rom: requestedRom,
      system: systemSelect.value,
      name: title
    });
    return;
  }

  if (requestedSystem && coreMap[requestedSystem]) {
    systemSelect.value = requestedSystem;
  }
}

resolveInitialGame();
