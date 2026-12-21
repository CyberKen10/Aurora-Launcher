'use strict';

/**
 * Escanea carpetas de juegos y devuelve una lista de juegos.
 *
 * Reconoce:
 *  - Subcarpetas con un .exe dentro (elige el ejecutable más probable).
 *  - Accesos directos (.lnk) y accesos de Internet (.url, p. ej. de Steam/Epic) sueltos en la carpeta.
 *  - Bibliotecas de Steam (steamapps/common): usa los appmanifest para el nombre
 *    y el AppID, y se lanzan a través de Steam.
 *
 * Imágenes: busca portada/fondo/logo dentro de la carpeta del juego
 * (cover.jpg, hero.jpg, logo.png...), junto al acceso directo (Juego.jpg)
 * o en una carpeta "covers" dentro de la carpeta de la biblioteca.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];

const EXE_BLACKLIST = /(unins|uninst|setup|install|redist|vcredist|vc_redist|dxsetup|directx|crash|report|helper|updater|^update|cefprocess|webhelper|easyanticheat|eac_|battleye|beservice|be_service|dotnet|prereq|unitycrashhandler|ue4prereq|ue5prereq|notification|dedicated|server|benchmark|editor|devtool|activation|register|touchup|cleanup|quicksfv|dxwebsetup|oalinst|physx|7z|7za|unzip|dowser|ffmpeg|python|cmd\.exe)/i;

const DIR_BLACKLIST = /^(_commonredist|commonredist|redist|redistributables?|directx|__installer|installer|support|dotnet|vcredist|_redist|prereqs?|easyanticheat|battleye|engine|crashreport|crashreportclient|tools|sdk|mods?|saves?|screenshots|logs?|movies|videos|localization|__macosx)$/i;

// Solo nombres que nadie usa por casualidad: muchos juegos y emuladores traen
// imágenes internas llamadas icon, bg, splash, header o title que no son su portada.
const COVER_NAMES = ['cover', 'poster', 'boxart', 'portada', 'caratula', 'aurora-cover'];
const HERO_NAMES = ['hero', 'keyart', 'fanart', 'fondo', 'aurora-hero'];
const LOGO_NAMES = ['clearlogo', 'aurora-logo'];

function idFor(p) {
  return crypto.createHash('sha1').update(p.toLowerCase()).digest('hex').slice(0, 12);
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/\.(exe|lnk|url)$/i, '').replace(/[^a-z0-9]/g, '');
}

function prettyName(s) {
  return String(s)
    .replace(/\.(exe|lnk|url)$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function readdirSafe(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function statSafe(p) {
  try {
    return await fsp.stat(p);
  } catch {
    return null;
  }
}

/** Todos los .exe de la carpeta del juego, del que más pinta tiene de ser el juego al que menos. */
async function listExes(gameDir, folderName) {
  const candidates = [];
  const want = norm(folderName);
  let visited = 0;

  async function walk(dir, depth) {
    if (depth > 3 || visited > 4000) return;
    const entries = await readdirSafe(dir);
    for (const e of entries) {
      visited++;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!DIR_BLACKLIST.test(e.name)) await walk(full, depth + 1);
      } else if (e.isFile() && /\.exe$/i.test(e.name)) {
        const st = await statSafe(full);
        if (!st || st.size < 40 * 1024) continue;
        const n = norm(e.name);
        let score = Math.log10(st.size) * 4;
        if (n === want) score += 60;
        else if (want && (n.includes(want) || want.includes(n)) && n.length > 2) score += 35;
        // el .exe de la raíz suele ser el que arranca bien el juego (p. ej. Unreal
        // Engine: el de la raíz abre Binaries\Win64\*-Shipping.exe con los parámetros correctos)
        if (depth === 0) score += 12;
        if (/launcher/i.test(e.name)) score -= 8;
        if (/x86|32/i.test(e.name) && candidates.some((c) => !/x86|32/i.test(c.name))) score -= 4;
        if (EXE_BLACKLIST.test(e.name)) score -= 120;
        score -= depth * 9;
        candidates.push({ full, name: e.name, score });
      }
    }
  }

  await walk(gameDir, 0);
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/** Busca el .exe con más pinta de ser el juego dentro de una carpeta. */
async function findBestExe(gameDir, folderName) {
  const best = (await listExes(gameDir, folderName))[0];
  return best && best.score > -60 ? best.full : null;
}

// accesos directos que nunca son el juego
const SHORTCUT_SKIP = /uninstall|desinstal|unins\d|readme|l[eé]eme|manual|website|web site|support|soporte|soundtrack|eula|license|licencia|config|settings|redist|vcredist|directx|faq|help|ayuda/i;

/**
 * Carpeta de juego sin .exe: busca un acceso directo (.lnk o .url) que lo abra
 * (en la carpeta o una subcarpeta). Prefiere el que se llama como la carpeta.
 */
