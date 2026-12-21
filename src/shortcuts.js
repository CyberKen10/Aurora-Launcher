'use strict';

/**
 * Accesos directos de un juego (.lnk y .url) que se pueden elegir para abrirlo,
 * igual que un ejecutable. Se buscan:
 *  - dentro de la carpeta del juego;
 *  - en el Escritorio y en el menú Inicio (del usuario y de todos los usuarios),
 *    si apuntan a la carpeta del juego, abren su juego de Steam o se llaman como él.
 */

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { parseIni, norm } = require('./scanner');

// accesos directos que nunca son "el juego"
const SKIP = /uninstall|desinstal|unins\d|readme|l[eé]eme|manual|website|web site|support|soporte|soundtrack|eula|license|licencia|config|settings|redist|vcredist|directx|faq|help|ayuda/i;

async function readdirSafe(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
}

async function collect(dir, depth, out, limit = 600) {
  if (depth < 0 || out.length > limit) return;
  for (const e of await readdirSafe(dir)) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !/^(node_modules|\.git|__pycache__)$/i.test(e.name)) await collect(full, depth - 1, out, limit);
    } else if (/\.(lnk|url)$/i.test(e.name) && !SKIP.test(e.name)) {
      out.push(full);
    }
  }
}

/** Sitios del sistema donde suelen estar los accesos directos (Windows). */
function systemPlaces(desktopDir) {
  if (process.platform !== 'win32') return [];
  const env = process.env;
  const places = [];
  const add = (label, dir, depth) => { if (dir && fs.existsSync(dir)) places.push({ label, dir, depth }); };
  add('Escritorio', desktopDir || path.join(os.homedir(), 'Desktop'), 0);
  add('Escritorio público', env.PUBLIC && path.join(env.PUBLIC, 'Desktop'), 0);
  add('Menú Inicio', env.APPDATA && path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 2);
  add('Menú Inicio', env.ProgramData && path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 2);
  return places;
}

const inside = (file, dir) => {
  if (!file || !dir) return false;
  const f = path.resolve(file).toLowerCase();
  const d = path.resolve(dir).toLowerCase().replace(/[\\/]+$/, '');
  return f === d || f.startsWith(d + path.sep) || f.startsWith(d + '/');
};

/**
 * Lee a dónde apunta un acceso directo: { target } para .lnk, { url } para .url.
 * readLink es shell.readShortcutLink de Electron (solo Windows).
 */
async function describe(file, readLink) {
  if (/\.url$/i.test(file)) {
    try {
      const ini = parseIni(await fsp.readFile(file, 'utf8'));
      return { url: ini.url || null };
    } catch { return {}; }
  }
  try { return readLink ? { target: readLink(file).target || null } : {}; } catch { return {}; }
}

/**
 * Accesos directos del juego: [{ path, label, score }], los mejores primero.
 *   game: { dir, name, steamAppId }
 */
async function findShortcuts(game, { readLink, desktopDir } = {}) {
  const found = new Map();
  const want = norm(game.name);
  const add = (file, label, score) => {
    const key = path.resolve(file).toLowerCase();
    if (!found.has(key) || found.get(key).score < score) found.set(key, { path: file, label, score });
  };
  const nameMatch = (file) => {
    const n = norm(path.basename(file));
    if (!want || want.length < 3 || n.length < 3) return 0;
    if (n === want) return 2;
    return n.includes(want) || want.includes(n) ? 1 : 0;
  };

  // 1) dentro de la carpeta del juego
  if (game.dir && fs.existsSync(game.dir)) {
    const list = [];
    await collect(game.dir, 2, list, 200);
    for (const f of list) add(f, path.relative(game.dir, f), 40 + nameMatch(f) * 10);
  }

  // 2) Escritorio y menú Inicio
  for (const place of systemPlaces(desktopDir)) {
    const list = [];
    await collect(place.dir, place.depth, list);
    for (const f of list) {
      const byName = nameMatch(f);
      const d = await describe(f, readLink);
      const toFolder = d.target && game.dir && inside(d.target, game.dir);
      const steamId = d.url && (d.url.match(/^steam:\/\/rungameid\/(\d+)/i) || [])[1];
      const toSteam = !!(steamId && game.steamAppId && String(steamId) === String(game.steamAppId));
      // un acceso de Steam/Epic de OTRO juego no vale aunque el nombre se parezca
      if (steamId && game.steamAppId && !toSteam) continue;
      if (!toFolder && !toSteam && byName < 2 && !(byName === 1 && (d.url || d.target))) continue;
      if (!toFolder && !toSteam && byName < 1) continue;
      const score = (toFolder || toSteam ? 60 : 20) + byName * 10;
      add(f, `Acceso directo (${place.label}): ${path.basename(f).replace(/\.(lnk|url)$/i, '')}`, score);
    }
  }
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, 10);
}

module.exports = { findShortcuts };
