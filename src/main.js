'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, globalShortcut, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { scanLibrary, listExes } = require('./scanner');
const config = require('./config');
const metadata = require('./metadata');
const db = require('./db');
const { extractIcon } = require('./exeicon');
const webcache = require('./webcache');
const xinput = require('./xinput');
const ingame = require('./ingame');
const gamectl = require('./gamectl');
const winfocus = require('./winfocus');
const { findShortcuts } = require('./shortcuts');
const theme = require('./theme');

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
  { scheme: 'aurora-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  // imágenes de internet guardadas en el PC: se descargan una vez y luego van sin conexión
  { scheme: 'aurora-net', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

let win = null;
let games = [];
let running = null; // { id, child, startedAt }
let current = null; // juego en curso: { id, pid, folder, startedAt }
let overlay = null; // barra rápida (botón central del mando)
let overlayToggledAt = 0;
let overlayHideTimer = null;
const waitCancel = new Set();
let lastBlurAt = 0;
let overlayFromLauncher = false;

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
    icon: path.join(__dirname, 'renderer', 'icon.png'),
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
  win.on('blur', () => { lastBlurAt = Date.now(); });
  win.on('closed', () => { win = null; app.quit(); });
}

function encodePath(p) {
  return Buffer.from(p, 'utf8').toString('base64url');
}

function toMediaUrl(p) {
  if (!p) return null;
  // la fecha del archivo en la dirección: si se vuelve a descargar, la imagen se refresca
  let v = '';
  try { v = `?v=${Math.round(fs.statSync(p).mtimeMs)}`; } catch { /* no existe */ }
  return `aurora-file://f/${encodePath(p)}${v}`;
}

function publicMeta(m) {
  if (!m) return null;
  const im = m.images || {};
  return { ...m, images: { cover: toMediaUrl(im.cover), hero: toMediaUrl(im.hero), logo: toMediaUrl(im.logo), icon: toMediaUrl(im.icon) } };
}

function publicGame(g) {
  const ov = config.get().overrides[g.id] || {};
  const st = db.stats(g.id);
  const own = ownArt(g);
  const meta = publicMeta(metadata.cached(g.id));
  return {
    id: g.id,
    name: ov.name || g.name,
    type: g.type,
    steamAppId: g.steamAppId || null,
    cover: toMediaUrl(own.cover),
    hero: toMediaUrl(own.hero),
    logo: toMediaUrl(own.logo),
    hidden: !!ov.hidden,
    inGameBar: ov.inGameBar !== false, // activada por defecto (salvo que la quites)
    barFocus: !!ov.barFocus,
    lastPlayed: st.last_played || 0,
    // incluye la partida en curso
    playtime: (st.playtime_ms || 0) + (current && current.id === g.id && !current.ended ? Date.now() - current.startedAt : 0),
    sessions: db.sessionCount(g.id),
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

/**
 * Imágenes "propias" que no hace falta descargar. Las que eliges en el menú
 * (Cambiar portada / fondo) siempre mandan. Las encontradas en la carpeta del
 * juego dejan de contar si usaste "Buscar información…": ahí mandan las de internet.
 */
function ownArt(g) {
  const ov = config.get().overrides[g.id] || {};
  const cached = metadata.cached(g.id);
  const preferNet = !!(cached && cached.preferMeta);
  const pick = (kind) => ov[kind] || (preferNet && cached.images[kind] ? null : g[kind]) || null;
  return { cover: pick('cover'), hero: pick('hero'), logo: preferNet && cached.images.logo ? null : g.logo || null };
}

function gameForMeta(g, { search = false } = {}) {
  const ov = config.get().overrides[g.id] || {};
  if (search) return { ...g, name: ov.name || g.name, cover: ov.cover || null, hero: ov.hero || null, logo: null };
  return { ...g, name: ov.name || g.name, ...ownArt(g) };
}

function bringToFront() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- Lanzamiento de juegos ----------

/** Mensaje de error entendible para un fallo al abrir. */
function launchError(e) {
  const msg = String((e && e.message) || e || '');
  if (/ENOENT|no such file|not found|cannot find/i.test(msg)) return 'No se encuentra el ejecutable';
  if (/EACCES|EPERM|740|elevat|UNKNOWN/i.test(msg)) return 'Windows no dejó abrir el ejecutable (puede necesitar permisos de administrador)';
  return msg || 'Error desconocido';
}

/** El juego con el ejecutable que hayas elegido tú (⋯ → Elegir ejecutable…). */
function withExeOverride(game) {
  const exe = (config.get().overrides[game.id] || {}).exe;
  if (!exe || !fs.existsSync(exe)) return game;
  const ext = path.extname(exe).toLowerCase();
  return {
    ...game,
    // .url (accesos de Internet, p. ej. de Steam o Epic): los abre Windows
    type: ext === '.lnk' ? 'lnk' : ext === '.url' ? 'url' : 'exe',
    url: null,
    target: exe,
    cwd: path.dirname(exe),
    args: '',
    dir: game.dir || (game.type === 'steam' ? game.dir : null)
  };
}

function launchGame(original) {
  const game = withExeOverride(original);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok, error) => { if (!settled) { settled = true; resolve({ ok, error: error ? launchError(error) : null }); } };

    try {
      if (game.type === 'steam') {
        setCurrent({ id: game.id, pid: null, folder: gamectl.folderFor(game, null, config.get().folders), startedAt: Date.now() });
        shell.openExternal(`steam://rungameid/${game.steamAppId}`).then(() => done(true), (e) => done(false, e.message));
        return;
      }
      if (game.type === 'url') {
        setCurrent({ id: game.id, pid: null, folder: null, startedAt: Date.now() });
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
          setCurrent({ id: game.id, pid: null, folder: gamectl.folderFor(game, null, config.get().folders), startedAt: Date.now() });
          shell.openPath(game.target).then((err) => done(!err, err));
          return;
        }
      }

      if (!target || !fs.existsSync(target) || !/\.exe$/i.test(target)) {
        setCurrent({ id: game.id, pid: null, exe: target, folder: gamectl.folderFor(game, target, config.get().folders), startedAt: Date.now() });
        shell.openPath(target || game.target).then((err) => done(!err, err));
        return;
      }

      const child = spawn(target, args ? [args] : [], {
        cwd,
        // barra dentro del juego: activa la capa de Vulkan de Aurora solo en este juego
        env: inGameEnabled(game.id) ? { ...process.env, AURORA_OVERLAY: '1' } : process.env,
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: true,
        argv0: `"${target}"`
      });

      const startedAt = Date.now();
      running = { id: game.id, child, startedAt };
      setCurrent({ id: game.id, pid: child.pid, exe: target, folder: gamectl.folderFor(game, target, config.get().folders), startedAt });

      child.once('error', (e) => {
        running = null;
        // Plan B: abrirlo como lo haría Windows al hacer doble clic (pide permisos de
        // administrador si el juego los necesita y respeta lo que diga el acceso directo)
        const via = game.type === 'lnk' ? game.target : target;
        shell.openPath(via).then((err) => {
          if (!err) {
            if (current && current.pid === child.pid) { current.pid = null; startSession(current); }
            done(true);
            return;
          }
          if (current && current.id === game.id) { current.ended = true; current = null; clearInterval(watchTimer); }
          done(false, `${e.message} / ${err}`);
        });
      });
      child.once('spawn', () => done(true));
      child.once('exit', async () => {
        const now = Date.now();
        const elapsed = now - startedAt;
        if (running && running.child === child) running = null;
        const c = current && current.pid === child.pid ? current : null;
        if (!c) return;
        // Si el proceso dura muy poco seguramente era un lanzador intermedio
        // (el juego real sigue abierto): se sigue vigilando la carpeta del juego.
        if (elapsed < 15000) {
          win && win.webContents.send('game-exited', { id: game.id, elapsed, shortLived: true });
          return;
        }
        // ¿queda algún proceso del juego abierto (p. ej. se reinició solo)?
        if (await gamectl.isRunning({ ...c, pid: null })) { c.pid = null; return; }
        endSession(c, now);
      });
      child.unref();
    } catch (e) {
      done(false, e.message);
    }
  });
}