async function findBestShortcut(dir, folderName) {
  const want = norm(folderName);
  const found = [];
  async function walk(d, depth) {
    for (const e of await readdirSafe(d)) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth < 1 && !DIR_BLACKLIST.test(e.name)) await walk(full, depth + 1);
      } else if (e.isFile() && /\.(lnk|url)$/i.test(e.name) && !SHORTCUT_SKIP.test(e.name)) {
        const n = norm(e.name);
        let score = -depth * 10;
        if (n === want) score += 30;
        else if (want && n.length > 2 && (n.includes(want) || want.includes(n))) score += 15;
        if (/launcher/i.test(e.name)) score -= 3;
        found.push({ full, score });
      }
    }
  }
  await walk(dir, 0);
  found.sort((a, b) => b.score - a.score);
  return found.length ? found[0].full : null;
}

/** Juego que se abre con un acceso directo de su carpeta. */
async function shortcutGame(link, dir, root, lib, name) {
  const ext = path.extname(link).toLowerCase();
  const art = await findArt(dir);
  const game = {
    id: idFor(dir),
    name,
    type: ext.slice(1),
    target: link,
    dir,
    cwd: dir,
    iconPath: link,
    cover: lib.cover || art.cover,
    hero: lib.hero || art.hero,
    logo: lib.logo || art.logo,
    source: root
  };
  if (ext === '.url') {
    try {
      const ini = parseIni(await fsp.readFile(link, 'utf8'));
      game.url = ini.url || null;
      const m = game.url && game.url.match(/^steam:\/\/rungameid\/(\d+)/i);
      if (m) { game.type = 'steam'; game.steamAppId = m[1]; }
      if (ini.iconfile && fs.existsSync(ini.iconfile)) game.iconPath = ini.iconfile;
    } catch { /* ignorar */ }
  }
  return game;
}

/** Busca imágenes con nombres conocidos dentro de una carpeta (nivel 0 y 1). */
async function findArt(dir) {
  const art = { cover: null, hero: null, logo: null };
  const dirs = [dir];
  for (const e of await readdirSafe(dir)) {
    if (e.isDirectory() && /^(artwork|covers?|_aurora|aurora)$/i.test(e.name)) dirs.push(path.join(dir, e.name));
  }
  for (const d of dirs) {
    for (const e of await readdirSafe(d)) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!IMAGE_EXT.includes(ext)) continue;
      const base = path.basename(e.name, ext).toLowerCase();
      const full = path.join(d, e.name);
      // imágenes muy pequeñas (iconos de 32-64 px, texturas) no sirven de portada ni de fondo
      const st = await statSafe(full);
      if (!st || st.size < 20 * 1024) continue;
      if (!art.cover && COVER_NAMES.includes(base)) art.cover = full;
      else if (!art.hero && HERO_NAMES.includes(base)) art.hero = full;
      else if (!art.logo && LOGO_NAMES.includes(base)) art.logo = full;
    }
  }
  return art;
}

/** Imágenes en <biblioteca>/covers/<Nombre>.jpg y <Nombre>-hero.jpg */
async function libraryCovers(root) {
  const map = new Map();
  for (const sub of ['covers', 'Covers', '_covers', 'portadas']) {
    const dir = path.join(root, sub);
    for (const e of await readdirSafe(dir)) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!IMAGE_EXT.includes(ext)) continue;
      let base = path.basename(e.name, ext);
      let kind = 'cover';
      const m = base.match(/^(.*?)[\s_-]+(hero|background|bg|fondo|logo)$/i);
      if (m) {
        base = m[1];
        kind = /logo/i.test(m[2]) ? 'logo' : 'hero';
      }
      const key = norm(base);
      const entry = map.get(key) || {};
      if (!entry[kind]) entry[kind] = path.join(dir, e.name);
      map.set(key, entry);
    }
  }
  return map;
}

