'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { scanLibrary } = require('./scanner');
const config = require('./config');
const metadata = require('./metadata');
const db = require('./db');
const { extractIcon } = require('./exeicon');

const WINDOWED = process.argv.includes('--windowed');
const AUDIO_EXT = ['.mp3', '.ogg', '.wav', '.m4a', '.flac', '.aac', '.opus', '.webm'];

// Nombre del archivo en la carpeta de sonidos -> sonido de la interfaz
const SFX_FILES = {
  mover: 'move', aceptar: 'select', atras: 'back', abrir: 'open', cerrar: 'close',
  jugar: 'launch', error: 'error', arranque: 'boot', volver: 'returnHome'
};

const SOUNDS_README = `SONIDOS PERSONALIZADOS DE AURORA LAUNCHER
==========================================

Pon en esta carpeta archivos de audio (.wav, .mp3, .ogg, .m4a o .flac) con
estos nombres para sustituir los sonidos de la interfaz:

  mover      al moverte entre juegos y opciones
  aceptar    al confirmar una opción
  atras      al volver atrás
  abrir      al abrir un menú, la biblioteca o el centro de control
  cerrar     al cerrar el centro de control
  jugar      al abrir un juego
  error      cuando algo falla
  arranque   al iniciar el launcher
  volver     al volver al inicio tras cerrar un juego

Ejemplo: mover.wav, aceptar.wav, jugar.mp3

Después pulsa "Recargar sonidos" en Ajustes (o reinicia el launcher).
Los que no pongas seguirán usando el sonido integrado.
Usa sonidos cortos (menos de 1 segundo), salvo arranque y jugar.
`;

// Protocolo propio para servir imágenes locales (portadas, fondos) al renderer
// sin abrir todo el disco con file://
protocol.registerSchemesAsPrivileged([
  { scheme: 'aurora-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

let win = null;
let games = [];
let running = null; // { id, child, startedAt }

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1100,
    minHeight: 640,
    fullscreen: !WINDOWED && config.get().fullscreen !== false,
    frame: false,
    backgroundColor: '#000000',
    show: false,
    autoHideMenuBar: true,
    title: 'Aurora Launcher',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('restore', () => win.webContents.send('window-restored'));
  win.on('focus', () => win.webContents.send('window-focused'));
}

function encodePath(p) {
  return Buffer.from(p, 'utf8').toString('base64url');
}

function toMediaUrl(p) {
  return p ? `aurora-file://f/${encodePath(p)}` : null;
}

function publicMeta(m) {
  if (!m) return null;
  const im = m.images || {};
  return { ...m, images: { cover: toMediaUrl(im.cover), hero: toMediaUrl(im.hero), logo: toMediaUrl(im.logo), icon: toMediaUrl(im.icon) } };
}

function publicGame(g) {
  const ov = config.get().overrides[g.id] || {};
  const st = db.stats(g.id);
  const meta = publicMeta(metadata.cached(g.id));
  return {
    id: g.id,
    name: ov.name || g.name,
    type: g.type,
    steamAppId: g.steamAppId || null,
    cover: toMediaUrl(ov.cover || g.cover),
    hero: toMediaUrl(ov.hero || g.hero),
    logo: toMediaUrl(g.logo),
    hidden: !!ov.hidden,
    lastPlayed: st.last_played || 0,
    playtime: st.playtime_ms || 0,
    userRating: st.user_rating || 0,
    metaAppId: g.steamAppId ? null : (meta && meta.appId) || null,
    metaCover: meta ? meta.images.cover : null,
    metaHero: meta ? meta.images.hero : null,
    metaLogo: meta ? meta.images.logo : null,
    metaIcon: meta ? meta.images.icon : null,
    source: g.source
  };
}

function soundsDir() {
  return path.join(app.getPath('userData'), 'sonidos');
}

function listAudio(p) {
  try {
    const st = fs.statSync(p);
    if (st.isFile()) return AUDIO_EXT.includes(path.extname(p).toLowerCase()) ? [p] : [];
    const out = [];
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, e.name);
      if (e.isFile() && AUDIO_EXT.includes(path.extname(e.name).toLowerCase())) out.push(full);
      else if (e.isDirectory()) {
        for (const f of fs.readdirSync(full, { withFileTypes: true })) {
          if (f.isFile() && AUDIO_EXT.includes(path.extname(f.name).toLowerCase())) out.push(path.join(full, f.name));
        }
      }
    }
    return out.sort();
  } catch {
    return [];
  }
}

