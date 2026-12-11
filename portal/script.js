const SYSTEM_META = {
  nes: { label: "NES", icon: "🕹️" },
  snes: { label: "SNES", icon: "🎮" },
  gba: { label: "Game Boy Advance", icon: "👾" },
  gb: { label: "Game Boy", icon: "🎯" },
  n64: { label: "Nintendo 64", icon: "⭐" },
  nds: { label: "Nintendo DS", icon: "📱" },
  psx: { label: "PlayStation", icon: "💿" },
  segaMD: { label: "Sega Genesis", icon: "⚡" },
  arcade: { label: "Arcade", icon: "🕹️" }
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getCatalog() {
  const list = Array.isArray(window.GAMES) ? window.GAMES : [];
  return list.map(game => {
    const meta = SYSTEM_META[game.system] || { label: game.system?.toUpperCase() || "ROM", icon: "🎮" };
    return {
      id: game.id,
      title: game.title || game.name || "Untitled Game",
      system: game.system || "nes",
      console: game.console || game.label || meta.label,
      genre: game.genre || "Classic",
      icon: game.icon || meta.icon,
      cover: game.cover || "",
      romUrl: game.romUrl || "",
      featured: Boolean(game.featured)
    };
  });
}

function createGameCard(game) {
  const art = game.cover
    ? `<img src="${escapeHtml(game.cover)}" alt="${escapeHtml(game.title)}" class="game-cover">`
    : escapeHtml(game.icon);
  const href = `game.html?id=${encodeURIComponent(game.id)}&system=${encodeURIComponent(game.system)}`;
  const actionLabel = game.romUrl ? "Play Now" : "Open Player";

  return `
    <article class="game-card">
      <div class="game-art">${art}</div>
      <h3>${escapeHtml(game.title)}</h3>
      <p>${escapeHtml(game.console)} · ${escapeHtml(game.genre)}</p>
      <a class="button" href="${href}">
        ${actionLabel}
      </a>
    </article>
  `;
}

const catalog = getCatalog();

const homeContainer = document.getElementById("home-games");

if (homeContainer) {
  const featured = catalog.filter(g => g.featured);
  const displayGames = featured.length > 0 ? featured : catalog;

  if (displayGames.length === 0) {
    homeContainer.innerHTML = `<p class="empty-message">No games configured in games.js yet.</p>`;
  } else {
    homeContainer.innerHTML = displayGames
      .slice(0, 12)
      .map(createGameCard)
      .join("");
  }
}

const searchContainer = document.getElementById("search-games");
const searchInput = document.getElementById("search-input");
const noResults = document.getElementById("no-results");
const filterButtons = document.querySelectorAll(".filter");

if (searchContainer) {
  let selectedSystem =
    new URLSearchParams(window.location.search).get("system") || "all";

  function renderGames() {
    const keyword = (searchInput?.value || "").toLowerCase().trim();

    const filtered = catalog.filter(game => {
      const matchesSearch =
        !keyword ||
        game.title.toLowerCase().includes(keyword) ||
        game.console.toLowerCase().includes(keyword) ||
        game.genre.toLowerCase().includes(keyword) ||
        game.system.toLowerCase().includes(keyword);

      const matchesSystem =
        selectedSystem === "all" ||
        game.system === selectedSystem;

      return matchesSearch && matchesSystem;
    });

    searchContainer.innerHTML = filtered
      .map(createGameCard)
      .join("");

    if (noResults) {
      noResults.hidden = filtered.length !== 0;
    }

    filterButtons.forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset.system === selectedSystem
      );
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", renderGames);
  }

  filterButtons.forEach(button => {
    button.addEventListener("click", () => {
      selectedSystem = button.dataset.system;
      renderGames();
    });
  });

  renderGames();
}