function parseIni(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([^=;#\[]+?)\s*=\s*(.*)\s*$/);
    if (m) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}

function parseAcf(text) {
  const get = (k) => {
    const m = text.match(new RegExp(`"${k}"\\s+"([^"]*)"`, 'i'));
    return m ? m[1] : null;
  };
  return { appid: get('appid'), name: get('name'), installdir: get('installdir') };
}

/** Si la carpeta es (o contiene) una biblioteca de Steam, devuelve rutas útiles. */
async function steamLayout(root) {
  const base = path.basename(root).toLowerCase();
  const parent = path.dirname(root);
  if (base === 'common' && path.basename(parent).toLowerCase() === 'steamapps') {
    return { common: root, steamapps: parent };
  }
  if (base === 'steamapps' && (await statSafe(path.join(root, 'common')))) {
    return { common: path.join(root, 'common'), steamapps: root };
  }
  if (await statSafe(path.join(root, 'steamapps', 'common'))) {
    return { common: path.join(root, 'steamapps', 'common'), steamapps: path.join(root, 'steamapps') };
  }
  return null;
}

async function steamManifests(steamapps) {
  const byDir = new Map();
  for (const e of await readdirSafe(steamapps)) {
    if (!e.isFile() || !/^appmanifest_\d+\.acf$/i.test(e.name)) continue;
    try {
      const info = parseAcf(await fsp.readFile(path.join(steamapps, e.name), 'utf8'));
      if (info.installdir) byDir.set(info.installdir.toLowerCase(), info);
    } catch { /* ignorar */ }
  }
  return byDir;
}

// AppIDs de Steam que no son juegos (runtimes, redistribuibles, herramientas)
const STEAM_NON_GAMES = new Set(['228980', '1070560', '1391110', '1628350', '1493710', '2180100', '1826330', '250820', '1161040']);

async function scanFolder(root) {
  const results = [];
  const covers = await libraryCovers(root);
  const coverFor = (name) => covers.get(norm(name)) || {};

  const steam = await steamLayout(root);
  if (steam) {
    const manifests = await steamManifests(steam.steamapps);
    for (const e of await readdirSafe(steam.common)) {
      if (!e.isDirectory()) continue;
      const dir = path.join(steam.common, e.name);
      const info = manifests.get(e.name.toLowerCase());
      if (info && STEAM_NON_GAMES.has(info.appid)) continue;
      if (/steamworks shared|steamvr|proton|steam linux runtime/i.test(e.name)) continue;
      const exe = await findBestExe(dir, e.name);
      if (!info && !exe) continue;
      const art = await findArt(dir);
      const lib = coverFor(info ? info.name : e.name);
      const name = (info && info.name) || prettyName(e.name);
      results.push({
        id: idFor(dir),
        name,
        type: info ? 'steam' : 'exe',
        steamAppId: info ? info.appid : null,
        target: exe || dir,
        dir,
        cwd: exe ? path.dirname(exe) : dir,
        iconPath: exe,
        cover: lib.cover || art.cover,
        hero: lib.hero || art.hero,
        logo: lib.logo || art.logo,
        source: root
      });
    }
    return results;
  }

  for (const e of await readdirSafe(root)) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) {
      if (/^(covers|_covers|portadas)$/i.test(e.name)) continue;
      const exe = await findBestExe(full, e.name);
      if (!exe) {
        // carpeta sin .exe pero con un acceso directo al juego: ese acceso es el "ejecutable"
        const link = await findBestShortcut(full, e.name);
        if (link) results.push(await shortcutGame(link, full, root, coverFor(e.name), prettyName(e.name)));
        continue;
      }
      const art = await findArt(full);
      const lib = coverFor(e.name);
      results.push({
        id: idFor(full),
        name: prettyName(e.name),
        type: 'exe',
        target: exe,
        dir: full,
        cwd: path.dirname(exe),
        iconPath: exe,
        cover: lib.cover || art.cover,
        hero: lib.hero || art.hero,
        logo: lib.logo || art.logo,
        source: root
      });
    } else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (!['.exe', '.lnk', '.url'].includes(ext)) continue;
      if (ext === '.exe' && EXE_BLACKLIST.test(e.name)) continue;
      const baseName = path.basename(e.name, ext);
      const game = {
        id: idFor(full),
        name: prettyName(baseName),
        type: ext.slice(1),
        target: full,
        cwd: root,
        iconPath: full,
        source: root
      };
      if (ext === '.url') {
        try {
          const ini = parseIni(await fsp.readFile(full, 'utf8'));
          game.url = ini.url || null;
          const m = game.url && game.url.match(/^steam:\/\/rungameid\/(\d+)/i);
          if (m) {
            game.type = 'steam';
            game.steamAppId = m[1];
          }
          if (ini.iconfile && fs.existsSync(ini.iconfile)) game.iconPath = ini.iconfile;
        } catch { /* ignorar */ }
      }
      // Imágenes al lado del acceso directo: "Juego.jpg", "Juego-hero.jpg", "Juego-logo.png"
      for (const imgExt of IMAGE_EXT) {
        const side = (suffix) => path.join(root, baseName + suffix + imgExt);
        if (!game.cover && fs.existsSync(side(''))) game.cover = side('');
        if (!game.hero && fs.existsSync(side('-hero'))) game.hero = side('-hero');
        if (!game.logo && fs.existsSync(side('-logo'))) game.logo = side('-logo');
      }
      const lib = coverFor(baseName);
      game.cover = lib.cover || game.cover || null;
      game.hero = lib.hero || game.hero || null;
      game.logo = lib.logo || game.logo || null;
      results.push(game);
    }
  }
  return results;
}

async function scanLibrary(folders) {
  const all = [];
  const seen = new Set();
  for (const f of folders || []) {
    if (!(await statSafe(f))) continue;
    for (const g of await scanFolder(f)) {
      const key = g.steamAppId ? `steam:${g.steamAppId}` : g.id;
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(g);
    }
  }
  all.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  return all;
}

module.exports = { scanLibrary, findBestExe, listExes, parseAcf, parseIni, norm };
