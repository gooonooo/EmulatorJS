// Central game catalog for RetroPlay.
// Add your ROMs hosted on Vercel Blob, Cloudflare R2, a Cloudflare Worker (/roms/...),
// or any CORS-enabled static URL.
window.GAMES = [
  {
    id: "super-mario-bros-gba",
    title: "Super Mario Bros.",
    system: "gba",
    console: "Game Boy Advance",
    genre: "Platformer",
    romUrl: "https://m9sxoygjgbw0wpts.public.blob.vercel-storage.com/Classic%20NES%20Series%20-%20Super%20Mario%20Bros.%20%28USA%2C%20Europe%29.gba",
    featured: true
  }
  // Example additional entries:
  // {
  //   id: "my-nes-game",
  //   title: "My NES Game",
  //   system: "nes",
  //   console: "NES",
  //   genre: "Action",
  //   romUrl: "https://<your-r2-domain-or-vercel-blob>/my-nes-game.nes",
  //   featured: true
  // },
  // {
  //   id: "my-psx-game",
  //   title: "My PS1 Game",
  //   system: "psx",
  //   console: "PlayStation",
  //   genre: "RPG",
  //   romUrl: "/roms/my-psx-game.chd",
  //   biosUrl: "/roms/scph5501.bin",
  //   featured: false
  // }
];
