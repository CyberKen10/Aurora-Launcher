'use strict';

/**
 * Poner la ventana de un juego delante (Windows).
 *
 * Cuando un juego se abre mientras Aurora está delante, Windows no le deja quitarle
 * el foco; muchos juegos a pantalla completa se minimizan entonces solos. Aurora sí
 * puede pasarle el foco: restaura la ventana del juego si está minimizada y la pone
 * delante. Se usa al abrir un juego y al cerrar la barra rápida.
 */

let u = null; // funciones de user32 (o false si no se pueden cargar)

function api() {
  if (u !== null) return u || null;
  if (process.platform !== 'win32') { u = false; return null; }
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const POINT = koffi.struct('AuroraPOINT', { x: 'int32_t', y: 'int32_t' });
    const RECT = koffi.struct('AuroraRECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
    const PLACEMENT = koffi.struct('AuroraWINDOWPLACEMENT', {
      length: 'uint32_t', flags: 'uint32_t', showCmd: 'uint32_t', ptMinPosition: POINT, ptMaxPosition: POINT, rcNormalPosition: RECT
    });
    const EnumProc = koffi.proto('__stdcall', 'AuroraEnumWindowsProc', 'int', ['void *', 'intptr_t']);
    const f = (name, ret, args) => user32.func('__stdcall', name, ret, args);
    u = {
      koffi,
      EnumProc,
      EnumWindows: f('EnumWindows', 'int', [koffi.pointer(EnumProc), 'intptr_t']),
      GetWindowThreadProcessId: f('GetWindowThreadProcessId', 'uint32_t', ['void *', koffi.out(koffi.pointer('uint32_t'))]),
      IsWindowVisible: f('IsWindowVisible', 'int', ['void *']),
      IsIconic: f('IsIconic', 'int', ['void *']),
      GetWindow: f('GetWindow', 'void *', ['void *', 'uint32_t']),
      GetWindowPlacement: f('GetWindowPlacement', 'int', ['void *', koffi.inout(koffi.pointer(PLACEMENT))]),
      GetWindowTextLengthW: f('GetWindowTextLengthW', 'int', ['void *']),
      GetClassNameW: f('GetClassNameW', 'int', ['void *', 'void *', 'int']),
      ShowWindow: f('ShowWindow', 'int', ['void *', 'int']),
      SetForegroundWindow: f('SetForegroundWindow', 'int', ['void *']),
      BringWindowToTop: f('BringWindowToTop', 'int', ['void *']),
      GetForegroundWindow: f('GetForegroundWindow', 'void *', []),
      keybd_event: f('keybd_event', 'void', ['uint8_t', 'uint8_t', 'uint32_t', 'uintptr_t']),
      AttachThreadInput: f('AttachThreadInput', 'int', ['uint32_t', 'uint32_t', 'int']),
      GetCurrentThreadId: koffi.load('kernel32.dll').func('__stdcall', 'GetCurrentThreadId', 'uint32_t', []),
      GetWindowThreadId: f('GetWindowThreadProcessId', 'uint32_t', ['void *', 'void *']),
      SetForegroundWindowN: f('SetForegroundWindow', 'int', ['uintptr_t']),
      BringWindowToTopN: f('BringWindowToTop', 'int', ['uintptr_t'])
    };
  } catch {
    u = false;
  }
  return u || null;
}

function pidOf(w, hwnd) {
  const out = [0];
  w.GetWindowThreadProcessId(hwnd, out);
  return out[0];
}

function className(w, hwnd) {
  const buf = Buffer.alloc(512);
  const n = w.GetClassNameW(hwnd, buf, 256);
  return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
}