// ---------- Tiempo de juego ----------
// Se cuenta desde que se abre el juego hasta que deja de haber procesos suyos
// (vale también para juegos de Steam y los que usan un lanzador intermedio).

const WATCH_MS = 20000;
let watchTimer = null;
let lastLaunch = null; // último juego abierto desde Aurora (para poder cerrarlo al cambiar de juego)

function startSession(c) {
  c.lastAlive = c.startedAt;
  c.seen = false;
  clearInterval(watchTimer);
  if (process.platform !== 'win32' || (!c.folder && !c.exe && !c.pid)) return;
  watchTimer = setInterval(async () => {
    if (current !== c || c.ended) { clearInterval(watchTimer); return; }
    const alive = await gamectl.isRunning(c);
    if (current !== c || c.ended) return;
    const now = Date.now();
    if (alive) { c.seen = true; c.lastAlive = now; return; }
    // Steam y otros tardan en abrir el juego: se espera hasta 5 minutos a verlo
    if (!c.seen && now - c.startedAt < 5 * 60000) return;
    if (!c.seen) { clearInterval(watchTimer); return; } // no se pudo seguir: no se inventa el tiempo
    endSession(c, c.lastAlive + WATCH_MS / 2);
  }, WATCH_MS);
}

/** Termina la partida: guarda el tiempo jugado y vuelve al launcher. */
function endSession(c, endedAt, { quiet = false } = {}) {
  if (!c || c.ended) return;
  c.ended = true;
  if (current === c) { current = null; clearInterval(watchTimer); }
  const ms = db.addSession(c.id, c.startedAt, Math.max(c.startedAt, endedAt));
  if (quiet) return;
  bringToFront();
  win && win.webContents.send('game-exited', { id: c.id, elapsed: ms });
}

function setCurrent(c) {
  if (current && current !== c && !current.ended) {
    // se abre otro juego sin cerrar el anterior: se guarda lo jugado hasta ahora
    endSession(current, current.seen ? current.lastAlive : Date.now(), { quiet: true });
  }
  current = c;
  lastLaunch = c;
  c.names = [];
  // los ejecutables de su carpeta: así se encuentra (y se puede cerrar) el juego
  // aunque lo abra Steam o un lanzador, o se ejecute como administrador
  if (c.folder) {
    listExes(c.folder).then((list) => {
      c.names = list.filter((x) => x.score > -60).slice(0, 20).map((x) => x.name);
    }).catch(() => {});
  }
  startSession(c);
  if (inGameEnabled(c.id)) attachInGame(c).catch((e) => inGameLog(`error: ${e && e.message}`));
}

// ---------- Barra dentro del juego (DirectX 9/11/12, OpenGL y Vulkan) ----------

function inGameEnabled(id) {
  // activada por defecto en todos los juegos; los que tienen antitrampas se saltan al abrirlos
  return ingame.supported() && (config.get().overrides[id] || {}).inGameBar !== false;
}

/**
 * ¿Se comprueba si el juego tiene antitrampas antes de meter la barra? Activado
 * siempre salvo que el usuario lo desactive en Ajustes (bajo su responsabilidad).
 */
function antiCheatCheck() {
  return config.get().antiCheatCheck !== false;
}

/** Barra normal que se queda con el foco (el juego deja de recibir el mando). */
function barFocusEnabled(id) {
  return process.platform === 'win32' && !!(config.get().overrides[id] || {}).barFocus;
}

function inGameLogFile() {
  return path.join(dataDir(), 'barra-juego.log');
}

