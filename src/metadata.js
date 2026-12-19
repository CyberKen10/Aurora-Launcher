'use strict';

/**
 * Información de los juegos (descripción, géneros, fecha, desarrollador,
 * clasificación por edad, valoraciones, Metacritic y capturas) sacada de la
 * tienda de Steam, en español cuando existe.
 *
 *  - Juegos de Steam: se usa su AppID.
 *  - Resto de juegos: se busca por nombre en la tienda y solo se acepta un
 *    resultado cuyo nombre coincida de verdad (para no poner datos de otro juego).
 *
 * Todo se guarda en caché en metadata.json para no repetir peticiones.
 */

const fs = require('fs');
const path = require('path');

const TTL = 14 * 24 * 3600 * 1000;      // refrescar cada 2 semanas
const FAIL_TTL = 24 * 3600 * 1000;       // si falló o no se encontró, reintentar al día siguiente
const STORE = 'https://store.steampowered.com';

const REVIEW_LABELS = {
  9: 'Extremadamente positivas',
  8: 'Muy positivas',
  7: 'Positivas',
  6: 'Mayormente positivas',
  5: 'Variadas',
  4: 'Mayormente negativas',
  3: 'Negativas',
  2: 'Muy negativas',
  1: 'Extremadamente negativas'
};

let fetchImpl = null; // inyectable para pruebas
let cacheFile = null;
let cache = null;
const inflight = new Map();

function init({ file, fetch }) {
  cacheFile = file;
  fetchImpl = fetch;
}

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    cache = {};
  }
  return cache;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(cache));
    } catch (e) {
      console.error('No se pudo guardar la caché de información:', e);
    }
  }, 400);
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[™®©]/g, '')
    .replace(/\b(the|game of the year|goty|definitive|complete|edition|remastered|deluxe)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripHtml(html, max = 3000) {
  if (!html) return '';
  let s = String(html)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h\d|div)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
  if (s.length > max) s = s.slice(0, max).replace(/\s+\S*$/, '') + '…';
  return s;
}

async function getJson(url) {
  const res = await fetchImpl(url, { headers: { 'Accept-Language': 'es-ES,es;q=0.9' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Busca un juego por nombre en la tienda de Steam. Devuelve el AppID o null. */
async function searchApp(name) {
  const want = norm(name);
  if (!want) return null;
  const d = await getJson(`${STORE}/api/storesearch/?term=${encodeURIComponent(name)}&l=spanish&cc=ES`);
  const items = (d && d.items) || [];
  const exact = items.find((it) => norm(it.name) === want);
  if (exact) return String(exact.id);
  const close = items.find((it) => {
    const n = norm(it.name);
    if (!n) return false;
    const shorter = Math.min(n.length, want.length);
    const longer = Math.max(n.length, want.length);
    return (n.startsWith(want) || want.startsWith(n)) && shorter / longer >= 0.75;
  });
  return close ? String(close.id) : null;
}

function pickAgeRating(x) {
  const r = x.ratings || {};
  const pegi = r.pegi || r.PEGI;
  if (pegi && pegi.rating) {
    return { system: 'PEGI', rating: String(pegi.rating).replace(/\D/g, '') || String(pegi.rating), descriptors: stripHtml(pegi.descriptors || '', 300) };
  }
  const esrb = r.esrb;
  if (esrb && esrb.rating) {
    return { system: 'ESRB', rating: String(esrb.rating).toUpperCase(), descriptors: stripHtml(esrb.descriptors || '', 300) };
  }
  const age = Number(x.required_age);
  if (age > 0) return { system: 'Edad', rating: String(age), descriptors: '' };
  return null;
}

async function appDetails(appId) {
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
    metacritic: x.metacritic && x.metacritic.score ? { score: x.metacritic.score, url: x.metacritic.url || null } : null,
    age: pickAgeRating(x),
    screenshots: (x.screenshots || []).slice(0, 10).map((s) => ({ thumb: s.path_thumbnail, full: s.path_full })),
    website: x.website || null
  };
}

async function reviews(appId) {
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

/**
 * Devuelve la información de un juego (de la caché si es reciente).
 * opts.query: nombre con el que buscar (si el usuario lo corrige).
 * opts.force: ignorar la caché.
 */
async function getMeta(game, opts = {}) {
  load();
  const key = game.id;
  const hit = cache[key];
  const fresh = hit && Date.now() - hit.fetchedAt < (hit.data ? TTL : FAIL_TTL);
  if (hit && fresh && !opts.force && !opts.query) return hit.data;

  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      let appId = game.steamAppId || null;
      const query = opts.query || (hit && hit.query) || game.name;
      if (!appId || opts.query) appId = await searchApp(query);
      if (!appId) {
        cache[key] = { fetchedAt: Date.now(), data: null, query: opts.query || (hit && hit.query) };
        save();
        return null;
      }
      const [details, rev] = await Promise.all([appDetails(appId), reviews(appId).catch(() => null)]);
      const data = details ? { ...details, reviews: rev } : null;
      cache[key] = { fetchedAt: Date.now(), data, query: opts.query || (hit && hit.query) };
      save();
      return data;
    } catch (e) {
      // sin conexión: se devuelve lo que hubiera aunque esté caducado
      return hit ? hit.data : null;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/** AppID ya conocido (de la caché) para usar sus imágenes de inmediato. */
function cachedAppId(id) {
  load();
  const hit = cache[id];
  return hit && hit.data ? hit.data.appId : null;
}

module.exports = { init, getMeta, cachedAppId, stripHtml, norm, searchApp, appDetails, reviews };
