'use strict';

/**
 * Lectura del mando desde el proceso principal (solo Windows, XInput).
 *
 * El mando del navegador (Gamepad API) deja de funcionar cuando la ventana del
 * launcher no tiene el foco, es decir, mientras juegas. Para poder abrir la barra
 * rápida con el botón central del mando en mitad de una partida, aquí se lee el
 * mando directamente con XInput (mandos de Xbox y compatibles; los de PlayStation
 * funcionan si usas Steam Input o DS4Windows).
 *
 * - Botón Guía (Xbox): se lee con XInputGetStateEx (ordinal 100 de xinput1_4.dll).
 * - Alternativa: mantener Vista/Back + Menú/Start medio segundo.
 *
 * Emite acciones: 'guide', 'up', 'down', 'left', 'right', 'confirm', 'back'.
 * La navegación (todo menos 'guide') solo se emite si setNavigation(true).
 */

const { EventEmitter } = require('events');

const BTN = {
  UP: 0x0001, DOWN: 0x0002, LEFT: 0x0004, RIGHT: 0x0008,
  START: 0x0010, BACK: 0x0020, A: 0x1000, B: 0x2000, GUIDE: 0x0400
};

const events = new EventEmitter();
let getState = null;
let stateType = null;
let koffi = null;
let timer = null;
let navigation = false;
let available = false;
const slots = [0, 1, 2, 3].map(() => ({ connected: true, nextProbe: 0, buttons: 0, comboSince: 0, comboFired: false }));
const held = {};
const nextRepeat = {};

function load() {
  if (process.platform !== 'win32') return false;
  try {
    koffi = require('koffi');
    stateType = koffi.struct('XINPUT_STATE', {
      dwPacketNumber: 'uint32',
      wButtons: 'uint16',
      bLeftTrigger: 'uint8',
      bRightTrigger: 'uint8',
      sThumbLX: 'int16',
      sThumbLY: 'int16',
      sThumbRX: 'int16',
      sThumbRY: 'int16'
    });
    for (const dll of ['xinput1_4.dll', 'xinput1_3.dll']) {
      try {
        const lib = koffi.load(dll);
        try {
          // XInputGetStateEx: igual que XInputGetState pero incluye el botón Guía
          getState = lib.func('__stdcall', 100, 'uint32', ['uint32', koffi.out(koffi.pointer(stateType))]);
        } catch {
          getState = lib.func('__stdcall', 'XInputGetState', 'uint32', ['uint32', koffi.out(koffi.pointer(stateType))]);
        }
        return true;
      } catch { /* probar la siguiente */ }
    }
  } catch (e) {
    console.warn('XInput no disponible:', e.message);
  }
  return false;
}

function emitNav(act, pressed, now) {
  if (pressed) {
    if (!held[act]) {
      held[act] = true;
      nextRepeat[act] = now + 380;
      if (navigation) events.emit('action', act);
    } else if (['up', 'down', 'left', 'right'].includes(act) && now >= nextRepeat[act]) {
      nextRepeat[act] = now + 120;
      if (navigation) events.emit('action', act);
    }
  } else {
    held[act] = false;
  }
}

function poll() {
  const now = Date.now();
  let buttons = 0;
  let lx = 0;
  let ly = 0;
  for (let i = 0; i < 4; i++) {
    const s = slots[i];
    // consultar un mando desconectado es lento: solo se reintenta cada 2 s
    if (!s.connected && now < s.nextProbe) continue;
    const out = {};
    const r = getState(i, out);
    if (r !== 0) {
      s.connected = false;
      s.nextProbe = now + 2000;
      continue;
    }
    s.connected = true;
    const b = out.wButtons;

    // botón Guía, o Back + Start mantenidos medio segundo
    if ((b & BTN.GUIDE) && !(s.buttons & BTN.GUIDE)) events.emit('action', 'guide');
    const combo = (b & BTN.BACK) && (b & BTN.START);
    if (combo) {
      if (!s.comboSince) s.comboSince = now;
      if (!s.comboFired && now - s.comboSince > 500) { s.comboFired = true; events.emit('action', 'guide'); }
    } else {
      s.comboSince = 0;
      s.comboFired = false;
    }
    s.buttons = b;
    buttons |= b;
    if (Math.abs(out.sThumbLX) > Math.abs(lx)) lx = out.sThumbLX;
    if (Math.abs(out.sThumbLY) > Math.abs(ly)) ly = out.sThumbLY;
  }

  const dz = 18000;
  emitNav('up', (buttons & BTN.UP) || ly > dz, now);
  emitNav('down', (buttons & BTN.DOWN) || ly < -dz, now);
  emitNav('left', (buttons & BTN.LEFT) || lx < -dz, now);
  emitNav('right', (buttons & BTN.RIGHT) || lx > dz, now);
  emitNav('confirm', buttons & BTN.A, now);
  emitNav('back', buttons & BTN.B, now);
}

function schedule() {
  clearInterval(timer);
  // más rápido mientras se navega por la barra; tranquilo el resto del tiempo
  timer = setInterval(() => {
    try { poll(); } catch (e) { console.warn('XInput:', e.message); clearInterval(timer); }
  }, navigation ? 30 : 70);
}

function start() {
  if (timer) return available;
  available = load();
  if (available) schedule();
  return available;
}

function setNavigation(on) {
  if (navigation === on) return;
  navigation = on;
  // al abrir la barra, los botones que ya estaban pulsados no cuentan
  for (const k of Object.keys(held)) held[k] = true;
  if (timer) schedule();
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { events, start, stop, setNavigation, isAvailable: () => available };
