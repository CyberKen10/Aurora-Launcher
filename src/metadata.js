'use strict';

/**
 * Información e imágenes de los juegos.
 *
 * Se prueban varias fuentes, de más a menos completa, y se combinan:
 *  1. Tienda de Steam   (descripción, géneros, fecha, edad, reseñas, Metascore, capturas, arte)
 *  2. Wikidata + Wikipedia (descripción en español o inglés, desarrollador, editor, fecha,
 *     géneros, PEGI/ESRB, nota de Metacritic, portada y logo). Sirve para juegos que no
 *     están en Steam. Si Wikidata conoce su AppID de Steam, se usa también Steam.
 *  3. GOG (catálogo público, sin clave): portada, fondo, icono, descripción, géneros,
 *     desarrollador, fecha y valoración de juegos que no están en Steam.
 *  Iconos: Steam (icono oficial .ico en alta resolución) → GOG → Wikidata.
 *  Ninguna fuente necesita clave ni registro.
 *
 * Todo se guarda en la base de datos (db.js) y las imágenes se descargan a
 * %APPDATA%\Aurora Launcher\cache\art, así que después funciona sin internet.
 * Solo se aceptan resultados cuyo nombre coincida con el del juego, para no
 * mostrar datos de otro juego.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');

// lo encontrado se guarda para siempre (sólo se vuelve a buscar con "Buscar información…")
const TTL_FOUND = Infinity;
const TTL_NOT_FOUND = 3 * 24 * 3600 * 1000;
const STORE = 'https://store.steampowered.com';
const STEAM_CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const STEAM_ICONS = 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps';
const GOG_EMBED = 'https://embed.gog.com';
const GOG_API = 'https://api.gog.com';
const GOG_CATALOG = 'https://catalog.gog.com/v1/catalog';
const STEAM_API = 'https://api.steampowered.com';
const STEAM_ASSETS = 'https://shared.akamai.steamstatic.com/store_item_assets/';
const MS_CATALOG = 'https://displaycatalog.mp.microsoft.com/v7.0';
const UA = 'AuroraLauncher/0.3 (game launcher; Electron)';
const METACRITIC_QID = 'Q150248';
const META_VERSION = 5; // súbelo para volver a buscar la información ya guardada
const VIDEO_GAME_QIDS = new Set(['Q7889', 'Q21125433', 'Q4393107', 'Q209163', 'Q64170203', 'Q865493', 'Q16070115']);

const REVIEW_LABELS = {
  9: 'Extremadamente positivas', 8: 'Muy positivas', 7: 'Positivas', 6: 'Mayormente positivas',
  5: 'Variadas', 4: 'Mayormente negativas', 3: 'Negativas', 2: 'Muy negativas', 1: 'Extremadamente negativas'
};
const ESRB = {
  'early childhood': 'EC', 'primera infancia': 'EC', 'infancia temprana': 'EC', 'ninos pequenos': 'EC',
  everyone: 'E', todos: 'E', 'para todos': 'E', 'everyone 10': 'E10+', 'todos 10': 'E10+', 'para todos 10': 'E10+',
  teen: 'T', adolescentes: 'T', adolescente: 'T', 'mature 17': 'M', mature: 'M', maduro: 'M', 'maduro 17': 'M', 'mayores de 17': 'M',
  'adults only': 'AO', 'adults only 18': 'AO', 'solo adultos': 'AO', 'adultos unicamente': 'AO', 'solo para adultos': 'AO',
  'rating pending': 'RP', pendiente: 'RP', 'clasificacion pendiente': 'RP'
};
const ESRB_CODES = new Set(['EC', 'E', 'E10+', 'T', 'M', 'AO', 'RP']);
const AGE_DESCRIPTORS = {
  violence: 'Violencia', 'extreme violence': 'Violencia extrema', 'mild violence': 'Violencia leve', 'bad language': 'Lenguaje soez',
  fear: 'Miedo', horror: 'Terror', sex: 'Sexo', drugs: 'Drogas', gambling: 'Apuestas', discrimination: 'Discriminación',
  'in game purchases': 'Compras dentro del juego', 'in game purchases includes random items': 'Compras con elementos aleatorios', 'users interact': 'Interacción entre usuarios', blood: 'Sangre',
  'blood and gore': 'Sangre y vísceras', 'strong language': 'Lenguaje fuerte', 'mild language': 'Lenguaje leve', 'intense violence': 'Violencia intensa'
};

/**
 * Convierte cualquier clasificación (PEGI 16, "ESRB Adolescentes", "Teen", "USK ab 12",
 * "CERO D", "MA15+", "IARC 12"…) en { system, rating: código corto, descriptors }.
 * Devuelve null si no se entiende, para que nunca salga un texto largo en el sello.
 */
function normAge(system, raw, descriptors = '') {
  if (raw == null) return null;
  let sys = String(system || '').toUpperCase().replace(/[^A-Z]/g, '');
  let txt = String(raw).trim();
  const m = txt.match(/^(PEGI|ESRB|USK|CERO|IARC|ACB|OFLC|CLASSIND|DJCTQ|GRAC|GSRR)\b[\s:_-]*(.*)$/i);
  if (m) { sys = m[1].toUpperCase(); txt = m[2]; }
  const plain = txt.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9+ ]/g, ' ').replace(/\s+/g, ' ').trim();
  const desc = stripHtml(Array.isArray(descriptors) ? descriptors.join(', ') : descriptors || '', 300);
  const out = (s, r) => ({ system: s, rating: r, descriptors: desc });
  if (!plain) return null;
  if (sys === 'ESRB' || !/\d/.test(plain)) {
    const code = plain.toUpperCase().replace(/\s+/g, '');
    if (ESRB_CODES.has(code)) return out('ESRB', code);
    if (code === 'E10') return out('ESRB', 'E10+');
    const key = plain.replace(/\+/g, '').trim();
    if (ESRB[key]) return out('ESRB', ESRB[key]);
    if (sys === 'ESRB') {
      if (/10/.test(plain)) return out('ESRB', 'E10+');
      if (/17/.test(plain)) return out('ESRB', 'M');
      if (/18|adult/.test(plain)) return out('ESRB', 'AO');
    }
  }
  if (sys === 'CERO') {
    const c = plain.toUpperCase().match(/\b([ABCDZ])\b/);
    if (c) return out('CERO', c[1]);
  }
  if (sys === 'ACB' || sys === 'OFLC' || /^(g|pg|m|ma ?15\+?|r ?18\+?|x ?18\+?)$/.test(plain)) {
    const a = plain.toUpperCase().replace(/\s+/g, '');
    const map = { G: 'G', PG: 'PG', M: 'M', MA15: 'MA15+', 'MA15+': 'MA15+', R18: 'R18+', 'R18+': 'R18+', X18: 'X18+', 'X18+': 'X18+' };
    if (map[a]) return out('ACB', map[a]);
  }
  const n = plain.match(/\b(\d{1,2})\b/);
  if (n && Number(n[1]) <= 21) return out(sys || 'Edad', n[1]);
  return null;
}