function inGameLog(msg) {
  const line = `[${new Date().toLocaleString('es-ES')}] ${msg}\n`;
  try {
    const f = inGameLogFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (fs.existsSync(f) && fs.statSync(f).size > 512 * 1024) fs.renameSync(f, `${f}.old`);
    fs.appendFileSync(f, line);
  } catch { /* sin registro */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Cuando el juego abre su ventana, carga en él la DLL de la barra (DirectX 9/11/12 y
 * OpenGL). Si el juego es Vulkan y lo abrió Aurora, la capa ya está dentro y solo se
 * espera a que empiece a dibujar. Nunca se hace en juegos con sistema antitrampas.
 */
async function attachInGame(c) {
  const name = (games.find((g) => g.id === c.id) || {}).name || c.id;
  if (!ingame.available()) { inGameLog(`"${name}": esta versión no trae el módulo de la barra dentro del juego`); return; }
  const ac = ingame.antiCheat(c.folder);
  if (ac && antiCheatCheck()) { inGameLog(`"${name}": tiene ${ac}; por seguridad la barra irá por encima, no dentro`); return; }
  if (ac) inGameLog(`"${name}": tiene ${ac}, pero la comprobación de antitrampas está desactivada en Ajustes: se intentará meter la barra igualmente (riesgo de baneo)`);
  if (!ingame.openShm()) { inGameLog(`"${name}": no se pudo crear la memoria compartida (${ingame.shmError()})`); return; }
  inGameLog(`"${name}": esperando a que el juego abra su ventana…`);
  const tried = new Set();
  const until = Date.now() + 5 * 60000;
  while (Date.now() < until && current === c && !c.ended) {
    await sleep(2500);
    if (current !== c || c.ended) return;
    const st = ingame.status();
    if (st && st.live) {
      inGameLog(`"${name}": barra dentro del juego lista (${st.api}, ${st.resolution || 'resolución desconocida'}, proceso ${st.pid}${hooksText(st)})`);
      return;
    }
    const target = (await gamectl.processes(c)).find((p) => p.window && !tried.has(p.pid));
    if (!target) continue;
    tried.add(target.pid);
    await sleep(2000); // que el juego termine de preparar los gráficos
    const st2 = ingame.status();
    if (st2 && st2.live) continue;
    // última comprobación de antitrampas: junto al ejecutable que se va a tocar y en marcha
    const check = antiCheatCheck();
    const acExe = check && target.path ? ingame.antiCheat(path.dirname(target.path)) : null;
    const acRun = !check || acExe ? null : await gamectl.runningAntiCheat();
    if (acExe || acRun) {
      inGameLog(`"${name}": ${acExe ? `tiene ${acExe}` : `hay un antitrampas en marcha (${acRun})`}; por seguridad la barra irá por encima, no dentro`);
      return;
    }
    const r = await ingame.inject(target.pid);
    if (!r.ok) {
      inGameLog(`"${name}": no se pudo cargar en el proceso ${target.pid}: ${r.message}`);
      if (r.code === 3) return;
      continue;
    }
    inGameLog(`"${name}": módulo cargado en el proceso ${target.pid} (${r.bits} bits)`);
    // esperar a que dibuje o diga por qué no puede
    for (let i = 0; i < 12 && current === c && !c.ended; i++) {
      await sleep(1000);
      const s3 = ingame.status();
      if (s3 && s3.live) break;
      if (s3 && s3.error && s3.pid === target.pid) {
        inGameLog(`"${name}": no se puede dibujar dentro del proceso ${target.pid}: ${s3.error}. Se usará la barra por encima${s3.inputLive ? ' (el juego no recibirá el mando mientras esté abierta)' : ''}${hooksText(s3)}.`);
        break;
      }
    }
  }
}

function hooksText(st) {
  return st && st.hooks && st.hooks.length ? `; enganchado: ${st.hooks.join(', ')}` : '';
}

/** Procesos con ventana del juego (para ponerlo delante). */
async function gameWindowPids(c) {
  if (!c || process.platform !== 'win32') return [];
  return (await gamectl.processes(c)).filter((p) => p.window).map((p) => p.pid);
}

/** Pone delante el juego (restaurándolo si se minimizó). */
async function focusGame(c) {
  const pids = await gameWindowPids(c);
  return pids.length ? winfocus.focusProcesses(pids) : 'none';
}

/**
 * Al abrir un juego: Aurora se aparta y le pasa el foco al juego. Durante unos
 * segundos, si el juego se minimiza solo (pasa con juegos a pantalla completa que
 * arrancan detrás de Aurora) y nadie más tiene el foco, se vuelve a poner delante.
 */
let focusWatch = null;
async function watchGameFocus(c) {
  const token = {};
  focusWatch = token;
  const until = Date.now() + 25000;
  let first = true;
  while (focusWatch === token && Date.now() < until && current === c && !c.ended) {
    // el usuario ha vuelto a Aurora o ha abierto la barra: no se le quita el foco
    if (overlayVisible() || (win && win.isVisible() && !win.isMinimized() && win.isFocused())) break;
    const pids = await gameWindowPids(c);
    if (focusWatch !== token) break;
    if (pids.length) {
      if (first) {
        first = false;
        const r = winfocus.focusProcesses(pids);
        if (r === 'restored') inGameLog(`"${c.id}": el juego se había minimizado al abrirse; se ha vuelto a poner delante`);
      } else if (winfocus.isMinimized(pids) && winfocus.focusIsFree()) {
        winfocus.focusProcesses(pids);
      }
    }
    await sleep(first ? 800 : 1500);
  }
  if (focusWatch === token) focusWatch = null;
}

// ---------- Barra rápida (botón central del mando) ----------

function createOverlay() {
  const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  overlay = new BrowserWindow({
    ...display.bounds,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    show: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    fullscreenable: false,
    title: 'Aurora Launcher · Barra rápida',
    webPreferences: {
      preload: path.join(__dirname, 'preload-overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.loadFile(path.join(__dirname, 'overlay', 'overlay.html'));
  overlay.on('closed', () => { overlay = null; });
  overlay.on('blur', () => { if (overlay && overlay.isVisible() && !overlay.webContents.isDevToolsOpened()) hideOverlay({ toGame: false }); });
}

// Barra dibujada sin ventana para meterla dentro del juego
let overlayOff = null;
let overlayOffReady = null;
let inGameShown = false;
let inGamePendingShow = false;
let inGameShowTimer = null;
const NAV_KEYS = { Up: 'up', Down: 'down', Left: 'left', Right: 'right', Enter: 'confirm', Escape: 'back', Backspace: 'back' };

function createOffscreenOverlay() {
  overlayOff = new BrowserWindow({
    width: 640,
    height: 1080,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#121722',
    skipTaskbar: true,
    webPreferences: {
      offscreen: true,
      preload: path.join(__dirname, 'preload-overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  overlayOff.webContents.setFrameRate(60);
  overlayOff.webContents.on('paint', (_e, _dirty, image) => {
    if (!inGameShown) return;
    const size = image.getSize();
    const bmp = image.toBitmap();
    let w = size.width;
    let h = size.height;
    if (bmp.length !== w * h * 4 && w && h) {
      const k = Math.sqrt(bmp.length / (4 * w * h));
      w = Math.round(w * k);
      h = Math.round(h * k);
    }
    ingame.writeFrame(bmp, w, h);
    if (inGamePendingShow) {
      inGamePendingShow = false;
      clearTimeout(inGameShowTimer);
      ingame.setVisible(true);
    }
  });
  overlayOffReady = new Promise((resolve) => overlayOff.webContents.once('did-finish-load', resolve));
  overlayOff.loadFile(path.join(__dirname, 'overlay', 'overlay.html'), { query: { mode: 'inject' } });
  overlayOff.on('closed', () => { overlayOff = null; inGameShown = false; });
}

/** ¿El juego actual tiene la barra dentro y está dibujando ahora mismo? */
function inGameReady() {
  return !!(current && !current.ended && inGameEnabled(current.id) && ingame.hooked());
}

async function showInGame() {
  if (!overlayOff) createOffscreenOverlay();
  // misma proporción que la barra normal, a la resolución del juego (máx. 1440 de alto)
  const st = ingame.status() || {};
  const [bw, bh] = String(st.resolution || '').split('x').map(Number);
  const disp = screen.getPrimaryDisplay();
  const gw = bw || disp.size.width * disp.scaleFactor;
  const gh = bh || disp.size.height * disp.scaleFactor;
  const h = Math.max(720, Math.min(1440, Math.round(gh)));
  const w = Math.round(h * Math.min(0.6, (0.42 * gw) / gh));
  overlayOff.setContentSize(w, h);
  inGameShown = true;
  inGamePendingShow = false;
  xinput.setNavigation(true);
  win && win.webContents.send('overlay-visible', true);
  // también con el teclado mientras la barra está abierta
  for (const [key, act] of Object.entries(NAV_KEYS)) {
    try { globalShortcut.register(key, () => { if (inGameShown && overlayOff) overlayOff.webContents.send('overlay-pad', act); }); } catch { /* ocupada */ }
  }
  await overlayOffReady;
  if (!inGameShown || !overlayOff) return;
  overlayOff.webContents.send('overlay-open', overlayState());
  // se muestra cuando la página ya ha pintado la barra abierta (ver 'overlay-rendered')
  clearTimeout(inGameShowTimer);
  inGameShowTimer = setTimeout(() => { if (inGameShown) { inGamePendingShow = false; ingame.setVisible(true); } }, 600);
}

function hideInGame() {
  inGameShown = false;
  inGamePendingShow = false;
  clearTimeout(inGameShowTimer);
  ingame.setVisible(false);
  for (const key of Object.keys(NAV_KEYS)) { try { globalShortcut.unregister(key); } catch { /* nada */ } }
  overlayOff && overlayOff.webContents.send('overlay-close');
  xinput.setNavigation(false);
  win && win.webContents.send('overlay-visible', false);
}

/** La página de la barra que se está usando ahora (la de dentro del juego o la ventana). */
function overlayWC() {
  if (inGameShown && overlayOff) return overlayOff.webContents;
  return overlay ? overlay.webContents : null;
}

function sendOverlayState() {
  const wc = overlayWC();
  if (wc && overlayVisible()) wc.send('overlay-open', overlayState());
}

function overlayVisible() {
  return inGameShown || !!(overlay && overlay.isVisible());
}

function overlayState() {
  const byId = new Map(games.map((g) => [g.id, g]));
  const cur = current && byId.get(current.id);
  const recent = games
    .map(publicGame)
    .filter((g) => !g.hidden && g.lastPlayed)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, 8);
  return {
    current: cur ? { ...publicGame(cur), startedAt: current.startedAt, canClose: !!(current.folder || current.pid || current.exe) } : null,
    recent,
    nativePad: xinput.isAvailable(),
    inGame: !overlayFromLauncher,
    inject: inGameShown
  };
}

let overlayBlocksInput = false; // la DLL del juego le quita el mando mientras la barra está abierta
let overlayTookFocus = false;   // la barra se quedó con el foco (opción del juego)

function showOverlay() {
  clearTimeout(overlayHideTimer);
  focusWatch = null;
  overlayFromLauncher = !!(win && win.isFocused());
  if (!overlayFromLauncher && inGameReady()) {
    // dentro del juego: ninguna ventana, el juego ni se entera
    showInGame();
    checkCurrentGame();
    return;
  }
  if (!overlay) createOverlay();
  const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  // Dentro de un juego la barra ocupa solo su franja (no tapa la pantalla entera)
  // y no puede recibir el foco: así el juego nunca se entera de que está ahí.
  const b = display.bounds;
  overlay.setBounds(overlayFromLauncher ? b : { x: b.x, y: b.y, width: Math.round(Math.min(b.height * 0.6, b.width * 0.42)), height: b.height });
  // Encima de un juego: si tiene la DLL de la barra, ella le quita el mando; si no y
  // el juego tiene activada la opción, la barra se queda con el foco para quitárselo.
  const c = !overlayFromLauncher && current && !current.ended ? current : null;
  const st = c && inGameEnabled(c.id) ? ingame.status() : null;
  overlayBlocksInput = !!(st && st.inputLive);
  if (overlayBlocksInput) ingame.setBlockInput(true);
  overlayTookFocus = !!(c && !overlayBlocksInput && barFocusEnabled(c.id));
  overlay.setFocusable(overlayFromLauncher || overlayTookFocus);
  const send = () => overlay && overlay.webContents.send('overlay-open', overlayState());
  if (overlay.webContents.isLoading()) overlay.webContents.once('did-finish-load', send);
  else send();
  overlay.setAlwaysOnTop(true, 'screen-saver');
  if (overlayFromLauncher || overlayTookFocus) {
    overlay.show();
    overlay.focus();
    // el mando no cuenta para Windows como "usar el equipo": hay que forzar el foco
    if (overlayTookFocus) winfocus.focusNative(overlay.getNativeWindowHandle());
  } else {
    // Encima del juego SIN quitarle el foco: si el juego pierde el foco, muchos
    // salen de pantalla completa o se minimizan. El mando llega por XInput.
    overlay.showInactive();
  }
  if (overlayFromLauncher) overlay.moveTop();
  xinput.setNavigation(true);
  win && win.webContents.send('overlay-visible', true);
  checkCurrentGame();
}

function checkCurrentGame() {
  // el último juego se dejó de seguir pero puede seguir abierto: si es así vuelve a ser el actual
  if (!current && lastLaunch && lastLaunch.ended && process.platform === 'win32') {
    const c = lastLaunch;
    gamectl.isRunning(c).then((alive) => {
      if (!alive || current || lastLaunch !== c) return;
      c.ended = false;
      c.startedAt = Date.now(); // lo anterior ya está guardado
      current = c;
      startSession(c);
      c.seen = true;
      sendOverlayState();
    });
  }

  // comprobar si el juego sigue abierto (puede haberse cerrado por su cuenta)
  if (current && (current.folder || current.pid || current.exe)) {
    const c = current;
    gamectl.isRunning(c).then((alive) => {
      // (si aún no se ha visto abierto, puede que Steam lo esté arrancando)
      if (!alive && current === c && process.platform === 'win32' && (c.seen || Date.now() - c.startedAt > 5 * 60000)) {
        endSession(c, c.seen ? c.lastAlive : Date.now(), { quiet: true });
        sendOverlayState();
      }
    });
  }
}

function hideOverlay({ toGame = true } = {}) {
  if (inGameShown) { hideInGame(); return; }
  if (!overlay || !overlay.isVisible()) return;
  overlay.webContents.send('overlay-close');
  xinput.setNavigation(false);
  win && win.webContents.send('overlay-visible', false);
  if (overlayBlocksInput) { overlayBlocksInput = false; ingame.setBlockInput(false); }
  const giveBack = overlayTookFocus && toGame ? current : null;
  overlayTookFocus = false;
  overlayHideTimer = setTimeout(() => {
    if (!overlay) return;
    overlay.hide();
    // si se abrió desde el launcher, el foco vuelve a él (no a un juego en segundo plano)
    if (overlayFromLauncher && win && win.isVisible() && !win.isMinimized()) win.focus();
    // la barra le quitó el foco al juego: se le devuelve (y se restaura si se minimizó)
    if (giveBack && current === giveBack) focusGame(giveBack).catch(() => {});
  }, 220);
}

function toggleOverlay() {
  const now = Date.now();
  // el botón llega a la vez por XInput y por el mando del navegador
  if (now - overlayToggledAt < 450) return;
  overlayToggledAt = now;
  if (overlayVisible()) hideOverlay();
  else showOverlay();
}

/**
 * Cierra el juego abierto. Si la partida ya se dio por terminada (p. ej. no se pudo
 * seguir el proceso) se usa el último juego abierto desde Aurora, por si sigue ahí.
 */
async function closeCurrentGame() {
  const c = current || lastLaunch;
  if (!c) return false;
  if (!c.ended) endSession(c, Date.now(), { quiet: true });
  const res = await gamectl.closeGame(c);
  if (res !== 'left' && lastLaunch === c) lastLaunch = null;
  if (running && running.id === c.id) running = null;
  return res !== 'left';
}

async function overlayAction({ act, id }) {
  if (act === 'resume') {
    hideOverlay();
  } else if (act === 'home') {
    hideOverlay({ toGame: false });
    bringToFront();
  } else if (act === 'close') {
    hideOverlay({ toGame: false });
    await closeWithScreen();
    win && win.webContents.send('game-exited', { id: null, closed: true });
    releaseOnTop();
  } else if (act === 'launch' && id) {
    hideOverlay({ toGame: false });
    if (current && current.id === id && !current.ended) return;
    // primero se cierra el juego anterior (aunque ya no se estuviera siguiendo)
    if (current || lastLaunch) await closeWithScreen();
    else bringToFront();
    win && win.webContents.send('launch-request', id);
    releaseOnTop();
  }
}

/*
 * Cerrar el juego sin que se vea el escritorio: Aurora se pone delante (por encima del
 * juego) con la pantalla "Cerrando juego", cierra el juego, espera a que se haya ido de
 * verdad y sólo entonces vuelve al inicio.
 */
let onTopHeld = false;
async function closeWithScreen() {
  const c = current || lastLaunch;
  if (!win) { await closeCurrentGame(); return; }
  const name = c ? ((games.find((g) => g.id === c.id) || {}).name || c.id) : null;
  // la pantalla se prepara antes de enseñar la ventana (si no, se vería un instante lo de antes)
  const painted = new Promise((resolve) => {
    const t = setTimeout(resolve, 400);
    ipcMain.once('closing-screen-ready', () => { clearTimeout(t); resolve(); });
  });
  win.webContents.send('closing-game', { id: c ? c.id : null, name });
  await painted;
  onTopHeld = true;
  win.setAlwaysOnTop(true, 'screen-saver');
  bringToFront();
  const shownAt = Date.now();
  await closeCurrentGame().catch(() => false);
  // por si quedan procesos del juego cerrándose (guardando, etc.)
  if (c && process.platform === 'win32') {
    for (let i = 0; i < 20; i++) {
      const alive = await gamectl.isRunning(c).catch(() => false);
      if (!alive) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const left = 1400 - (Date.now() - shownAt);
  if (left > 0) await new Promise((r) => setTimeout(r, left));
  bringToFront();
}

function releaseOnTop() {
  if (!onTopHeld || !win) return;
  onTopHeld = false;
  // un momento después, cuando el inicio ya se ha pintado
  setTimeout(() => { if (win && !onTopHeld) { win.setAlwaysOnTop(false); win.focus(); } }, 1500);
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('get-state', async () => {
    const cfg = config.get();
    return { folders: cfg.folders, sound: cfg.sound !== false, fullscreen: cfg.fullscreen !== false, antiCheatCheck: cfg.antiCheatCheck !== false, gameThemes: cfg.gameThemes !== false, version: app.getVersion() };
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
      const base = path.join(dataDir(), 'icons', g.id);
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
    return publicMeta(await metadata.getMeta(gameForMeta(g, { search: !!query }), { query, force }));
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

  // ---- Música de cada juego ----
  ipcMain.handle('get-theme', async (_e, id, opts = {}) => {
    const g = games.find((x) => x.id === id);
    if (!g) return null;
    if (config.get().gameThemes === false) return { status: 'disabled' };
    const ov = config.get().overrides[id] || {};
    if (ov.theme === false) return { status: 'off' };
    const meta = metadata.cached(id);
    const gameDir = g.dir || (g.target ? path.dirname(g.target) : null);
    const shown = publicGame(g).name;
    // nombres con los que buscar su banda sonora: el que ves, el de la tienda y el limpio
    const names = [...new Set([shown, meta && meta.storeName, metadata.cleanName(g.name)].filter(Boolean))];
    const r = await theme.getTheme({ id: g.id, dir: gameDir }, {
      override: typeof ov.theme === 'string' ? ov.theme : null,
      names,
      download: opts.download !== false,
      next: !!opts.next,
      log: themeLog,
      step: (text) => { win && !win.isDestroyed() && win.webContents.send('meta-step', { id: g.id, name: shown, step: text }); }
    }).catch((e) => ({ status: 'error', message: e && e.message }));
    if (!r) return { status: 'none', message: 'no se encontró música' };
    if (r.status) return r;
    if (r.file && !r.track) return { url: toMediaUrl(r.file), source: r.source };
    return { url: r.file ? toMediaUrl(r.file) : r.url, source: 'deezer', kind: r.track.kind || 'official', title: r.track.title, artist: r.track.artist, album: r.track.album, link: r.track.link, total: r.track.total, wrapped: !!r.track.wrapped, same: !!r.track.same };
  });
  ipcMain.handle('pick-theme', async (_e, id) => {
    const g = games.find((x) => x.id === id);
    const res = await dialog.showOpenDialog(win, {
      title: 'Elige la música del juego',
      defaultPath: g && (g.dir || path.dirname(g.target || '')),
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: theme.EXT.map((e) => e.slice(1)) }]
    });
    if (res.canceled || !res.filePaths[0]) return null;
    config.update((c) => { c.overrides[id] = { ...(c.overrides[id] || {}), theme: res.filePaths[0] }; });
    return true;
  });
  // mode: 'auto' (quita la tuya y vuelve a buscar), 'off' (sin música en este juego)
  ipcMain.handle('clear-theme', async (_e, id, mode = 'auto') => {
    config.update((c) => {
      const o = { ...(c.overrides[id] || {}) };
      if (mode === 'off') o.theme = false; else delete o.theme;
      c.overrides[id] = o;
    });
    if (mode === 'auto') theme.clearCache(id);
    return true;
  });
  ipcMain.handle('set-game-themes', (_e, on) => {
    config.update((c) => { c.gameThemes = !!on; });
    return !!on;
  });

  ipcMain.handle('open-sounds-folder', async () => {
    const dir = soundsDir();
    fs.mkdirSync(dir, { recursive: true });
    const readme = path.join(dir, 'LEEME.txt');
    if (!fs.existsSync(readme)) fs.writeFileSync(readme, SOUNDS_README.replace(/\n/g, '\r\n'));
    await shell.openPath(dir);
    return dir;
  });

  // ---- Esperar a que el juego abra su ventana (pantalla de carga) ----
  ipcMain.handle('wait-game-window', async (_e, id) => {
    waitCancel.delete(id);
    const started = Date.now();
    const c = current && current.id === id ? current : null;
    const gameInFront = () => {
      // el launcher ha perdido el foco y no es por nuestra barra: el juego se ha puesto delante
      const focused = BrowserWindow.getFocusedWindow();
      return lastBlurAt > started && !focused;
    };
    if (!c || process.platform !== 'win32' || (!c.folder && !c.pid && !c.exe)) {
      // no hay forma de vigilar el proceso: hasta que el juego se ponga delante, o 10 s
      while (Date.now() - started < 10000 && !gameInFront() && !waitCancel.has(id)) await new Promise((r) => setTimeout(r, 250));
      waitCancel.delete(id);
      return { state: 'unknown' };
    }
    const isSteam = (games.find((g) => g.id === id) || {}).type === 'steam';
    const graceMs = isSteam ? 90000 : 45000; // Steam y lanzadores como EA o Ubisoft tardan en arrancar el juego
    let lastProgress = 0;
    for (;;) {
      if (current !== c || c.ended || waitCancel.has(id)) { waitCancel.delete(id); return { state: 'cancelled' }; }
      if (gameInFront()) return { state: 'window' };
      const st = await gamectl.windowState(c);
      const t = Date.now() - started;
      if (st === 'window' || gameInFront()) return { state: 'window' };
      // abierto pero sin ventana que se pueda ver desde aquí: no se espera eternamente
      if (st === 'running' && t > 15000) return { state: 'window' };
      if (st === 'none' && t > graceMs) return { state: 'gone' };
      if (st === 'unknown' && t > 10000) return { state: 'unknown' };
      if (t > 180000) return { state: 'timeout' };
      if (t - lastProgress > 10000) { lastProgress = t; win && win.webContents.send('launch-progress', { id, elapsed: t, state: st }); }
      for (let k = 0; k < 4 && !gameInFront(); k++) await new Promise((r) => setTimeout(r, 200));
    }
  });
  ipcMain.handle('cancel-wait', (_e, id) => { waitCancel.add(id); });

  // ---- Elegir el ejecutable del juego ----
  ipcMain.handle('list-exes', async (_e, id) => {
    const g = games.find((x) => x.id === id);
    if (!g) return { list: [], current: null };
    const dir = g.dir || (g.target && fs.existsSync(g.target) && fs.statSync(g.target).isFile() ? path.dirname(g.target) : g.target);
    const list = dir && fs.existsSync(dir) ? (await listExes(dir, path.basename(dir))).slice(0, 12) : [];
    // también los accesos directos del juego (carpeta, Escritorio y menú Inicio)
    const name = (config.get().overrides[id] || {}).name || g.name;
    // si el juego es un acceso suelto en la carpeta raíz, su carpeta es a la que apunta
    const roots = (config.get().folders || []).map((f) => path.resolve(f).toLowerCase());
    let gameDir = dir && fs.existsSync(dir) ? dir : null;
    if (gameDir && roots.includes(path.resolve(gameDir).toLowerCase())) {
      gameDir = null;
      try {
        const t = g.type === 'lnk' && process.platform === 'win32' ? shell.readShortcutLink(g.target).target : null;
        if (t && fs.existsSync(t) && !roots.includes(path.resolve(path.dirname(t)).toLowerCase())) gameDir = path.dirname(t);
      } catch { /* sin destino */ }
    }
    const links = await findShortcuts({ dir: gameDir, name, steamAppId: g.steamAppId },
      { readLink: process.platform === 'win32' ? (f) => shell.readShortcutLink(f) : null, roots: config.get().folders || [] })
      .catch(() => []);
    const ov = config.get().overrides[id] || {};
    const current = ov.exe || (g.type === 'steam' ? null : g.target);
    const items = list.map((x) => ({ path: x.full, rel: path.relative(dir, x.full), size: 0, kind: 'exe' }));
    const seen = new Set(items.map((x) => x.path.toLowerCase()));
    // el acceso directo con el que ya se abre el juego no se repite
    if (g.target) seen.add(String(g.target).toLowerCase());
    const shortcutItems = links.filter((l) => !seen.has(l.path.toLowerCase()) || (current && l.path.toLowerCase() === current.toLowerCase()))
      .map((l) => ({ path: l.path, rel: l.label, size: 0, kind: 'shortcut' }));
    return {
      steam: g.type === 'steam',
      current,
      custom: !!ov.exe,
      list: [...items.slice(0, 1), ...shortcutItems, ...items.slice(1)]
    };
  });
  ipcMain.handle('set-exe', (_e, { id, exe }) => {
    config.update((c) => {
      c.overrides[id] = { ...(c.overrides[id] || {}) };
      if (exe) c.overrides[id].exe = exe; else delete c.overrides[id].exe;
    });
    return true;
  });
  ipcMain.handle('pick-exe', async (_e, id) => {
    const g = games.find((x) => x.id === id);
    const res = await dialog.showOpenDialog(win, {
      title: 'Elige el ejecutable del juego',
      defaultPath: g && (g.dir || path.dirname(g.target || '')),
      properties: ['openFile'],
      filters: [{ name: 'Ejecutables y accesos directos', extensions: ['exe', 'lnk', 'url', 'bat', 'cmd'] }]
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const exe = res.filePaths[0];
    config.update((c) => { c.overrides[id] = { ...(c.overrides[id] || {}), exe }; });
    return exe;
  });

  ipcMain.handle('open-meta-log', async () => {
    const f = metadata.logFile();
    if (!f || !fs.existsSync(f)) return false;
    await shell.openPath(f);
    return true;
  });
  ipcMain.handle('toggle-overlay', () => toggleOverlay());
  ipcMain.handle('play-stats', () => {
    const st = db.playStats();
    const live = current && !current.ended ? Date.now() - current.startedAt : 0;
    const names = new Map(games.map((g) => [g.id, publicGame(g).name]));
    return { ...st, totalMs: st.totalMs + live, weekMs: st.weekMs + live, top: st.top.map((t) => ({ ...t, name: names.get(t.id) || t.name })) };
  });
  ipcMain.handle('overlay-action', (_e, data) => overlayAction(data || {}));
  ipcMain.handle('overlay-state', () => overlayState());
  // la página de la barra (sin ventana) ya ha pintado la barra abierta
  ipcMain.on('overlay-rendered', (e) => {
    if (overlayOff && e.sender === overlayOff.webContents && inGameShown) {
      inGamePendingShow = true;
      overlayOff.webContents.invalidate(); // fuerza un fotograma nuevo
    }
  });

  ipcMain.handle('ingame-info', (_e, id) => {
    const g = games.find((x) => x.id === id);
    const dir = g ? gamectl.folderFor(g, withExeOverride(g).target, config.get().folders) : null;
    return {
      platform: ingame.supported() ? 'win32' : process.platform,
      available: ingame.available(),
      vulkan: ingame.vulkanAvailable(),
      enabled: inGameEnabled(id),
      antiCheat: antiCheatCheck() ? ingame.antiCheat(dir) : null,
      // tiene antitrampas pero el usuario desactivó la comprobación
      antiCheatIgnored: antiCheatCheck() ? null : ingame.antiCheat(dir),
      steam: !!(g && g.type === 'steam')
    };
  });

  ipcMain.handle('set-ingame', async (_e, id, on) => {
    const g = games.find((x) => x.id === id);
    if (!g) return { ok: false, message: 'Juego no encontrado' };
    if (on) {
      if (!ingame.supported()) return { ok: false, message: 'Solo funciona en Windows' };
      if (!ingame.available()) return { ok: false, message: 'Esta versión no trae el módulo de la barra dentro del juego' };
      const ac = antiCheatCheck() ? ingame.antiCheat(gamectl.folderFor(g, withExeOverride(g).target, config.get().folders)) : null;
      if (ac) return { ok: false, message: `Este juego usa ${ac}: meter algo dentro podría suponer un baneo` };
    }
    config.update((c) => {
      c.overrides[id] = { ...(c.overrides[id] || {}) };
      if (on) delete c.overrides[id].inGameBar; else c.overrides[id].inGameBar = false;
    });
    if (on) await ingame.registerVulkanLayer(dataDir()).catch(() => false);
    inGameLog(`"${g.name}": barra dentro del juego ${on ? 'activada' : 'desactivada'}`);
    return { ok: true, enabled: !!on };
  });

  ipcMain.handle('open-ingame-log', async () => {
    const f = inGameLogFile();
    if (!fs.existsSync(f)) inGameLog('Registro de la barra dentro del juego');
    return !(await shell.openPath(f));
  });

  ipcMain.handle('minimize', () => win && win.minimize());
  // el juego ya tiene ventana: Aurora se aparta y le pasa el foco
  ipcMain.handle('game-started', (_e, id) => {
    if (win) win.minimize();
    const c = current && current.id === id && !current.ended ? current : null;
    if (c) watchGameFocus(c).catch(() => {});
    return true;
  });
  // Desactivar la comprobación de antitrampas: solo tras confirmarlo (aviso de baneo)
  ipcMain.handle('set-anticheat-check', async (_e, on) => {
    if (!on) {
      const res = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Comprobación de antitrampas',
        message: '¿Desactivar la comprobación de antitrampas?',
        detail: 'Aurora podrá meter la barra dentro de juegos con antitrampas (EA Javelin, Easy Anti-Cheat, BattlEye, Vanguard…). '
          + 'Esos sistemas detectan cualquier programa que se mete en el juego aunque no sea una trampa: tu cuenta puede ser '
          + 'baneada de forma permanente, y en muchos de esos juegos ni siquiera funcionará porque el antitrampas lo bloquea.\n\n'
          + 'Hazlo solo con juegos sin partidas en línea o si aceptas el riesgo.',
        buttons: ['Cancelar', 'Desactivar igualmente'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      if (res.response !== 1) return { ok: false, enabled: true };
    }
    config.update((c) => { if (on) delete c.antiCheatCheck; else c.antiCheatCheck = false; });
    inGameLog(`comprobación de antitrampas ${on ? 'activada' : 'DESACTIVADA por el usuario'}`);
    return { ok: true, enabled: !!on };
  });
  ipcMain.handle('set-bar-focus', (_e, id, on) => {
    if (!games.some((g) => g.id === id)) return { ok: false, message: 'Juego no encontrado' };
    config.update((c) => {
      c.overrides[id] = { ...(c.overrides[id] || {}) };
      if (on) c.overrides[id].barFocus = true; else delete c.overrides[id].barFocus;
    });
    return { ok: true, enabled: !!on };
  });
  ipcMain.handle('quit', () => app.quit());
}

/**
 * Carpeta de imágenes descargadas. Antes era %APPDATA%\Aurora Launcher\cache, pero en
 * Windows esa es la misma carpeta que la caché del navegador interno (Cache), que
 * Chromium puede vaciar: las portadas y fondos desaparecían al reiniciar.
 */
function dataDir() {
  return path.join(app.getPath('userData'), 'Datos');
}

function migrateArtDir() {
  const oldArt = path.join(app.getPath('userData'), 'cache', 'art');
  const newArt = path.join(dataDir(), 'art');
  try {
    fs.mkdirSync(newArt, { recursive: true });
    if (fs.existsSync(oldArt)) {
      for (const f of fs.readdirSync(oldArt)) {
        try { fs.renameSync(path.join(oldArt, f), path.join(newArt, f)); } catch { /* ya no está */ }
      }
    }
    // las rutas guardadas en la base de datos apuntan a la carpeta nueva
    for (const col of ['cover', 'hero', 'logo', 'icon']) {
      db.run(`UPDATE game_info SET ${col} = REPLACE(${col}, ?, ?) WHERE ${col} LIKE ?`, [oldArt, newArt, `${oldArt}%`]);
    }
  } catch (e) {
    console.error('No se pudieron mover las imágenes:', e);
  }
}

function themeLog(msg) {
  try { fs.appendFileSync(path.join(dataDir(), 'temas.log'), `${new Date().toISOString()} ${msg}\r\n`); } catch { /* nada */ }
}

function dbFile() {
  return path.join(app.getPath('userData'), 'aurora.sqlite');
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.aurora.launcher'); // icono propio en la barra de tareas
  webcache.init({ dir: path.join(dataDir(), 'cache', 'web'), fetch: (u) => net.fetch(u) });
  protocol.handle('aurora-net', (req) => webcache.handle(req.url));
  protocol.handle('aurora-file', (req) => {
    const url = new URL(req.url);
    const encoded = url.pathname.replace(/^\//, '');
    const filePath = Buffer.from(encoded, 'base64url').toString('utf8');
    return net.fetch(pathToFileURL(filePath).toString());
  });

  await db.open(dbFile());
  migrateArtDir();
  metadata.init({
    fetch: (url, opts) => net.fetch(url, opts),
    artDir: path.join(dataDir(), 'art'),
    // qué se está buscando ahora mismo (se ve en la pantalla de carga y abajo a la derecha)
    step: (g, text) => { win && !win.isDestroyed() && win.webContents.send('meta-step', { id: g.id, name: g.name, step: text }); }
  });
  theme.init({ fetch: (url, opts) => net.fetch(url, opts), dir: path.join(dataDir(), 'temas') });
  registerIpc();
  createWindow();

  // Atajo global para abrir la barra rápida desde un juego (además del botón central del mando)
  globalShortcut.register('CommandOrControl+Alt+Home', toggleOverlay);

  // Mando leído desde aquí (XInput): funciona aunque el juego tenga el foco
  xinput.events.on('action', (act) => {
    if (act === 'guide') toggleOverlay();
    else if (overlayVisible()) { const wc = overlayWC(); wc && wc.send('overlay-pad', act); }
  });
  xinput.start();

  // capa de Vulkan registrada (la barra dentro del juego viene activada por defecto)
  if (ingame.supported() && ingame.available()) {
    ingame.registerVulkanLayer(dataDir()).catch(() => {});
  }
});

app.on('will-quit', () => {
  ingame.setVisible(false);
  globalShortcut.unregisterAll();
  xinput.stop();
  db.flush();
});
app.on('window-all-closed', () => app.quit());

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', bringToFront);
