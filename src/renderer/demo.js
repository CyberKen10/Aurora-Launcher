'use strict';

/*
 * Modo demo: si la página se abre fuera de Electron (en un navegador),
 * se simula la API con juegos ficticios y arte generado por SVG.
 * Sirve para probar la interfaz sin tener Windows ni juegos instalados.
 */
(() => {
  if (window.aurora) return;

  const palettes = [
    ['#0b1a3a', '#3f6bff', '#ff4fd8', '#ffd36b'],
    ['#0e2a24', '#1fb58f', '#d7ff6b', '#ffffff'],
    ['#2a0b16', '#ff3d5a', '#ff9f43', '#ffe3a3'],
    ['#0d0d1f', '#7a5cff', '#35d0ff', '#e6f7ff'],
    ['#1e1206', '#c46a1b', '#ffcf7a', '#fff4dc'],
    ['#06141f', '#2f8fbf', '#9be7ff', '#ffffff'],
    ['#1a0826', '#b03cff', '#ff6bcb', '#ffd1f0'],
    ['#101a10', '#4f8f3a', '#c9f27a', '#f5ffe0']
  ];

  function art(seed, w, h, title) {
    const p = palettes[seed % palettes.length];
    const r = (n) => ((Math.sin(seed * 999 + n * 77.7) + 1) / 2);
    const peaks = Array.from({ length: 7 }, (_, i) => `${(i / 6) * w},${h * (0.55 + r(i) * 0.25)}`).join(' ');
    const peaks2 = Array.from({ length: 9 }, (_, i) => `${(i / 8) * w},${h * (0.7 + r(i + 20) * 0.2)}`).join(' ');
    const stars = Array.from({ length: 40 }, (_, i) =>
      `<circle cx="${r(i + 40) * w}" cy="${r(i + 90) * h * 0.5}" r="${0.6 + r(i + 7) * 1.6}" fill="#fff" opacity="${0.3 + r(i + 3) * 0.6}"/>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p[0]}"/><stop offset="1" stop-color="${p[1]}"/></linearGradient>
        <radialGradient id="sun" cx="${0.3 + r(5) * 0.4}" cy="0.42" r="0.35"><stop offset="0" stop-color="${p[3]}"/><stop offset=".35" stop-color="${p[2]}" stop-opacity=".8"/><stop offset="1" stop-color="${p[2]}" stop-opacity="0"/></radialGradient>
        <linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p[0]}" stop-opacity=".7"/><stop offset="1" stop-color="#000"/></linearGradient>
      </defs>
      <rect width="${w}" height="${h}" fill="url(#sky)"/>
      ${stars}
      <rect width="${w}" height="${h}" fill="url(#sun)"/>
      <polygon points="0,${h} ${peaks} ${w},${h}" fill="url(#m)" opacity=".85"/>
      <polygon points="0,${h} ${peaks2} ${w},${h}" fill="#000" opacity=".75"/>
      ${title ? `<text x="${w / 2}" y="${h * 0.86}" text-anchor="middle" font-family="Segoe UI, sans-serif" font-weight="700" font-size="${w * 0.085}" fill="#fff" letter-spacing="${w * 0.006}">${title.toUpperCase()}</text>` : ''}
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function logo(title) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="220" viewBox="0 0 900 220">
      <text x="0" y="150" font-family="Segoe UI, sans-serif" font-weight="800" font-size="120" fill="#fff" textLength="${Math.min(880, title.length * 78)}" lengthAdjust="spacingAndGlyphs">${title.toUpperCase()}</text>
      <rect x="4" y="176" width="220" height="8" fill="#fff" opacity=".8"/></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  const names = ['Neon Drift', 'Hollow Peaks', 'Starfall Odyssey', 'Iron Tide', 'Verdant', 'Crimson Echo',
    'Polar Signal', 'Dust & Ember', 'Lumen Abyss', 'Skyforge', 'Pixel Harbor', 'Quiet Orbit'];

  let folders = ['C:\\Juegos'];
  const day = 86400000;
  const games = names.map((name, i) => ({
    id: 'demo' + i,
    name,
    type: i % 3 === 0 ? 'steam' : 'exe',
    steamAppId: null,
    cover: i === 4 || i === 10 ? null : art(i + 1, 600, 600, i % 2 ? name : ''),
    hero: i === 4 || i === 10 || i === 7 ? null : art(i + 1, 1920, 1080, ''),
    logo: i % 2 === 0 && i !== 4 && i !== 10 ? logo(name) : null,
    hidden: false,
    lastPlayed: i < 5 ? Date.now() - i * day * 1.7 : 0,
    source: 'C:\\Juegos'
  }));

  const listeners = { exited: [], restored: [], focused: [] };
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  let minimized = false;

  window.aurora = {
    demo: true,
    getState: async () => ({ folders, sound: true, fullscreen: true, version: 'demo' }),
    getGames: async () => (folders.length ? games : []),
    addFolder: async () => { folders = ['C:\\Juegos']; return games; },
    removeFolder: async (f) => { folders = folders.filter((x) => x !== f); return folders.length ? games : []; },
    getIcon: async (id) => {
      const i = Number(id.replace('demo', ''));
      const c = palettes[i % palettes.length];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="26" fill="${c[2]}"/><path d="M22 20 L46 32 L22 44 Z" fill="${c[0]}"/></svg>`;
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    },
    pickImage: async () => null,
    renameGame: async (id, name) => { const g = games.find((x) => x.id === id); g.name = name; return g; },
    setHidden: async (id, hidden) => { games.find((x) => x.id === id).hidden = hidden; return true; },
    setSetting: async () => true,
    launch: async (id) => {
      await delay(300);
      games.find((x) => x.id === id).lastPlayed = Date.now();
      // Simula que el juego se cierra al cabo de unos segundos
      setTimeout(() => {
        if (!minimized) return;
        minimized = false;
        listeners.exited.forEach((cb) => cb({ id, elapsed: 20000 }));
      }, 7000);
      return { ok: true };
    },
    openFolder: async () => {},
    getAudio: async () => ({ musicMode: 'builtin', musicPath: null, musicVolume: 0.45, sfxVolume: 0.7, tracks: [], sfxFiles: {} }),
    pickMusic: async () => null,
    openSoundsFolder: async () => null,
    minimize: async () => { minimized = true; },
    quit: async () => {},
    onGameExited: (cb) => listeners.exited.push(cb),
    onWindowRestored: (cb) => listeners.restored.push(cb),
    onWindowFocused: (cb) => listeners.focused.push(cb)
  };
})();