function audioState() {
  const c = config.get();
  const tracks = c.musicPath ? listAudio(c.musicPath).map((f) => ({
    url: toMediaUrl(f),
    name: path.basename(f, path.extname(f))
  })) : [];
  const sfxFiles = {};
  try {
    for (const e of fs.readdirSync(soundsDir())) {
      const ext = path.extname(e).toLowerCase();
      const key = SFX_FILES[path.basename(e, ext).toLowerCase()];
      if (key && AUDIO_EXT.includes(ext)) {
        const data = fs.readFileSync(path.join(soundsDir(), e));
        if (data.length < 8 * 1024 * 1024) sfxFiles[key] = new Uint8Array(data);
      }
    }
  } catch { /* la carpeta todavía no existe */ }
  return {
    musicMode: c.musicMode || 'builtin',
    musicPath: c.musicPath || null,
    musicVolume: typeof c.musicVolume === 'number' ? c.musicVolume : 0.45,
    sfxVolume: typeof c.sfxVolume === 'number' ? c.sfxVolume : 0.7,
    tracks,
    sfxFiles
  };
}

async function refresh() {
  games = await scanLibrary(config.get().folders);
  db.upsertGames(games);
  migrateConfigStats();
  return games.map(publicGame);
}

// Versiones anteriores guardaban partidas y valoraciones en config.json: se pasan a la base de datos una vez
function migrateConfigStats() {
  if (db.getMeta('migrated_config_stats')) return;
  const c = config.get();
  for (const [id, ts] of Object.entries(c.lastPlayed || {})) db.setLastPlayed(id, ts);
  for (const [id, ms] of Object.entries(c.playtime || {})) db.addPlaytime(id, ms);
  for (const [id, ov] of Object.entries(c.overrides || {})) if (ov.userRating) db.setUserRating(id, ov.userRating);
  db.setMeta('migrated_config_stats', Date.now());
}

function gameForMeta(g) {
  const ov = config.get().overrides[g.id] || {};
  return { ...g, name: ov.name || g.name, cover: ov.cover || g.cover, hero: ov.hero || g.hero };
}

function bringToFront() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- Lanzamiento de juegos ----------

