'use strict';

/**
 * Base de datos local (SQLite, mediante sql.js) en %APPDATA%\Aurora Launcher\aurora.sqlite
 *
 * Tablas:
 *  - games      biblioteca: cada juego encontrado, con tu valoración, tiempo jugado y última partida
 *  - game_info  información descargada (descripción, notas, edad…) y rutas de las imágenes e iconos guardados
 *
 * La base de datos vive en memoria y se escribe en disco poco después de cada cambio.
 */

const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  type         TEXT,
  target       TEXT,
  source       TEXT,
  steam_app_id TEXT,
  first_seen   INTEGER,
  last_seen    INTEGER,
  last_played  INTEGER DEFAULT 0,
  playtime_ms  INTEGER DEFAULT 0,
  user_rating  INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS game_info (
  game_id      TEXT PRIMARY KEY,
  status       TEXT NOT NULL,      -- found | not_found
  sources      TEXT,               -- steam, wikipedia, steamgriddb… separados por comas
  query        TEXT,               -- nombre buscado (si lo corregiste a mano)
  steam_app_id TEXT,
  wikidata_id  TEXT,
  gog_id       TEXT,
  data         TEXT,               -- JSON con descripción, géneros, notas, edad, capturas…
  cover        TEXT,               -- rutas locales de las imágenes descargadas
  hero         TEXT,
  logo         TEXT,
  icon         TEXT,
  fetched_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_game ON sessions (game_id);
`;

let db = null;
let file = null;
let saveTimer = null;

async function open(dbFile) {
  file = dbFile;
  const SQL = await initSqlJs({ locateFile: (f) => require.resolve(`sql.js/dist/${f}`) });
  let bytes = null;
  try { bytes = fs.readFileSync(file); } catch { /* primera vez */ }
  try {
    db = bytes ? new SQL.Database(bytes) : new SQL.Database();
  } catch (e) {
    // archivo dañado: se aparta y se empieza de cero
    console.error('Base de datos dañada, se crea una nueva:', e);
    try { fs.renameSync(file, `${file}.danado-${Date.now()}`); } catch { /* nada */ }
    db = new SQL.Database();
  }
  db.run(SCHEMA);
  // la versión anterior tenía sgdb_id en lugar de gog_id
  const cols = all('PRAGMA table_info(game_info)').map((c) => c.name);
  if (!cols.includes('gog_id')) db.run('ALTER TABLE game_info ADD COLUMN gog_id TEXT');
  return db;
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
}

function flush() {
  clearTimeout(saveTimer);
  if (!db || !file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const data = Buffer.from(db.export());
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data);
    try {
      fs.renameSync(tmp, file);
    } catch {
      // en Windows el antivirus o la indexación pueden tener el archivo abierto
      // y el cambio de nombre falla: se escribe directamente
      fs.writeFileSync(file, data);
      try { fs.unlinkSync(tmp); } catch { /* da igual */ }
    }
  } catch (e) {
    console.error('No se pudo guardar la base de datos:', e);
  }
}

function all(sql, params = []) {
  const st = db.prepare(sql);
  st.bind(params);
  const rows = [];
  while (st.step()) rows.push(st.getAsObject());
  st.free();
  return rows;
}

const one = (sql, params) => all(sql, params)[0] || null;

function run(sql, params = []) {
  db.run(sql, params);
  persist();
}

// ---------------- Configuración interna ----------------

function getMeta(key) {
  const r = one('SELECT value FROM meta WHERE key = ?', [key]);
  return r ? r.value : null;
}
function setMeta(key, value) {
  run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
}

// ---------------- Biblioteca ----------------

function upsertGames(list) {
  const now = Date.now();
  db.run('BEGIN');
  for (const g of list) {
    db.run(`INSERT INTO games (id, name, type, target, source, steam_app_id, first_seen, last_seen)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, target = excluded.target,
              source = excluded.source, steam_app_id = excluded.steam_app_id, last_seen = excluded.last_seen`,
    [g.id, g.name, g.type, g.target, g.source, g.steamAppId || null, now, now]);
  }
  db.run('COMMIT');
  persist();
}

function stats(id) {
  return one('SELECT last_played, playtime_ms, user_rating FROM games WHERE id = ?', [id])
    || { last_played: 0, playtime_ms: 0, user_rating: 0 };
}

function setLastPlayed(id, ts) { run('UPDATE games SET last_played = ? WHERE id = ?', [ts, id]); }
function addPlaytime(id, ms) { run('UPDATE games SET playtime_ms = playtime_ms + ? WHERE id = ?', [Math.round(ms), id]); }
/** Guarda una partida y suma su duración al tiempo jugado del juego. */
function addSession(id, startedAt, endedAt) {
  const ms = Math.max(0, Math.round(endedAt - startedAt));
  if (ms < 60000) return 0; // menos de un minuto no cuenta como partida
  run('INSERT INTO sessions (game_id, started_at, ended_at, duration_ms) VALUES (?, ?, ?, ?)', [id, startedAt, endedAt, ms]);
  run('UPDATE games SET playtime_ms = playtime_ms + ? WHERE id = ?', [ms, id]);
  return ms;
}

function sessionCount(id) {
  return one('SELECT COUNT(*) AS n FROM sessions WHERE game_id = ?', [id]).n;
}

/** Resumen global: tiempo total, últimos 7 días, partidas y los más jugados. */
function playStats() {
  const week = Date.now() - 7 * 86400000;
  return {
    totalMs: one('SELECT COALESCE(SUM(playtime_ms), 0) AS n FROM games').n,
    weekMs: one('SELECT COALESCE(SUM(duration_ms), 0) AS n FROM sessions WHERE ended_at >= ?', [week]).n,
    sessions: one('SELECT COUNT(*) AS n FROM sessions').n,
    played: one('SELECT COUNT(*) AS n FROM games WHERE playtime_ms > 0').n,
    top: all('SELECT id, name, playtime_ms AS ms FROM games WHERE playtime_ms > 0 ORDER BY playtime_ms DESC LIMIT 3')
  };
}

function setUserRating(id, r) { run('UPDATE games SET user_rating = ? WHERE id = ?', [r, id]); }

// ---------------- Información de juegos ----------------

function getInfo(id) {
  const r = one('SELECT * FROM game_info WHERE game_id = ?', [id]);
  if (!r) return null;
  let data = null;
  try { data = r.data ? JSON.parse(r.data) : null; } catch { data = null; }
  return { ...r, data };
}

function saveInfo(id, info) {
  run(`INSERT INTO game_info (game_id, status, sources, query, steam_app_id, wikidata_id, gog_id, data, cover, hero, logo, icon, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(game_id) DO UPDATE SET status = excluded.status, sources = excluded.sources, query = excluded.query,
         steam_app_id = excluded.steam_app_id, wikidata_id = excluded.wikidata_id, gog_id = excluded.gog_id,
         data = excluded.data, cover = excluded.cover, hero = excluded.hero, logo = excluded.logo, icon = excluded.icon,
         fetched_at = excluded.fetched_at`,
  [id, info.status, info.sources || null, info.query || null, info.steam_app_id || null, info.wikidata_id || null,
    info.gog_id || null, info.data ? JSON.stringify(info.data) : null, info.cover || null, info.hero || null,
    info.logo || null, info.icon || null, info.fetched_at || Date.now()]);
}

function deleteInfo(id) { run('DELETE FROM game_info WHERE game_id = ?', [id]); }

function counts() {
  return {
    games: one('SELECT COUNT(*) AS n FROM games').n,
    withInfo: one("SELECT COUNT(*) AS n FROM game_info WHERE status = 'found'").n,
    notFound: one("SELECT COUNT(*) AS n FROM game_info WHERE status = 'not_found'").n
  };
}

module.exports = {
  open, flush, all, one, run, getMeta, setMeta,
  upsertGames, stats, setLastPlayed, addPlaytime, setUserRating, addSession, sessionCount, playStats,
  getInfo, saveInfo, deleteInfo, counts
};