/** Ventana principal de esos procesos: visible, sin dueño y la más grande. */
function mainWindow(pids) {
  const w = api();
  if (!w || !pids || !pids.length) return null;
  const set = new Set(pids.map(Number));
  let best = null;
  let bestArea = -1;
  const cb = w.koffi.register((hwnd) => {
    try {
      if (!w.IsWindowVisible(hwnd) || w.GetWindow(hwnd, 4 /* GW_OWNER */)) return 1;
      if (!set.has(pidOf(w, hwnd))) return 1;
      const pl = { length: 44, flags: 0, showCmd: 0, ptMinPosition: { x: 0, y: 0 }, ptMaxPosition: { x: 0, y: 0 }, rcNormalPosition: { left: 0, top: 0, right: 0, bottom: 0 } };
      if (!w.GetWindowPlacement(hwnd, pl)) return 1;
      const r = pl.rcNormalPosition;
      const iconic = !!w.IsIconic(hwnd);
      // minimizada cuenta por su tamaño normal (si no, parecería diminuta)
      let area = Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
      if (w.GetWindowTextLengthW(hwnd) > 0) area += 1;
      if (iconic && area < 1) area = 1;
      if (area > bestArea) { bestArea = area; best = hwnd; }
    } catch { /* ventana que desaparece */ }
    return 1;
  }, w.koffi.pointer(w.EnumProc));
  try {
    w.EnumWindows(cb, 0);
  } finally {
    w.koffi.unregister(cb);
  }
  return best;
}

/**
 * Pone una ventana delante aunque Aurora no tenga el foco. Windows solo deja cambiar
 * el foco al programa que lo tiene o que acaba de usar el teclado (el mando no cuenta):
 * primero se pide normal, luego "enganchados" a la ventana que tiene el foco y, como
 * último recurso, simulando la tecla Alt.
 */
function forceForeground(w, set, top, fgThreadOf) {
  if (set()) { top(); return true; }
  const fg = w.GetForegroundWindow();
  const fgThread = fg ? fgThreadOf(fg) : 0;
  const me = w.GetCurrentThreadId();
  let ok = false;
  if (fgThread && fgThread !== me && w.AttachThreadInput(me, fgThread, 1)) {
    ok = !!set();
    top();
    w.AttachThreadInput(me, fgThread, 0);
  }
  if (!ok) {
    w.keybd_event(0x12, 0, 0, 0);
    ok = !!set();
    w.keybd_event(0x12, 0, 2 /* KEYEVENTF_KEYUP */, 0);
    top();
  }
  return ok;
}

/**
 * Pone delante la ventana principal de esos procesos (restaurándola si estaba
 * minimizada). Devuelve 'front', 'restored', 'none' (sin ventana) o 'failed'.
 */
function focusProcesses(pids) {
  const w = api();
  if (!w) return 'failed';
  const hwnd = mainWindow(pids);
  if (!hwnd) return 'none';
  let restored = false;
  if (w.IsIconic(hwnd)) { w.ShowWindow(hwnd, 9 /* SW_RESTORE */); restored = true; }
  const ok = forceForeground(w, () => w.SetForegroundWindow(hwnd), () => w.BringWindowToTop(hwnd), (fg) => w.GetWindowThreadId(fg, null));
  if (!ok) return 'failed';
  return restored ? 'restored' : 'front';
}

/** Pone delante una ventana de Aurora (getNativeWindowHandle() de Electron). */
function focusNative(handle) {
  const w = api();
  if (!w || !Buffer.isBuffer(handle)) return false;
  const h = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
  if (!h) return false;
  try {
    return forceForeground(w, () => w.SetForegroundWindowN(h), () => w.BringWindowToTopN(h), (fg) => w.GetWindowThreadId(fg, null));
  } catch {
    return false;
  }
}

/** ¿La ventana del juego está minimizada? (null si no hay ventana). */
function isMinimized(pids) {
  const w = api();
  if (!w) return null;
  const hwnd = mainWindow(pids);
  return hwnd ? !!w.IsIconic(hwnd) : null;
}

/**
 * ¿El foco está "libre"? Es decir, en Aurora, en el escritorio/barra de tareas o en
 * ninguna ventana (no en otro programa que el usuario haya abierto a propósito).
 */
function focusIsFree(ownPids = [process.pid]) {
  const w = api();
  if (!w) return false;
  const fg = w.GetForegroundWindow();
  if (!fg) return true;
  if (ownPids.includes(pidOf(w, fg))) return true;
  return /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd)$/.test(className(w, fg));
}

/** ¿La ventana que tiene el foco es de esos procesos? */
function foregroundIs(pids) {
  const w = api();
  if (!w) return false;
  const fg = w.GetForegroundWindow();
  return !!fg && pids.map(Number).includes(pidOf(w, fg));
}

module.exports = { focusProcesses, focusNative, isMinimized, focusIsFree, foregroundIs, mainWindow };
