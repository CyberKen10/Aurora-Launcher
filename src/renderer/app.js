'use strict';

(() => {
  const api = window.aurora;
  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const ROW_LIMIT = 14;         // juegos en la fila principal (los más recientes)
  const MIN_SPLASH_MS = 3600;   // tiempo mínimo de la pantalla de carga
  const STEAM_CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';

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
    cards: $('#cards'),
    cardLast: $('#cardLast'),
    cardType: $('#cardType'),
    cardSource: $('#cardSource'),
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

  function loadImage(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img.naturalWidth > 1 ? url : null);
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
    const steam = g.steamAppId ? `${STEAM_CDN}/${g.steamAppId}` : null;
    a.promise = (async () => {
      const [cover, hero, logo, icon] = await Promise.all([
        firstImage([g.cover, steam && `${steam}/library_600x900.jpg`, steam && `${steam}/header.jpg`].filter(Boolean)),
        firstImage([g.hero, steam && `${steam}/library_hero.jpg`].filter(Boolean)),
        firstImage([g.logo, steam && `${steam}/logo.png`].filter(Boolean)),
        api.getIcon(g.id).catch(() => null)
      ]);
      Object.assign(a, { cover, hero, logo, icon });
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
    if (a.cover) {
      inner.style.background = `url("${a.cover}") center 18% / cover no-repeat`;
    } else {
      inner.style.background = gradientFor(g, a);
      if (a.icon) {
        const img = document.createElement('img');
        img.className = 'tile-icon';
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
    if (a.cover) return [`cover:${g.id}`, `url("${a.cover}")`, 'blur'];
    return [`amb:${g.id}:${a.color || ''}`, a.color || hslToRgb(hashHue(g.name), 65, 45), 'ambient'];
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
      el.title.textContent = 'Biblioteca de juegos';
      el.logo.classList.remove('ok');
      el.logo.removeAttribute('src');
      el.play.textContent = 'Abrir';
      el.more.style.visibility = 'hidden';
      el.cards.style.opacity = '0';
      clearTimeout(bgTimer);
      bgTimer = setTimeout(() => setBackground('library', null, 'ambient', state.lastDir), 90);
      return;
    }

    const a = art.get(g.id) || {};
    el.title.textContent = g.name;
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
    el.cards.style.opacity = '1';
    el.cardLast.textContent = relTime(g.lastPlayed);
    el.cardType.textContent = TYPE_LABEL[g.type] || g.type;
    el.cardSource.textContent = g.source || '—';
    el.cardSource.title = g.source || '';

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
  }

  function handle(action) {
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
    el.libCount.textContent = `${list.length} ${list.length === 1 ? 'juego' : 'juegos'}`;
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

  function openMenu(g, from) {
    const items = [
      ['Jugar', () => { closeMenu(); if (from === 'library') launchFromLibrary(g); else launch(g); }],
      ['Cambiar portada…', async () => { closeMenu(); await setImage(g, 'cover'); }],
      ['Cambiar imagen de fondo…', async () => { closeMenu(); await setImage(g, 'hero'); }],
      ['Renombrar…', () => renameInMenu(g)],
      ['Abrir ubicación del archivo', () => { closeMenu(); api.openFolder(g.id); }],
      ['Ocultar de la biblioteca', async () => { closeMenu(); await api.setHidden(g.id, true); toast(`"${g.name}" ocultado`); await reload(); }]
    ];
    el.menu.innerHTML = '';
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
    setZone(state.menuReturn === 'library' && !el.library.hidden ? 'library' : (state.menuReturn === 'actions' ? 'actions' : 'row'));
  }

  function handleMenu(action) {
    const input = el.menu.querySelector('input');
    if (input) return;
    if (action === 'up' && state.menuIdx > 0) { state.menuIdx--; paintFocus(); Sfx.play('move'); }
    else if (action === 'down' && state.menuIdx < state.menuItems.length - 1) { state.menuIdx++; paintFocus(); Sfx.play('move'); }
    else if (action === 'confirm') { Sfx.play('select'); state.menuItems[state.menuIdx].click(); }
    else if (action === 'back' || action === 'menu') { Sfx.play('back'); closeMenu(); }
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
    setZone('row');
    Sfx.play('launch');
    Music.stop(1600);

    const tile = el.row.children[state.sel];
    tile?.classList.add('press', 'burst');
    setTimeout(() => tile?.classList.remove('press'), 160);
    setTimeout(() => tile?.classList.remove('burst'), 800);

    const a = await Promise.race([resolveArt(g), wait(400).then(() => art.get(g.id) || {})]);
    setBackground(...backgroundFor(g));

    // Prepara la pantalla de carga con la imagen del juego
    el.splash.classList.remove('has-art');
    el.splashImg.classList.remove('blurred');
    if (a.hero) {
      el.splashImg.style.backgroundImage = `url("${a.hero}")`;
      el.splash.classList.add('has-art');
    } else if (a.cover) {
      el.splashImg.style.backgroundImage = `url("${a.cover}")`;
      el.splashImg.classList.add('blurred');
    } else {
      el.splashImg.style.backgroundImage = gradientFor(g, a);
    }
    if (a.logo) { el.splashLogo.src = a.logo; el.splashLogo.classList.add('ok'); }
    else { el.splashLogo.classList.remove('ok'); el.splashLogo.removeAttribute('src'); }
    el.splashTitle.textContent = g.name;
    $('#loaderText').textContent = 'Cargando';

    // 1) La interfaz se desvanece y el fondo se acerca
    await wait(180);
    el.body.classList.add('launching');
    await wait(620);

    // 2) Aparece la imagen de carga y se lanza el juego
    el.splash.classList.add('show');
    const started = Date.now();
    const res = await api.launch(g.id).catch((e) => ({ ok: false, error: e.message }));

    if (!res || !res.ok) {
      Sfx.play('error');
      $('#loaderText').textContent = 'No se pudo iniciar';
      await wait(1400);
      el.splash.classList.remove('show');
      el.body.classList.remove('launching');
      state.phase = 'home';
      Music.play(1500);
      toast(`No se pudo abrir "${g.name}"${res && res.error ? `: ${res.error}` : ''}`);
      return;
    }

    g.lastPlayed = Date.now();
    await wait(Math.max(0, MIN_SPLASH_MS - (Date.now() - started)));

    // 3) Fundido a negro y el launcher se aparta para dejar paso al juego
    el.flash.classList.add('on');
    await wait(650);
    state.phase = 'ingame';
    state.minimizedAt = Date.now();
    await api.minimize();

    // En modo navegador no hay ventana que minimizar: volvemos tras unos segundos
    if (api.demo) setTimeout(() => returnHome(), 2500);
  }

  async function returnHome() {
    if (state.phase !== 'ingame') return;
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
    returnHome();
  });
  api.onWindowRestored(() => returnHome());
  api.onWindowFocused(() => {
    if (Date.now() - state.minimizedAt > 1500) returnHome();
  });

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
    Sfx.play('open');
    setZone('control');
  }

  function closeControl(nextZone) {
    const ctl = $('#control');
    if (ctl.hidden) return;
    ctl.classList.add('closing');
    el.body.classList.remove('cc-open');
    setTimeout(() => { ctl.hidden = true; ctl.classList.remove('closing'); }, 280);
    Sfx.play('close');
    let z = nextZone || state.ccReturn || 'row';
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
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, 3200);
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
    if (state.zone === 'boot') { skipBoot(); return; }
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

  document.addEventListener('mousedown', (e) => {
    if (!el.menu.hidden && !el.menu.contains(e.target)) closeMenu();
    if (!el.settings.hidden && !el.settings.contains(e.target) && !e.target.closest('#btnSettings, #control')) closeSettings();
    if (!$('#control').hidden && !e.target.closest('#control, #btnControl')) closeControl();
  });

  // Mando (Gamepad API, compatible con mandos de Xbox y PlayStation)
  const pad = { held: {}, next: {} };
  const PAD_BUTTONS = { 0: 'confirm', 1: 'back', 9: 'menu', 3: 'menu', 12: 'up', 13: 'down', 14: 'left', 15: 'right', 16: 'home', 8: 'home' };

  function pollPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = [...pads].find(Boolean);
    if (gp && document.hasFocus()) {
      const pressed = {};
      for (const [idx, act] of Object.entries(PAD_BUTTONS)) if (gp.buttons[idx]?.pressed) pressed[act] = true;
      const [ax = 0, ay = 0] = gp.axes;
      if (ax < -0.55) pressed.left = true;
      if (ax > 0.55) pressed.right = true;
      if (ay < -0.55) pressed.up = true;
      if (ay > 0.55) pressed.down = true;

      const now = performance.now();
      for (const act of ['confirm', 'back', 'menu', 'home', 'up', 'down', 'left', 'right']) {
        if (pressed[act]) {
          if (!pad.held[act]) {
            pad.held[act] = true;
            pad.next[act] = now + 380;
            if (state.zone === 'boot') skipBoot(); else { hideCursorSoon(); handle(act); }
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
  function skipBoot() {
    if (bootDone) return;
    bootDone = true;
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
    const [games] = await Promise.all([api.getGames(), wait(3900), Ambient.playBoot($('#bootCanvas'))]);
    applyGames(games || []);
    // da tiempo a que cargue el fondo del primer juego antes de mostrarlo
    if (state.rowGames[0]) await Promise.race([resolveArt(state.rowGames[0]), wait(900)]).then(() => updateSelection(true));
    skipBoot();
  }

  init();
})();
