'use strict';

/*
 * Música de cada juego (el "main theme" que suena al seleccionarlo).
 *
 * Por orden:
 *   1. La que elegiste tú desde el menú del juego (config.overrides[id].theme).
 *   2. Un archivo en la carpeta del juego llamado theme / main theme / music /
 *      soundtrack / ost / tema / musica (mp3, ogg, m4a, opus, flac, wav, webm).
 *   3. Deezer: el fragmento oficial de 30 segundos del tema principal, sacado
 *      de la banda sonora oficial del juego (API pública, sin clave ni cuenta).
 *      La primera vez se descarga y se guarda en Datos\temas\deezer\<juego>.mp3:
 *      a partir de ahí suena desde el disco, también sin internet.
 *
 * No se usa YouTube ni webs que suben bandas sonoras sin permiso.
 */

const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

// cuántas peticiones a Deezer salieron bien o mal en esta búsqueda (para no tomar
// "sin internet" o un fallo de Deezer por "no hay música")
const searchStats = new AsyncLocalStorage();

const EXT = ['.mp3', '.ogg', '.m4a', '.opus', '.flac', '.wav', '.webm', '.aac', '.mp4'];
const NAME_RE = /^(main[ _-]?theme|theme|music|musica|música|soundtrack|ost|tema|bso|menu[ _-]?music)([ _-].*)?$/i;
const DEEZER = 'https://api.deezer.com';
const RETRY_NONE_MS = 7 * 24 * 3600 * 1000;

let fetchImpl = null;
let cacheDir = null;
let picks = null;                 // id → { track, skip, at } | { none: true, at }
const inflight = new Map();
const previews = new Map();       // trackId → { url, exp }

function init({ fetch, dir }) {
  fetchImpl = fetch;
  cacheDir = dir;
  // versiones anteriores guardaban aquí el audio de los tráileres: ya no se usa
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/\.(m4a|webm|mp4|none|part)$/i.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch { /* la carpeta aún no existe */ }
}

const isAudio = (f) => EXT.includes(path.extname(f).toLowerCase());

/** Busca un archivo de música propio en la carpeta del juego (y en _aurora / aurora). */
function localTheme(dir) {
  if (!dir) return null;
  for (const sub of ['', '_aurora', 'aurora', 'Aurora']) {
    const d = sub ? path.join(dir, sub) : dir;
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    const hits = list
      .filter((e) => e.isFile() && isAudio(e.name) && NAME_RE.test(path.basename(e.name, path.extname(e.name))))
      .map((e) => e.name)
      .sort((a, b) => a.length - b.length);
    if (hits.length) return path.join(d, hits[0]);
  }
  return null;
}

// ------------------------------------------------------------------
// Lo elegido para cada juego (Datos\temas\deezer.json)
// ------------------------------------------------------------------

function picksFile() { return cacheDir ? path.join(cacheDir, 'deezer.json') : null; }

function loadPicks() {
  if (picks) return picks;
  try { picks = JSON.parse(fs.readFileSync(picksFile(), 'utf8')) || {}; } catch { picks = {}; }
  return picks;
}

function savePicks() {
  if (!cacheDir) return;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(picksFile(), JSON.stringify(picks || {}, null, 1));
  } catch { /* no pasa nada */ }
}

// ------------------------------------------------------------------
// Búsqueda en Deezer
// ------------------------------------------------------------------

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '') // NFKD: "Ⅲ" → "III"
    .replace(/[™®©]/g, '')
    .replace(/\b(the|game of the year|goty|definitive|complete|edition|remastered|deluxe|enhanced|directors cut)\b/g, '')
    .replace(/\biii\b/g, '3').replace(/\bii\b/g, '2').replace(/\biv\b/g, '4')
    .replace(/[^a-z0-9]/g, '');
}

// versiones de fans, covers, etc.: nunca son la banda sonora original
const NOT_ORIGINAL = /\b(piano|lo-?fi|metal|rock version|cover|covers|remix|remixes|tribute|rap|8[- ]?bit|chiptune|orchestral arrangement|arrangement|arranged|acapp?ella|medley|type beat|inspired|lullab|ambience|ambient version|karaoke|instrumental version|epic version|guitar|violin|jazz|funk|trap|phonk|live at|concert|big band|sleep|relax|study|ttrpg|tabletop|board game|musical)\b|no copyright/i;
const SOUNDTRACK_WORDS = /\b(original (game |video game )?(soundtrack|score|sound ?track)|official soundtrack|soundtrack|ost|o\.s\.t\.?|original score|score|game music|music)\b/i;

