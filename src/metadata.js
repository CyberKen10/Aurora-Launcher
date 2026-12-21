'use strict';

/**
 * Información e imágenes de los juegos.
 *
 * Se prueban varias fuentes, de más a menos completa, y se combinan:
 *  1. Tienda de Steam   (descripción, géneros, fecha, edad, reseñas, Metascore, capturas, arte)
 *  2. Wikidata + Wikipedia (descripción en español o inglés, desarrollador, editor, fecha,
 *     géneros, PEGI/ESRB, nota de Metacritic, portada y logo). Sirve para juegos que no
 *     están en Steam. Si Wikidata conoce su AppID de Steam, se usa también Steam.
 *  3. SteamGridDB (opcional, con clave gratuita): portada, fondo, logo e icono de casi
 *     cualquier juego.
 *
 * Todo se guarda en la base de datos (db.js) y las imágenes se descargan a
 * %APPDATA%\Aurora Launcher\cache\art, así que después funciona sin internet.
 * Solo se aceptan resultados cuyo nombre coincida con el del juego, para no
 * mostrar datos de otro juego.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');

const TTL_FOUND = 30 * 24 * 3600 * 1000;
const TTL_NOT_FOUND = 3 * 24 * 3600 * 1000;
const STORE = 'https://store.steampowered.com';
const STEAM_CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const SGDB = 'https://www.steamgriddb.com/api/v2';
const UA = 'AuroraLauncher/0.3 (game launcher; Electron)';
const METACRITIC_QID = 'Q150248';
const VIDEO_GAME_QIDS = new Set(['Q7889', 'Q21125433', 'Q4393107', 'Q209163', 'Q64170203', 'Q865493', 'Q16070115']);

const REVIEW_LABELS = {
  9: 'Extremadamente positivas', 8: 'Muy positivas', 7: 'Positivas', 6: 'Mayormente positivas',
  5: 'Variadas', 4: 'Mayormente negativas', 3: 'Negativas', 2: 'Muy negativas', 1: 'Extremadamente negativas'
};
const ESRB = { 'early childhood': 'EC', everyone: 'E', 'everyone 10+': 'E10+', teen: 'T', mature: 'M', 'mature 17+': 'M', 'adults only': 'AO' };
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];

let fetchImpl = null;
let artDir = null;
let getSgdbKey = () => null;
const inflight = new Map();
let okRequests = 0; // para distinguir "no existe" de "no hay internet"

function init({ fetch, artDir: dir, sgdbKey }) {
  fetchImpl = fetch;
  artDir = dir;
  if (sgdbKey) getSgdbKey = sgdbKey;
}

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[™®©]/g, '')
    .replace(/\b(the|game of the year|goty|definitive|complete|edition|remastered|deluxe|enhanced|directors cut)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function namesMatch(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const shorter = Math.min(x.length, y.length);
  const longer = Math.max(x.length, y.length);
  return (x.startsWith(y) || y.startsWith(x)) && shorter / longer >= 0.75;
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripHtml(html, max = 3000) {
  if (!html) return '';
  let s = String(html)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h\d|div)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
  if (s.length > max) s = s.slice(0, max).replace(/\s+\S*$/, '') + '…';
  return s;
}

function shortText(text, max = 420) {
  if (!text) return '';
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > max * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

async function request(url, headers = {}) {
  const res = await fetchImpl(url, { headers: { 'Accept-Language': 'es-ES,es;q=0.9,en;q=0.6', 'Api-User-Agent': UA, ...headers } });
  okRequests++;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}
const getJson = async (url, headers) => (await request(url, headers)).json();

// ------------------------------------------------------------------
// 1. Steam
// ------------------------------------------------------------------

async function steamSearch(name) {
  const d = await getJson(`${STORE}/api/storesearch/?term=${encodeURIComponent(name)}&l=spanish&cc=ES`);
  const items = (d && d.items) || [];
  const exact = items.find((it) => norm(it.name) === norm(name));
  const close = exact || items.find((it) => namesMatch(it.name, name));
  return close ? String(close.id) : null;
}

function steamAge(x) {
  const r = x.ratings || {};
  const pegi = r.pegi || r.PEGI;
  if (pegi && pegi.rating) return { system: 'PEGI', rating: String(pegi.rating).replace(/\D/g, '') || String(pegi.rating), descriptors: stripHtml(pegi.descriptors || '', 300) };
  if (r.esrb && r.esrb.rating) return { system: 'ESRB', rating: String(r.esrb.rating).toUpperCase(), descriptors: stripHtml(r.esrb.descriptors || '', 300) };
  const age = Number(x.required_age);
  return age > 0 ? { system: 'Edad', rating: String(age), descriptors: '' } : null;
}

async function steamDetails(appId) {
  const d = await getJson(`${STORE}/api/appdetails?appids=${appId}&l=spanish&cc=ES`);
  const e = d && d[appId];
  if (!e || !e.success || !e.data) return null;
  const x = e.data;
  return {
    appId: String(appId),
    storeName: x.name || null,
    short: stripHtml(x.short_description, 600),
    about: stripHtml(x.about_the_game || x.detailed_description, 3000),
    genres: (x.genres || []).map((g) => g.description).filter(Boolean),
    categories: (x.categories || []).map((c) => c.description).filter(Boolean).slice(0, 6),
    releaseDate: (x.release_date && x.release_date.date) || null,
    developers: x.developers || [],
    publishers: x.publishers || [],
    metacritic: x.metacritic && x.metacritic.score ? { score: x.metacritic.score, source: 'Steam' } : null,
    age: steamAge(x),
    screenshots: (x.screenshots || []).slice(0, 10).map((s) => ({ thumb: s.path_thumbnail, full: s.path_full })),
    website: x.website || null
  };
}

async function steamReviews(appId) {
  const d = await getJson(`${STORE}/appreviews/${appId}?json=1&language=all&purchase_type=all&num_per_page=0&filter=summary`);
  const q = d && d.query_summary;
  if (!q || !q.total_reviews) return null;
  return {
    score: q.review_score || 0,
    label: REVIEW_LABELS[q.review_score] || null,
    positive: q.total_positive || 0,
    total: q.total_reviews || 0,
    percent: Math.round(((q.total_positive || 0) / q.total_reviews) * 100)
  };
}

// ------------------------------------------------------------------
// 2. Wikidata + Wikipedia
// ------------------------------------------------------------------

const claimIds = (ent, p) => ((ent.claims && ent.claims[p]) || [])
  .map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value)
  .filter(Boolean)
  .map((v) => (typeof v === 'object' && v.id ? v.id : v));

function isVideoGame(ent) {
  const types = claimIds(ent, 'P31');
  if (types.some((t) => VIDEO_GAME_QIDS.has(t))) return true;
  // sin tipo claro: si tiene plataforma y desarrollador, casi seguro es un juego
  return claimIds(ent, 'P400').length > 0 && claimIds(ent, 'P178').length > 0;
}

function label(ent) {
  return (ent.labels && ((ent.labels.es && ent.labels.es.value) || (ent.labels.en && ent.labels.en.value))) || null;
}

async function wikidataFind(name) {
  const candidates = new Map();
  for (const lang of ['es', 'en']) {
    const d = await getJson(`${WIKIDATA}?action=wbsearchentities&format=json&type=item&limit=8&language=${lang}&uselang=${lang}&search=${encodeURIComponent(name)}`);
    for (const r of (d && d.search) || []) {
      const texts = [r.label, r.match && r.match.text, ...(r.aliases || [])];
      if (texts.some((t) => namesMatch(t, name))) candidates.set(r.id, true);
    }
    if (candidates.size) break;
  }
  if (!candidates.size) return null;
  const ids = [...candidates.keys()].slice(0, 8);
  const d = await getJson(`${WIKIDATA}?action=wbgetentities&format=json&props=claims|sitelinks|labels&languages=es|en&ids=${ids.join('|')}`);
  for (const id of ids) {
    const ent = d && d.entities && d.entities[id];
    if (ent && isVideoGame(ent)) return ent;
  }
  return null;
}

async function wikidataLabels(ids) {
  const out = {};
  const list = [...new Set(ids)].filter(Boolean);
  for (let i = 0; i < list.length; i += 45) {
    const d = await getJson(`${WIKIDATA}?action=wbgetentities&format=json&props=labels&languages=es|en&ids=${list.slice(i, i + 45).join('|')}`);
    for (const [id, ent] of Object.entries((d && d.entities) || {})) out[id] = label(ent);
  }
  return out;
}

function wdDate(ent) {
  const c = ((ent.claims && ent.claims.P577) || [])[0];
  const v = c && c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
  if (!v || !v.time) return null;
  const m = v.time.match(/^[+-](\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  if (v.precision >= 11 && m[3] !== '00') return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  if (v.precision >= 10 && m[2] !== '00') return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  return m[1];
}

function wdMetacritic(ent) {
  for (const c of (ent.claims && ent.claims.P444) || []) {
    const by = ((c.qualifiers && c.qualifiers.P447) || []).map((q) => q.datavalue && q.datavalue.value && q.datavalue.value.id);
    if (!by.includes(METACRITIC_QID)) continue;
    const raw = c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value;
    const m = String(raw || '').match(/(\d{1,3})\s*\/\s*100/);
    if (m) return { score: Number(m[1]), source: 'Wikidata' };
  }
  return null;
}

const commons = (file, width) => file
  ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}${width ? `?width=${width}` : ''}`
  : null;

async function wikiSummary(lang, title) {
  try {
    const d = await getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    if (!d || d.type === 'disambiguation') return null;
    return {
      extract: d.extract || '',
      image: (d.originalimage && d.originalimage.source) || (d.thumbnail && d.thumbnail.source) || null,
      url: d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page
    };
  } catch {
    return null;
  }
}

/** Si Wikidata no lo encuentra, busca directamente en Wikipedia un artículo de videojuego. */
async function wikipediaSearch(name) {
  for (const [lang, word, check] of [['es', 'videojuego', /videojuego/i], ['en', 'video game', /video game/i]]) {
    try {
      const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(`${name} ${word}`)}`);
      for (const r of (d && d.query && d.query.search) || []) {
        const title = r.title.replace(/\s*\((videojuego|video game)[^)]*\)\s*$/i, '');
        if (!namesMatch(title, name)) continue;
        const s = await wikiSummary(lang, r.title);
        if (s && check.test(s.extract)) return { lang, title: r.title, summary: s };
      }
    } catch { /* siguiente idioma */ }
  }
  return null;
}

async function fromWiki(name) {
  const ent = await wikidataFind(name);
  if (!ent) {
    const w = await wikipediaSearch(name);
    if (!w) return null;
    return {
      wikidataId: null,
      steamAppId: null,
      data: { storeName: w.title, short: shortText(w.summary.extract), about: w.summary.extract, genres: [], developers: [], publishers: [], categories: [], screenshots: [], website: w.summary.url },
      images: { cover: w.summary.image }
    };
  }

  const ids = ['P136', 'P178', 'P123', 'P908', 'P852'].flatMap((p) => claimIds(ent, p));
  const labels = await wikidataLabels(ids);
  const names = (p) => claimIds(ent, p).map((id) => labels[id]).filter(Boolean);

  let age = null;
  const pegi = names('P908')[0];
  const esrb = names('P852')[0];
  if (pegi) age = { system: 'PEGI', rating: (pegi.match(/\d+/) || [pegi])[0], descriptors: '' };
  else if (esrb) {
    const key = esrb.replace(/^ESRB\s*/i, '').toLowerCase().trim();
    age = { system: 'ESRB', rating: ESRB[key] || esrb.replace(/^ESRB\s*/i, ''), descriptors: '' };
  }

  const site = (ent.sitelinks && (ent.sitelinks.eswiki || ent.sitelinks.enwiki)) || null;
  const lang = ent.sitelinks && ent.sitelinks.eswiki ? 'es' : 'en';
  let summary = site ? await wikiSummary(lang, site.title) : null;
  // las portadas suelen estar en la Wikipedia en inglés
  if ((!summary || !summary.image) && ent.sitelinks && ent.sitelinks.enwiki && lang !== 'en') {
    const en = await wikiSummary('en', ent.sitelinks.enwiki.title);
    if (en) summary = summary ? { ...summary, image: en.image } : en;
  }

  const p18 = claimIds(ent, 'P18')[0];
  const p154 = claimIds(ent, 'P154')[0];
  const extract = summary ? summary.extract : '';

  return {
    wikidataId: ent.id,
    steamAppId: claimIds(ent, 'P1733')[0] ? String(claimIds(ent, 'P1733')[0]) : null,
    data: {
      storeName: label(ent),
      short: shortText(extract),
      about: extract,
      genres: names('P136').map((g) => g.charAt(0).toUpperCase() + g.slice(1)).slice(0, 5),
      categories: [],
      releaseDate: wdDate(ent),
      developers: names('P178'),
      publishers: names('P123'),
      metacritic: wdMetacritic(ent),
      age,
      screenshots: [],
      website: summary && summary.url
    },
    images: {
      cover: (summary && summary.image) || commons(p18, 900),
      logo: commons(p154, 900)
    }
  };
}

// ------------------------------------------------------------------
// 3. SteamGridDB (opcional)
// ------------------------------------------------------------------

async function fromSgdb(name, steamAppId) {
  const key = getSgdbKey();
  if (!key) return null;
  const h = { Authorization: `Bearer ${key}` };
  let gameId = null;
  if (steamAppId) {
    try {
      const d = await getJson(`${SGDB}/games/steam/${steamAppId}`, h);
      gameId = d && d.data && d.data.id;
    } catch { /* se busca por nombre */ }
  }
  if (!gameId) {
    const d = await getJson(`${SGDB}/search/autocomplete/${encodeURIComponent(name)}`, h);
    const list = (d && d.data) || [];
    const hit = list.find((g) => norm(g.name) === norm(name)) || list.find((g) => namesMatch(g.name, name));
    gameId = hit && hit.id;
  }
  if (!gameId) return null;
  const first = async (url) => {
    try {
      const d = await getJson(url, h);
      return (d && d.data && d.data[0] && d.data[0].url) || null;
    } catch {
      return null;
    }
  };
  const [square, tall, hero, logo, icon] = await Promise.all([
    first(`${SGDB}/grids/game/${gameId}?dimensions=1024x1024,512x512&types=static&nsfw=false`),
    first(`${SGDB}/grids/game/${gameId}?dimensions=600x900&types=static&nsfw=false`),
    first(`${SGDB}/heroes/game/${gameId}?types=static&nsfw=false`),
    first(`${SGDB}/logos/game/${gameId}?types=static&nsfw=false`),
    first(`${SGDB}/icons/game/${gameId}?types=static&nsfw=false`)
  ]);
  return { sgdbId: String(gameId), images: { cover: square || tall, hero, logo, icon } };
}

// ------------------------------------------------------------------
// Descarga de imágenes
// ------------------------------------------------------------------

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico' };

async function download(urls, base) {
  for (const url of urls.filter(Boolean)) {
    try {
      const res = await request(url);
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!type.startsWith('image/')) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 512 || buf.length > 20 * 1024 * 1024) continue;
      fs.mkdirSync(artDir, { recursive: true });
      for (const old of Object.values(EXT)) { try { fs.unlinkSync(base + old); } catch { /* no existía */ } }
      const file = base + (EXT[type] || '.img');
      fs.writeFileSync(file, buf);
      return file;
    } catch { /* probar la siguiente */ }
  }
  return null;
}

// ------------------------------------------------------------------
// Búsqueda combinada
// ------------------------------------------------------------------

function merge(base, extra) {
  if (!extra) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    const empty = out[k] == null || out[k] === '' || (Array.isArray(out[k]) && !out[k].length);
    if (empty && v != null && v !== '' && !(Array.isArray(v) && !v.length)) out[k] = v;
  }
  return out;
}

function toPublic(row) {
  if (!row || row.status !== 'found') return null;
  return {
    ...(row.data || {}),
    appId: row.steam_app_id || (row.data && row.data.appId) || null,
    sources: row.sources ? row.sources.split(',') : [],
    images: { cover: row.cover, hero: row.hero, logo: row.logo, icon: row.icon }
  };
}

/**
 * game: { id, name, steamAppId, cover, hero, logo }  (cover/hero/logo = imágenes propias que ya tiene)
 * opts: { query, force }
 */
async function getMeta(game, opts = {}) {
  const cached = db.getInfo(game.id);
  if (cached && !opts.force && !opts.query) {
    const ttl = cached.status === 'found' ? TTL_FOUND : TTL_NOT_FOUND;
    if (Date.now() - cached.fetched_at < ttl) return toPublic(cached);
  }
  if (inflight.has(game.id)) return inflight.get(game.id);

  const p = (async () => {
    const query = opts.query || (cached && cached.query) || game.name;
    const sources = [];
    let data = {};
    let steamId = (!opts.query && game.steamAppId) || null;
    let wiki = null;
    const before = okRequests;

    try {
      // 1. Steam
      if (!steamId) steamId = await steamSearch(query).catch(() => null);
      if (steamId) {
        const [det, rev] = await Promise.all([steamDetails(steamId).catch(() => null), steamReviews(steamId).catch(() => null)]);
        if (det) { data = { ...det, reviews: rev }; sources.push('steam'); }
        else steamId = null;
      }

      // 2. Wikidata / Wikipedia (si Steam no tiene el juego o le faltan datos)
      if (!steamId || !data.metacritic || !data.age || !data.short) {
        wiki = await fromWiki(query).catch(() => null);
        if (wiki) {
          sources.push('wikipedia');
          if (!steamId && wiki.steamAppId) {
            const [det, rev] = await Promise.all([steamDetails(wiki.steamAppId).catch(() => null), steamReviews(wiki.steamAppId).catch(() => null)]);
            if (det) { steamId = wiki.steamAppId; data = { ...det, reviews: rev }; sources.unshift('steam'); }
          }
          data = merge(data, wiki.data);
        }
      }

      // 3. Imágenes: Steam → SteamGridDB → Wikipedia
      const sgdb = await fromSgdb(query, steamId).catch(() => null);
      if (sgdb) sources.push('steamgriddb');
      const steamArt = steamId ? `${STEAM_CDN}/${steamId}` : null;
      const want = (kind) => !game[kind]; // si ya tienes una imagen propia, no hace falta descargarla
      const base = (kind) => path.join(artDir, `${game.id}-${kind}`);
      const [cover, hero, logo, icon] = await Promise.all([
        want('cover') ? download([sgdb && sgdb.images.cover, steamArt && `${steamArt}/library_600x900.jpg`, wiki && wiki.images.cover, steamArt && `${steamArt}/header.jpg`], base('cover')) : null,
        want('hero') ? download([steamArt && `${steamArt}/library_hero.jpg`, sgdb && sgdb.images.hero], base('hero')) : null,
        want('logo') ? download([steamArt && `${steamArt}/logo.png`, sgdb && sgdb.images.logo, wiki && wiki.images.logo], base('logo')) : null,
        download([sgdb && sgdb.images.icon], base('icon'))
      ]);

      // ninguna petición llegó a ningún servidor: no hay internet, no se guarda nada
      if (okRequests === before) return cached ? toPublic(cached) : null;

      const found = sources.length > 0 || cover || hero || logo || icon;
      db.saveInfo(game.id, {
        status: found ? 'found' : 'not_found',
        sources: sources.join(','),
        query: opts.query || (cached && cached.query) || null,
        steam_app_id: steamId,
        wikidata_id: wiki && wiki.wikidataId,
        sgdb_id: sgdb && sgdb.sgdbId,
        data: found ? { ...data, appId: steamId } : null,
        cover: cover || (cached && cached.cover),
        hero: hero || (cached && cached.hero),
        logo: logo || (cached && cached.logo),
        icon: icon || (cached && cached.icon),
        fetched_at: Date.now()
      });
      return toPublic(db.getInfo(game.id));
    } catch (e) {
      console.error('Información del juego:', e);
      return cached ? toPublic(cached) : null;
    } finally {
      inflight.delete(game.id);
    }
  })();
  inflight.set(game.id, p);
  return p;
}

/** Lo que ya hay en la base de datos, sin conectarse. */
function cached(id) {
  return toPublic(db.getInfo(id));
}

module.exports = { init, getMeta, cached, stripHtml, norm, namesMatch, fromWiki, wdMetacritic };
