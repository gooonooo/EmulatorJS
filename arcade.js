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
  return String(value === undefined || value === null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeUrl(url) {
  if (!url) return false;
  if (url.startsWith("/")) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function normalizeGame(game) {
  const sys = game.system || "nes";
  const meta = SYSTEM_META[sys] || { label: sys.toUpperCase(), icon: "🎮" };
  return {
    id: game.id || "",
    key: game.key || "",
    title: game.title || game.name || "Untitled Game",
    system: sys,
    console: game.console || meta.label,
    genre: game.genre || "Classic",
    icon: game.icon || meta.icon,
    cover: isSafeUrl(game.cover) ? game.cover : "",
    romUrl: isSafeUrl(game.romUrl) ? game.romUrl : "",
    source: game.source || "catalog",
    featured: Boolean(game.featured)
  };
}

async function fetchMergedCatalog() {
  const curated = Array.isArray(window.GAMES) ? window.GAMES.map(normalizeGame) : [];
  let storageGames = [];
  let storageInfo = { storageAvailable: false, storageType: "none" };

  try {
    const res = await fetch("/api/games");
    if (res.ok) {
      const data = await res.json();
      storageInfo = {
        storageAvailable: Boolean(data.storageAvailable),
        storageType: data.storageType || "none"
      };
      if (Array.isArray(data.games)) {
        storageGames = data.games.map(normalizeGame);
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
          storageGames = manifestData.games.map(normalizeGame);
        }
      }
    } catch {
      storageGames = [];
    }
  }

  const merged = [];
  const seenIds = new Set();
  const seenUrls = new Set();

  for (const game of [...storageGames, ...curated]) {
    if (!game.id || seenIds.has(game.id)) continue;
    if (game.romUrl && seenUrls.has(game.romUrl)) continue;
    seenIds.add(game.id);
    if (game.romUrl) seenUrls.add(game.romUrl);
    merged.push(game);
  }

  return { games: merged, ...storageInfo };
}

function createGameCard(game) {
  const art = game.cover
    ? `<img src="${escapeHtml(game.cover)}" alt="${escapeHtml(game.title)}" class="game-cover" referrerpolicy="no-referrer">`
    : escapeHtml(game.icon);
  const href = `play.html?id=${encodeURIComponent(game.id)}&system=${encodeURIComponent(game.system)}`;

  return `
    <article class="game-card">
      <div class="game-art">${art}</div>
      <h3>${escapeHtml(game.title)}</h3>
      <p class="game-meta">
        <span>${escapeHtml(game.console)}</span>
        <span aria-hidden="true">·</span>
        <span>${escapeHtml(game.genre)}</span>
      </p>
      <a class="button" href="${href}">Play Now</a>
    </article>
  `;
}

async function initHomeAndLibrary() {
  const homeContainer = document.getElementById("home-games");
  const libraryContainer = document.getElementById("library-games");
  if (!homeContainer && !libraryContainer) return;

  const { games } = await fetchMergedCatalog();

  if (homeContainer) {
    const featured = games.filter((g) => g.featured);
    const display = featured.length > 0 ? featured : games;
    if (display.length === 0) {
      homeContainer.innerHTML = `
        <div class="empty-state">
          <p>No games are in storage yet. Upload your first ROM to get started.</p>
          <a class="button" href="upload.html">Upload ROM</a>
        </div>
      `;
    } else {
      homeContainer.innerHTML = display.slice(0, 6).map(createGameCard).join("");
    }
  }

  if (libraryContainer) {
    const searchInput = document.getElementById("search-input");
    const countLabel = document.getElementById("library-count");
    const emptyEl = document.getElementById("no-results");
    const filterButtons = document.querySelectorAll(".filter");

    let selectedSystem =
      new URLSearchParams(window.location.search).get("system") || "all";

    function renderLibrary() {
      const keyword = (searchInput ? searchInput.value : "").toLowerCase().trim();
      const filtered = games.filter((game) => {
        const matchesSearch =
          !keyword ||
          game.title.toLowerCase().includes(keyword) ||
          game.console.toLowerCase().includes(keyword) ||
          game.genre.toLowerCase().includes(keyword) ||
          game.system.toLowerCase().includes(keyword);
        const matchesSystem =
          selectedSystem === "all" || game.system === selectedSystem;
        return matchesSearch && matchesSystem;
      });

      libraryContainer.innerHTML = filtered.map(createGameCard).join("");
      if (countLabel) {
        countLabel.textContent = `${filtered.length} ${filtered.length === 1 ? "game" : "games"}`;
      }
      if (emptyEl) {
        emptyEl.hidden = filtered.length !== 0;
      }

      filterButtons.forEach((button) => {
        button.classList.toggle("active", button.dataset.system === selectedSystem);
      });
    }

    if (searchInput) {
      searchInput.addEventListener("input", renderLibrary);
    }

    filterButtons.forEach((button) => {
      button.addEventListener("click", () => {
        selectedSystem = button.dataset.system || "all";
        renderLibrary();
      });
    });

    renderLibrary();
  }
}

initHomeAndLibrary();
