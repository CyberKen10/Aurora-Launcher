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
 *      Sólo se guarda QUÉ canción es; el enlace del fragmento se pide a Deezer
 *      cada vez (caduca a las pocas horas) y no se guardan copias de su música.
 *
 * No se usa YouTube ni webs que suben bandas sonoras sin permiso.
 */

const fs = require('fs');
const path = require('path');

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
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const d = await res.json();
  if (d && d.error) throw new Error(d.error.message || 'error de Deezer');
  return d;
}

/** Canciones candidatas (la mejor primero) de las bandas sonoras oficiales del juego. */
async function deezerCandidates(gameNames, log) {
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
      out.push({ id: t.id, title: t.title, artist: (t.artist && t.artist.name) || (a.artist && a.artist.name) || '', album: a.title, link: t.link, score: trackScore(t, names) + (a === list[0] ? 1 : 0) });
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

/** Elige (o recuerda) la canción de Deezer del juego. skipCurrent: "Probar otra". */
async function pickDeezer(game, names, { log, step, skipCurrent = false }) {
  const all = loadPicks();
  let p = all[game.id];
  if (p && p.track && !skipCurrent) return p.track;
  if (p && p.none && !skipCurrent && Date.now() - p.at < RETRY_NONE_MS) return null;
  step('Buscando su música en Deezer');
  const cands = await deezerCandidates(names, log);
  if (!cands.length) {
    log(`tema de "${names[0]}": Deezer no tiene su banda sonora oficial`);
    all[game.id] = { none: true, at: Date.now() };
    savePicks();
    return null;
  }
  const skip = new Set((p && p.skip) || []);
  if (skipCurrent && p && p.track) skip.add(p.track.id);
  let next = cands.find((c) => !skip.has(c.id));
  if (!next) { skip.clear(); next = cands[0]; } // ya se probaron todas: vuelta a empezar
  const track = { id: next.id, title: next.title, artist: next.artist, album: next.album, link: next.link };
  all[game.id] = { track, skip: [...skip], at: Date.now() };
  savePicks();
  return track;
}

/**
 * Devuelve { file } (archivo propio), { url, track } (Deezer) o null.
 *  game: { id, dir }   names: nombres del juego (el tuyo, el de la tienda…)
 *  download: false → no busca en internet (sólo lo ya elegido)
 */
async function getTheme(game, { override, names = [], download: online = true, next = false, log = () => {}, step = () => {} } = {}) {
  if (override && fs.existsSync(override)) return { file: override, source: 'tuya' };
  const local = localTheme(game.dir);
  if (local) return { file: local, source: 'carpeta' };
  if (!fetchImpl || !names.length) return null;
  const known = loadPicks()[game.id];
  if (!online && !(known && known.track)) return null;
  const key = `${game.id}:${next ? 'next' : ''}`;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      const track = await pickDeezer(game, names, { log, step, skipCurrent: next });
      if (!track) return null;
      const url = await previewUrl(track.id);
      return url ? { url, track, source: 'deezer' } : null;
    } catch (err) {
      log(`tema de "${names[0]}": ${err.message}`);
      return null;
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
}

module.exports = { init, getTheme, localTheme, clearCache, albumCore, albumMatches, trackScore, deezerCandidates, EXT };