/**
 * Lo que queda del nombre del disco al quitar "(Original Soundtrack)", "OST",
 * "The Music of", "- Volume Alpha"… Tiene que coincidir con el nombre del juego.
 */
function albumCore(title) {
  return String(title || '')
    .replace(/[([][^)\]]*(soundtrack|ost|score|music|sound ?track|banda sonora|bso)[^)\]]*[)\]]/gi, ' ')
    .replace(/^\s*(the )?(music|songs|soundtrack) (of|from)( the)?\s+/i, '')
    .replace(/[-–:]\s*(vol(ume)?\.?\s*\w+)\s*$/i, '')
    .replace(/\s+[-–:]?\s*(original (game |video game )?(soundtrack|score|sound ?track)|official soundtrack|soundtrack|ost|original score|game music)\s*$/i, '')
    .trim();
}

function albumMatches(album, names) {
  const t = album.title || '';
  if (NOT_ORIGINAL.test(t) || NOT_ORIGINAL.test((album.artist && album.artist.name) || '')) return false;
  const core = norm(albumCore(t));
  if (!core || !names.some((n) => n === core)) return false;
  // un single de 1 canción con el nombre del juego suele ser de un fan; la BSO trae varias
  return SOUNDTRACK_WORDS.test(t) || (album.nb_tracks || 0) >= 6;
}

const MAIN = /\b(main theme|main title|title theme|title screen|theme song|opening|main menu|menu theme|menu)\b/i;
const START = /\b(intro(duction)?|prologue|overture)\b/i;
const MINOR = /\b(jingle|fanfare|game over|victory|ending|credits|sfx|stinger|short|loop|ambience|ambient|remix|version|demo)\b/i;

function trackScore(t, names) {
  const title = t.title || '';
  let s = 0;
  if (MAIN.test(title)) s += 6;
  else if (START.test(title)) s += 3;
  if (/\btheme\b/i.test(title)) s += 3;
  // la pista que se llama como el juego suele ser EL tema principal
  if (names.includes(norm(title.replace(/\b(main )?theme\b/i, '').replace(/\(.*?\)/g, '')))) s += 8;
  if (MINOR.test(title)) s -= 4;
  if ((t.duration || 0) < 45) s -= 5;
  // lo más escuchado suele ser el tema principal
  s += Math.min(4, Math.log10(Math.max(1, t.rank || 1)) - 2);
  return s;
}

async function getJson(url) {
  const st = searchStats.getStore();
  try {
    let signal;
    try { signal = AbortSignal.timeout(20000); } catch { /* sin límite */ }
    const res = await fetchImpl(url, signal ? { signal } : undefined);
    if (!res.ok) throw new Error(`Deezer respondió con un error (HTTP ${res.status})`);
    const d = await res.json();
    if (d && d.error) {
      const quota = d.error.code === 4 || /quota/i.test(d.error.message || '');
      throw new Error(quota ? 'Deezer pide esperar unos segundos (demasiadas búsquedas seguidas)' : `Deezer: ${d.error.message || 'error'}`);
    }
    if (st) st.ok++;
    return d;
  } catch (err) {
    if (st) { st.err++; st.last = err; }
    throw err;
  }
}

/** ¿El error es por no tener conexión? */
function isOffline(err) {
  return /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK|ERR_CONNECTION|ERR_ADDRESS_UNREACHABLE|ERR_PROXY|ERR_TIMED_OUT|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|offline|aborted|timeout/i.test(String((err && (err.message || err.code)) || err));
}

// ------------------------------------------------------------------
// Sin banda sonora oficial: versiones de fans (o el tema de la saga)
// ------------------------------------------------------------------

