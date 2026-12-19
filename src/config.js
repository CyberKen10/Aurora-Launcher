'use strict';

const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  folders: [],
  overrides: {}, // id -> { name, cover, hero, hidden, userRating }
  lastPlayed: {}, // id -> timestamp
  playtime: {},   // id -> milisegundos jugados
  sound: true,
  fullscreen: true,
  musicMode: 'builtin', // builtin | custom | off
  musicPath: null,      // archivo o carpeta con tu música
  musicVolume: 0.45,
  sfxVolume: 0.7
};

let cache = null;

function file() {
  return path.join(app.getPath('userData'), 'config.json');
}

function get() {
  if (cache) return cache;
  try {
    cache = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(), 'utf8')) };
  } catch {
    cache = JSON.parse(JSON.stringify(DEFAULTS));
  }
  return cache;
}

function update(fn) {
  const c = get();
  fn(c);
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(c, null, 2));
  } catch (e) {
    console.error('No se pudo guardar la configuración:', e);
  }
  return c;
}

module.exports = { get, update };
