'use strict';

/*
 * Música de cada juego (el "main theme" que suena al seleccionarlo).
 *
 * Por orden:
 *   1. La que elegiste tú desde el menú del juego (config.overrides[id].theme).
 *   2. Un archivo en la carpeta del juego llamado theme / main theme / music /
 *      soundtrack / ost / tema / musica (mp3, ogg, m4a, opus, flac, wav, webm).
 *   3. La ya descargada en Datos\temas.
 *   4. El audio del tráiler oficial del juego en Steam (sin claves ni cuentas):
 *      se descarga una vez y se guarda en Datos\temas.
 *
 * No se usa YouTube ni webs de bandas sonoras: sus condiciones no lo permiten.
 */

const fs = require('fs');
const path = require('path');

const EXT = ['.mp3', '.ogg', '.m4a', '.opus', '.flac', '.wav', '.webm', '.aac', '.mp4'];
const NAME_RE = /^(main[ _-]?theme|theme|music|musica|música|soundtrack|ost|tema|bso|menu[ _-]?music)([ _-].*)?$/i;
const STORE = 'https://store.steampowered.com';
const MAX_BYTES = 60 * 1024 * 1024;
const RETRY_NONE_MS = 7 * 24 * 3600 * 1000;

let fetchImpl = null;
let cacheDir = null;
const inflight = new Map();

function init({ fetch, dir }) {
  fetchImpl = fetch;
  cacheDir = dir;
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

function cachedFile(id) {
  if (!cacheDir) return null;
  try {
    const f = fs.readdirSync(cacheDir).find((n) => n.startsWith(`${id}.`) && isAudio(n));
    return f ? path.join(cacheDir, f) : null;
  } catch { return null; }
}

function noneMarker(id) {
  return cacheDir ? path.join(cacheDir, `${id}.none`) : null;
}

function recentlyMissing(id) {
  const m = noneMarker(id);
  try { return Date.now() - fs.statSync(m).mtimeMs < RETRY_NONE_MS; } catch { return false; }
}

/** Elige el vídeo del tráiler: el principal (highlight) y en calidad baja, que pesa menos. */
function pickMovie(movies) {
  if (!Array.isArray(movies) || !movies.length) return null;
  // el tráiler destacado, y de ese mismo, mejor la versión en español o inglés que la de otro país
  const OTHER = /\b(DE|USK|FR|IT|JP|JPN|CERO|RU|PL|BR|PT|KR|KO|CN|ZH|TW|TR|AR)\b/;
  const OURS = /\b(ES|PEGI|ESRB|EN|ENG|US|UK)\b|español|spanish/i;
  // los tráileres de lanzamiento / cinemáticos suelen llevar el tema principal
  const MAIN = /launch|lanzamiento|announce|anuncio|reveal|cinematic|cinem[aá]tic|cgi|official|oficial|story|historia|main/i;
  const MINOR = /\b101\b|pre-?order|reserva|accolade|update|actualizaci|patch|season|temporada|dlc|expansion|tutorial|pc features/i;
  const score = (m) => {
    const n = m.name || '';
    return (m.highlight ? 4 : 0) + (OURS.test(n) ? 2 : 0) - (OTHER.test(n) ? 3 : 0) + (MAIN.test(n) ? 1 : 0) - (MINOR.test(n) ? 1 : 0);
  };
  const sorted = movies.map((m, i) => ({ m, i })).sort((x, y) => score(y.m) - score(x.m) || x.i - y.i).map((x) => x.m);
  for (const m of sorted) {
    const urls = [];
    for (const kind of ['webm', 'mp4']) {
      const v = m[kind];
      if (v && typeof v === 'object') for (const q of ['480', 'max']) if (v[q]) urls.push(v[q]);
    }
    if (urls.length) return { id: m.id, urls, name: m.name };
    if (m.id) {
      // fichas nuevas: sólo traen el vídeo por streaming; probamos las direcciones de siempre
      const base = 'https://cdn.akamai.steamstatic.com/steam/apps';
      return {
        id: m.id,
        name: m.name,
        urls: [`${base}/${m.id}/movie480_vp9.webm`, `${base}/${m.id}/movie480.webm`, `${base}/${m.id}/movie480.mp4`],
        dash: m.dash_h264 || m.dash_av1 || null,
        hls: m.hls_h264 || null
      };
    }
  }
  return null;
}

async function download(url, file) {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error('demasiado grande');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 20000 || buf.length > MAX_BYTES) throw new Error('tamaño raro');
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
  return file;
}

const extOf = (url) => {
  const m = /\.(webm|mp4|m4a)(\?|$)/i.exec(url);
  return m ? `.${m[1].toLowerCase()}` : '.mp4';
};

/*
 * Tráileres que Steam sólo sirve en DASH: el MPD trae una pista de audio aparte.
 * Se junta el segmento de inicio y los trozos de audio en un único .m4a/.webm.
 */