/** "PEGI:Violence" / "ESRB:BloodAndGore" → "Violencia" / "Sangre y vísceras" */
function ageDescriptor(d) {
  const t = String(d || '').replace(/^[A-Z]+:/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return AGE_DESCRIPTORS[t.toLowerCase().replace(/-/g, ' ')] || t;
}
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];

let fetchImpl = null;
let artDir = null;
const inflight = new Map();
let okRequests = 0; // para distinguir "no existe" de "no hay internet"

let onStep = null; // (game, texto) → qué se está buscando ahora mismo, para la interfaz

function init({ fetch, artDir: dir, step }) {
  fetchImpl = fetch;
  onStep = step || null;
  artDir = dir;
}

// Registro de búsquedas (cache\busquedas.log): qué se buscó, dónde se encontró y
// qué imágenes fallaron. Sirve para saber por qué un juego no tiene portada o fondo.
function logFile() {
  return artDir ? path.join(path.dirname(artDir), 'busquedas.log') : null;
}

function log(line) {
  const f = logFile();
  if (!f) return;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { if (fs.statSync(f).size > 1024 * 1024) fs.renameSync(f, f + '.old'); } catch { /* aún no existe */ }
    fs.appendFileSync(f, `[${new Date().toLocaleString('es-ES')}] ${line}\n`);
  } catch { /* sin registro */ }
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

// marcas que las tiendas ponen delante del nombre ("EA SPORTS™ UFC® 4" = "UFC 4")
const BRAND_PREFIX = /^(ea sports|tom clancy'?s|sid meier'?s|marvel'?s)\s*[:\-–]?\s+/i;
const stripBrand = (s) => String(s || '').replace(/[™®©]/g, '').trim().replace(BRAND_PREFIX, '');

function namesMatch(a, b) {
  return namesMatchRaw(a, b) || namesMatchRaw(stripBrand(a), stripBrand(b));
}

function namesMatchRaw(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const shorter = Math.min(x.length, y.length);
  const longer = Math.max(x.length, y.length);
  return (x.startsWith(y) || y.startsWith(x)) && shorter / longer >= 0.75;
}

/** Quita etiquetas típicas de ROMs y copias: "Zelda (USA) [!] (Rev 1)" → "Zelda" */
function cleanName(name) {
  const s = String(name || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:usa|europe|japan|world|eu|us|jp|pal|ntsc[^)]*|en[^)]*|es[^)]*|rev[^)]*|v\d[^)]*|disc\s*\d+|disco\s*\d+|beta|proto|demo|\w{2}(?:,\w{2})+)\)/gi, ' ')
    .replace(/_/g, ' ')
    .replace(/^(.+?), (The|A|An)\b/i, '$2 $1')
    .replace(/\s+/g, ' ')
    .trim();
  return s || String(name || '');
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
  const r = {};
  for (const [k, v] of Object.entries(x.ratings || {})) r[k.toLowerCase()] = v;
  // PEGI primero (Europa), luego ESRB, USK y el resto de sistemas que tenga la ficha
  const order = ['pegi', 'esrb', 'usk', 'oflc', 'cero', 'dejus', 'kgrb', 'csrr', ...Object.keys(r)];
  for (const k of order) {
    const v = r[k];
    if (!v || !v.rating || k === 'steam_germany') continue;
    const a = normAge(k === 'oflc' ? 'ACB' : k, v.rating, v.descriptors);
    if (a) return a;
  }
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
    website: x.website || null,
    art: { header: x.header_image || null, background: x.background_raw || x.background || null }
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

