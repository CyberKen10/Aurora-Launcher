'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { scanLibrary } = require('./scanner');
const config = require('./config');

const WINDOWED = process.argv.includes('--windowed');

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

function publicGame(g) {
  const ov = config.get().overrides[g.id] || {};
  return {
    id: g.id,
    name: ov.name || g.name,
    type: g.type,
    steamAppId: g.steamAppId || null,
    cover: toMediaUrl(ov.cover || g.cover),
    hero: toMediaUrl(ov.hero || g.hero),
    logo: toMediaUrl(g.logo),
    hidden: !!ov.hidden,
    lastPlayed: config.get().lastPlayed[g.id] || 0,
    source: g.source
  };
}

async function refresh() {
  games = await scanLibrary(config.get().folders);
  return games.map(publicGame);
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
    config.update((c) => { c.lastPlayed[id] = Date.now(); });
    return launchGame(g);
  });

  ipcMain.handle('open-folder', (_e, id) => {
    const g = games.find((x) => x.id === id);
    if (g) shell.showItemInFolder(g.target);
  });

  ipcMain.handle('minimize', () => win && win.minimize());
  ipcMain.handle('quit', () => app.quit());
}

app.whenReady().then(() => {
  protocol.handle('aurora-file', (req) => {
    const url = new URL(req.url);
    const encoded = url.pathname.replace(/^\//, '');
    const filePath = Buffer.from(encoded, 'base64url').toString('utf8');
    return net.fetch(pathToFileURL(filePath).toString());
  });

  registerIpc();
  createWindow();

  // Atajo global para volver al launcher desde un juego
  globalShortcut.register('CommandOrControl+Alt+Home', bringToFront);
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', bringToFront);