// basura que nunca vale: memes, bases de rap, tonos de llamada, versiones aceleradas…
const JUNK = /type beat|no copyright|ringtone|\bmeme\b|reaction|nightcore|sped up|slowed|reverb|\brap\b|\bdiss\b|walkout|mixtape|karaoke|\bphonk\b|\btrap\b/i;
// tiene que parecer el tema de un juego, no una canción cualquiera que se llama igual
const THEMEY = /\b(theme|main|title|opening|menu|ost|o\.s\.t|soundtrack|score|intro)\b|\bfrom ["“']/i;
// versiones de fan "bonitas" (mejor) y "raras" (peor)
const NICE = /\b(orchestral|orchestra|epic|piano|symphonic|cinematic|arrangement|cover)\b/i;
const ODD = /\b(lo-?fi|sleep|8[- ]?bit|chiptune|metal|remix|funk|jazz|relax|study|ambient)\b/i;

function fanScore(t, name) {
  const title = `${t.title || ''} ${(t.album && t.album.title) || ''}`;
  let s = 0;
  if (/\bmain theme\b/i.test(title)) s += 6;
  else if (/\b(title|opening|menu) (theme|screen|music)?\b/i.test(title)) s += 4;
  else if (/\btheme\b/i.test(title)) s += 2;
  if (NICE.test(title)) s += 1;
  if (ODD.test(title)) s -= 3;
  if (/\b(boss|battle|fight|vs\.?)\b/i.test(t.title || '')) s -= 1;
  if ((t.duration || 0) < 45) s -= 4;
  if (norm(t.title).startsWith(name)) s += 1;
  s += Math.min(4, Math.log10(Math.max(1, t.rank || 1)) - 2);
  return s;
}

/** Versiones de fans (o de la banda sonora de la saga) cuando no hay BSO oficial. */
async function fanCandidates(gameNames, kind) {
  const out = new Map();
  for (const n of gameNames.filter(Boolean)) {
    const name = norm(n);
    if (name.length < 3) continue;
    for (const q of [`${n} main theme`, `${n} theme`, n]) {
      const d = await getJson(`${DEEZER}/search?q=${encodeURIComponent(q)}&limit=40`);
      for (const t of (d && d.data) || []) {
        if (!t.readable || !t.preview || out.has(t.id)) continue;
        const text = `${t.title || ''} ${(t.album && t.album.title) || ''}`;
        // el nombre completo del juego tiene que estar en la canción o en el disco
        if (!norm(text).includes(name) || JUNK.test(text) || JUNK.test((t.artist && t.artist.name) || '')) continue;
        if (!THEMEY.test(text)) continue;
        const official = t.album && albumMatches({ ...t.album, nb_tracks: 6 }, [name]) && !NOT_ORIGINAL.test(text);
        out.set(t.id, {
          id: t.id, title: t.title, artist: (t.artist && t.artist.name) || '', album: (t.album && t.album.title) || '', link: t.link,
          kind: official ? (kind === 'saga' ? 'saga' : 'official') : 'fan',
          score: fanScore(t, name) + (official ? 3 : 0)
        });
      }
      if (out.size >= 3) break;
    }
    // sencillos y EPs con el tema ("Main Menu (From 'X')", "X - Main Theme"…): el buscador
    // de canciones de Deezer no siempre los devuelve, el de discos sí
    for (const t of await singleTracks(n, name, kind)) if (!out.has(t.id)) out.set(t.id, t);
    if (out.size) break;
  }
  return [...out.values()].sort((x, y) => y.score - x.score);
}

async function singleTracks(n, name, kind) {
  const d = await getJson(`${DEEZER}/search/album?q=${encodeURIComponent(n)}&limit=25`).catch(() => null);
  const albums = ((d && d.data) || []).filter((a) => {
    const at = a.title || '';
    if (JUNK.test(at) || JUNK.test((a.artist && a.artist.name) || '') || (a.nb_tracks || 0) > 12) return false;
    const nt = norm(at);
    if (!nt.includes(name)) return false;
    // "Main Menu (From 'Overcooked!…')" o "Overcooked - Penne For Your Thoughts"
    return THEMEY.test(at) || (nt.startsWith(name) && nt !== name && /\s[-–—]\s|:\s/.test(at));
  }).slice(0, 3);
  const out = [];
  for (const a of albums) {
    const tr = await getJson(`${DEEZER}/album/${a.id}/tracks?limit=12`).catch(() => null);
    for (const t of (tr && tr.data) || []) {
      if (!t.readable || !t.preview || (t.duration || 0) < 45) continue;
      const text = `${t.title || ''} ${a.title}`;
      if (JUNK.test(text)) continue;
      const fan = NOT_ORIGINAL.test(text) || NICE.test(text) || ODD.test(text);
      out.push({
        id: t.id, title: t.title, artist: (t.artist && t.artist.name) || (a.artist && a.artist.name) || '', album: a.title, link: t.link,
        // sin pistas de que sea de fan: no se le pone etiqueta (suelen ser del compositor)
        kind: fan ? 'fan' : kind === 'saga' ? 'saga' : 'single',
        score: fanScore({ ...t, album: { title: a.title } }, name) + (fan ? 0 : 2)
      });
    }
  }
  return out;
}

/** Nombre de la saga: "Naruto: The Broken Bond" → "Naruto", "Halo 3 - ODST" → "Halo 3",
 *  "Overcooked! All You Can Eat" → "Overcooked". */
function sagaName(n) {
  const m = /^(.{3,}?)\s*(?::|\s[-–—]\s|!\s+(?=\S))/.exec(String(n || ''));
  return m ? m[1].trim() : null;
}

/** Candidatas: la BSO oficial; si no hay, versiones de fans; si tampoco, el tema de la saga. */
async function deezerCandidates(gameNames, log, step = () => {}) {
  const official = await officialCandidates(gameNames, log);
  if (official.length) return official;
  step('No tiene banda sonora oficial: buscando sencillos y versiones de fans');
  let fan = await fanCandidates(gameNames, 'fan');
  if (!fan.length) {
    const sagas = [...new Set(gameNames.map(sagaName).filter(Boolean))];
    if (sagas.length) {
      step(`Buscando el tema de la saga (${sagas[0]})`);
      fan = await fanCandidates(sagas, 'saga');
    }
  }
  if (fan[0]) log(`Deezer (sin BSO oficial): "${fan[0].title}" de ${fan[0].artist} [${{ fan: 'versión de fan', saga: 'tema de la saga', single: 'sencillo' }[fan[0].kind] || 'oficial'}] (de ${fan.length})`);
  return fan;
}

/** Canciones candidatas (la mejor primero) de las bandas sonoras oficiales del juego. */
async function officialCandidates(gameNames, log) {
  const names = [...new Set(gameNames.map(norm).filter(Boolean))];
  const queries = [];
  for (const n of gameNames.filter(Boolean)) queries.push(`${n} soundtrack`, n);
  const albums = new Map();
  for (const q of [...new Set(queries)].slice(0, 4)) {
    const d = await getJson(`${DEEZER}/search/album?q=${encodeURIComponent(q)}&limit=25`);
    for (const a of (d && d.data) || []) if (!albums.has(a.id) && albumMatches(a, names)) albums.set(a.id, a);
    if (albums.size) break;
  }
  if (!albums.size) return [];
  // el disco principal antes que DLC / expansiones (más canciones = disco completo)
  const list = [...albums.values()].sort((a, b) => (b.nb_tracks || 0) - (a.nb_tracks || 0)).slice(0, 2);
  const out = [];
  for (const a of list) {
    const d = await getJson(`${DEEZER}/album/${a.id}/tracks?limit=200`);
    for (const t of (d && d.data) || []) {
      if (!t.readable || !t.preview) continue;
      out.push({ id: t.id, title: t.title, artist: (t.artist && t.artist.name) || (a.artist && a.artist.name) || '', album: a.title, link: t.link, kind: 'official', score: trackScore(t, names) + (a === list[0] ? 1 : 0) });
    }
  }
  out.sort((x, y) => y.score - x.score);
  if (out[0]) log(`Deezer: "${out[0].title}" de "${out[0].album}" (de ${out.length} canciones)`);
  return out;
}

/** Enlace del fragmento de 30 s (caduca: se pide de nuevo cuando hace falta). */
async function previewUrl(trackId) {
  const c = previews.get(trackId);
  if (c && c.exp - 120 > Date.now() / 1000) return c.url;
  const t = await getJson(`${DEEZER}/track/${trackId}`);
  if (!t || !t.preview) return null;
  const m = /exp=(\d+)/.exec(t.preview);
  previews.set(trackId, { url: t.preview, exp: m ? Number(m[1]) : Date.now() / 1000 + 1800 });
  return t.preview;
}

/** Archivo guardado de la canción de Deezer de un juego. */
function savedFile(gameId, trackId) {
  return path.join(cacheDir, 'deezer', `${String(gameId).replace(/[^\w.-]/g, '_')}-${trackId}.mp3`);
}

/** Borra las canciones guardadas de un juego (menos keep). */
function dropSaved(gameId, keep) {
  const dir = path.join(cacheDir, 'deezer');
  const prefix = `${String(gameId).replace(/[^\w.-]/g, '_')}-`;
  try {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (f.startsWith(prefix) && full !== keep && /^\d+\.mp3(\.part)?$/.test(f.slice(prefix.length))) fs.rmSync(full, { force: true });
    }
  } catch { /* nada guardado */ }
}