async function enTitleFor(lang, title) {
  try {
    const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=langlinks&lllang=en&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(title)}`);
    const page = d && d.query && d.query.pages && d.query.pages[0];
    return (page && page.langlinks && page.langlinks[0] && page.langlinks[0].title) || null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------
// 2b. Crítica (plantilla "Video game reviews" de la Wikipedia en inglés)
//     y capturas del artículo. Funciona igual para juegos de PC y de consola.
// ------------------------------------------------------------------

const OUTLETS = {
  IGN: 'IGN', GSpot: 'GameSpot', GameSpot: 'GameSpot', EuroG: 'Eurogamer', Eurogamer: 'Eurogamer',
  GI: 'Game Informer', Fam: 'Famitsu', Edge: 'Edge', EGM: 'EGM', Poly: 'Polygon', Destruct: 'Destructoid',
  GRadar: 'GamesRadar+', PCGUS: 'PC Gamer', PCGUK: 'PC Gamer UK', NLife: 'Nintendo Life', PushSq: 'Push Square',
  NWR: 'Nintendo World Report', GSpy: 'GameSpy', '1Up': '1UP.com', '1UP': '1UP.com', GP: 'GamePro', GT: 'GameTrailers',
  GB: 'Giant Bomb', VG247: 'VG247', RPS: 'Rock Paper Shotgun', OXM: 'Official Xbox Magazine',
  OPM: 'PlayStation Official Magazine', OPMUK: 'PlayStation Official Magazine UK', NPower: 'Nintendo Power',
  Hyper: 'Hyper', JV: 'Jeuxvideo.com', VentureBeat: 'VentureBeat', TouchArcade: 'TouchArcade', TA: 'TouchArcade',
  CVG: 'Computer and Video Games', AllGame: 'AllGame', GameRev: 'Game Revolution', GMaster: 'GamesMaster',
  GameZone: 'GameZone', Shacknews: 'Shacknews', TheGuardian: 'The Guardian', Guardian: 'The Guardian'
};

/** Recorta la plantilla {{name ...}} respetando las llaves anidadas. */
function extractTemplate(text, nameRe) {
  const m = nameRe.exec(text);
  if (!m) return null;
  let depth = 0;
  for (let i = m.index; i < text.length - 1; i++) {
    if (text[i] === '{' && text[i + 1] === '{') { depth++; i++; }
    else if (text[i] === '}' && text[i + 1] === '}') { depth--; i++; if (!depth) return text.slice(m.index + 2, i - 1); }
  }
  return null;
}

/** Separa los parámetros |clave = valor del nivel superior. */
function templateParams(body) {
  const out = {};
  let depth = 0;
  let cur = '';
  const parts = [];
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === '{{' || two === '[[') { depth++; cur += two; i++; continue; }
    if (two === '}}' || two === ']]') { depth--; cur += two; i++; continue; }
    if (body[i] === '|' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += body[i];
  }
  parts.push(cur);
  for (const part of parts.slice(1)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    out[part.slice(0, eq).trim()] = part.slice(eq + 1);
  }
  return out;
}

function cleanWikiValue(v) {
  return String(v || '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\{\{\s*rating\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)[^}]*\}\}/gi, '$1/$2')
    .replace(/\{\{\s*(?:sort|nts|abbr)\s*\|[^|}]*\|([^}]*)\}\}/gi, '$1')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/<br\s*\/?>/gi, ' · ')
    .replace(/<[^>]+>/g, '')
    .replace(/'{2,}/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s·]+|[\s·]+$/g, '')
    .trim();
}

/** "PC: 9/10 · PS4: 8.5/10" → { score: '9/10', pct: 90 } (primera nota que se entiende) */
function parseScore(v) {
  const m = v.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+)/);
  if (m) {
    const pct = Math.round((Number(m[1]) / Number(m[2])) * 100);
    if (pct >= 0 && pct <= 100) return { score: `${m[1]}/${m[2]}`, pct };
  }
  const pc = v.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (pc && Number(pc[1]) <= 100) return { score: `${pc[1]}%`, pct: Math.round(Number(pc[1])) };
  const letter = v.match(/^(?:[\w .]+:\s*)?([A-F][+-]?)(?:\s*·.*)?$/);
  if (letter) {
    const map = { A: 95, B: 80, C: 65, D: 50, E: 35, F: 20 };
    return { score: letter[1], pct: map[letter[1][0]] + (letter[1][1] === '+' ? 3 : letter[1][1] === '-' ? -3 : 0) };
  }
  return null;
}

function parseReviews(wikitext) {
  const body = extractTemplate(wikitext, /\{\{\s*video game reviews/i);
  if (!body) return null;
  const params = templateParams(body);
  const out = { critics: [] };
  for (const [key, raw] of Object.entries(params)) {
    const value = cleanWikiValue(raw);
    if (!value) continue;
    if (key === 'MC') {
      const m = value.match(/(\d{1,3})\s*\/\s*100/);
      if (m) out.metacritic = { score: Number(m[1]), source: 'Wikipedia' };
    } else if (key === 'OC') {
      const m = value.match(/(\d{1,3})\s*\/\s*100/);
      if (m) out.opencritic = { score: Number(m[1]) };
    } else if (key === 'GR') {
      const m = value.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
      if (m) out.gamerankings = { score: Math.round(Number(m[1])) };
    } else if (OUTLETS[key]) {
      const sc = parseScore(value);
      if (sc && !out.critics.some((c) => c.outlet === OUTLETS[key])) out.critics.push({ outlet: OUTLETS[key], ...sc });
    }
  }
  out.critics = out.critics.slice(0, 10);
  return out;
}

const BAD_IMAGE = /logo|cover|box|boxart|icon|map|flag|wordmark|signature|portrait|\.svg$|\.gif$|commons-logo|question_book|ambox|edit-clear|wiki/i;

/** Imágenes apaisadas del artículo (capturas de pantalla) para fondo y galería. */
async function wikiImages(lang, title) {
  try {
    const d = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1&generator=images&gimlimit=40&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1280&titles=${encodeURIComponent(title)}`);
    const pages = (d && d.query && d.query.pages) || [];
    return pages
      .map((p) => ({ title: p.title, info: p.imageinfo && p.imageinfo[0] }))
      .filter((x) => x.info && /image\/(jpeg|png)/.test(x.info.mime) && !BAD_IMAGE.test(x.title))
      .filter((x) => x.info.width >= 320 && x.info.width > x.info.height * 1.25)
      .sort((a, b) => b.info.width - a.info.width)
      .map((x) => ({ width: x.info.width, thumb: x.info.thumburl || x.info.url, full: x.info.width > 1280 ? x.info.thumburl : x.info.url }));
  } catch {
    return [];
  }
}

/** Crítica + capturas desde la Wikipedia en inglés (la más completa para esto). */
async function wikiExtras(enTitle) {
  if (!enTitle) return null;
  const [page, images] = await Promise.all([
    getJson(`https://en.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2&redirects=1&prop=wikitext&page=${encodeURIComponent(enTitle)}`).catch(() => null),
    wikiImages('en', enTitle)
  ]);
  const reviews = page && page.parse && page.parse.wikitext ? parseReviews(page.parse.wikitext) : null;
  return { ...(reviews || {}), images };
}

async function fromWiki(name) {
  const ent = await wikidataFind(name);
  if (!ent) {
    const w = await wikipediaSearch(name);
    if (!w) return null;
    const enTitle = w.lang === 'en' ? w.title : await enTitleFor(w.lang, w.title);
    // la Wikipedia en español no tiene carátulas: se toma la de la inglesa
    if (!w.summary.image && enTitle) {
      const en = await wikiSummary('en', enTitle);
      if (en && en.image) w.summary.image = en.image;
    }
    return {
      wikidataId: null,
      steamAppId: null,
      enTitle,
      data: { storeName: w.title, short: shortText(w.summary.extract), about: w.summary.extract, genres: [], developers: [], publishers: [], categories: [], screenshots: [], website: w.summary.url },
      images: { cover: w.summary.image }
    };
  }

  const ids = ['P136', 'P178', 'P123', 'P908', 'P852', 'P914', 'P853', 'P400'].flatMap((p) => claimIds(ent, p));
  const labels = await wikidataLabels(ids);
  const names = (p) => claimIds(ent, p).map((id) => labels[id]).filter(Boolean);

  // PEGI (P908), ESRB (P852), USK (P914), CERO (P853); las etiquetas pueden venir en español ("Adolescentes")
  let age = null;
  for (const [prop, sys] of [['P908', 'PEGI'], ['P852', 'ESRB'], ['P914', 'USK'], ['P853', 'CERO']]) {
    for (const n of names(prop)) { age = normAge(sys, n); if (age) break; }
    if (age) break;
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
    enTitle: ent.sitelinks && ent.sitelinks.enwiki ? ent.sitelinks.enwiki.title : null,
    data: {
      platforms: names('P400').slice(0, 8),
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
      logo: commons(p154, 900),
      icon: commons(claimIds(ent, 'P2910')[0], 256)
    }
  };
}

