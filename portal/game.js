const systemSelect = document.getElementById("system-select");
const romInput = document.getElementById("rom-file");
const loadButton = document.getElementById("load-game");
const message = document.getElementById("player-message");
const gameTitle = document.getElementById("game-title");
const gameContainer = document.getElementById("game");

const params = new URLSearchParams(window.location.search);

const gameId = params.get("id");
const requestedSystem = params.get("system");

if (requestedSystem) {
  systemSelect.value = requestedSystem;
}

if (gameId) {
  gameTitle.textContent = gameId
    .replace("-demo", "")
    .replaceAll("-", " ")
    .toUpperCase();
}

const coreMap = {
  nes: "nes",
  snes: "snes",
  gb: "gb",
  gba: "gba",
  n64: "n64",
  nds: "nds",
  psx: "psx"
};

let currentRom = null;

loadButton.addEventListener("click", () => {
  const file = romInput.files[0];
  const system = systemSelect.value;

  if (!file) {
    message.textContent = "Please choose a ROM file first.";
    return;
  }

  if (!coreMap[system]) {
    message.textContent = "Please choose a supported system.";
    return;
  }

  if (currentRom) {
    URL.revokeObjectURL(currentRom);
  }

  currentRom = URL.createObjectURL(file);

  gameContainer.innerHTML = "";

  const player = document.createElement("div");
  player.id = "emulator-screen";
  player.style.width = "100%";
  player.style.height = "70vh";
  player.style.minHeight = "300px";

  gameContainer.appendChild(player);

  window.EJS_player = "#emulator-screen";
  window.EJS_core = coreMap[system];
  window.EJS_gameUrl = file;
  window.EJS_gameName = file.name;
  window.EJS_pathtodata =
    "https://cdn.emulatorjs.org/stable/data/";
  window.EJS_startOnLoaded = true;
  window.EJS_volume = 0.5;
  window.EJS_browserMode = "mobile";

  const loader = document.createElement("script");

  loader.src =
    "https://cdn.emulatorjs.org/stable/data/loader.js";

  loader.onload = () => {
    message.textContent = "Emulator loaded. Enjoy your game!";
  };

  loader.onerror = () => {
    message.textContent =
      "Could not load EmulatorJS. Please refresh and try again.";
  };

  document.body.appendChild(loader);

  loadButton.disabled = true;
  loadButton.textContent = "Loading...";
  message.textContent = "Loading emulator and game...";
});

window.addEventListener("beforeunload", () => {
  if (currentRom) {
    URL.revokeObjectURL(currentRom);
  }
});
