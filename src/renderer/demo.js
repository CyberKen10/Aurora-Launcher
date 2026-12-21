'use strict';

/*
 * Modo demo: si la página se abre fuera de Electron (en un navegador),
 * se simula la API con juegos ficticios y arte generado por SVG.
 * Sirve para probar la interfaz sin tener Windows ni juegos instalados.
 */
(() => {
  const themeUrls = {};
  const demoSeen = new Set();
  const stepListeners = [];
  const demoDelay = Number(new URLSearchParams(location.search).get('delay') || 60);
  function demoTheme(id) {
    if (themeUrls[id]) return themeUrls[id];
    const rate = 22050, secs = 4, n = rate * secs;
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const str = (o, t) => [...t].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * 2, true);
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const root = 196 * Math.pow(2, (h % 7) / 12);
    for (let k = 0; k < n; k++) {
      const t = k / rate;
      const env = Math.min(1, t * 2, (secs - t) * 2);
      const x = Math.sin(2 * Math.PI * root * t) + 0.6 * Math.sin(2 * Math.PI * root * 1.26 * t) + 0.5 * Math.sin(2 * Math.PI * root * 1.5 * t);
      v.setInt16(44 + k * 2, Math.round(x * env * 6000), true);
    }
    return (themeUrls[id] = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
  }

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
      ${title ? `<text x="${w / 2}" y="${h * 0.86}" text-anchor="middle" font-family="Segoe UI, sans-serif" font-weight="700" font-size="${w * 0.085}" fill="#fff" letter-spacing="${w * 0.006}">${title.toUpperCase().replace(/&/g, "&amp;")}</text>` : ''}
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function logo(title) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="220" viewBox="0 0 900 220">
      <text x="0" y="150" font-family="Segoe UI, sans-serif" font-weight="800" font-size="120" fill="#fff" textLength="${Math.min(880, title.length * 78)}" lengthAdjust="spacingAndGlyphs">${title.toUpperCase().replace(/&/g, "&amp;")}</text>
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
    cover: i === 4 || i === 10 ? null : i === 2 ? art(i + 1, 600, 900, name) : i === 5 ? art(i + 1, 920, 430, name) : art(i + 1, 600, 600, i % 2 ? name : ''),
    hero: i === 4 || i === 10 || i === 7 ? null : art(i + 1, 1920, 1080, ''),
    logo: i % 2 === 0 && i !== 4 && i !== 10 ? logo(name) : null,
    hidden: false,
    lastPlayed: i < 5 ? Date.now() - i * day * 1.7 : 0,
    playtime: i < 5 ? (i + 1) * 3.7 * 3600000 : 0,
    userRating: i === 1 ? 4 : 0,
    sessions: i < 5 ? 3 + i * 4 : 0,
    inGameBar: true,
    source: 'C:\\Juegos'
  }));

  const listeners = { exited: [], restored: [], focused: [] };
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  let minimized = false;

  window.aurora = {
    demo: true,
    getState: async () => ({ folders, sound: true, fullscreen: true, antiCheatCheck: true, gameThemes: true, version: 'demo' }),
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
    // demo8 simula un juego que se cierra nada más abrirse (ejecutable equivocado)
    waitGameWindow: async (id) => { await delay(id === 'demo8' ? 1500 : 1200); return { state: id === 'demo8' ? 'gone' : 'window' }; },
    cancelWait: async () => {},
    listExes: async (id) => ({ steam: false, custom: false, current: 'C:\\Juegos\\Juego\\Juego.exe', list: [
      { path: 'C:\\Juegos\\Juego\\Juego.exe', rel: 'Juego.exe' },
      { path: 'C:\\Juegos\\Juego\\Binaries\\Win64\\Juego-Win64-Shipping.exe', rel: 'Binaries\\Win64\\Juego-Win64-Shipping.exe' },
      { path: 'C:\\Juegos\\Juego\\Launcher.exe', rel: 'Launcher.exe' }] }),
    setExe: async () => true,
    pickExe: async () => null,
    // música de cada juego: en la demo, un acorde suave distinto por juego
    getTheme: async (id) => ({ url: demoTheme(id), source: 'demo' }),
    pickTheme: async () => null,
    clearTheme: async () => true,
    setGameThemes: async (on) => on,
    ingameInfo: async () => ({ platform: 'win32', available: true, vulkan: true, enabled: false, antiCheat: null }),
    setInGame: async (id, on) => { games.find((x) => x.id === id).inGameBar = on; return { ok: true, enabled: on }; },
    openInGameLog: async () => false,
    setAntiCheatCheck: async (on) => ({ ok: true, enabled: on }),
    setBarFocus: async (id, on) => { games.find((x) => x.id === id).barFocus = on; return { ok: true, enabled: on }; },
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
    getMeta: async (id) => {
      // simula la búsqueda en internet (con sus pasos) la primera vez
      if (!demoSeen.has(id)) {
        demoSeen.add(id);
        const g = games.find((x) => x.id === id);
        for (const st of ['Buscando en Steam', 'Buscando en Wikipedia y Wikidata', 'Buscando fondos y capturas en LaunchBox', 'Descargando portada, fondo, logo e icono']) {
          stepListeners.forEach((f) => f({ id, name: g ? g.name : id, step: st }));
          await new Promise((r) => setTimeout(r, demoDelay));
        }
      }
      await delay(250);
      const i = Number(id.replace('demo', ''));
      if (i === 10) return null; // un juego sin información, para ver ese caso
      const g = games[i];
      const ages = [['PEGI', '7'], ['PEGI', '12'], ['ESRB', 'T'], ['PEGI', '18'], ['ACB', 'MA15+'], ['PEGI', '16']];
      const [system, rating] = ages[i % ages.length];
      const genres = [['Acción', 'Aventura'], ['Rol', 'Mundo abierto'], ['Carreras', 'Arcade'], ['Plataformas', 'Indie'], ['Estrategia', 'Simulación']][i % 5];
      const pct = 62 + ((i * 7) % 36);
      // como un juego que solo está en la Microsoft Store: sin géneros ni modos
      if (i === 6) return { storeName: g.name, short: 'Juego de consola de ejemplo.', about: '', developers: ['Estudio'], sources: ['microsoft'], reviews: { percent: 84, total: 512, label: 'Microsoft Store' } };
      return {
        appId: null,
        storeName: g.name,
        short: `${g.name} es un juego de ejemplo del modo demo. Explora paisajes imposibles, descubre secretos y enfréntate a desafíos que pondrán a prueba tus reflejos en una aventura llena de luz y color.`,
        about: `${g.name} te lleva a un mundo hecho a mano donde cada rincón esconde algo nuevo.\n\n• Más de 40 horas de aventura principal\n• Banda sonora original\n• Modo foto y desafíos semanales\n\nEste texto es de ejemplo: con tus juegos reales, la información se descarga de la tienda de Steam en español.`,
        genres,
        categories: ['Un jugador', 'Logros', 'Compatibilidad con mando'],
        releaseDate: `${10 + i} MAR ${2016 + (i % 9)}`,
        developers: ['Estudio de ejemplo'],
        publishers: ['Editora de ejemplo'],
        metacritic: i % 3 === 2 ? null : { score: 58 + ((i * 11) % 40) },
        age: { system, rating, descriptors: Number(rating) >= 16 ? 'Violencia, Lenguaje soez' : Number(rating) >= 12 ? 'Violencia leve' : '' },
        screenshots: [1, 2, 3, 4, 5].map((k) => ({ thumb: art(i + k * 3, 640, 360, ''), full: art(i + k * 3, 1920, 1080, '') })),
        opencritic: i % 3 === 2 ? null : { score: 60 + ((i * 13) % 37) },
        platforms: i % 4 === 3 ? ['PlayStation 2', 'GameCube'] : ['Microsoft Windows', 'PlayStation 5'],
        critics: [['IGN', 9, 10], ['GameSpot', 8, 10], ['Eurogamer', 4, 5], ['Game Informer', 8.75, 10], ['Famitsu', 34, 40], ['Polygon', 8, 10]]
          .map(([outlet, a, b]) => ({ outlet, score: `${a}/${b}`, pct: Math.round((a / b) * 100) })),
        reviews: i % 4 === 3 ? null : { score: pct > 90 ? 9 : pct > 80 ? 8 : 6, label: pct > 90 ? 'Extremadamente positivas' : pct > 80 ? 'Muy positivas' : 'Mayormente positivas', percent: pct, total: 1200 + i * 3456, positive: 0 }
      };
    },
    playStats: async () => ({ totalMs: games.reduce((t, g) => t + (g.playtime || 0), 0), weekMs: 6.4 * 3600000, sessions: 47, played: 5,
      top: [...games].sort((a, b) => b.playtime - a.playtime).slice(0, 3).map((g) => ({ id: g.id, name: g.name, ms: g.playtime })) }),
    dbStats: async () => ({ games: games.length, withInfo: games.length - 1, notFound: 1 }),
    refetchMeta: async () => ({ total: 1, found: 0 }),
    onMetaProgress: () => {},
    onMetaUpdated: () => {},
    onMetaStep: (cb) => stepListeners.push(cb),
    rateGame: async (id, rating) => { games.find((x) => x.id === id).userRating = rating; return true; },
    getAudio: async () => ({ musicMode: 'builtin', musicPath: null, musicVolume: 0.45, sfxVolume: 0.7, tracks: [], sfxFiles: {} }),
    pickMusic: async () => null,
    openSoundsFolder: async () => null,
    minimize: async () => { minimized = true; },
    quit: async () => {},
    onGameExited: (cb) => listeners.exited.push(cb),
    onWindowRestored: (cb) => listeners.restored.push(cb),
    // pruebas: window.__demoCloseGame() simula "Cerrar juego" desde la barra
    onClosingGame: (cb) => {
      window.__demoCloseGame = (id) => {
        cb({ id: id || (games[0] && games[0].id), name: null });
        setTimeout(() => listeners.exited.forEach((f) => f({ id: null, closed: true })), 2500);
      };
    },
    closingScreenReady: () => {},
    onWindowFocused: (cb) => listeners.focused.push(cb)
  };
})();