// ------------------------------------------------------------------
// Icono oficial de Steam (alta resolución, sin clave)
// ------------------------------------------------------------------

/**
 * Imágenes oficiales de Steam con su ruta real. Desde 2024 muchas llevan un hash
 * en la ruta y la dirección antigua (steam/apps/ID/library_600x900.jpg) da error,
 * por eso se piden a la API pública de la tienda (sin clave).
 */
async function steamAssets(appId) {
  const input = { ids: [{ appid: Number(appId) }], context: { language: 'spanish', country_code: 'ES' }, data_request: { include_assets: true } };
  const d = await getJson(`${STEAM_API}/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`);
  const item = d && d.response && d.response.store_items && d.response.store_items[0];
  const a = item && item.assets;
  if (!a || !a.asset_url_format) return {};
  const url = (file) => (file ? STEAM_ASSETS + a.asset_url_format.replace('${FILENAME}', file) : null);
  return {
    cover: [url(a.library_capsule_2x), url(a.library_capsule)],
    // (page_background no: es el fondo de la tienda, difuminado a propósito)
    hero: [url(a.library_hero_2x), url(a.library_hero)],
    logo: [url(a.library_logo_2x), url(a.library_logo)],
    header: [url(a.header), url(a.main_capsule)],
    icon: a.community_icon ? [`${STEAM_ICONS}/${appId}/${a.community_icon}.jpg`] : []
  };
}

// ------------------------------------------------------------------
// Microsoft Store (catálogo público, sin clave): muchísimos juegos de consola
// (Xbox 360 retrocompatibles, Xbox One/Series y PC) con fondo en 4K, póster,
// logo, descripción y valoración de los jugadores.
// ------------------------------------------------------------------

const msUrl = (u, w) => (u ? `${u.startsWith('//') ? 'https:' : ''}${u}${w ? `${u.includes('?') ? '&' : '?'}w=${w}` : ''}` : null);

// ------------------------------------------------------------------
// LaunchBox Games DB: base de datos abierta de los lanzadores de juegos, con
// fondos (fanart), capturas, carátulas y logos de casi cualquier juego,
// también de consola. Páginas públicas, sin clave.
// ------------------------------------------------------------------

const LAUNCHBOX = 'https://gamesdb.launchbox-app.com';

const decodeAttr = (s) => decodeEntities(String(s || ''));

async function fromLaunchBox(name) {
  const html = await (await request(`${LAUNCHBOX}/games/results/${encodeURIComponent(name)}`, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).text();
  const cards = [];
  const re = /href="\/games\/details\/(\d+)[^"]*"[\s\S]*?<h3[^>]*>([^<]*)<\/h3>\s*<p[^>]*>([^<]*)<\/p>/g;
  for (let m; (m = re.exec(html)) && cards.length < 30;) cards.push({ id: m[1], title: decodeAttr(m[2]).trim(), platform: decodeAttr(m[3]).trim() });
  if (!cards.length) return null;
  // mismo nombre → nombre parecido; entre iguales, el que va antes (el más popular)
  const pick = cards.find((c) => norm(c.title) === norm(name)) || cards.find((c) => namesMatch(c.title, name));
  if (!pick) return null;
  const page = await (await request(`${LAUNCHBOX}/games/details/${pick.id}`, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).text();
  // los datos de la página (Nuxt) traen cada imagen con su original a tamaño completo;
  // las <img> de la página son miniaturas de 400 px
  const imgs = [];
  const host = (f) => (/^r2_/.test(f) ? 'https://gamesdb-images.launchbox-app.com/' : 'https://images.launchbox-app.com/') + f;
  const nuxt = /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(page);
  if (nuxt) {
    let arr = null;
    try { arr = JSON.parse(nuxt[1]); } catch { /* formato distinto */ }
    const val = (v) => (typeof v === 'number' && arr ? arr[v] : v);
    for (const o of Array.isArray(arr) ? arr : []) {
      if (!o || typeof o !== 'object' || Array.isArray(o) || !('fullGameImageFileName' in o)) continue;
      const full = val(o.fullGameImageFileName);
      const thumb = val(o.imageFileName);
      if (typeof full !== 'string') continue;
      imgs.push({
        url: host(full), thumb: typeof thumb === 'string' ? host(thumb) : host(full),
        type: String(val(o.imageTypeName) || ''), region: val(o.regionName) || '',
        w: Number(val(o.fullGameImageWidth)) || 0, h: Number(val(o.fullGameImageHeight)) || 0
      });
    }
  }
  const of = (re2) => imgs.filter((i) => re2.test(i.type)).sort((a, b) => b.w * b.h - a.w * a.h);
  const fanart = of(/^Fanart - Background/i);
  const shots = of(/^Screenshot - (Gameplay|Game Title)/i).concat(of(/^Screenshot/i)).filter((x, i, a) => a.indexOf(x) === i);
  const big = (list) => list.filter((i) => i.w >= 1280 && i.w / i.h >= 1.2);
  const desc = /<meta name="description" content="([^"]*)"/i.exec(page);
  return {
    lbId: pick.id,
    platform: pick.platform,
    images: {
      // fondo: fanart grande → captura grande → el resto (lo más grande primero)
      hero: [...big(fanart), ...big(shots), ...fanart, ...shots].map((i) => i.url).filter((u, i, a) => a.indexOf(u) === i),
      cover: of(/^Box - Front/i).map((i) => i.url),
      logo: of(/^Clear Logo/i).map((i) => i.url)
    },
    screenshots: shots.slice(0, 8).map((i) => ({ thumb: i.thumb, full: i.url })),
    data: { short: desc ? shortText(decodeAttr(desc[1]), 600) : '', platforms: pick.platform ? [pick.platform] : [] }
  };
}

