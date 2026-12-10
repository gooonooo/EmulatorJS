const games = [
  {
    id: "nes-demo",
    name: "NES Homebrew Demo",
    system: "nes",
    label: "NES",
    icon: "🕹️"
  },
  {
    id: "snes-demo",
    name: "SNES Homebrew Demo",
    system: "snes",
    label: "SNES",
    icon: "🎮"
  },
  {
    id: "gba-demo",
    name: "GBA Homebrew Demo",
    system: "gba",
    label: "GBA",
    icon: "👾"
  },
  {
    id: "gb-demo",
    name: "Game Boy Homebrew Demo",
    system: "gb",
    label: "Game Boy",
    icon: "🎯"
  },
  {
    id: "n64-demo",
    name: "N64 Homebrew Demo",
    system: "n64",
    label: "N64",
    icon: "⭐"
  },
  {
    id: "psx-demo",
    name: "PlayStation Homebrew Demo",
    system: "psx",
    label: "PS1",
    icon: "💿"
  }
];

function createGameCard(game) {
  return `
    <article class="game-card">
      <div class="game-art">${game.icon}</div>
      <h3>${game.name}</h3>
      <p>${game.label} · Homebrew category</p>
      <a class="button" href="game.html?id=${game.id}&system=${game.system}">
        Open Player
      </a>
    </article>
  `;
}

const homeContainer = document.getElementById("home-games");

if (homeContainer) {
  homeContainer.innerHTML = games
    .slice(0, 6)
    .map(createGameCard)
    .join("");
}

const searchContainer = document.getElementById("search-games");
const searchInput = document.getElementById("search-input");
const noResults = document.getElementById("no-results");
const filterButtons = document.querySelectorAll(".filter");

if (searchContainer) {
  let selectedSystem =
    new URLSearchParams(window.location.search).get("system") || "all";

  function renderGames() {
    const keyword = searchInput.value.toLowerCase().trim();

    const filtered = games.filter(game => {
      const matchesSearch =
        game.name.toLowerCase().includes(keyword) ||
        game.label.toLowerCase().includes(keyword);

      const matchesSystem =
        selectedSystem === "all" ||
        game.system === selectedSystem;

      return matchesSearch && matchesSystem;
    });

    searchContainer.innerHTML = filtered
      .map(createGameCard)
      .join("");

    noResults.hidden = filtered.length !== 0;

    filterButtons.forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset.system === selectedSystem
      );
    });
  }

  searchInput.addEventListener("input", renderGames);

  filterButtons.forEach(button => {
    button.addEventListener("click", () => {
      selectedSystem = button.dataset.system;
      renderGames();
    });
  });

  renderGames();
}