/** Descarga el fragmento una vez y lo deja en el disco. */
async function saveTrack(gameId, trackId) {
  const file = savedFile(gameId, trackId);
  if (fs.existsSync(file)) return file;
  const url = await previewUrl(trackId);
  if (!url) return null;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar la canción`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 10000) throw new Error('la canción descargada está vacía');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.part`, buf);
  fs.renameSync(`${file}.part`, file);
  dropSaved(gameId, file);
  return file;
}

/** Elige (o recuerda) la canción de Deezer del juego. skipCurrent: "Probar otra". */
async function pickDeezer(game, names, { log, step, skipCurrent = false }) {
  const all = loadPicks();
  let p = all[game.id];
  if (p && p.track && !skipCurrent) return p.track;
  // (v3: desde que se buscan también sencillos; los "no hay" anteriores se vuelven a mirar)
  if (p && p.none && p.v === 3 && !skipCurrent && Date.now() - p.at < RETRY_NONE_MS) return { none: true, at: p.at };
  step('Buscando su banda sonora en Deezer');
  const stats = { ok: 0, err: 0, last: null };
  const cands = await searchStats.run(stats, () => deezerCandidates(names, log, step));
  // algo falló por el camino: no se sabe si de verdad no hay, así que no se apunta
  if (!cands.length && stats.err) throw stats.last || new Error('Deezer no respondió');
  if (!cands.length) {
    log(`tema de "${names[0]}": Deezer no tiene su banda sonora ni versiones de fans`);
    all[game.id] = { none: true, v: 3, at: Date.now() };
    savePicks();
    return { none: true, at: Date.now(), fresh: true };
  }
  const skip = new Set((p && p.skip) || []);
  if (skipCurrent && p && p.track) skip.add(p.track.id);
  let next = cands.find((c) => !skip.has(c.id));
  let wrapped = false;
  if (!next) { skip.clear(); next = cands[0]; wrapped = true; } // ya se probaron todas: vuelta a empezar
  const track = { id: next.id, title: next.title, artist: next.artist, album: next.album, link: next.link, kind: next.kind || 'official' };
  all[game.id] = { track, skip: [...skip], at: Date.now() };
  savePicks();
  return { ...track, total: cands.length, wrapped, same: !!(p && p.track && p.track.id === track.id) };
}