async function fromMsStore(name) {
  const d = await getJson(`${MS_CATALOG}/productFamilies/autosuggest?market=ES&languages=es-ES,en-US&query=${encodeURIComponent(name)}&productFamilyNames=Games`);
  const suggests = ((d && d.ResultSets) || []).flatMap((r) => r.Suggests || []);
  const hit = suggests.find((x) => norm(x.Title) === norm(name)) || suggests.find((x) => namesMatch(x.Title, name));
  const meta = hit && (hit.Metas || []).find((m) => m.Key === 'BigCatalogId');
  if (!meta) return null;
  const p = await getJson(`${MS_CATALOG}/products?bigIds=${encodeURIComponent(meta.Value)}&market=ES&languages=es-ES,en-US`);
  const prod = p && p.Products && p.Products[0];
  if (!prod) return null;
  const lp = (prod.LocalizedProperties || [])[0] || {};
  const imgs = lp.Images || [];
  const pick = (...purposes) => {
    for (const purpose of purposes) {
      const list = imgs.filter((i) => i.ImagePurpose === purpose && i.Uri).sort((a, b) => (b.Width || 0) - (a.Width || 0));
      if (list.length) return list[0];
    }
    return null;
  };
  const hero = pick('SuperHeroArt', 'TitledHeroArt', 'Hero');
  const poster = pick('Poster');
  const box = pick('BoxArt', 'Tile');
  const logo = pick('Logo');
  const shots = imgs.filter((i) => i.ImagePurpose === 'Screenshot' && i.Uri).slice(0, 8);
  const mp = (prod.MarketProperties || [])[0] || {};
  const usage = (mp.UsageData || []).find((u) => u.AggregateTimeSpan === 'AllTime') || (mp.UsageData || [])[0];
  const date = mp.OriginalReleaseDate && new Date(mp.OriginalReleaseDate);
  // ContentRatings: [{ RatingSystem: 'PEGI', RatingId: 'PEGI:16', RatingDescriptors: ['PEGI:Violence'] }, …]
  const cr = mp.ContentRatings || [];
  let age = null;
  for (const sys of ['PEGI', 'ESRB', 'USK', 'IARC', 'CERO']) {
    const r = cr.find((c) => String(c.RatingSystem || '').toUpperCase().startsWith(sys));
    if (r && r.RatingId) {
      age = normAge(sys, String(r.RatingId).replace(/^[^:]*:/, ''), (r.RatingDescriptors || []).map(ageDescriptor).join(', '));
      if (age) break;
    }
  }
  return {
    msId: meta.Value,
    data: {
      storeName: lp.ProductTitle || hit.Title,
      short: shortText(lp.ShortDescription || lp.ProductDescription || ''),
      about: stripHtml(lp.ProductDescription || '', 3000),
      developers: lp.DeveloperName ? [lp.DeveloperName] : [],
      publishers: lp.PublisherName ? [lp.PublisherName] : [],
      age,
      releaseDate: date && !isNaN(date) && date.getFullYear() > 1980 ? `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}` : null,
      reviews: usage && usage.RatingCount > 0 ? {
        percent: Math.round((usage.AverageRating || 0) * 20),
        total: usage.RatingCount,
        label: 'Microsoft Store',
        source: 'Microsoft Store'
      } : null,
      screenshots: shots.map((i) => ({ thumb: msUrl(i.Uri, 640), full: msUrl(i.Uri, 1920) }))
    },
    images: {
      hero: [msUrl(hero && hero.Uri, 1920), ...shots.slice(0, 2).map((i) => msUrl(i.Uri, 1920))].filter(Boolean),
      cover: [msUrl(poster && poster.Uri, 720), msUrl(box && box.Uri, 720)].filter(Boolean),
      logo: logo ? [msUrl(logo.Uri, 900)] : [],
      icon: box ? [msUrl(box.Uri, 300)] : []
    }
  };
}

async function steamIcons(appId) {
  const urls = [];
  // api.steamcmd.net expone la información pública de las apps de Steam (incluye el .ico del cliente)
  try {
    const d = await getJson(`https://api.steamcmd.net/v1/info/${appId}`);
    const common = d && d.data && d.data[appId] && d.data[appId].common;
    if (common && common.clienticon) urls.push(`${STEAM_ICONS}/${appId}/${common.clienticon}.ico`);
    if (common && common.icon) urls.push(`${STEAM_ICONS}/${appId}/${common.icon}.jpg`);
  } catch { /* se prueba la API de Steam */ }
  if (!urls.length) {
    try {
      const d = await getJson(`https://api.steampowered.com/ICommunityService/GetApps/v1/?appids%5B0%5D=${appId}`);
      const app = d && d.response && d.response.apps && d.response.apps[0];
      if (app && app.icon) urls.push(`${STEAM_ICONS}/${appId}/${app.icon}.jpg`);
    } catch { /* sin icono */ }
  }
  return urls;
}

// ------------------------------------------------------------------
// 3. GOG (catálogo público, sin clave)
// ------------------------------------------------------------------

const httpsUrl = (u) => (!u ? null : u.startsWith('//') ? `https:${u}` : u);

