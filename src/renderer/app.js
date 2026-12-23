'use strict';

(() => {
  const api = window.aurora;
  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const ROW_LIMIT = 14;         // juegos en la fila principal (los más recientes)
  const MIN_SPLASH_MS = 3600;   // tiempo mínimo de la pantalla de carga
  const STEAM_CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';
  const steamImg = (appId, file) => web(`${STEAM_CDN}/${appId}/${file}`);
  /** Imagen de internet a través de la caché del PC: se descarga una vez y luego va sin conexión. */
  const web = (u) => {
    if (!u || !/^https:\/\//i.test(u) || location.protocol === 'http:') return u; // (demo en el navegador)
    const b = btoa(String.fromCharCode(...new TextEncoder().encode(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `aurora-net://u/${b}`;
  };

  const el = {
    body: document.body,
    row: $('#row'),
    bgA: $('#bgA'),
    bgB: $('#bgB'),
    title: $('#gameTitle'),
    logo: $('#gameLogo'),
    titleArea: $('#titleArea'),
    play: $('#btnPlay'),
    more: $('#btnMore'),
    hub: $('#hub'),
    metaLine: $('#metaLine'),
    cardLast: $('#cardLast'),
    cardTime: $('#cardTime'),
    empty: $('#empty'),
    library: $('#library'),
    grid: $('#grid'),
    search: $('#search'),
    libCount: $('#libCount'),
    menu: $('#menu'),
    settings: $('#settings'),
    splash: $('#splash'),
    splashImg: $('#splashImg'),
    splashLogo: $('#splashLogo'),
    splashTitle: $('#splashTitle'),
    flash: $('#flash'),
    boot: $('#boot'),
    toast: $('#toast'),
    clock: $('#clock')
  };

  const state = {
    all: [],           // todos los juegos (incluidos ocultos)
    games: [],         // visibles, ordenados por recientes
    rowGames: [],
    sel: 0,
    zone: 'boot',
    prevZone: 'row',
    actionIdx: 0,
    topIdx: 0,
    libItems: [],
    libIdx: 0,
    menuItems: [],
    menuIdx: 0,
    menuReturn: 'row',
    settingsIdx: 0,
    phase: 'home',     // home | launching | ingame
    lastDir: 1,
    ccIdx: 0,
    ccReturn: 'row',
    meta: new Map(),
    metaLoading: new Set(),
    hubIdx: 0,
    rating: null,
    lightbox: null,
    audio: { musicMode: 'builtin', musicPath: null, musicVolume: 0.45, sfxVolume: 0.7, tracks: [], sfxFiles: {} },
    minimizedAt: 0,
    settings: { sound: true, fullscreen: true, folders: [] }
  };

  const art = new Map(); // id -> { cover, hero, logo, icon, color, ready }

  // ------------------------------------------------------------------
  // Utilidades
  // ------------------------------------------------------------------

  const vh = () => window.innerHeight / 100;

  function hashHue(str) {
    let h = 0;
    for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return h % 360;
  }

  function initials(name) {
    const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
  }

  function relTime(ts) {
    if (!ts) return 'Nunca';
    const diff = Date.now() - ts;
    const min = Math.round(diff / 60000);
    if (min < 1) return 'Hace un momento';
    if (min < 60) return `Hace ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `Hace ${h} h`;
    const d = Math.round(h / 24);
    if (d === 1) return 'Ayer';
    if (d < 30) return `Hace ${d} días`;
    return new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  const TYPE_LABEL = { steam: 'Steam', exe: 'Ejecutable directo', lnk: 'Acceso directo', url: 'Acceso de Internet' };

  const imgSize = new Map(); // url → ancho / alto
  const imgWidth = new Map();

  function loadImage(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (img.naturalWidth > 1) { imgSize.set(url, img.naturalWidth / img.naturalHeight); imgWidth.set(url, img.naturalWidth); }
        resolve(img.naturalWidth > 1 ? url : null);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  async function firstImage(list) {
    for (const u of list) {
      const ok = await loadImage(u);
      if (ok) return ok;
    }
    return null;
  }

  /** El primer fondo nítido (apaisado y de 1200 px o más); si no hay, el más grande. */
  async function sharpHero(list) {
    let best = null;
    for (const u of list) {
      const ok = await loadImage(u);
      if (!ok) continue;
      const w = imgWidth.get(u) || 0;
      if (w >= 1200 && (imgSize.get(u) || 0) >= 1.2) return u;
      if (!best || w > (imgWidth.get(best) || 0)) best = u;
    }
    // uno pequeño se vería borroso a pantalla completa: mejor la portada
    return best && (imgWidth.get(best) || 0) >= 960 ? best : null;
  }

  function dominantColor(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = c.height = 24;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, 24, 24);
          const d = ctx.getImageData(0, 0, 24, 24).data;
          let r = 0, g = 0, b = 0, n = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 128) continue;
            const max = Math.max(d[i], d[i + 1], d[i + 2]);
            const min = Math.min(d[i], d[i + 1], d[i + 2]);
            const w = (max - min) / 255 + 0.08; // da más peso a los colores saturados
            r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w;
          }
          resolve(n ? [r / n, g / n, b / n].map(Math.round) : null);
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  function gradientFor(g, a) {
    if (a && a.color) {
      const [r, gg, b] = a.color;
      return `radial-gradient(120% 120% at 20% 10%, rgb(${r} ${gg} ${b}) 0%, rgb(${r * 0.45 | 0} ${gg * 0.45 | 0} ${b * 0.45 | 0}) 55%, #05060a 100%)`;
    }
    const h = hashHue(g.name);
    return `radial-gradient(120% 120% at 20% 10%, hsl(${h} 70% 45%) 0%, hsl(${(h + 40) % 360} 60% 18%) 60%, #05060a 100%)`;
  }

  // ------------------------------------------------------------------
  // Arte de cada juego (portada, fondo, logo, icono)
  // ------------------------------------------------------------------

  function resolveArt(g) {
    let a = art.get(g.id);
    if (a && a.promise) return a.promise;
    a = a || {};
    art.set(g.id, a);
    const appId = g.steamAppId || g.metaAppId;
    const steam = !!appId;
    a.promise = (async () => {
      const [cover, hero, logo, icon] = await Promise.all([
        // propias → guardadas en la base de datos → CDN de Steam
        firstImage([g.cover, g.metaCover, steam && steamImg(appId, 'library_600x900.jpg'), steam && steamImg(appId, 'header.jpg')].filter(Boolean)),
        sharpHero([g.hero, g.metaHero, steam && steamImg(appId, 'library_hero.jpg')].filter(Boolean)),
        firstImage([g.logo, g.metaLogo, steam && steamImg(appId, 'logo.png')].filter(Boolean)),
        // icono de internet (Steam / GOG / Wikidata) y, si no hay, el del propio juego
        firstImage([g.metaIcon].filter(Boolean)).then((ic) => ic || api.getIcon(g.id).catch(() => null))
      ]);
      Object.assign(a, { cover, hero, logo, icon });
      // sin fondo, de fondo va la portada: la de más resolución que haya
      if (!hero && cover) {
        const alts = [g.cover, g.metaCover, steam && steamImg(appId, 'library_600x900_2x.jpg')].filter((u) => u && u !== cover);
        let big = cover;
        for (const u of alts) if (await loadImage(u) && (imgWidth.get(u) || 0) > (imgWidth.get(big) || 0)) big = u;
        a.coverBig = big;
      }
      if (icon && !cover) a.color = await dominantColor(icon);
      a.ready = true;
      return a;
    })();
    return a.promise;
  }

  function paintTile(tile, g) {
    const a = art.get(g.id) || {};
    const inner = tile.querySelector('.tile-inner');
    inner.innerHTML = '';
    inner.style.background = '';
    if (a.cover) {
      const ratio = imgSize.get(a.cover) || 1;
      if (ratio > 0.86 && ratio < 1.16) {
        // casi cuadrada: ocupa toda la casilla
        inner.style.background = `url("${a.cover}") center / cover no-repeat`;
      } else {
        // carátula vertical u horizontal: entera, sin recortar, sobre una versión difuminada de sí misma
        inner.appendChild(Object.assign(document.createElement('div'), { className: 'tile-fill' }));
        inner.lastChild.style.backgroundImage = `url("${a.cover}")`;
        const img = Object.assign(document.createElement('img'), { className: 'tile-cover', src: a.cover, alt: '' });
        inner.appendChild(img);
      }
    } else {
      inner.style.background = gradientFor(g, a);
      if (a.icon) {
        const fill = Object.assign(document.createElement('div'), { className: 'tile-fill soft' });
        fill.style.backgroundImage = `url("${a.icon}")`;
        inner.appendChild(fill);
        const img = document.createElement('img');
        // los iconos pequeños (32-64 px) no se estiran para que no se vean pixelados
        img.className = (imgWidth.get(a.icon) || 256) < 128 ? 'tile-icon small' : 'tile-icon';
        img.src = a.icon;
        img.alt = '';
        inner.appendChild(img);
      } else {
        const s = document.createElement('span');
        s.className = 'tile-initials';
        s.textContent = initials(g.name);
        inner.appendChild(s);
      }
    }
  }

  function makeTile(g, i) {
    const t = document.createElement('div');
    t.className = 'tile';
    t.dataset.i = i;
    t.setAttribute('role', 'option');
    t.setAttribute('aria-label', g.name);
    t.innerHTML = '<div class="tile-inner"></div><div class="tile-shine"></div>';
    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = g.name;
    t.appendChild(label);
    paintTile(t, g);
    if (!(art.get(g.id) || {}).ready) {
      resolveArt(g).then(() => {
        paintTile(t, g);
        if (state.rowGames[state.sel] === g) updateDetails(false);
      });
    }
    return t;
  }

  // ------------------------------------------------------------------
  // Fila principal
  // ------------------------------------------------------------------

  function sortGames(list) {
    return list
      .filter((g) => !g.hidden)
      .sort((a, b) => (b.lastPlayed - a.lastPlayed) || a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  }

  function renderRow() {
    el.row.innerHTML = '';
    state.rowGames.forEach((g, i) => el.row.appendChild(makeTile(g, i)));

    const lib = document.createElement('div');
    lib.className = 'tile lib-tile';
    lib.dataset.i = state.rowGames.length;
    lib.setAttribute('role', 'option');
    lib.setAttribute('aria-label', 'Biblioteca de juegos');
    lib.innerHTML = `<div class="tile-inner"><svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg></div><div class="label">Biblioteca de juegos</div>`;
    el.row.appendChild(lib);

    state.sel = Math.min(state.sel, state.rowGames.length);
    updateSelection(true);
  }

  function isLibSelected() {
    return state.sel >= state.rowGames.length;
  }

  function currentGame() {
    return isLibSelected() ? null : state.rowGames[state.sel];
  }

  function updateSelection(immediate) {
    const tiles = el.row.children;
    const tilePx = 11.5 * vh();
    const gapPx = 1.5 * vh();
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const on = i === state.sel;
      t.classList.toggle('sel', on);
      t.classList.toggle('before', i < state.sel);
      // el anterior se queda asomando a la izquierda: así se ve que hay más juegos ahí
      t.classList.toggle('peek', i === state.sel - 1);
      t.setAttribute('aria-selected', on);
      if (on) {
        const label = t.querySelector('.label');
        t.style.marginRight = `${label.scrollWidth + 4.8 * vh()}px`;
      } else {
        t.style.marginRight = '';
      }
    }
    el.row.style.transform = `translateX(${-state.sel * (tilePx + gapPx)}px)`;
    updateDetails(!immediate);
    scheduleTheme();
  }

  // ------------------------------------------------------------------
  // Música del juego seleccionado: suena tras quedarte un momento en él
  // ------------------------------------------------------------------
  let themeTimer = null;
  let themeReq = 0;
  function scheduleTheme(delay = 900) {
    clearTimeout(themeTimer);
    const g = currentGame();
    const want = g && state.phase === 'home' && state.settings.gameThemes !== false && api.getTheme;
    if (!want) { themeReq++; $('#themeCredit').hidden = true; if (GameTheme.el) GameTheme.stop(700); return; }
    if (GameTheme.isPlaying(g.id)) return;
    $('#themeCredit').hidden = true;
    if (GameTheme.el) GameTheme.stop(700);
    const req = ++themeReq;
    themeTimer = setTimeout(async () => {
      const r = await api.getTheme(g.id).catch(() => null);
      if (req !== themeReq || currentGame() !== g || state.phase !== 'home') return;
      if (r && r.url) { GameTheme.start(g.id, r.url); showThemeCredit(r); }
    }, delay);
  }

  /** Busca la música de un juego a petición tuya y dice siempre qué ha pasado. */
  async function searchTheme(g, { next = false } = {}) {
    stopTheme(300);
    const name = g.name;
    const title = next ? `Buscando otra canción para "${name}"` : `Buscando la música de "${name}"`;
    themeSearch = { id: g.id, title };
    toast(`${title}…`, 0, 'busy');
    const r = await api.getTheme(g.id, next ? { next: true } : {}).catch((e) => ({ status: 'error', message: e && e.message }));
    themeSearch = null;
    const here = currentGame() === g && state.phase === 'home';
    if (r && r.url) {
      if (here) { GameTheme.start(g.id, r.url); showThemeCredit(r); }
      if (r.source === 'tuya') return toast(next ? `"${name}" usa un archivo que elegiste tú: para probar otras, usa "Buscar la música automáticamente"` : `Suena el archivo que elegiste para "${name}"`, 6000);
      if (r.source === 'carpeta') return toast(`Suena la música de la carpeta del juego (un archivo theme, music, ost…). Quítalo de ahí para usar la de Deezer`, 7000);
      if (r.source !== 'deezer') return toast(`Suena la música de "${name}"`);
      const what = `"${r.title}"${r.artist ? ` — ${r.artist}` : ''}${themeKind(r.kind)}`;
      if (!next) return toast(`Encontrada: ${what}`, 5000, 'ok');
      if (r.same) return toast(`Sólo hay una canción para "${name}" en Deezer: ${what}`, 6000);
      if (r.wrapped) return toast(`Ya se probaron las ${r.total} canciones; vuelve a la primera: ${what}`, 6000);
      return toast(`Ahora suena ${what}${r.total ? ` (hay ${r.total} para probar)` : ''}`, 5000, 'ok');
    }
    const st = (r && r.status) || 'error';
    const msg = {
      none: `No se encontró música de "${name}" en Deezer: ni banda sonora, ni sencillos, ni versiones de fans. Puedes elegir un archivo tuyo en este menú`,
      offline: `Sin conexión: no se pudo buscar la música de "${name}". Prueba otra vez cuando tengas internet`,
      disabled: 'La música de los juegos está desactivada en Ajustes → Música del menú',
      off: `"${name}" está puesto sin música`,
      error: `Error al buscar la música de "${name}": ${(r && r.message) || 'error desconocido'}`
    }[st] || `No se pudo poner la música de "${name}"`;
    toast(msg, 8000, st === 'none' || st === 'disabled' || st === 'off' ? 'warn' : 'error');
  }

  let themeSearch = null; // búsqueda de música pedida desde el menú (sus pasos se ven en el aviso)
  const themeKind = (k) => (k === 'fan' ? ' (versión de fan)' : k === 'saga' ? ' (tema de la saga)' : '');

  /** "♪ Canción — Artista · Deezer" arriba a la derecha mientras suena. */
  function showThemeCredit(r) {
    const c = $('#themeCredit');
    c.textContent = '';
    if (!r || r.source !== 'deezer') { c.hidden = true; return; }
    c.append('♪ ');
    c.appendChild(Object.assign(document.createElement('b'), { textContent: r.title || '' }));
    c.append(`${r.artist ? ` — ${r.artist}` : ''}${themeKind(r.kind)} · Deezer`);
    c.title = r.album || '';
    c.hidden = false;
  }
  function stopTheme(ms = 900) {
    clearTimeout(themeTimer);
    themeReq++;
    $('#themeCredit').hidden = true;
    if (GameTheme.el) GameTheme.stop(ms);
  }

  function themeMenu(g, from) {
    openMenu(g, from, [
      ['Elegir archivo de música…', async () => {
        closeMenu();
        if (await api.pickTheme(g.id)) { stopTheme(300); toast(`Música de "${g.name}" cambiada`); scheduleTheme(200); }
      }],
      ['Probar otra canción', () => { closeMenu(); searchTheme(g, { next: true }); }],
      ['Buscar la música automáticamente', async () => {
        closeMenu();
        await api.clearTheme(g.id, 'auto');
        searchTheme(g);
      }],
      ['Sin música para este juego', async () => {
        closeMenu();
        stopTheme(600);
        await api.clearTheme(g.id, 'off');
        toast(`"${g.name}" ya no tendrá música propia`);
      }]
    ], `Música de "${g.name}"`);
  }

  let bgTimer = null;
  let bgFront = 'A';
  let bgKey = null;

  let ambientPause = null;

  /**
   * Cambia el fondo con un fundido y un ligero deslizamiento en la dirección
   * del movimiento. mode: image | blur | ambient (fondo animado teñido).
   */
  function setBackground(key, css, mode, dir = 0) {
    if (key === bgKey) return;
    bgKey = key;
    const next = bgFront === 'A' ? el.bgB : el.bgA;
    const cur = bgFront === 'A' ? el.bgA : el.bgB;
    clearTimeout(ambientPause);
    Ambient.setActive(true);

    cur.style.setProperty('--dx', `${dir * 3}%`);
    if (cur.classList.contains('show')) { cur.classList.remove('show'); cur.classList.add('leave'); }

    // carátula nítida a la derecha en todos los juegos que tengan portada,
    // tanto si el fondo es su imagen de fondo como si es la portada difuminada
    const poster = $('#bgPoster');
    const gid = /^(hero|cover):/.test(key) ? key.slice(key.indexOf(':') + 1) : null;
    const posterUrl = gid ? ((art.get(gid) || {}).cover || null) : null;
    poster.classList.remove('show');
    if (posterUrl) {
      poster.style.setProperty('--px', `${dir * 3}vw`);
      setTimeout(() => {
        if (bgKey !== key) return;
        poster.src = posterUrl;
        poster.classList.add('show');
      }, 260);
    }

    if (mode === 'ambient') {
      Ambient.setTint(css);
      return;
    }

    next.classList.remove('show', 'blurred', 'gradient', 'leave');
    next.style.setProperty('--dx', `${dir * 3}%`);
    next.style.backgroundImage = css;
    if (mode === 'blur') next.classList.add('blurred');
    void next.offsetWidth; // reinicia la transición
    next.classList.add('show');
    bgFront = bgFront === 'A' ? 'B' : 'A';
    // el fondo animado queda tapado: se pausa para no gastar CPU
    ambientPause = setTimeout(() => Ambient.setActive(false), 1400);
  }

  function hslToRgb(h, s, l) {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
  }

  function backgroundFor(g) {
    const a = art.get(g.id) || {};
    if (a.hero) return [`hero:${g.id}`, `url("${a.hero}")`, 'image'];
    // sin fondo ni capturas: la portada nítida (la de más resolución), nunca difuminada
    if (a.cover) return [`cover:${g.id}`, `url("${a.coverBig || a.cover}")`, 'image'];
    return [`amb:${g.id}:${a.color || ''}`, a.color || hslToRgb(hashHue(g.name), 65, 45), 'ambient'];
  }

  /**
   * Título con aspecto de logo para los juegos que no tienen logo: el nombre en grande
   * y, si tiene subtítulo ("Naruto: The Broken Bond"), el subtítulo en una placa debajo.
   */
  function styledTitle(g, a) {
    const t = el.title;
    t.textContent = '';
    t.classList.add('styled');
    const name = String(g.name || '').trim();
    const m = /^(.{2,40}?)\s*(?::|\s[-–—]\s)\s*(.{2,})$/.exec(name);
    const main = m ? m[1] : name;
    const sub = m ? m[2] : '';
    const rgb = (a && a.color) || hslToRgb(hashHue(name), 75, 58);
    t.style.setProperty('--accent', `rgb(${rgb.join(' ')})`);
    // cuanto más largo, más pequeño (para que quepa en dos líneas como mucho)
    const len = main.length;
    t.style.setProperty('--tsize', `${len <= 10 ? 9.5 : len <= 16 ? 8 : len <= 24 ? 6.4 : 5.2}vh`);
    t.appendChild(Object.assign(document.createElement('span'), { className: 't-main', textContent: main }));
    if (sub) t.appendChild(Object.assign(document.createElement('span'), { className: 't-sub', textContent: sub }));
  }

  function updateDetails(animate) {
    const g = currentGame();
    const details = $('#details');
    if (animate) {
      el.titleArea.style.setProperty('--tdx', `${(state.lastDir || 1) * 2.4}vh`);
      el.titleArea.classList.add('swap');
      details.classList.add('swap');
      requestAnimationFrame(() => requestAnimationFrame(() => {
        el.titleArea.classList.remove('swap');
        details.classList.remove('swap');
      }));
    }

    if (!g) {
      el.title.classList.remove('styled');
      el.title.style.cssText = '';
      el.title.textContent = 'Biblioteca de juegos';
      el.logo.classList.remove('ok');
      el.logo.removeAttribute('src');
      el.play.textContent = 'Abrir';
      el.more.style.visibility = 'hidden';
      el.metaLine.innerHTML = '';
      el.hub.style.visibility = 'hidden';
      clearTimeout(bgTimer);
      bgTimer = setTimeout(() => setBackground('library', null, 'ambient', state.lastDir), 90);
      return;
    }

    const a = art.get(g.id) || {};
    styledTitle(g, a);
    if (a.logo) {
      if (el.logo.getAttribute('src') !== a.logo) el.logo.src = a.logo;
      el.logo.alt = g.name;
      el.logo.classList.add('ok');
    } else {
      el.logo.classList.remove('ok');
      el.logo.removeAttribute('src');
    }
    el.play.textContent = 'Jugar';
    el.more.style.visibility = '';
    el.hub.style.visibility = '';
    renderMeta(g);
    loadMeta(g);

    clearTimeout(bgTimer);
    bgTimer = setTimeout(() => setBackground(...backgroundFor(g), animate ? state.lastDir : 0), animate ? 110 : 0);
  }

  function moveSel(delta) {
    const max = state.rowGames.length; // incluye la casilla de biblioteca
    const next = Math.max(0, Math.min(max, state.sel + delta));
    if (next === state.sel) return false;
    state.lastDir = Math.sign(delta);
    state.sel = next;
    updateSelection(false);
    Sfx.play('move');
    return true;
  }

  function selectGameById(id) {
    let i = state.rowGames.findIndex((g) => g.id === id);
    if (i === -1) {
      const g = state.games.find((x) => x.id === id);
      if (!g) return;
      state.rowGames.unshift(g);
      if (state.rowGames.length > ROW_LIMIT) state.rowGames.pop();
      renderRow();
      i = 0;
    }
    state.sel = i;
    updateSelection(true);
  }

  // ------------------------------------------------------------------
  // Zonas de foco (teclado / mando)
  // ------------------------------------------------------------------

  const topItems = () => [$('#tabGames'), $('#tabLibrary'), $('#btnSearch'), $('#btnSettings'), $('#btnControl')];
  const controlItems = () => [...document.querySelectorAll('#control .cc-btn')];
  const actionItems = () => [el.play, el.more].filter((b) => b.style.visibility !== 'hidden');
  const settingsItems = () => [...el.settings.querySelectorAll('#folderList button, .sheet-buttons button, .toggle, .btn-row, .range')];

  function setZone(zone) {
    if (zone !== 'menu' && zone !== state.zone) state.prevZone = state.zone;
    state.zone = zone;
    el.body.className = el.body.className.replace(/\bzone-\S+/g, '').trim();
    el.body.classList.add(`zone-${zone}`);
    paintFocus();
  }

  function paintFocus() {
    document.querySelectorAll('.focus').forEach((n) => n.classList.remove('focus'));
    const z = state.zone;
    if (z === 'top') topItems()[state.topIdx]?.classList.add('focus');
    if (z === 'actions') {
      const items = actionItems();
      state.actionIdx = Math.min(state.actionIdx, items.length - 1);
      items[state.actionIdx]?.classList.add('focus');
    }
    if (z === 'menu') state.menuItems[state.menuIdx]?.classList.add('focus');
    if (z === 'settings') {
      const items = settingsItems();
      state.settingsIdx = Math.max(0, Math.min(state.settingsIdx, items.length - 1));
      const it = items[state.settingsIdx];
      if (it) { it.classList.add('focus'); it.scrollIntoView({ block: 'nearest' }); }
    }
    if (z === 'empty') $('#btnAddFirst').classList.add('focus');
    if (z === 'control') controlItems()[state.ccIdx]?.classList.add('focus');
    if (z === 'library') paintLibSel();
    if (z === 'hub') {
      const it = hubItems()[state.hubIdx];
      if (it) {
        it.classList.add('focus');
        if (it.classList.contains('shot')) it.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        if (state.hubIdx < 4) el.hub.scrollTop = 0;
        else it.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  }

  function handle(action) {
    if (state.phase === 'launching' && action === 'back' && state.launchWaiting) {
      api.cancelWait?.(state.launchWaiting);
      return;
    }
    if (state.phase !== 'home') return;
    const z = state.zone;

    if (z === 'boot') return;
    if (action === 'home') return z === 'control' ? closeControl() : openControl();
    if (z === 'control') return handleControl(action);

    if (z === 'empty') {
      if (action === 'confirm') addFolder();
      if (action === 'up') { state.topIdx = 3; setZone('top'); Sfx.play('move'); }
      return;
    }

    if (z === 'row') {
      if (action === 'left') moveSel(-1);
      else if (action === 'right') moveSel(1);
      else if (action === 'down') { state.actionIdx = 0; setZone('actions'); Sfx.play('move'); }
      else if (action === 'up') { state.topIdx = 0; setZone('top'); Sfx.play('move'); }
      else if (action === 'confirm') activateSelected();
      else if (action === 'menu' && currentGame()) openMenu(currentGame(), 'row');
      return;
    }

    if (z === 'actions') {
      const items = actionItems();
      if (action === 'left' && state.actionIdx > 0) { state.actionIdx--; paintFocus(); Sfx.play('move'); }
      else if (action === 'right' && state.actionIdx < items.length - 1) { state.actionIdx++; paintFocus(); Sfx.play('move'); }
      else if (action === 'up' || action === 'back') { setZone('row'); Sfx.play('move'); }
      else if (action === 'down') openHub();
      else if (action === 'confirm') items[state.actionIdx]?.click();
      else if (action === 'menu' && currentGame()) openMenu(currentGame(), 'actions');
      return;
    }

    if (z === 'top') {
      const items = topItems();
      if (action === 'left' && state.topIdx > 0) { state.topIdx--; paintFocus(); Sfx.play('move'); }
      else if (action === 'right' && state.topIdx < items.length - 1) { state.topIdx++; paintFocus(); Sfx.play('move'); }
      else if (action === 'down' || action === 'back') {
        setZone(state.games.length ? 'row' : 'empty');
        Sfx.play('move');
      } else if (action === 'confirm') items[state.topIdx].click();
      return;
    }

    if (z === 'library') return handleLibrary(action);
    if (z === 'hub') return handleHub(action);
    if (z === 'lightbox') return handleLightbox(action);
    if (z === 'menu') return handleMenu(action);
    if (z === 'settings') return handleSettings(action);
  }

  function activateSelected() {
    if (isLibSelected()) return openLibrary();
    const g = currentGame();
    if (g) launch(g);
  }

  // ------------------------------------------------------------------
  // Biblioteca
  // ------------------------------------------------------------------

  function openLibrary(query = '') {
    refreshPlayStats();
    if (!state.games.length) return;
    Sfx.play('open');
    el.library.hidden = false;
    el.search.value = query;
    renderLibrary();
    setZone('library');
    if (query) el.search.focus();
  }

  function closeLibrary() {
    el.library.hidden = true;
    el.search.blur();
    setZone('row');
  }

  function renderLibrary() {
    const q = el.search.value.trim().toLowerCase();
    const list = [...state.games].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }))
      .filter((g) => !q || g.name.toLowerCase().includes(q));
    state.libItems = list;
    state.libIdx = Math.min(state.libIdx, Math.max(0, list.length - 1));
    el.grid.innerHTML = '';
    list.forEach((g, i) => {
      const cell = document.createElement('div');
      cell.className = 'gcell';
      cell.dataset.i = i;
      const t = makeTile(g, i);
      t.querySelector('.label').remove();
      cell.appendChild(t);
      const n = document.createElement('div');
      n.className = 'gname';
      n.textContent = g.name;
      cell.appendChild(n);
      cell.addEventListener('click', () => {
        if (state.libIdx === i) launchFromLibrary(g);
        else { state.libIdx = i; paintLibSel(); Sfx.play('move'); }
      });
      cell.addEventListener('contextmenu', (e) => { e.preventDefault(); state.libIdx = i; paintLibSel(); openMenu(g, 'library'); });
      el.grid.appendChild(cell);
    });
    updateLibCount();
    paintLibSel();
  }

  function paintLibSel() {
    [...el.grid.children].forEach((c, i) => c.classList.toggle('sel', i === state.libIdx));
    el.grid.children[state.libIdx]?.scrollIntoView({ block: 'nearest' });
  }

  function gridCols() {
    const cells = el.grid.children;
    if (!cells.length) return 1;
    const top = cells[0].offsetTop;
    let n = 0;
    while (n < cells.length && cells[n].offsetTop === top) n++;
    return n || 1;
  }

  function handleLibrary(action) {
    const n = state.libItems.length;
    const cols = gridCols();
    let i = state.libIdx;
    if (action === 'left') i--;
    else if (action === 'right') i++;
    else if (action === 'up') {
      if (i - cols < 0) { el.search.focus(); return; }
      i -= cols;
    } else if (action === 'down') i = Math.min(n - 1, i + cols);
    else if (action === 'confirm') { if (state.libItems[i]) launchFromLibrary(state.libItems[i]); return; }
    else if (action === 'menu') { if (state.libItems[i]) openMenu(state.libItems[i], 'library'); return; }
    else if (action === 'back') { Sfx.play('back'); closeLibrary(); return; }
    i = Math.max(0, Math.min(n - 1, i));
    if (i !== state.libIdx) { state.libIdx = i; paintLibSel(); Sfx.play('move'); }
  }

  function launchFromLibrary(g) {
    closeLibrary();
    selectGameById(g.id);
    launch(g);
  }

  // ------------------------------------------------------------------
  // Menú de opciones
  // ------------------------------------------------------------------

  // Barra rápida dibujada dentro del juego (DirectX 9/11/12, OpenGL y Vulkan) en vez de por encima
  async function toggleInGame(g) {
    closeMenu();
    if (!api.setInGame) return;
    const on = !g.inGameBar;
    let info = null;
    if (on) {
      info = await api.ingameInfo(g.id);
      if (info.platform !== 'win32') { toast('La barra dentro del juego solo funciona en Windows'); return; }
      if (info.antiCheat) {
        toast(`"${g.name}" usa ${info.antiCheat}: por seguridad la barra seguirá por encima. Para que el juego no reciba el mando, activa "Quitar el mando al juego con la barra".`);
        return;
      }
    }
    const r = await api.setInGame(g.id, on);
    if (!r.ok) { toast(r.message); return; }
    g.inGameBar = r.enabled;
    const all = state.all.find((x) => x.id === g.id);
    if (all) all.inGameBar = r.enabled;
    if (on && info && info.antiCheatIgnored) {
      toast(`Barra dentro del juego activada para "${g.name}", que usa ${info.antiCheatIgnored}: el antitrampas puede bloquearla o banear tu cuenta.`);
    } else {
      toast(on ? `Barra dentro del juego activada para "${g.name}". Se aplica la próxima vez que lo abras.` : `Barra dentro del juego desactivada para "${g.name}"`);
    }
  }

  // Barra normal (por encima del juego) que se queda con el foco: así el juego deja de
  // recibir el mando. Útil en juegos donde no se puede meter la barra dentro (antitrampas).
  async function toggleBarFocus(g) {
    closeMenu();
    if (!api.setBarFocus) return;
    const on = !g.barFocus;
    const r = await api.setBarFocus(g.id, on);
    if (!r.ok) { toast(r.message); return; }
    g.barFocus = r.enabled;
    const all = state.all.find((x) => x.id === g.id);
    if (all) all.barFocus = r.enabled;
    toast(on
      ? `Al abrir la barra, "${g.name}" dejará de recibir el mando. Si el juego se minimiza, al cerrar la barra vuelve solo.`
      : `"${g.name}" seguirá recibiendo el mando con la barra abierta (salvo con la barra dentro del juego)`);
  }

  function openMenu(g, from, customItems, title) {
    const items = customItems || [
      ['Jugar', () => { closeMenu(); if (from === 'library') launchFromLibrary(g); else launch(g); }],
      ['Cambiar portada…', async () => { closeMenu(); await setImage(g, 'cover'); }],
      ['Cambiar imagen de fondo…', async () => { closeMenu(); await setImage(g, 'hero'); }],
      ['Valorar…', () => { closeMenu(); if (from !== 'library') { openHub(); startRating(); } else { launchSelectAndRate(g); } }],
      ['Ver información del juego', () => { closeMenu(); if (from === 'library') { closeLibrary(); selectGameById(g.id); } setZone('actions'); openHub(); }],
      ['Buscar información…', () => searchInMenu(g)],
      ['Renombrar…', () => renameInMenu(g)],
      ['Elegir ejecutable…', () => { closeMenu(); openExeChooser(g, null, from); }],
      ...(api.getTheme ? [['Música del juego…', () => { closeMenu(); themeMenu(g, from); }]] : []),
      [`Barra dentro del juego: ${g.inGameBar ? 'activada' : 'desactivada'}`, () => toggleInGame(g)],
      [`Quitar el mando al juego con la barra: ${g.barFocus ? 'sí' : 'no'}`, () => toggleBarFocus(g)],
      ['Abrir ubicación del archivo', () => { closeMenu(); api.openFolder(g.id); }],
      ['Ocultar de la biblioteca', async () => { closeMenu(); await api.setHidden(g.id, true); toast(`"${g.name}" ocultado`); await reload(); }]
    ];
    el.menu.innerHTML = '';
    if (title) el.menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-title', textContent: title }));
    state.menuItems = items.map(([label, fn]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', fn);
      el.menu.appendChild(b);
      return b;
    });
    state.menuIdx = 0;
    state.menuReturn = from;
    el.menu.hidden = false;

    const anchor = from === 'library' ? el.grid.children[state.libIdx] : el.more;
    const r = anchor && anchor.getBoundingClientRect();
    const mh = el.menu.offsetHeight;
    const mw = el.menu.offsetWidth;
    let x = r ? r.left : window.innerWidth / 2 - mw / 2;
    let y = r ? r.bottom + 12 : window.innerHeight / 2 - mh / 2;
    if (y + mh > window.innerHeight - 20) y = (r ? r.top : window.innerHeight) - mh - 12;
    x = Math.max(20, Math.min(window.innerWidth - mw - 20, x));
    el.menu.style.left = `${x}px`;
    el.menu.style.top = `${Math.max(20, y)}px`;
    Sfx.play('open');
    setZone('menu');
  }

  function closeMenu() {
    el.menu.hidden = true;
    let z = state.menuReturn;
    if (z === 'library' && el.library.hidden) z = 'row';
    if (z === 'hub' && !el.body.classList.contains('hub-open')) z = 'actions';
    if (z === 'settings' && el.settings.hidden) z = 'row';
    if (!['library', 'actions', 'hub', 'settings'].includes(z)) z = 'row';
    setZone(z);
  }

  /** Ventana con un campo de texto en el centro de la pantalla. */
  function openPrompt(label, initial, onSubmit, returnZone) {
    state.menuReturn = returnZone || state.zone;
    el.menu.hidden = false;
    promptInMenu(label, initial, onSubmit);
    el.menu.style.left = `${(window.innerWidth - el.menu.offsetWidth) / 2}px`;
    el.menu.style.top = `${window.innerHeight * 0.36}px`;
    setZone('menu');
  }

  function handleMenu(action) {
    const input = el.menu.querySelector('input');
    if (input) return;
    if (action === 'up' && state.menuIdx > 0) { state.menuIdx--; paintFocus(); Sfx.play('move'); }
    else if (action === 'down' && state.menuIdx < state.menuItems.length - 1) { state.menuIdx++; paintFocus(); Sfx.play('move'); }
    else if (action === 'confirm') { Sfx.play('select'); state.menuItems[state.menuIdx].click(); }
    else if (action === 'back' || action === 'menu') { Sfx.play('back'); closeMenu(); }
  }

  function launchSelectAndRate(g) {
    closeLibrary();
    selectGameById(g.id);
    setZone('actions');
    openHub();
    startRating();
  }

  function searchInMenu(g) {
    promptInMenu('Nombre del juego (como aparece en las tiendas o en Wikipedia)', g.name, async (q) => {
      toast('Buscando información…');
      const data = await api.getMeta(g.id, { query: q, force: true }).catch(() => null);
      state.meta.set(g.id, normMeta(data));
      // las imágenes encontradas sustituyen a las de la carpeta del juego: se recarga
      // el juego tal como lo devuelve ahora el launcher y se vuelve a pintar
      if (data && !api.demo) {
        art.delete(g.id);
        bgKey = null;
        await reload(g.id);
      } else {
        applyMetaArt(g, data, true);
      }
      const cur = currentGame();
      if (cur && cur.id === g.id) renderMeta(cur);
      toast(data ? `Información encontrada: ${data.storeName || g.name}` : 'No se encontró ese juego en la tienda');
    });
  }

  function promptInMenu(label, initial, onSubmit) {
    el.menu.innerHTML = '';
    const input = document.createElement('input');
    input.id = 'renameInput';
    input.value = initial;
    input.setAttribute('aria-label', label);
    input.placeholder = label;
    Object.assign(input.style, {
      width: '44vh', height: '5vh', borderRadius: '1vh', border: '1px solid rgba(255,255,255,.3)',
      background: 'rgba(255,255,255,.08)', color: '#fff', padding: '0 1.6vh', font: 'inherit', fontSize: '1.9vh', outline: 'none'
    });
    const lab = document.createElement('div');
    lab.textContent = label;
    Object.assign(lab.style, { fontSize: '1.5vh', color: 'rgba(244,246,251,.62)', margin: '.4vh .4vh 1vh' });
    el.menu.append(lab, input);
    state.menuItems = [];
    input.focus();
    input.select();
    input.addEventListener('keydown', async (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const v = input.value.trim();
        closeMenu();
        if (v) await onSubmit(v);
      } else if (e.key === 'Escape') {
        closeMenu();
      }
    });
  }

  function renameInMenu(g) {
    el.menu.innerHTML = '';
    const input = document.createElement('input');
    input.id = 'renameInput';
    input.value = g.name;
    input.setAttribute('aria-label', 'Nuevo nombre');
    Object.assign(input.style, {
      width: '40vh', height: '5vh', borderRadius: '1vh', border: '1px solid rgba(255,255,255,.3)',
      background: 'rgba(255,255,255,.08)', color: '#fff', padding: '0 1.6vh', font: 'inherit', fontSize: '1.9vh', outline: 'none'
    });
    el.menu.appendChild(input);
    state.menuItems = [];
    input.focus();
    input.select();
    input.addEventListener('keydown', async (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        await api.renameGame(g.id, input.value.trim());
        closeMenu();
        await reload();
        selectGameById(g.id);
      } else if (e.key === 'Escape') {
        closeMenu();
      }
    });
  }

  async function setImage(g, kind) {
    const updated = await api.pickImage(g.id, kind);
    if (!updated) return;
    art.delete(g.id);
    Object.assign(g, updated);
    await resolveArt(g);
    bgKey = null;
    renderRow();
    if (!el.library.hidden) renderLibrary();
    toast(kind === 'hero' ? 'Fondo actualizado' : 'Portada actualizada');
  }

  // ------------------------------------------------------------------
  // Ajustes
  // ------------------------------------------------------------------

  function renderSettings() {
    const ul = $('#folderList');
    ul.innerHTML = '';
    if (!state.settings.folders.length) {
      const li = document.createElement('li');
      li.innerHTML = '<span>No hay carpetas todavía</span>';
      ul.appendChild(li);
    }
    for (const f of state.settings.folders) {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.textContent = f;
      span.title = f;
      const b = document.createElement('button');
      b.textContent = 'Quitar';
      b.setAttribute('aria-label', `Quitar ${f}`);
      b.addEventListener('click', async () => {
        await api.removeFolder(f);
        state.settings.folders = state.settings.folders.filter((x) => x !== f);
        await reload();
        renderSettings();
        paintFocus();
      });
      li.append(span, b);
      ul.appendChild(li);
    }
    const hidden = state.all.filter((g) => g.hidden).length;
    let unhide = $('#btnUnhide');
    if (hidden) {
      if (!unhide) {
        unhide = document.createElement('button');
        unhide.id = 'btnUnhide';
        unhide.className = 'btn-pill';
        unhide.addEventListener('click', async () => {
          for (const g of state.all.filter((x) => x.hidden)) await api.setHidden(g.id, false);
          await reload();
          renderSettings();
          paintFocus();
        });
        $('#btnRescan').after(unhide);
      }
      unhide.textContent = `Mostrar ocultos (${hidden})`;
    } else if (unhide) unhide.remove();
    $('#optSound').checked = state.settings.sound;
    api.dbStats().then((d) => {
      $('#dbStatsLabel').textContent = `${d.games} juegos guardados · ${d.withInfo} con información · ${d.notFound} sin encontrar`;
    }).catch(() => {});
    const au = state.audio || {};
    $('#musicModeLabel').textContent = MUSIC_MODES[au.musicMode] || MUSIC_MODES.builtin;
    $('#musicPathLabel').textContent = au.musicPath
      ? `${au.musicPath} · ${au.tracks.length} ${au.tracks.length === 1 ? 'canción' : 'canciones'}` : '';
    $('#volMusic').value = Math.round((au.musicVolume ?? 0.45) * 100);
    $('#volSfx').value = Math.round((au.sfxVolume ?? 0.7) * 100);
    const names = Sfx.customNames();
    $('#sfxCustomLabel').textContent = names.length
      ? `Sonidos propios activos: ${names.map((n) => SFX_FILE_NAMES[n] || n).join(', ')}`
      : 'Usando los sonidos integrados.';
    $('#optFullscreen').checked = state.settings.fullscreen;
    $('#optAntiCheat').checked = state.settings.antiCheatCheck !== false;
    $('#optGameThemes').checked = state.settings.gameThemes !== false;
    $('#antiCheatHint').hidden = state.settings.antiCheatCheck !== false;
    $('#version').textContent = `Aurora Launcher ${state.settings.version || ''}${api.demo ? ' · modo demo' : ''}`;
  }

  function openSettings() {
    renderSettings();
    el.settings.hidden = false;
    state.settingsIdx = 0;
    Sfx.play('open');
    setZone('settings');
  }

  function closeSettings() {
    el.settings.hidden = true;
    setZone(state.games.length ? 'row' : 'empty');
  }

  function handleSettings(action) {
    const items = settingsItems();
    const cur = items[state.settingsIdx];
    if (cur && cur.classList.contains('range') && (action === 'left' || action === 'right')) {
      const input = cur.querySelector('input');
      input.value = Number(input.value) + (action === 'right' ? 5 : -5);
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new Event('change'));
      return;
    }
    if (action === 'up' || action === 'left') { state.settingsIdx = Math.max(0, state.settingsIdx - 1); paintFocus(); Sfx.play('move'); }
    else if (action === 'down' || action === 'right') { state.settingsIdx = Math.min(items.length - 1, state.settingsIdx + 1); paintFocus(); Sfx.play('move'); }
    else if (action === 'confirm') {
      const it = items[state.settingsIdx];
      if (!it) return;
      Sfx.play('select');
      if (it.classList.contains('toggle')) it.querySelector('input').click();
      else it.click();
    } else if (action === 'back') { Sfx.play('back'); closeSettings(); }
  }

  // ------------------------------------------------------------------
  // Lanzamiento con animación + pantalla de carga
  // ------------------------------------------------------------------

  async function launch(g) {
    if (state.phase !== 'home') return;
    state.phase = 'launching';
    el.body.classList.remove('hub-open');
    setZone('row');
    Sfx.play('launch');
    Music.stop(1600);
    stopTheme(1400);

    const tile = el.row.children[state.sel];
    tile?.classList.add('press', 'burst');
    setTimeout(() => tile?.classList.remove('press'), 160);
    setTimeout(() => tile?.classList.remove('burst'), 800);

    const a = await Promise.race([resolveArt(g), wait(400).then(() => art.get(g.id) || {})]);
    setBackground(...backgroundFor(g));

    // Prepara la pantalla de carga con la imagen del juego
    fillSplash(g, a, 'Cargando');

    // 1) La interfaz se desvanece y el fondo se acerca
    await wait(180);
    el.body.classList.add('launching');
    await wait(620);

    // 2) Aparece la imagen de carga y se lanza el juego
    el.splash.classList.add('show');
    const started = Date.now();
    const res = await api.launch(g.id).catch((e) => ({ ok: false, error: e.message }));

    if (!res || !res.ok) {
      await launchFailed(g, `No se pudo abrir: ${(res && res.error) || 'error desconocido'}`);
      return;
    }

    g.lastPlayed = Date.now();
    const minShown = wait(Math.max(0, MIN_SPLASH_MS - (Date.now() - started)));

    // 3) La pantalla de carga se queda hasta que el juego abre su ventana
    state.launchWaiting = g.id;
    $('#splashHint').hidden = true;
    const hintTimer = setTimeout(() => {
      if (state.launchWaiting !== g.id) return;
      $('#splashHint').innerHTML = 'Pulsa <b>Esc</b> o <b>B</b> para volver al inicio (el juego seguirá abriéndose)';
      $('#splashHint').hidden = false;
    }, 12000);
    const w = api.waitGameWindow
      ? await api.waitGameWindow(g.id).catch(() => ({ state: 'unknown' }))
      : await wait(1500).then(() => ({ state: 'window' }));
    clearTimeout(hintTimer);
    state.launchWaiting = null;
    $('#splashHint').hidden = true;

    if (w.state === 'cancelled') {
      el.splash.classList.remove('show');
      el.body.classList.remove('launching');
      state.phase = 'home';
      Music.play(1500);
      toast(`"${g.name}" se sigue abriendo en segundo plano`);
      return;
    }
    if (w.state === 'gone') {
      await launchFailed(g, 'El juego se cerró nada más abrirse. Puede que no sea el ejecutable correcto.');
      return;
    }
    await minShown;

    // 3) Fundido a negro y el launcher se aparta para dejar paso al juego
    el.flash.classList.add('on');
    await wait(650);
    state.phase = 'ingame';
    state.minimizedAt = Date.now();
    // Aurora se aparta y le pasa el foco al juego (si se minimizó al abrirse, vuelve)
    if (api.gameStarted) await api.gameStarted(g.id);
    else await api.minimize();

    // En modo navegador no hay ventana que minimizar: volvemos tras unos segundos
    if (api.demo) setTimeout(() => returnHome(), 2500);
  }

  /** Pone la imagen, el logo y el nombre del juego en la pantalla de carga. */
  function fillSplash(g, a, text) {
    a = a || {};
    el.splash.classList.remove('has-art');
    el.splashImg.classList.remove('blurred');
    if (a.hero) {
      el.splashImg.style.backgroundImage = `url("${a.hero}")`;
      el.splash.classList.add('has-art');
    } else if (a.cover) {
      el.splashImg.style.backgroundImage = `url("${a.cover}")`;
      el.splashImg.classList.add('blurred');
    } else {
      el.splashImg.style.backgroundImage = g ? gradientFor(g, a) : '';
    }
    if (a.logo) { el.splashLogo.src = a.logo; el.splashLogo.classList.add('ok'); }
    else { el.splashLogo.classList.remove('ok'); el.splashLogo.removeAttribute('src'); }
    el.splashTitle.textContent = g ? g.name : '';
    $('#loaderText').textContent = text;
  }

  // Cerrar el juego desde la barra: Aurora se pone delante con "Cerrando juego" y
  // sólo vuelve al inicio cuando el juego se ha cerrado de verdad (no se ve el escritorio)
  api.onClosingGame?.(async (info) => {
    state.closing = true;
    stopTheme(0);
    const g = (info && info.id && (state.all.find((x) => x.id === info.id) || state.games.find((x) => x.id === info.id))) ||
      (info && info.name ? { id: info.id, name: info.name } : null);
    fillSplash(g, g ? art.get(g.id) : null, 'Cerrando juego');
    $('#splashHint').hidden = true;
    el.body.classList.add('launching');
    el.splash.classList.add('show', 'closing');
    // el fundido a negro de cuando se abrió el juego se quita poco a poco
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.flash.classList.remove('on');
      api.closingScreenReady?.();
    }));
    if (state.phase !== 'ingame') state.phase = 'ingame';
  });

  /** Algo salió mal al abrir: se vuelve al inicio y se ofrece elegir otro ejecutable. */
  async function launchFailed(g, message) {
    state.launchWaiting = null;
    Sfx.play('error');
    $('#loaderText').textContent = 'No se pudo iniciar';
    await wait(1200);
    el.splash.classList.remove('show');
    el.body.classList.remove('launching');
    el.flash.classList.remove('on');
    state.phase = 'home';
    Music.play(1500);
    setZone('actions');
    openExeChooser(g, `${message} Elige el ejecutable que abre "${g.name}":`, 'home');
  }

  /** Lista de ejecutables de la carpeta del juego, manejable con el mando. */
  async function openExeChooser(g, title, from = 'home') {
    const info = api.listExes ? await api.listExes(g.id).catch(() => null) : null;
    const items = [];
    for (const x of (info && info.list) || []) {
      const mark = info.current && x.path.toLowerCase() === info.current.toLowerCase() ? '  ✓' : '';
      items.push([x.rel + mark, async () => {
        closeMenu();
        await api.setExe(g.id, x.path);
        toast(`"${g.name}" se abrirá con ${x.rel}`);
      }]);
    }
    items.push(['Buscar en el equipo…', async () => {
      closeMenu();
      const exe = await api.pickExe(g.id);
      if (exe) toast(`"${g.name}" se abrirá con ${exe.split(/[\\/]/).pop()}`);
    }]);
    if (info && info.custom) {
      items.push([info.steam ? 'Volver a abrirlo con Steam' : 'Volver al que eligió el launcher', async () => {
        closeMenu();
        await api.setExe(g.id, null);
        toast('Ejecutable restablecido');
      }]);
    }
    items.push(['Cancelar', () => closeMenu()]);
    openMenu(g, from, items, title || `¿Con qué ejecutable se abre "${g.name}"?`);
  }

  async function returnHome({ closed = false } = {}) {
    if (state.phase !== 'ingame') return;
    // mientras se cierra el juego desde la barra, sólo se vuelve cuando ya está cerrado
    if (state.closing && !closed) return;
    state.closing = false;
    el.splash.classList.remove('closing');
    state.phase = 'home';
    const current = currentGame();
    el.splash.classList.remove('show');
    el.body.classList.remove('launching');
    await reload(current && current.id, true);
    el.body.classList.add('returning');
    requestAnimationFrame(() => el.flash.classList.remove('on'));
    Sfx.play('returnHome');
    Music.play(3500);
    setZone(state.games.length ? 'row' : 'empty');
    setTimeout(() => el.body.classList.remove('returning'), 1200);
  }

  api.onGameExited((info) => {
    if (info && info.error) toast(`El juego se cerró con un error: ${info.error}`);
    if (info && info.shortLived) return; // era un lanzador intermedio; el juego sigue abierto
    returnHome({ closed: !!(info && info.closed) });
  });
  api.onWindowRestored(() => returnHome());

  // Cambiar de juego desde la barra rápida: vuelve al inicio y abre el elegido
  api.onLaunchRequest?.(async (id) => {
    if (state.phase === 'ingame') await returnHome({ closed: true });
    for (let t = 0; t < 40 && state.phase !== 'home'; t++) await wait(100);
    const g = state.games.find((x) => x.id === id);
    if (!g || state.phase !== 'home') return;
    if (state.zone === 'hub') closeHub();
    if (!el.menu.hidden) closeMenu();
    if (!el.settings.hidden) closeSettings();
    if (!$('#control').hidden) closeControl();
    if (state.zone === 'library') closeLibrary();
    setZone('row');
    selectGameById(id);
    await wait(700);
    launch(g);
  });
  api.onOverlayVisible?.((v) => { state.overlay = v; });
  api.onWindowFocused(() => {
    if (Date.now() - state.minimizedAt > 1500) returnHome();
  });

  // ------------------------------------------------------------------
  // Información del juego (descripción, valoraciones, edad, capturas…)
  // ------------------------------------------------------------------

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fmtPlaytime(ms, g) {
    if (ms >= 60000) {
      const min = Math.round(ms / 60000);
      const h = Math.floor(min / 60);
      return h ? `${h} h ${min % 60} min` : `${min} min`;
    }
    return ms > 0 ? 'Menos de 1 min' : 'Aún no has jugado';
  }

  function yearOf(date) {
    const m = String(date || '').match(/(19|20)\d{2}/);
    return m ? m[0] : null;
  }

  // edad mínima aproximada de cada código (para el color y el texto)
  const AGE_CODES = {
    EC: 3, E: 3, 'E10+': 10, T: 13, M: 17, AO: 18, RP: null,
    A: 3, B: 12, C: 15, D: 17, Z: 18, // CERO
    G: 3, PG: 8, 'MA15+': 15, 'R18+': 18, 'X18+': 18 // Australia
  };
  const AGE_TEXT = {
    'ESRB:EC': 'Primera infancia', 'ESRB:E': 'Para todos los públicos', 'ESRB:E10+': 'Para mayores de 10 años',
    'ESRB:T': 'Adolescentes: a partir de 13 años', 'ESRB:M': 'Adultos: a partir de 17 años', 'ESRB:AO': 'Solo adultos (18+)',
    'ESRB:RP': 'Clasificación pendiente', 'ACB:G': 'Para todos los públicos', 'ACB:PG': 'Se recomienda supervisión de un adulto',
    'ACB:M': 'Recomendado para mayores de 15 años', 'ACB:MA15+': 'A partir de 15 años', 'ACB:R18+': 'Solo adultos (18+)',
    'CERO:A': 'Para todos los públicos', 'CERO:B': 'A partir de 12 años', 'CERO:C': 'A partir de 15 años',
    'CERO:D': 'A partir de 17 años', 'CERO:Z': 'Solo adultos (18+)'
  };
  function ageYears(age) {
    const n = Number(age.rating);
    if (!Number.isNaN(n)) return n;
    const sys = String(age.system || '').toUpperCase();
    if (sys === 'ACB' && age.rating === 'M') return 15;
    return AGE_CODES[String(age.rating).toUpperCase()] ?? null;
  }
  function ageText(age) {
    if (!age) return 'Sin clasificación';
    const base = AGE_TEXT[`${String(age.system).toUpperCase()}:${String(age.rating).toUpperCase()}`]
      || (/^\d+$/.test(age.rating) ? `Recomendado a partir de ${age.rating} años` : `Clasificación ${age.system} ${age.rating}`);
    return age.descriptors ? `${base} · ${age.descriptors}` : base;
  }

  function ageBadge(age, extraClass = '') {
    if (!age) return `<div class="age-badge none ${extraClass}">?</div>`;
    const y = ageYears(age);
    const cls = y == null ? 'g' : y >= 17 ? 'r' : y >= 12 ? 'o' : 'g';
    const r = String(age.rating);
    const len = r.length >= 4 ? 'xl' : r.length === 3 ? 'l' : '';
    return `<div class="age-badge ${cls} ${len} ${extraClass}" title="${esc(ageText(age))}"><small>${esc(age.system)}</small><b>${esc(r)}</b></div>`;
  }

  function setStars(node, value5) {
    node.style.setProperty('--pct', `${Math.max(0, Math.min(5, value5)) * 20}%`);
    node.setAttribute('aria-label', `${value5.toFixed(1)} de 5 estrellas`);
  }

  // Todas las listas existen siempre, venga la información de donde venga
  function normMeta(m) {
    if (!m) return null;
    const arr = (x) => (Array.isArray(x) ? x.filter(Boolean) : []);
    return {
      ...m,
      genres: arr(m.genres), categories: arr(m.categories), developers: arr(m.developers), publishers: arr(m.publishers),
      platforms: arr(m.platforms), screenshots: arr(m.screenshots).filter((x) => x && x.thumb), critics: arr(m.critics), sources: arr(m.sources)
    };
  }

  const metaPromises = new Map();
  function loadMeta(g) {
    if (state.meta.has(g.id)) return Promise.resolve();
    // si ya se está cargando (p. ej. por la precarga), se espera a esa misma carga
    if (metaPromises.has(g.id)) return metaPromises.get(g.id);
    state.metaLoading.add(g.id);
    const p = (async () => {
      const data = await api.getMeta(g.id).catch(() => null);
      state.metaLoading.delete(g.id);
      metaPromises.delete(g.id);
      state.meta.set(g.id, normMeta(data));
      applyMetaArt(g, data);
      if (currentGame() === g) renderMeta(g);
    })();
    metaPromises.set(g.id, p);
    return p;
  }

  // Si un juego sin imágenes propias se ha identificado en Steam, usa su arte oficial
  function applyMetaArt(g, data, force) {
    if (!data) return;
    const im = data.images || {};
    const next = {
      metaAppId: g.steamAppId ? null : (data.appId || g.metaAppId || null),
      metaCover: im.cover || g.metaCover || null,
      metaHero: im.hero || g.metaHero || null,
      metaLogo: im.logo || g.metaLogo || null,
      metaIcon: im.icon || g.metaIcon || null
    };
    const changed = Object.keys(next).some((k) => (next[k] || null) !== (g[k] || null));
    if (!changed && !force) return;
    Object.assign(g, next);
    art.delete(g.id);
    resolveArt(g).then(() => {
      document.querySelectorAll(`#row .tile`).forEach((t) => {
        if (state.rowGames[Number(t.dataset.i)] === g) paintTile(t, g);
      });
      if (currentGame() === g) { bgKey = null; updateDetails(false); }
    });
  }

  function prefetchMeta() {
    const queue = state.rowGames.slice();
    const worker = async () => {
      while (queue.length) {
        const g = queue.shift();
        await loadMeta(g);
      }
    };
    worker();
    worker();
  }

  function renderMeta(g) {
    try { renderMetaInner(g); } catch (e) { console.error('Información del juego:', e); }
  }

  function renderMetaInner(g) {
    const m = state.meta.get(g.id);
    const loading = !state.meta.has(g.id);

    // Línea bajo el título: edad · géneros · año · estrellas
    const parts = [];
    if (m && m.age) parts.push(ageBadge(m.age));
    if (m && m.genres.length) parts.push(`<span>${esc(m.genres.slice(0, 2).join(', '))}</span>`);
    const year = m && yearOf(m.releaseDate);
    if (year) parts.push(`<span>${year}</span>`);
    if (m && m.reviews) parts.push(`<span class="stars tiny" style="--pct:${m.reviews.percent}%"></span>`);
    else if (m && m.metacritic) parts.push(`<span class="mc-mini ${m.metacritic.score >= 75 ? 'good' : m.metacritic.score >= 50 ? 'mid' : 'bad'}">${m.metacritic.score}</span>`);
    if (m && m.platforms && m.platforms.length && !m.platforms.some((x) => /windows|pc|linux|mac/i.test(x))) parts.push(`<span>${esc(m.platforms.slice(0, 2).join(', '))}</span>`);
    el.metaLine.innerHTML = parts.join('<span class="sep">·</span>');

    // Información
    $('#hubShort').textContent = m && m.short ? m.short
      : loading ? 'Buscando información…'
      : 'No hay información de este juego. Usa "Buscar información…" en el menú ⋯ para indicar su nombre en la tienda.';
    $('#hubGenres').innerHTML = m ? m.genres.slice(0, 4).map((x) => `<span class="chip">${esc(x)}</span>`).join('') : '';

    // Valoración: jugadores (Steam/GOG) o, si no hay, la nota media de la crítica
    const r = m && m.reviews;
    const critic = m && (m.metacritic || m.opencritic);
    const stars = r ? r.percent / 20 : critic ? critic.score / 20 : 0;
    $('#hubScore').textContent = r || critic ? stars.toFixed(1).replace('.', ',') : '—';
    setStars($('#hubStars'), stars);
    $('#hubScoreTitle').textContent = !r && critic ? 'Valoración de la crítica' : 'Valoración de los jugadores';
    $('#hubReviews').textContent = r
      ? (r.total ? `${r.label || ''} · ${r.percent}% de ${r.total.toLocaleString('es-ES')} reseñas` : (r.label || ''))
      : critic ? `Nota de la crítica (${m.metacritic ? 'Metacritic' : 'OpenCritic'})`
      : loading ? 'Buscando valoraciones…' : 'Sin valoraciones';
    const mc = $('#hubMeta');
    if (m && m.metacritic) {
      const sc = m.metacritic.score;
      mc.hidden = false;
      mc.className = `mc ${sc >= 75 ? 'good' : sc >= 50 ? 'mid' : 'bad'}`;
      mc.innerHTML = `<b>${sc}</b><span>Metascore</span>`;
    } else if (m && m.opencritic) {
      const sc = m.opencritic.score;
      mc.hidden = false;
      mc.className = `mc ${sc >= 75 ? 'good' : sc >= 50 ? 'mid' : 'bad'}`;
      mc.innerHTML = `<b>${sc}</b><span>OpenCritic</span>`;
    } else mc.hidden = true;

    // Crítica especializada
    const critics = (m && m.critics) || [];
    const big = [
      m && m.metacritic && ['Metacritic', m.metacritic.score, '/100'],
      m && m.opencritic && ['OpenCritic', m.opencritic.score, '/100'],
      m && m.gamerankings && ['GameRankings', m.gamerankings.score, '%']
    ].filter(Boolean);
    $('#criticsSection').hidden = !critics.length && big.length < 2;
    $('#criticScores').innerHTML = big.map(([n, sc, u]) =>
      `<div class="cs ${sc >= 75 ? 'good' : sc >= 50 ? 'mid' : 'bad'}"><b>${sc}</b><small>${u}</small><span>${esc(n)}</span></div>`).join('');
    $('#hubCritics').innerHTML = critics.map((c) =>
      `<div class="critic"><span class="outlet">${esc(c.outlet)}</span><span class="bar"><i style="width:${Math.max(0, Math.min(100, c.pct))}%"></i></span><b>${esc(c.score)}</b></div>`).join('');

    // Tu actividad
    el.cardLast.textContent = relTime(g.lastPlayed);
    el.cardTime.textContent = fmtPlaytime(g.playtime || 0, g);
    $('#cardSessions').textContent = g.sessions ? String(g.sessions) : '—';
    if (!state.rating) setStars($('#userStars'), g.userRating || 0);
    $('#rateHint').textContent = state.rating ? '← → para elegir · Enter para guardar' : (g.userRating ? 'Enter para cambiar tu valoración' : 'Enter para valorar');

    // Edad
    const age = m && m.age;
    $('#hubAge').outerHTML = ageBadge(age).replace('class="age-badge', 'id="hubAge" class="age-badge');
    $('#hubAgeDesc').textContent = ageText(age);

    // Capturas
    const shots = (m && m.screenshots) || [];
    $('#shotsSection').hidden = !shots.length;
    $('#hubShots').innerHTML = shots.map((sh, i) =>
      `<div class="shot" data-hub="shot" data-shot="${i}" style="background-image:url('${esc(web(sh.thumb))}')" role="button" aria-label="Captura ${i + 1}"></div>`).join('');

    // Acerca de
    $('#hubAbout').textContent = m && m.about ? m.about : (m && m.short) || '—';
    const facts = [
      ['Desarrollador', m && m.developers.join(', ')],
      ['Editor', m && m.publishers.join(', ')],
      ['Lanzamiento', m && m.releaseDate],
      ['Géneros', m && m.genres.join(', ')],
      ['Plataformas', m && m.platforms && m.platforms.join(', ')],
      ['Se abre con', TYPE_LABEL[g.type] || g.type],
      ['Carpeta', g.source],
      ['Modos', m && m.categories.slice(0, 3).join(', ')],
      ['Tienda', m && m.appId ? `Steam · ${m.appId}` : null],
      ['Información de', m && m.sources && m.sources.length ? m.sources.map((x) => SOURCE_NAMES[x] || x).join(', ') : null]
    ].filter(([, v]) => v);
    $('#hubFacts').innerHTML = facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd title="${esc(v)}">${esc(v)}</dd></div>`).join('');
  }

  const SOURCE_NAMES = { steam: 'Tienda de Steam', gog: 'GOG', wikipedia: 'Wikipedia / Wikidata', microsoft: 'Microsoft Store' };

  const hubItems = () => [...el.hub.querySelectorAll('[data-hub]')].filter((n) => n.offsetParent !== null);

  function openHub() {
    if (!currentGame() || state.phase !== 'home') return;
    el.hub.scrollTop = 0;
    el.body.classList.add('hub-open');
    state.hubIdx = 0;
    Sfx.play('open');
    setZone('hub');
  }

  function closeHub() {
    if (state.rating) cancelRating();
    el.body.classList.remove('hub-open');
    el.hub.scrollTop = 0;
    Sfx.play('back');
    setZone('actions');
  }

  // Navegación espacial: busca el elemento más cercano en la dirección pulsada
  function spatialNext(items, cur, dir) {
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    let best = -1;
    let bestScore = Infinity;
    items.forEach((n, i) => {
      if (n === cur) return;
      const b = n.getBoundingClientRect();
      const bx = b.left + b.width / 2;
      const by = b.top + b.height / 2;
      const dx = bx - ax;
      const dy = by - ay;
      let main;
      let cross;
      if (dir === 'left') { if (b.right > a.left + 4) return; main = -dx; cross = Math.abs(dy); }
      if (dir === 'right') { if (b.left < a.right - 4) return; main = dx; cross = Math.abs(dy); }
      if (dir === 'up') { if (b.bottom > a.top + 4) return; main = -dy; cross = Math.abs(dx); }
      if (dir === 'down') { if (b.top < a.bottom - 4) return; main = dy; cross = Math.abs(dx); }
      const score = main + cross * 2.2;
      if (score < bestScore) { bestScore = score; best = i; }
    });
    return best;
  }

  function handleHub(action) {
    if (state.rating) return handleRating(action);
    const items = hubItems();
    const cur = items[state.hubIdx];
    if (['left', 'right', 'up', 'down'].includes(action)) {
      const next = cur ? spatialNext(items, cur, action) : 0;
      if (next === -1) {
        if (action === 'up') closeHub();
        return;
      }
      state.hubIdx = next;
      paintFocus();
      Sfx.play('move');
    } else if (action === 'confirm' && cur) {
      activateHubItem(cur);
    } else if (action === 'back') closeHub();
    else if (action === 'menu' && currentGame()) openMenu(currentGame(), 'hub');
  }

  function activateHubItem(item) {
    const kind = item.dataset.hub;
    if (kind === 'rate') startRating();
    else if (kind === 'shot') openLightbox(Number(item.dataset.shot));
    else if (kind === 'info') {
      const about = el.hub.querySelector('[data-hub="about"]');
      state.hubIdx = hubItems().indexOf(about);
      Sfx.play('select');
      paintFocus();
    }
  }

  // ---- Tu valoración (0 a 5 estrellas) ----

  function startRating() {
    const g = currentGame();
    if (!g) return;
    const items = hubItems();
    state.hubIdx = Math.max(0, items.indexOf(el.hub.querySelector('[data-hub="rate"]')));
    state.rating = { value: g.userRating || 0, prev: g.userRating || 0 };
    el.hub.querySelector('.hc-you').classList.add('rating');
    Sfx.play('select');
    paintFocus();
    renderMeta(g);
    setStars($('#userStars'), state.rating.value);
  }

  function cancelRating() {
    const g = currentGame();
    el.hub.querySelector('.hc-you').classList.remove('rating');
    state.rating = null;
    if (g) renderMeta(g);
  }

  async function handleRating(action) {
    const g = currentGame();
    if (!g) return;
    if (action === 'left' || action === 'right') {
      state.rating.value = Math.max(0, Math.min(5, state.rating.value + (action === 'right' ? 1 : -1)));
      setStars($('#userStars'), state.rating.value);
      Sfx.play('move');
    } else if (action === 'confirm') {
      const v = state.rating.value;
      g.userRating = v;
      await api.rateGame(g.id, v);
      Sfx.play('select');
      cancelRating();
      toast(v ? `Has valorado ${g.name} con ${v} ${v === 1 ? 'estrella' : 'estrellas'}` : 'Valoración borrada');
    } else if (action === 'back' || action === 'up' || action === 'down') {
      Sfx.play('back');
      cancelRating();
    }
  }

  // ---- Visor de capturas ----

  function openLightbox(i) {
    const g = currentGame();
    const m = g && state.meta.get(g.id);
    if (!m || !m.screenshots.length) return;
    state.lightbox = { list: m.screenshots, idx: i };
    $('#lightbox').hidden = false;
    showLightbox();
    Sfx.play('open');
    setZone('lightbox');
  }

  function showLightbox() {
    const { list, idx } = state.lightbox;
    const img = $('#lightboxImg');
    img.style.animation = 'none';
    void img.offsetWidth;
    img.style.animation = '';
    img.src = web(list[idx].full);
    $('#lightboxCount').textContent = `${idx + 1} / ${list.length}`;
  }

  function handleLightbox(action) {
    const lb = state.lightbox;
    if (action === 'left' || action === 'right') {
      const n = lb.idx + (action === 'right' ? 1 : -1);
      if (n < 0 || n >= lb.list.length) return;
      lb.idx = n;
      showLightbox();
      Sfx.play('move');
    } else if (action === 'back' || action === 'confirm') {
      $('#lightbox').hidden = true;
      Sfx.play('back');
      const shots = hubItems().filter((n) => n.dataset.hub === 'shot');
      const node = shots[lb.idx];
      state.lightbox = null;
      setZone('hub');
      if (node) { state.hubIdx = hubItems().indexOf(node); paintFocus(); }
    }
  }

  el.hub.addEventListener('click', (e) => {
    const item = e.target.closest('[data-hub]');
    if (!item || state.phase !== 'home') return;
    if (!el.body.classList.contains('hub-open')) { setZone('actions'); openHub(); }
    state.hubIdx = hubItems().indexOf(item);
    setZone('hub');
    activateHubItem(item);
  });
  $('#lightbox').addEventListener('click', () => handleLightbox('back'));

  let hubWheel = 0;
  document.addEventListener('wheel', (e) => {
    if (state.phase !== 'home' || Date.now() - hubWheel < 600) return;
    if (e.target.closest('#rowWrap, #library, #settings, #menu, #control')) return;
    const open = el.body.classList.contains('hub-open');
    if (!open && e.deltaY > 0 && currentGame() && ['row', 'actions'].includes(state.zone)) { hubWheel = Date.now(); setZone('actions'); openHub(); }
    else if (open && e.deltaY < 0 && el.hub.scrollTop <= 0) { hubWheel = Date.now(); closeHub(); }
  }, { passive: true });

  // ------------------------------------------------------------------
  // Centro de control (F1 / Inicio / botón central del mando)
  // ------------------------------------------------------------------

  function openControl() {
    if (!el.menu.hidden) el.menu.hidden = true;
    state.ccReturn = state.zone === 'menu' ? state.menuReturn : state.zone;
    const ctl = $('#control');
    ctl.classList.remove('closing');
    ctl.hidden = false;
    // vuelve a lanzar la animación de entrada de los botones
    controlItems().forEach((b) => { b.style.animation = 'none'; void b.offsetWidth; b.style.animation = ''; });
    el.body.classList.add('cc-open');
    state.ccIdx = state.ccIdx || 0;
    refreshPlayStats();
    Sfx.play('open');
    setZone('control');
  }

  // Tiempo total jugado (todas las partidas, incluida la que esté en curso)
  const fmtHours = (ms) => {
    const min = Math.round((ms || 0) / 60000);
    const h = Math.floor(min / 60);
    return h ? `${h.toLocaleString('es-ES')} h ${min % 60} min` : `${min} min`;
  };

  async function refreshPlayStats() {
    if (!api.playStats) return;
    const st = await api.playStats().catch(() => null);
    if (!st) return;
    $('#ccStats').hidden = false;
    $('#statTotal').textContent = fmtHours(st.totalMs);
    $('#statWeek').textContent = fmtHours(st.weekMs);
    $('#statSessions').textContent = st.sessions.toLocaleString('es-ES');
    $('#statTop').textContent = st.top.length ? `${st.top[0].name} · ${fmtHours(st.top[0].ms)}` : '—';
    $('#statTop').title = st.top.map((t) => `${t.name}: ${fmtHours(t.ms)}`).join('\n');
    state.totalPlayMs = st.totalMs;
    if (state.zone === 'library') updateLibCount();
  }

  function updateLibCount() {
    const n = state.libItems ? state.libItems.length : 0;
    el.libCount.textContent = `${n} ${n === 1 ? 'juego' : 'juegos'}${state.totalPlayMs >= 60000 ? ` · ${fmtHours(state.totalPlayMs)} jugadas en total` : ''}`;
  }

  function closeControl(nextZone) {
    const ctl = $('#control');
    if (ctl.hidden) return;
    ctl.classList.add('closing');
    el.body.classList.remove('cc-open');
    setTimeout(() => { ctl.hidden = true; ctl.classList.remove('closing'); }, 280);
    Sfx.play('close');
    let z = nextZone || state.ccReturn || 'row';
    if (z !== 'hub') el.body.classList.remove('hub-open');
    if (z === 'library' && el.library.hidden) z = 'row';
    if (z === 'settings' && el.settings.hidden) z = 'row';
    if (!state.games.length && z === 'row') z = 'empty';
    setZone(z);
  }

  function handleControl(action) {
    const items = controlItems();
    if (action === 'left' && state.ccIdx > 0) { state.ccIdx--; paintFocus(); Sfx.play('move'); }
    else if (action === 'right' && state.ccIdx < items.length - 1) { state.ccIdx++; paintFocus(); Sfx.play('move'); }
    else if (action === 'confirm') items[state.ccIdx]?.click();
    else if (action === 'back' || action === 'up') closeControl();
  }

  function controlAction(act) {
    switch (act) {
      case 'home':
        if (!el.library.hidden) el.library.hidden = true;
        if (!el.settings.hidden) el.settings.hidden = true;
        closeControl('row');
        break;
      case 'library':
        closeControl('row');
        if (!el.settings.hidden) el.settings.hidden = true;
        openLibrary();
        break;
      case 'music':
        Sfx.play('select');
        if (Music.mode === 'off') { toast('La música está desactivada. Actívala en Ajustes.'); break; }
        Music.toggle();
        break;
      case 'next':
        Sfx.play('select');
        if (Music.mode !== 'custom') toast('"Siguiente" funciona con tu propia música (Ajustes → Música del menú)');
        else { Music.next(); toast(`Ahora suena: ${Music.nowPlaying()}`); }
        break;
      case 'settings':
        closeControl('row');
        if (!el.library.hidden) el.library.hidden = true;
        openSettings();
        break;
      case 'minimize':
        closeControl();
        api.minimize();
        break;
      case 'quit':
        Music.stop(500);
        el.flash.classList.add('on');
        setTimeout(() => api.quit(), 600);
        break;
    }
  }

  document.querySelectorAll('#control .cc-btn').forEach((b, i) => {
    b.addEventListener('click', () => { state.ccIdx = i; controlAction(b.dataset.act); });
  });

  // ------------------------------------------------------------------
  // Música y sonidos
  // ------------------------------------------------------------------

  const MUSIC_MODES = { builtin: 'Ambiente Aurora', custom: 'Mi música', off: 'Desactivada' };
  const SFX_FILE_NAMES = {
    move: 'mover', select: 'aceptar', back: 'atras', open: 'abrir', close: 'cerrar',
    launch: 'jugar', error: 'error', boot: 'arranque', returnHome: 'volver'
  };

  Music.onChange((name, playing) => {
    $('#ccNow').textContent = name;
    $('#ccMusicLabel').textContent = playing ? 'Pausar música' : 'Poner música';
    el.body.classList.toggle('music-on', playing);
  });

  async function loadAudio() {
    const a = await api.getAudio();
    state.audio = a;
    Sfx.setVolume(a.sfxVolume);
    await Sfx.loadCustom(a.sfxFiles);
    Music.configure({ mode: a.musicMode, tracks: a.tracks, volume: a.musicVolume });
    return a;
  }

  async function setMusicMode(mode) {
    state.audio.musicMode = mode;
    await api.setSetting('musicMode', mode);
    Music.configure({ mode });
    if (mode === 'off') Music.stop(800);
    else Music.play(1200);
    renderSettings();
  }

  $('#btnMusicMode').addEventListener('click', () => {
    const order = ['builtin', 'custom', 'off'];
    let i = order.indexOf(state.audio.musicMode);
    let next = order[(i + 1) % order.length];
    if (next === 'custom' && !state.audio.tracks.length) next = 'off';
    setMusicMode(next);
  });

  async function pickMusic(kind) {
    const a = await api.pickMusic(kind);
    if (!a) return;
    state.audio = { ...state.audio, ...a };
    if (!a.tracks.length) { toast('No hay archivos de audio ahí (mp3, ogg, wav, m4a, flac)'); renderSettings(); return; }
    Music.configure({ mode: 'custom', tracks: a.tracks });
    Music.play(1200);
    renderSettings();
    toast(`Música: ${a.tracks.length} ${a.tracks.length === 1 ? 'canción' : 'canciones'}`);
  }
  $('#btnMusicFile').addEventListener('click', () => pickMusic('file'));
  $('#btnMusicFolder').addEventListener('click', () => pickMusic('folder'));

  let volTimer = null;
  const saveLater = (key, value) => { clearTimeout(volTimer); volTimer = setTimeout(() => api.setSetting(key, value), 300); };
  $('#volMusic').addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    state.audio.musicVolume = v;
    Music.setVolume(v);
    saveLater('musicVolume', v);
  });
  $('#volSfx').addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    state.audio.sfxVolume = v;
    Sfx.setVolume(v);
    Sfx.play('move');
    saveLater('sfxVolume', v);
  });
  $('#btnSoundsFolder').addEventListener('click', async () => {
    await api.openSoundsFolder();
    toast('Pon ahí tus sonidos (mover, aceptar, atras, abrir, jugar…) y pulsa "Recargar sonidos"');
  });
  $('#btnReloadSounds').addEventListener('click', async () => {
    await loadAudio();
    if (Music.mode !== 'off' && !Music.playing) Music.play(800);
    renderSettings();
    paintFocus();
    toast(Sfx.customNames().length ? `${Sfx.customNames().length} sonidos propios cargados` : 'No hay sonidos propios; se usan los integrados');
  });

  // ------------------------------------------------------------------
  // Base de datos de información
  // ------------------------------------------------------------------

  async function refetch(all) {
    toast(all ? 'Actualizando la información de todos los juegos…' : 'Buscando la información que falta…');
    const r = await api.refetchMeta(all);
    if (r.busy) { toast('Ya se está buscando información'); return; }
    renderSettings();
    toast(r.total ? `Listo: ${r.found} de ${r.total} juegos con información` : 'Todos los juegos ya tienen información');
  }
  $('#btnRefetchMissing').addEventListener('click', () => refetch(false));
  $('#btnRefetchAll').addEventListener('click', () => refetch(true));
  $('#btnInGameLog').addEventListener('click', async () => {
    const ok = api.openInGameLog ? await api.openInGameLog() : false;
    if (!ok) toast('Todavía no hay nada en el registro');
  });
  $('#btnMetaLog').addEventListener('click', async () => {
    const ok = api.openMetaLog ? await api.openMetaLog() : false;
    if (!ok) toast('Todavía no hay búsquedas registradas');
  });

  // ------------------------------------------------------------------
  // Qué se está buscando en internet (pantalla de carga y aviso abajo a la derecha)
  // ------------------------------------------------------------------
  let netTimer = null;
  let netCount = '';
  function netStatus(name, step) {
    if (preloadActive) {
      $('#plGame').textContent = name || '';
      $('#plStep').textContent = step || '';
      return;
    }
    const t = $('#netText');
    t.textContent = '';
    if (netCount) t.append(`${netCount} · `);
    if (name) t.appendChild(Object.assign(document.createElement('b'), { textContent: name }));
    if (step) t.append(` — ${step}…`);
    $('#netStatus').hidden = false;
    clearTimeout(netTimer);
    netTimer = setTimeout(() => { $('#netStatus').hidden = true; netCount = ''; }, 2600);
  }
  api.onMetaStep?.(({ id, name, step }) => {
    if (themeSearch && themeSearch.id === id) toast(`${themeSearch.title}: ${step}…`, 0, 'busy');
    else netStatus(name, step);
  });

  if (api.onMetaProgress) {
    api.onMetaProgress(({ done, total, name }) => {
      netCount = done < total ? `${done + 1}/${total}` : '';
      if (done < total) netStatus(name, 'Buscando información');
      else { netCount = ''; toast(`Búsqueda terminada (${total} juegos)`); }
    });
    api.onMetaUpdated(({ id, meta }) => {
      const g = state.all.find((x) => x.id === id);
      if (!g) return;
      state.meta.set(id, normMeta(meta));
      applyMetaArt(g, meta);
      if (currentGame() === g) renderMeta(g);
    });
  }

  // ------------------------------------------------------------------
  // Carga de datos
  // ------------------------------------------------------------------

  async function reload(keepId, resetToRecent) {
    const prev = keepId || (currentGame() && currentGame().id);
    const games = await api.getGames();
    applyGames(games || [], resetToRecent ? null : prev, resetToRecent ? prev : null);
  }

  function applyGames(list, keepId, recentId) {
    state.all = list;
    state.games = sortGames(list);
    state.rowGames = state.games.slice(0, ROW_LIMIT);
    const has = state.games.length > 0;
    el.body.classList.toggle('empty', !has);
    el.empty.hidden = has;

    if (!has) {
      setBackground('empty', null, 'ambient');
      if (!['boot', 'settings', 'top'].includes(state.zone)) setZone('empty');
      return;
    }
    let idx = 0;
    const id = recentId || keepId;
    if (id) {
      const i = state.rowGames.findIndex((g) => g.id === id);
      if (i >= 0) idx = recentId ? 0 : i;
    }
    if (recentId) {
      const i = state.rowGames.findIndex((g) => g.id === recentId);
      idx = i >= 0 ? i : 0;
    }
    state.sel = idx;
    renderRow();
    // precarga el arte de los primeros juegos
    state.rowGames.forEach((g) => resolveArt(g));
    prefetchMeta();
    if (state.zone === 'empty') setZone('row');
  }

  async function addFolder() {
    Sfx.play('select');
    const list = await api.addFolder();
    if (!list) return;
    const s = await api.getState();
    state.settings = { ...state.settings, ...s };
    applyGames(list);
    if (!list.length) toast('No se encontraron juegos en esa carpeta');
    else toast(`${list.length} ${list.length === 1 ? 'juego encontrado' : 'juegos encontrados'}`);
    if (!el.settings.hidden) { renderSettings(); paintFocus(); }
    else setZone(list.length ? 'row' : 'empty');
  }

  // ------------------------------------------------------------------
  // Toast y reloj
  // ------------------------------------------------------------------

  let toastTimer = null;
  /** Aviso abajo. ms = 0: se queda hasta el siguiente. kind: busy | ok | warn | error. */
  function toast(msg, ms = 3200, kind = '') {
    el.toast.textContent = msg;
    el.toast.className = kind ? `t-${kind}` : '';
    el.toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { el.toast.hidden = true; }, ms);
  }

  function tick() {
    el.clock.textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    $('#ccClock').textContent = el.clock.textContent;
  }
  tick();
  setInterval(tick, 10000);

  // ------------------------------------------------------------------
  // Entrada: teclado, ratón y mando
  // ------------------------------------------------------------------

  let cursorTimer = null;
  function hideCursorSoon() {
    el.body.classList.add('hide-cursor');
  }
  window.addEventListener('mousemove', () => {
    el.body.classList.remove('hide-cursor');
    el.body.classList.add('using-mouse');
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(hideCursorSoon, 3000);
  });

  const KEYMAP = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    Enter: 'confirm', ' ': 'confirm', Escape: 'back', Backspace: 'back',
    Tab: 'menu', ContextMenu: 'menu', F1: 'home', Home: 'home'
  };

  window.addEventListener('keydown', (e) => {
    if (state.zone === 'boot') { bootKey(); return; }
    hideCursorSoon();

    // Búsqueda en la biblioteca
    if (document.activeElement === el.search) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        el.search.blur();
        if (e.key === 'Enter' && state.libItems[state.libIdx]) launchFromLibrary(state.libItems[state.libIdx]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (el.search.value) { el.search.value = ''; renderLibrary(); } else { el.search.blur(); handle('back'); }
      }
      return;
    }
    if (document.activeElement && document.activeElement.id === 'renameInput') return;

    // Escribir una letra en el inicio abre la biblioteca con la búsqueda
    if (state.phase === 'home' && e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.altKey &&
        (state.zone === 'row' || state.zone === 'actions' || state.zone === 'library')) {
      if (state.zone !== 'library') openLibrary();
      el.search.focus();
      return; // la tecla se escribe en el campo
    }

    const action = KEYMAP[e.key];
    if (!action) return;
    e.preventDefault();
    if (e.repeat && action === 'confirm') return;
    handle(action);
  });

  el.search.addEventListener('input', () => { state.libIdx = 0; renderLibrary(); });

  el.row.addEventListener('click', (e) => {
    const t = e.target.closest('.tile');
    if (!t || state.phase !== 'home') return;
    const i = Number(t.dataset.i);
    if (state.zone !== 'row') setZone('row');
    if (i === state.sel) activateSelected();
    else { state.sel = i; updateSelection(false); Sfx.play('move'); }
  });
  el.row.addEventListener('contextmenu', (e) => {
    const t = e.target.closest('.tile');
    if (!t) return;
    e.preventDefault();
    const i = Number(t.dataset.i);
    if (i !== state.sel) { state.sel = i; updateSelection(false); }
    if (currentGame()) openMenu(currentGame(), 'row');
  });

  let wheelLock = 0;
  $('#rowWrap').addEventListener('wheel', (e) => {
    if (state.zone !== 'row' && state.zone !== 'actions') return;
    const now = Date.now();
    if (now - wheelLock < 90) return;
    wheelLock = now;
    moveSel((e.deltaY || e.deltaX) > 0 ? 1 : -1);
  }, { passive: true });

  el.play.addEventListener('click', () => activateSelected());
  el.more.addEventListener('click', () => { if (currentGame()) openMenu(currentGame(), 'actions'); });
  $('#tabGames').addEventListener('click', () => { if (!el.library.hidden) closeLibrary(); setZone(state.games.length ? 'row' : 'empty'); });
  $('#tabLibrary').addEventListener('click', () => openLibrary());
  $('#btnSearch').addEventListener('click', () => { openLibrary(); el.search.focus(); });
  $('#btnSettings').addEventListener('click', () => openSettings());
  $('#btnControl').addEventListener('click', () => openControl());
  $('#btnAddFirst').addEventListener('click', () => addFolder());
  $('#btnAddFolder').addEventListener('click', () => addFolder());
  $('#btnRescan').addEventListener('click', async () => { await reload(); renderSettings(); toast(`${state.games.length} juegos en la biblioteca`); });
  $('#btnMinimize').addEventListener('click', () => api.minimize());
  $('#btnQuit').addEventListener('click', () => api.quit());
  $('#optSound').addEventListener('change', (e) => {
    state.settings.sound = e.target.checked;
    Sfx.setEnabled(e.target.checked);
    api.setSetting('sound', e.target.checked);
  });
  $('#optFullscreen').addEventListener('change', (e) => {
    state.settings.fullscreen = e.target.checked;
    api.setSetting('fullscreen', e.target.checked);
  });
  $('#optGameThemes').addEventListener('change', async (e) => {
    state.settings.gameThemes = e.target.checked;
    if (api.setGameThemes) await api.setGameThemes(e.target.checked);
    if (e.target.checked) scheduleTheme(1500); else stopTheme(600);
  });
  $('#optAntiCheat').addEventListener('change', async (e) => {
    const want = e.target.checked;
    const r = api.setAntiCheatCheck ? await api.setAntiCheatCheck(want) : { ok: false, enabled: true };
    state.settings.antiCheatCheck = r.ok ? r.enabled : true;
    e.target.checked = state.settings.antiCheatCheck;
    $('#antiCheatHint').hidden = state.settings.antiCheatCheck;
    if (r.ok) toast(r.enabled ? 'Comprobación de antitrampas activada' : 'Comprobación de antitrampas desactivada: riesgo de baneo en juegos con antitrampas');
  });

  document.addEventListener('mousedown', (e) => {
    if (!el.menu.hidden && !el.menu.contains(e.target)) closeMenu();
    if (!el.settings.hidden && !el.settings.contains(e.target) && !e.target.closest('#btnSettings, #control')) closeSettings();
    if (!$('#control').hidden && !e.target.closest('#control, #btnControl')) closeControl();
  });

  // Mando (Gamepad API, compatible con mandos de Xbox y PlayStation)
  const pad = { held: {}, next: {} };
  // 16 = botón central (Xbox / PS): abre la barra rápida. 8 = Vista/Share: centro de control
  const PAD_BUTTONS = { 0: 'confirm', 1: 'back', 9: 'menu', 3: 'menu', 12: 'up', 13: 'down', 14: 'left', 15: 'right', 16: 'guide', 8: 'home' };

  function pollPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = [...pads].find(Boolean);
    if (gp && document.hasFocus() && !state.overlay) {
      const pressed = {};
      for (const [idx, act] of Object.entries(PAD_BUTTONS)) if (gp.buttons[idx]?.pressed) pressed[act] = true;
      const [ax = 0, ay = 0] = gp.axes;
      if (ax < -0.55) pressed.left = true;
      if (ax > 0.55) pressed.right = true;
      if (ay < -0.55) pressed.up = true;
      if (ay > 0.55) pressed.down = true;

      const now = performance.now();
      for (const act of ['confirm', 'back', 'menu', 'home', 'guide', 'up', 'down', 'left', 'right']) {
        if (pressed[act]) {
          if (!pad.held[act]) {
            pad.held[act] = true;
            pad.next[act] = now + 380;
            if (act === 'guide') { if (api.toggleOverlay) api.toggleOverlay(); else handle('home'); }
            else if (state.zone === 'boot') bootKey(); else { hideCursorSoon(); handle(act); }
          } else if (['up', 'down', 'left', 'right'].includes(act) && now >= pad.next[act]) {
            pad.next[act] = now + 115;
            handle(act);
          }
        } else {
          pad.held[act] = false;
        }
      }
    }
    requestAnimationFrame(pollPad);
  }
  requestAnimationFrame(pollPad);

  window.addEventListener('resize', () => updateSelection(true));

  // ------------------------------------------------------------------
  // Arranque
  // ------------------------------------------------------------------

  let bootDone = false;
  let preloadActive = false;
  let bootStage = 'anim';
  let skipAnim = () => {};
  let skipPreload = () => {};
  /** Tecla o botón durante el arranque: corta la animación o salta la precarga. */
  function bootKey() {
    if (bootStage === 'anim') skipAnim();
    else skipPreload();
  }

  /**
   * Antes de entrar: información, imágenes y música de todos los juegos. Si se salta,
   * sigue en segundo plano (con el aviso de abajo a la derecha).
   */
  function preloadLibrary() {
    const list = state.games.slice();
    if (!list.length) return Promise.resolve();
    const total = list.length;
    let done = 0;
    preloadActive = true;
    $('#preload').hidden = false;
    const paint = () => {
      $('#plBar').style.width = `${Math.round((done / total) * 100)}%`;
      $('#plCount').textContent = `${done} de ${total} juegos`;
    };
    paint();
    const queue = list.slice();
    const one = async (g) => {
      if (preloadActive) netStatus(g.name, 'Buscando información');
      await loadMeta(g).catch(() => {});
      await Promise.race([resolveArt(g), wait(15000)]).catch(() => {});
      if (state.settings.gameThemes !== false && api.getTheme) {
        if (preloadActive) netStatus(g.name, 'Buscando su música');
        await api.getTheme(g.id).catch(() => null);
      }
    };
    const worker = async () => {
      while (queue.length) {
        const g = queue.shift();
        await one(g);
        done++;
        if (preloadActive) paint();
        else if (done < total) { netCount = `${done}/${total}`; }
      }
    };
    const all = Promise.all([worker(), worker(), worker()]);
    all.then(() => {
      if (preloadActive || !total) return;
      netCount = '';
      clearTimeout(netTimer);
      // los últimos pasos pueden llegar justo después: se oculta un poco más tarde
      setTimeout(() => { $('#netStatus').hidden = true; }, 400);
      toast('Biblioteca lista: información y música de todos tus juegos');
    });
    return all;
  }

  function skipBoot() {
    if (bootDone) return;
    bootDone = true;
    preloadActive = false;
    el.boot.classList.add('done');
    setTimeout(() => el.body.classList.remove('booting'), 1000);
    setZone(state.games.length ? 'row' : 'empty');
    if (!Music.playing) Music.play(4000);
  }

  async function init() {
    const s = await api.getState();
    state.settings = { ...state.settings, ...s };
    Sfx.setEnabled(state.settings.sound);
    await loadAudio().catch((e) => console.warn('Audio:', e));
    Sfx.play('boot');
    const animSkipped = new Promise((r) => { skipAnim = r; });
    const gamesP = api.getGames();
    await Promise.race([Promise.all([gamesP, wait(3900), Ambient.playBoot($('#bootCanvas'))]), animSkipped.then(() => gamesP)]);
    const games = await gamesP;
    applyGames(games || []);
    // 2) precarga de todo (información, imágenes y música) hasta que acabe o se salte
    bootStage = 'preload';
    if (!Music.playing) Music.play(4000);
    const skipped = new Promise((r) => { skipPreload = r; });
    $('#plSkip').onclick = () => skipPreload();
    await Promise.race([preloadLibrary(), skipped]);
    $('#preload').hidden = true;
    if (state.rowGames[0]) await Promise.race([resolveArt(state.rowGames[0]), wait(900)]).then(() => updateSelection(true));
    skipBoot();
  }

  init();
})();