/**
 * Devuelve { file } (archivo propio), { file | url, track } (Deezer) o, si no hay,
 * { status: 'none' | 'offline' | 'error', message }.
 *  game: { id, dir }   names: nombres del juego (el tuyo, el de la tienda…)
 *  download: false → no busca en internet (sólo lo ya elegido)
 */
async function getTheme(game, { override, names = [], download: online = true, next = false, log = () => {}, step = () => {} } = {}) {
  if (override && fs.existsSync(override)) return { file: override, source: 'tuya' };
  const local = localTheme(game.dir);
  if (local) return { file: local, source: 'carpeta' };
  if (!fetchImpl || !names.length) return null;
  const known = loadPicks()[game.id];
  // ya descargada: suena desde el disco, sin conectarse
  if (!next && known && known.track) {
    const file = savedFile(game.id, known.track.id);
    if (fs.existsSync(file)) return { file, track: known.track, source: 'deezer' };
  }
  if (!online) return { status: 'offline', message: 'sin conexión' };
  const key = `${game.id}:${next ? 'next' : ''}`;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      const track = await pickDeezer(game, names, { log, step, skipCurrent: next });
      if (!track || track.none) {
        return { status: 'none', checkedAt: track && track.at, fresh: !!(track && track.fresh),
          message: 'Deezer no tiene su banda sonora, ni sencillos, ni versiones de fans, ni el tema de la saga' };
      }
      step(`Descargando "${track.title}"`);
      try {
        const file = await saveTrack(game.id, track.id);
        if (file) return { file, track, source: 'deezer' };
      } catch (err) {
        log(`tema de "${names[0]}": no se pudo guardar (${err.message}); suena desde internet`);
      }
      const url = await previewUrl(track.id);
      return url ? { url, track, source: 'deezer' } : { status: 'error', message: 'Deezer no da el fragmento de esa canción' };
    } catch (err) {
      log(`tema de "${names[0]}": ${err.message}`);
      return isOffline(err)
        ? { status: 'offline', message: 'no hay conexión a internet (o Deezer no responde)' }
        : { status: 'error', message: err.message };
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

/** Olvida la canción elegida (para volver a buscarla). */
function clearCache(id) {
  const all = loadPicks();
  delete all[id];
  savePicks();
  dropSaved(id, null);
}

module.exports = { init, getTheme, localTheme, clearCache, albumCore, albumMatches, trackScore, deezerCandidates, fanCandidates, sagaName, EXT };