async function fromGog(name) {
  let id = null;
  let product = null;
  // Catálogo: portada vertical, géneros, desarrolladores y valoración
  try {
    const d = await getJson(`${GOG_CATALOG}?limit=10&order=desc:score&productType=in:game,pack&locale=es-ES&countryCode=ES&currencyCode=EUR&query=like:${encodeURIComponent(name)}`);
    const list = (d && d.products) || [];
    product = list.find((p) => norm(p.title) === norm(name)) || list.find((p) => namesMatch(p.title, name)) || null;
    if (product) id = String(product.id);
  } catch { /* se prueba el buscador clásico */ }
  let embedImage = null;
  if (!id) {
    try {
      const d = await getJson(`${GOG_EMBED}/games/ajax/filtered?mediaType=game&search=${encodeURIComponent(name)}`);
      const list = (d && d.products) || [];
      const hit = list.find((p) => norm(p.title) === norm(name)) || list.find((p) => namesMatch(p.title, name));
      if (hit) { id = String(hit.id); embedImage = hit.image ? `${httpsUrl(hit.image)}_392.jpg` : null; }
    } catch { /* nada */ }
  }
  if (!id) return null;

  let det = null;
  try {
    det = await getJson(`${GOG_API}/products/${id}?expand=description,screenshots&locale=es-ES`);
  } catch { /* solo lo del catálogo */ }
  const images = (det && det.images) || {};
  const desc = (det && det.description) || {};
  const about = stripHtml(desc.full || desc.lead || '', 3000);
  const rating = product && Number(product.reviewsRating);
  const genres = product && Array.isArray(product.genres) ? product.genres.map((g) => (typeof g === 'string' ? g : g.name)).filter(Boolean) : [];
  const releaseRaw = (product && product.releaseDate) || (det && det.release_date) || null;
  const rm = releaseRaw && String(releaseRaw).match(/(\d{4})[.-](\d{2})[.-](\d{2})/);

  return {
    gogId: id,
    data: {
      storeName: (product && product.title) || (det && det.title) || null,
      short: shortText(stripHtml(desc.lead || '', 800) || about),
      about,
      genres: genres.slice(0, 5),
      categories: [],
      releaseDate: rm ? `${Number(rm[3])} ${MONTHS[Number(rm[2]) - 1]} ${rm[1]}` : null,
      developers: (product && product.developers) || [],
      publishers: (product && product.publishers) || [],
      // GOG puntúa de 0 a 50 (estrellas × 10)
      reviews: rating > 0 ? { score: 0, label: 'Valoración en GOG', percent: Math.round(rating * 2), total: 0, positive: 0, source: 'GOG' } : null,
      screenshots: ((det && det.screenshots) || []).slice(0, 10).map((sh) => {
        const url = httpsUrl(String(sh.formatter_template_url || '').replace('_{formatter}', ''));
        return url ? { thumb: url, full: url } : null;
      }).filter(Boolean),
      website: `https://www.gog.com/game/${(det && det.slug) || id}`
    },
    images: {
      cover: httpsUrl(product && product.coverVertical) || embedImage || httpsUrl(product && product.coverHorizontal),
      hero: httpsUrl(images.background),
      icon: httpsUrl(images.icon || images.sidebarIcon2x || images.sidebarIcon)
    }
  };
}

// ------------------------------------------------------------------
// Descarga de imágenes
// ------------------------------------------------------------------

const short = (u) => String(u).replace(/^https?:\/\//, '').slice(0, 110);

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico' };

/** Ancho y alto de una imagen PNG, JPEG, WebP o GIF (sin decodificarla). */
function imageSize(b) {
  try {
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const kind = b.toString('ascii', 12, 16);
      if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1 }; }
      if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch { /* formato raro */ }
  return null;
}

// Un fondo tiene que verse nítido a pantalla completa: apaisado y de al menos 1280 px
const HERO_OK = (sz) => !!sz && sz.w >= 1280 && sz.w / sz.h >= 1.2;
const lowQuality = new Set(); // archivos guardados que no llegan a la calidad pedida

/**
 * Descarga la primera imagen válida. Con `good` (función de { w, h }), las que no la
 * cumplen se saltan; si ninguna la cumple se guarda la más grande (y se apunta como
 * de baja calidad para seguir buscando una mejor en otras fuentes).
 */
