'use strict';

/**
 * Imágenes de internet guardadas en el PC (protocolo aurora-net://u/<url en base64url>).
 *
 * La primera vez se descargan y se guardan en Datos\cache\web; a partir de ahí se
 * sirven desde el disco, también sin internet. Las que no existen (404) se apuntan
 * y no se vuelven a pedir hasta pasada una semana.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TYPES = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bin': 'application/octet-stream' };
const MISSING_MS = 7 * 24 * 3600 * 1000;

let dir = null;
let fetchImpl = null;
const inflight = new Map();

function init(opts) {
  dir = opts.dir;
  fetchImpl = opts.fetch;
}

const decode = (u) => {
  try { return Buffer.from(new URL(u).pathname.replace(/^\//, ''), 'base64url').toString('utf8'); } catch { return null; }
};

function local(key) {
  for (const ext of Object.keys(TYPES)) {
    const f = path.join(dir, key + ext);
    if (fs.existsSync(f)) return { file: f, type: TYPES[ext] };
  }
  return null;
}

async function download(remote, key) {
  const missing = path.join(dir, `${key}.404`);
  try {
    const res = await fetchImpl(remote);
    if ([403, 404, 410].includes(res.status)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(missing, '');
      return null;
    }
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return null;
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = Object.keys(TYPES).find((e) => TYPES[e] === type) || '.bin';
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, key + ext);
    fs.writeFileSync(`${f}.part`, buf);
    fs.renameSync(`${f}.part`, f);
    fs.rmSync(missing, { force: true });
    return { buf, type: TYPES[ext] };
  } catch {
    return null; // sin internet: no se apunta nada, se volverá a intentar
  }
}

/** Respuesta para una petición aurora-net://… */
async function handle(url) {
  const remote = decode(url);
  if (!remote || !/^https:\/\//i.test(remote) || !dir) return new Response(null, { status: 400 });
  const key = crypto.createHash('sha1').update(remote).digest('hex');
  const hit = local(key);
  if (hit) return new Response(fs.readFileSync(hit.file), { headers: { 'content-type': hit.type } });
  try {
    if (Date.now() - fs.statSync(path.join(dir, `${key}.404`)).mtimeMs < MISSING_MS) return new Response(null, { status: 404 });
  } catch { /* no está apuntada */ }
  if (!inflight.has(key)) inflight.set(key, download(remote, key).finally(() => inflight.delete(key)));
  const r = await inflight.get(key);
  return r ? new Response(r.buf, { headers: { 'content-type': r.type } }) : new Response(null, { status: 404 });
}

module.exports = { init, handle };