function launchGame(game) {
  return new Promise((resolve) => {
    const done = (ok, error) => resolve({ ok, error: error || null });

    try {
      if (game.type === 'steam') {
        shell.openExternal(`steam://rungameid/${game.steamAppId}`).then(() => done(true), (e) => done(false, e.message));
        return;
      }
      if (game.type === 'url') {
        if (game.url) shell.openExternal(game.url).then(() => done(true), (e) => done(false, e.message));
        else shell.openPath(game.target).then((err) => done(!err, err));
        return;
      }

      let target = game.target;
      let args = game.args || '';
      let cwd = game.cwd || path.dirname(target);

      if (game.type === 'lnk') {
        try {
          const link = shell.readShortcutLink(game.target);
          target = link.target;
          args = link.args || '';
          cwd = link.cwd || path.dirname(target);
        } catch {
          shell.openPath(game.target).then((err) => done(!err, err));
          return;
        }
      }

      if (!target || !fs.existsSync(target) || !/\.exe$/i.test(target)) {
        shell.openPath(target || game.target).then((err) => done(!err, err));
        return;
      }

      const child = spawn(target, args ? [args] : [], {
        cwd,
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: true,
        argv0: `"${target}"`
      });

      const startedAt = Date.now();
      running = { id: game.id, child, startedAt };

      child.once('error', (e) => {
        running = null;
        done(false, e.message);
        win && win.webContents.send('game-exited', { id: game.id, error: e.message, elapsed: 0 });
      });
      child.once('spawn', () => done(true));
      child.once('exit', () => {
        const elapsed = Date.now() - startedAt;
        if (running && running.child === child) running = null;
        // Si el proceso dura muy poco seguramente era un lanzador intermedio
        // (el juego real sigue abierto), así que no volvemos al frente.
        const shortLived = elapsed < 15000;
        if (!shortLived) {
          db.addPlaytime(game.id, elapsed);
        }
        if (!shortLived) bringToFront();
        win && win.webContents.send('game-exited', { id: game.id, elapsed, shortLived });
      });
      child.unref();
    } catch (e) {
      done(false, e.message);
    }
  });
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('get-state', async () => {
    const cfg = config.get();
    return { folders: cfg.folders, sound: cfg.sound !== false, fullscreen: cfg.fullscreen !== false, version: app.getVersion() };
  });

  ipcMain.handle('get-games', () => refresh());

  ipcMain.handle('add-folder', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Elige la carpeta donde tienes tus juegos',
      properties: ['openDirectory', 'multiSelections']
    });
    if (res.canceled || !res.filePaths.length) return null;
    config.update((c) => {
      for (const p of res.filePaths) if (!c.folders.includes(p)) c.folders.push(p);
    });
    return refresh();
  });

  ipcMain.handle('remove-folder', (_e, folder) => {
    config.update((c) => { c.folders = c.folders.filter((f) => f !== folder); });
    return refresh();
  });

  ipcMain.handle('get-icon', async (_e, id) => {
    const g = games.find((x) => x.id === id);
    if (!g || !g.iconPath) return null;
    // Último recurso (si internet no dio icono): el icono grande que lleva el propio .exe
    let exe = g.iconPath;
    if (/\.lnk$/i.test(exe)) {
      try { exe = shell.readShortcutLink(exe).target || exe; } catch { /* se usa el .lnk */ }
    }
    if (/\.exe$/i.test(exe)) {
      const base = path.join(app.getPath('userData'), 'cache', 'icons', g.id);
      const cached = ['.png', '.ico'].map((e) => base + e).find((f) => fs.existsSync(f));
      const file = cached || await extractIcon(exe, base);
      if (file) return toMediaUrl(file);
    }
    try {
      const img = await app.getFileIcon(g.iconPath, { size: 'large' });
      return img.isEmpty() ? null : img.toDataURL();
    } catch {
      return null;
    }
  });

  ipcMain.handle('pick-image', async (_e, { id, kind }) => {
    const res = await dialog.showOpenDialog(win, {
      title: kind === 'hero' ? 'Elige la imagen de fondo' : 'Elige la portada',
      properties: ['openFile'],
      filters: [{ name: 'Imágenes', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }]
    });
    if (res.canceled || !res.filePaths.length) return null;
    config.update((c) => {
      c.overrides[id] = { ...(c.overrides[id] || {}), [kind === 'hero' ? 'hero' : 'cover']: res.filePaths[0] };
    });
    const g = games.find((x) => x.id === id);
    return g ? publicGame(g) : null;
  });

  ipcMain.handle('rename-game', (_e, { id, name }) => {
    config.update((c) => { c.overrides[id] = { ...(c.overrides[id] || {}), name: name || undefined }; });
    const g = games.find((x) => x.id === id);
    return g ? publicGame(g) : null;
  });

  ipcMain.handle('set-hidden', (_e, { id, hidden }) => {
    config.update((c) => { c.overrides[id] = { ...(c.overrides[id] || {}), hidden }; });
    return true;
  });

  ipcMain.handle('set-setting', (_e, { key, value }) => {
    config.update((c) => { c[key] = value; });
    if (key === 'fullscreen' && win) win.setFullScreen(!!value);
    return true;
  });

  ipcMain.handle('launch', async (_e, id) => {
    const g = games.find((x) => x.id === id);
    if (!g) return { ok: false, error: 'Juego no encontrado' };
    db.setLastPlayed(id, Date.now());
    return launchGame(g);
  });

  ipcMain.handle('open-folder', (_e, id) => {
    const g = games.find((x) => x.id === id);
    if (g) shell.showItemInFolder(g.target);
  });

  ipcMain.handle('get-audio', () => audioState());

  ipcMain.handle('get-meta', async (_e, { id, query, force }) => {
    const g = games.find((x) => x.id === id);
    if (!g) return null;
    return publicMeta(await metadata.getMeta(gameForMeta(g), { query, force }));
  });

  ipcMain.handle('rate-game', (_e, { id, rating }) => {
    db.setUserRating(id, rating);
    return true;
  });

  ipcMain.handle('db-stats', () => ({ ...db.counts(), file: dbFile() }));

  // Vuelve a buscar la información de los juegos que no la tienen (o de todos)
  let refetching = false;
  ipcMain.handle('refetch-meta', async (_e, { all } = {}) => {
    if (refetching) return { busy: true };
    refetching = true;
    try {
      const list = games.filter((g) => {
        if (all) return true;
        const info = db.getInfo(g.id);
        return !info || info.status !== 'found' || !info.cover;
      });
      let found = 0;
      for (let i = 0; i < list.length; i++) {
        win && win.webContents.send('meta-progress', { done: i, total: list.length, name: list[i].name });
        const m = await metadata.getMeta(gameForMeta(list[i]), { force: true }).catch(() => null);
        if (m) found++;
        win && win.webContents.send('meta-updated', { id: list[i].id, meta: publicMeta(m) });
      }
      win && win.webContents.send('meta-progress', { done: list.length, total: list.length });
      return { total: list.length, found };
    } finally {
      refetching = false;
    }
  });

  ipcMain.handle('pick-music', async (_e, kind) => {
    const res = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: 'Elige la carpeta con tu música', properties: ['openDirectory'] }
      : { title: 'Elige una canción', properties: ['openFile'], filters: [{ name: 'Audio', extensions: AUDIO_EXT.map((e) => e.slice(1)) }] });
    if (res.canceled || !res.filePaths.length) return null;
    config.update((c) => { c.musicPath = res.filePaths[0]; c.musicMode = 'custom'; });
    const a = audioState();
    delete a.sfxFiles;
    return a;
  });

  ipcMain.handle('open-sounds-folder', async () => {
    const dir = soundsDir();
    fs.mkdirSync(dir, { recursive: true });
    const readme = path.join(dir, 'LEEME.txt');
    if (!fs.existsSync(readme)) fs.writeFileSync(readme, SOUNDS_README.replace(/\n/g, '\r\n'));
    await shell.openPath(dir);
    return dir;
  });

  ipcMain.handle('minimize', () => win && win.minimize());
  ipcMain.handle('quit', () => app.quit());
}

function dbFile() {
  return path.join(app.getPath('userData'), 'aurora.sqlite');
}

app.whenReady().then(async () => {
  protocol.handle('aurora-file', (req) => {
    const url = new URL(req.url);
    const encoded = url.pathname.replace(/^\//, '');
    const filePath = Buffer.from(encoded, 'base64url').toString('utf8');
    return net.fetch(pathToFileURL(filePath).toString());
  });

  await db.open(dbFile());
  metadata.init({
    fetch: (url, opts) => net.fetch(url, opts),
    artDir: path.join(app.getPath('userData'), 'cache', 'art')
  });
  registerIpc();
  createWindow();

  // Atajo global para volver al launcher desde un juego
  globalShortcut.register('CommandOrControl+Alt+Home', bringToFront);
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  db.flush();
});
app.on('window-all-closed', () => app.quit());

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', bringToFront);