async function download(urls, base, tried, good) {
  let best = null;
  const save = (buf, type) => {
    fs.mkdirSync(artDir, { recursive: true });
    for (const old of Object.values(EXT)) { try { fs.unlinkSync(base + old); } catch { /* no existía */ } }
    const file = base + (EXT[type] || '.img');
    fs.writeFileSync(file, buf);
    return file;
  };
  for (const url of [...new Set((urls || []).filter(Boolean))]) {
    try {
      const res = await request(url).catch((e) => { if (tried) tried.push(`${short(url)} → ${e.message}`); throw e; });
      let type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      // algunos CDN sirven los .ico como binario genérico
      if (!type.startsWith('image/')) {
        const ext = (url.match(/\.(ico|png|jpe?g|webp)(?:\?|$)/i) || [])[1];
        if (!ext) { if (tried) tried.push(`${short(url)} → no es una imagen (${type})`); continue; }
        type = { ico: 'image/x-icon', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[ext.toLowerCase()];
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 512 || buf.length > 20 * 1024 * 1024) { if (tried) tried.push(`${short(url)} → tamaño no válido`); continue; }
      if (good) {
        const sz = imageSize(buf);
        if (!good(sz)) {
          if (tried) tried.push(`${short(url)} → poca calidad (${sz ? `${sz.w}×${sz.h}` : '¿tamaño?'})`);
          const area = sz ? sz.w * Math.min(sz.h, sz.w) : 0;
          if (!best || area > best.area) best = { buf, type, area };
          continue;
        }
      }
      const file = save(buf, type);
      lowQuality.delete(file);
      if (tried) tried.push(`${short(url)} → OK`);
      return file;
    } catch { /* probar la siguiente */ }
  }
  if (best) {
    const file = save(best.buf, best.type);
    lowQuality.add(file);
    if (tried) tried.push('   (se usa la mejor que había)');
    return file;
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
  const d = row.data || {};
  const arr = (x) => (Array.isArray(x) ? x : []);
  // clasificaciones guardadas con versiones anteriores ("Adolescentes", "Teen"…) → código corto
  const age = d.age ? (normAge(d.age.system, d.age.rating, d.age.descriptors) || (String(d.age.rating).length <= 5 ? d.age : null)) : null;
  return {
    ...d,
    age,
    genres: arr(d.genres), categories: arr(d.categories), developers: arr(d.developers), publishers: arr(d.publishers),
    platforms: arr(d.platforms), screenshots: arr(d.screenshots), critics: arr(d.critics),
    appId: row.steam_app_id || (row.data && row.data.appId) || null,
    sources: row.sources ? row.sources.split(',') : [],
    images: { cover: row.cover, hero: row.hero, logo: row.logo, icon: row.icon }
  };
}

async function fillLogo(game, cached) {
  if (inflight.has(game.id)) return inflight.get(game.id);
  const p = (async () => {
    const query = cached.query || cleanName(game.name);
    try {
      if (onStep) onStep(game, 'Buscando su logo');
      const lb = await fromLaunchBox(query).catch(() => null);
      const tried = [];
      const logo = lb && lb.images.logo.length ? await download(lb.images.logo, path.join(artDir, `${game.id}-logo`), tried) : null;
      log(`"${game.name}" → logo: ${tried.length ? tried.join(' | ') : 'LaunchBox no lo tiene'}`);
      // sin conexión no se marca como probado (se volverá a intentar)
      if (!logo && !lb && okRequests === 0) return toPublic(cached);
      db.saveInfo(game.id, { ...cached, data: { ...(cached.data || {}), logoTried: true }, logo: logo || null });
      return toPublic(db.getInfo(game.id));
    } catch {
      return toPublic(cached);
    } finally {
      inflight.delete(game.id);
    }
  })();
  inflight.set(game.id, p);
  return p;
}

/**
 * game: { id, name, steamAppId, cover, hero, logo }  (cover/hero/logo = imágenes propias que ya tiene)
 * opts: { query, force }
 */
async function getMeta(game, opts = {}) {
  const cached = db.getInfo(game.id);
  if (cached && !opts.force && !opts.query) {
    const ttl = cached.status === 'found' ? TTL_FOUND : TTL_NOT_FOUND;
    const old = cached.status === 'found' && ((cached.data && cached.data.v) || 1) < META_VERSION;
    // alguna imagen guardada ya no está en el disco: se vuelve a descargar (con el nombre que buscaste)
    const lost = cached.status === 'found' && ['cover', 'hero', 'logo', 'icon'].some((k) => cached[k] && !fs.existsSync(cached[k]));
    if (lost) log(`"${game.name}" → faltan imágenes guardadas, se vuelven a descargar`);
    if (!old && !lost && Date.now() - cached.fetched_at < ttl) {
      // información guardada pero sin logo: se busca sólo el logo (una vez)
      if (cached.status === 'found' && !cached.logo && !game.logo && !(cached.data && cached.data.logoTried)) return fillLogo(game, cached);
      return toPublic(cached);
    }
  }
  if (inflight.has(game.id)) return inflight.get(game.id);

  const p = (async () => {
    const query = opts.query || (cached && cached.query) || cleanName(game.name);
    const step = (text) => { try { if (onStep) onStep(game, text); } catch { /* nada */ } };
    const sources = [];
    let data = {};
    let steamId = (!opts.query && game.steamAppId) || null;
    let wiki = null;
    const before = okRequests;

    try {
      // 1. Steam
      step('Buscando en Steam');
      if (!steamId) steamId = await steamSearch(query).catch(() => null);
      if (steamId) {
        step('Leyendo la ficha de Steam');
        const [det, rev] = await Promise.all([steamDetails(steamId).catch(() => null), steamReviews(steamId).catch(() => null)]);
        if (det) { data = { ...det, reviews: rev }; sources.push('steam'); }
        else steamId = null;
      }

      // 2. GOG (si Steam no lo tiene)
      let gog = null;
      if (!steamId) {
        step('Buscando en GOG');
        gog = await fromGog(query).catch(() => null);
        if (gog) { sources.push('gog'); data = merge(data, gog.data); }
      }

      // 3. Wikidata / Wikipedia: siempre, porque trae la crítica (Metacritic, OpenCritic,
      //    IGN, GameSpot…), las plataformas y sirve igual para juegos de consola
      let extras = null;
      {
        step('Buscando en Wikipedia y Wikidata');
        wiki = await fromWiki(query).catch(() => null);
        if (wiki) {
          sources.push('wikipedia');
          if (!steamId && wiki.steamAppId) {
            const [det, rev] = await Promise.all([steamDetails(wiki.steamAppId).catch(() => null), steamReviews(wiki.steamAppId).catch(() => null)]);
            if (det) { steamId = wiki.steamAppId; data = { ...det, reviews: rev }; sources.unshift('steam'); }
          }
          data = merge(data, wiki.data);
          extras = await wikiExtras(wiki.enTitle).catch(() => null);
          if (extras) {
            if (extras.metacritic && !data.metacritic) data.metacritic = extras.metacritic;
            if (extras.opencritic) data.opencritic = extras.opencritic;
            if (extras.gamerankings) data.gamerankings = extras.gamerankings;
            if (extras.critics && extras.critics.length) data.critics = extras.critics;
            if ((!data.screenshots || !data.screenshots.length) && extras.images.length) {
              data.screenshots = extras.images.slice(0, 8).map((i) => ({ thumb: i.thumb, full: i.full }));
            }
          }
        }
      }

      // 4. Imágenes: Steam → GOG → Wikipedia
      if (steamId && !gog && (!data.short || !data.about)) {
        gog = await fromGog(query).catch(() => null);
        if (gog) { sources.push('gog'); data = merge(data, gog.data); }
      }
      const steamArt = steamId ? `${STEAM_CDN}/${steamId}` : null;
      const [steamIconUrls, sa] = steamId
        ? await Promise.all([steamIcons(steamId).catch(() => []), steamAssets(steamId).catch(() => ({}))])
        : [[], {}];
      const sArt = (data && data.art) || {};
      const gi = (gog && gog.images) || {};
      const wi = (wiki && wiki.images) || {};
      const want = (kind) => !game[kind]; // si ya tienes una imagen propia, no hace falta descargarla
      const base = (kind) => path.join(artDir, `${game.id}-${kind}`);

      // Microsoft Store: imprescindible para juegos de consola; si no hay Steam se pide ya
      let ms = null;
      const askMs = async () => {
        if (ms === null) {
          step('Buscando en Microsoft Store');
          ms = (await fromMsStore(query).catch(() => null)) || false;
          if (ms) { sources.push('microsoft'); data = merge(data, ms.data); }
        }
        return ms ? ms.images : {};
      };
      if (!steamId) await askMs();
      const mi = () => (ms && ms.images) || {};

      // LaunchBox: cuando falta un fondo nítido, capturas o carátula (sobre todo juegos de consola)
      let lb = null;
      const askLb = async () => {
        if (lb === null) {
          step('Buscando fondos y capturas en LaunchBox');
          lb = (await fromLaunchBox(query).catch((e) => { log(`   LaunchBox: ${e.message}`); return null; })) || false;
          if (lb) {
            sources.push('launchbox');
            if (!data.screenshots || !data.screenshots.length) data.screenshots = lb.screenshots;
            data = merge(data, lb.data);
          }
        }
        return lb ? lb.images : {};
      };
      const li = () => (lb && lb.images) || {};
      if (!steamId || !(data.screenshots && data.screenshots.length)) await askLb();

      const shotsFull = () => (data.screenshots || []).slice(0, 2).map((x) => x.full);
      const wikiBig = () => ((extras && extras.images) || []).filter((i) => i.width >= 640).slice(0, 2).map((i) => i.full);
      const lists = {
        cover: () => [...(sa.cover || []), steamArt && `${steamArt}/library_600x900.jpg`, gi.cover, ...(mi().cover || []), ...(li().cover || []), wi.cover, ...(sa.header || []), sArt.header],
        // fondo: arte de Steam → fondo de GOG → fondo de Microsoft Store → capturas grandes
        hero: () => [...(sa.hero || []), steamArt && `${steamArt}/library_hero.jpg`, gi.hero, ...(mi().hero || []), ...(li().hero || []), ...shotsFull(), ...wikiBig()],
        logo: () => [...(sa.logo || []), steamArt && `${steamArt}/logo.png`, ...(mi().logo || []), ...(li().logo || []), wi.logo],
        icon: () => [...steamIconUrls, ...(sa.icon || []), gi.icon, ...(mi().icon || []), wi.icon]
      };
      const tried = { cover: [], hero: [], logo: [], icon: [] };
      step('Descargando portada, fondo, logo e icono');
      const get = (kind) => (kind === 'icon' || want(kind) ? download(lists[kind](), base(kind), tried[kind], kind === 'hero' ? HERO_OK : null) : null);
      let [cover, hero, logo, icon] = await Promise.all(['cover', 'hero', 'logo', 'icon'].map(get));

      // ¿Falta algo? Segunda pasada con Microsoft Store (aunque el juego esté en Steam)
      const heroLow = () => !hero || lowQuality.has(hero);
      if (ms === null && ((!cover && want('cover')) || (heroLow() && want('hero')) || !icon)) {
        await askMs();
        if (ms) {
          if (!cover && want('cover')) cover = await download(ms.images.cover, base('cover'), tried.cover);
          if (heroLow() && want('hero')) {
            // si la de Microsoft Store tampoco es buena, se queda la que ya había
            const better = await download(ms.images.hero, base('hero') + '-ms', tried.hero, HERO_OK);
            if (better && !lowQuality.has(better)) {
              if (hero) { try { fs.unlinkSync(hero); } catch { /* nada */ } }
              hero = better;
            } else if (better && !hero) {
              hero = better;
            } else if (better) { try { fs.unlinkSync(better); } catch { /* nada */ } lowQuality.delete(better); }
          }
          if (!logo && want('logo')) logo = await download(ms.images.logo, base('logo'), tried.logo);
          if (!icon) icon = await download(ms.images.icon, base('icon'), tried.icon);
        }
      }
      // el fondo sigue sin ser nítido (o no hay): LaunchBox, que casi siempre tiene fanart o capturas
      if (lb === null && want('hero') && heroLow()) {
        await askLb();
        if (lb && lb.images.hero.length) {
          const better = await download(lb.images.hero, base('hero') + '-lb', tried.hero, HERO_OK);
          if (better && (!hero || !lowQuality.has(better))) {
            if (hero && hero !== better) { try { fs.unlinkSync(hero); } catch { /* nada */ } }
            hero = better;
          } else if (better) { try { fs.unlinkSync(better); } catch { /* nada */ } lowQuality.delete(better); }
        }
        if (!cover && want('cover') && lb) cover = await download(lb.images.cover, base('cover'), tried.cover);
      }
      // sin logo: el "Clear Logo" de LaunchBox (casi todos los juegos lo tienen)
      if (!logo && want('logo')) {
        await askLb();
        if (lb && lb.images.logo.length) logo = await download(lb.images.logo, base('logo'), tried.logo);
      }
      // sin clasificación por edad: Microsoft Store la tiene casi siempre (PEGI/ESRB/IARC)
      if (!data.age) await askMs();
      if (data.art) delete data.art;

      log(`"${game.name}" (búsqueda: "${query}") → fuentes: ${sources.join(', ') || 'ninguna'}${steamId ? ` · Steam ${steamId}` : ''}${wiki && wiki.enTitle ? ` · Wikipedia "${wiki.enTitle}"` : ''}${ms ? ` · Microsoft Store ${ms.msId}` : ''}`);
      for (const kind of ['cover', 'hero', 'logo', 'icon']) {
        const label = { cover: 'portada', hero: 'fondo', logo: 'logo', icon: 'icono' }[kind];
        if (!want(kind) && kind !== 'icon') log(`   ${label}: usa la imagen propia (${game[kind]})`);
        else log(`   ${label}: ${tried[kind].length ? tried[kind].join(' | ') : 'ninguna fuente tiene esta imagen'}`);
      }

      // ninguna petición llegó a ningún servidor: no hay internet, no se guarda nada
      if (okRequests === before) return cached ? toPublic(cached) : null;

      const found = sources.length > 0 || cover || hero || logo || icon;
      db.saveInfo(game.id, {
        status: found ? 'found' : 'not_found',
        sources: sources.join(','),
        query: opts.query || (cached && cached.query) || null,
        steam_app_id: steamId,
        wikidata_id: wiki && wiki.wikidataId,
        gog_id: gog && gog.gogId,
        // tras "Buscar información…" las imágenes de internet mandan sobre las de la carpeta
        data: found ? { ...data, appId: steamId, v: META_VERSION, preferMeta: !!opts.query || !!(cached && cached.data && cached.data.preferMeta) } : null,
        cover: cover || (cached && cached.cover),
        hero: hero || (cached && cached.hero),
        logo: logo || (cached && cached.logo),
        icon: icon || (cached && cached.icon),
        fetched_at: Date.now()
      });
      return toPublic(db.getInfo(game.id));
    } catch (e) {
      console.error('Información del juego:', e);
      log(`"${game.name}" → error: ${e && e.message}`);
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

module.exports = { init, logFile, getMeta, cached, stripHtml, norm, namesMatch, fromWiki, wdMetacritic, parseReviews, cleanName, wikiExtras, normAge, fromLaunchBox, imageSize };