async function dashAudio(mpdUrl, fileBase) {
  const res = await fetchImpl(mpdUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const sets = xml.split(/<AdaptationSet/i).slice(1);
  const audio = sets.find((s) => /mimeType="audio\//i.test(s) || /contentType="audio"/i.test(s));
  if (!audio) throw new Error('sin pista de audio');
  const attr = (s, n) => { const m = new RegExp(`${n}="([^"]*)"`, 'i').exec(s); return m ? m[1] : null; };
  const rep = (audio.split(/<Representation/i)[1]) || audio;
  const repId = attr(rep, 'id') || '';
  const bw = attr(rep, 'bandwidth') || '';
  const tpl = (/<SegmentTemplate[^>]*>/i.exec(rep) || /<SegmentTemplate[^>]*>/i.exec(audio) || [''])[0];
  const initT = attr(tpl, 'initialization');
  const mediaT = attr(tpl, 'media');
  if (!initT || !mediaT) throw new Error('MPD sin plantilla');
  const start = Number(attr(tpl, 'startNumber') || 1);
  const timescale = Number(attr(tpl, 'timescale') || 1);
  const segDur = Number(attr(tpl, 'duration') || 0);
  let count = 0;
  const timeline = /<SegmentTimeline>([\s\S]*?)<\/SegmentTimeline>/i.exec(rep + audio);
  if (timeline) {
    for (const s of timeline[1].match(/<S [^>]*>/gi) || []) count += 1 + Number(attr(s, 'r') || 0);
  } else {
    const total = /mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?"/i.exec(xml);
    const secs = total ? (Number(total[1] || 0) * 3600 + Number(total[2] || 0) * 60 + Number(total[3] || 0)) : 0;
    count = segDur ? Math.ceil(secs / (segDur / timescale)) : 0;
  }
  if (!count) throw new Error('MPD sin segmentos');
  const bm = /<BaseURL>([^<]*)<\/BaseURL>/i.exec(xml);
  const root = new URL(bm ? bm[1].trim() : '.', mpdUrl);
  const fill = (t, n) => t.replace(/\$RepresentationID\$/g, repId).replace(/\$Bandwidth\$/g, bw)
    .replace(/\$Number(?:%0(\d+)d)?\$/g, (_, w) => String(n).padStart(Number(w || 0), '0'));
  const parts = [];
  let size = 0;
  const total = Math.min(count, 2000);
  const chunks = new Array(total + 1);
  const get = async (k, u) => {
    const r = await fetchImpl(new URL(u, root).toString());
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    size += buf.length;
    if (size > MAX_BYTES) throw new Error('demasiado grande');
    chunks[k] = buf;
  };
  await get(0, fill(initT, start));
  // varios trozos a la vez (son pequeños)
  let next = 0;
  const worker = async () => { while (next < total) { const i = next++; await get(i + 1, fill(mediaT, start + i)); } };
  await Promise.all(Array.from({ length: 6 }, worker));
  parts.push(...chunks);
  const mime = attr(audio, 'mimeType') || attr(rep, 'mimeType') || 'audio/mp4';
  const file = `${fileBase}${/webm/i.test(mime) ? '.webm' : '.m4a'}`;
  const buf = Buffer.concat(parts);
  if (buf.length < 20000) throw new Error('audio vacío');
  fs.writeFileSync(`${file}.part`, buf);
  fs.renameSync(`${file}.part`, file);
  return file;
}

async function steamTheme(id, appId, log) {
  const res = await fetchImpl(`${STORE}/api/appdetails?appids=${appId}&filters=movies&cc=ES&l=spanish`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const d = await res.json();
  const e = d && d[appId];
  const movie = e && e.success && e.data ? pickMovie(e.data.movies) : null;
  if (!movie) return null;
  fs.mkdirSync(cacheDir, { recursive: true });
  const fileBase = path.join(cacheDir, id);
  // 1) sólo la pista de audio del tráiler (DASH): unos 3 MB
  if (movie.dash) {
    try {
      const f = await dashAudio(movie.dash, fileBase);
      log(`tema de "${id}": audio del tráiler ${movie.id} (${movie.name || ''})`);
      return f;
    } catch (err) { log(`tema de "${id}": DASH → ${err.message}`); }
  }
  // 2) el vídeo entero en calidad baja (unos 20 MB): las direcciones de siempre
  for (const url of movie.urls) {
    try {
      const f = await download(url, fileBase + extOf(url));
      log(`tema de "${id}": tráiler de Steam ${movie.id} (${url})`);
      return f;
    } catch (err) { log(`tema de "${id}": ${url} → ${err.message}`); }
  }
  return null;
}

/**
 * Devuelve { file, source } o null.
 *  game: { id, dir }   override: ruta elegida por el usuario   appId: Steam
 *  download: false → sólo lo que ya hay en disco (no descarga nada)
 */
async function getTheme(game, { override, appId, download: allowDownload = true, log = () => {}, step = () => {} } = {}) {
  if (override && fs.existsSync(override)) return { file: override, source: 'tuya' };
  const local = localTheme(game.dir);
  if (local) return { file: local, source: 'carpeta' };
  const cached = cachedFile(game.id);
  if (cached) return { file: cached, source: 'steam' };
  if (!allowDownload || !appId || !fetchImpl || !cacheDir || recentlyMissing(game.id)) return null;
  if (inflight.has(game.id)) return inflight.get(game.id);
  const job = (async () => {
    try {
      step('Descargando su música (tráiler oficial de Steam)');
      const f = await steamTheme(game.id, String(appId), log);
      if (f) return { file: f, source: 'steam' };
    } catch (err) { log(`tema de "${game.id}": ${err.message}`); }
    try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(noneMarker(game.id), ''); } catch { /* da igual */ }
    return null;
  })().finally(() => inflight.delete(game.id));
  inflight.set(game.id, job);
  return job;
}

/** Borra el tema descargado (para volver a bajarlo o dejar de usarlo). */
function clearCache(id) {
  for (let f; (f = cachedFile(id));) fs.rmSync(f, { force: true });
  try { fs.rmSync(noneMarker(id), { force: true }); } catch { /* nada */ }
}

module.exports = { init, getTheme, localTheme, pickMovie, clearCache, dashAudio, EXT };
