'use strict';

/**
 * Barra rápida DENTRO del juego (Windows, opcional y por juego).
 *
 * En vez de poner una ventana encima del juego, Aurora dibuja la barra sin ventana
 * (offscreen) y deja cada fotograma en una memoria compartida. Dentro del juego:
 *  - DirectX 9, 11 y 12 y OpenGL: una DLL (aurora_overlay64/32.dll) que Aurora carga
 *    en el proceso del juego y que engancha la función que muestra cada imagen
 *    (Present, SwapBuffers…) para pintar la barra encima.
 *  - Vulkan: una capa de Vulkan (aurora_vk64.dll) registrada en Windows que solo se
 *    activa en los juegos que Aurora abre con la opción encendida (AURORA_OVERLAY=1).
 * Así el juego no pierde el foco, no sale de pantalla completa y no se minimiza.
 * Mientras la barra está abierta la DLL también le quita el mando al juego (XInput y
 * DirectInput), incluso si no puede dibujar dentro y se usa la barra normal.
 *
 * Los programas nativos están en native/overlay (se compilan en GitHub Actions).
 * La estructura de la memoria compartida está descrita en native/overlay/shared.h.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SHM_NAME = 'Local\\AuroraLauncherOverlay';
const MAGIC = 0x4f525541;
const VERSION = 2;
const HEADER = 4096;
const PIXELS = 32 * 1024 * 1024;
const SIZE = HEADER + PIXELS;
// desplazamientos dentro de la cabecera (en bytes)
const OFF = {
  magic: 0, version: 4, visible: 8, blockInput: 12, seq: 16, width: 20, height: 24, stride: 28,
  gamePid: 32, api: 36, presentTick: 40, drawnSeq: 44, error: 48, backWidth: 52, backHeight: 56, format: 60,
  auroraTick: 64, inputTick: 68, hooks: 72
};
const HEADER_USED = 76;
const API = { 0: null, 1: 'DirectX 11', 2: 'Vulkan', 3: 'DirectX 12', 4: 'DirectX 9', 5: 'OpenGL' };
const ERRORS = {
  1: 'el juego no ha cargado DirectX ni OpenGL (¿usa Vulkan desde Steam u otro lanzador?)',
  2: 'el juego usa una versión de DirectX que no se puede usar (DirectX 10 u 8)',
  3: 'no se pudo preparar DirectX en el juego',
  4: 'no se pudo enganchar el dibujado del juego',
  5: 'no se pudieron crear los recursos de dibujo',
  6: 'la imagen de Vulkan del juego no admite dibujar encima',
  7: 'aún no se sabe en qué cola de DirectX 12 dibuja el juego'
};
const HOOKS = [
  [1, 'DXGI'], [2, 'DXGI (DirectX 12)'], [4, 'colas de DirectX 12'], [8, 'DirectX 9'], [16, 'OpenGL'],
  [32, 'XInput'], [64, 'DirectInput'], [128, 'cola de la swapchain'], [256, 'cola de ExecuteCommandLists']
];

// Carpetas o archivos de sistemas antitrampas: en esos juegos nunca se mete nada
// (el último es genérico: cualquier cosa que se llame "anticheat")
const ANTICHEAT = [
  [/^eaanticheat|^ea ?anti.?cheat|javelin/i, 'EA Javelin Anticheat'], [/^neac|^netease.?anti/i, 'NetEase Anti-Cheat'],
  [/^blackcipher/i, 'BlackCipher'], [/^hshield|^hackshield|^ahnlab/i, 'AhnLab HackShield'],
  [/^tenprotect|^tersafe|^tp3helper/i, 'Tencent ACE'], [/^denuvo.?anti.?cheat|^denuvo-ac/i, 'Denuvo Anti-Cheat'],
  [/^easyanticheat/i, 'Easy Anti-Cheat'], [/^battleye$|^be(service|launcher)/i, 'BattlEye'],
  [/^vanguard$|^vgk\.sys$|^vgc\.exe$/i, 'Riot Vanguard'], [/^punkbuster$|^pbsvc/i, 'PunkBuster'],
  [/^gameguard$|^nprotect/i, 'nProtect GameGuard'], [/^xigncode/i, 'XIGNCODE3'], [/^mhyprot/i, 'mhyprot'],
  [/^equ8/i, 'EQU8'], [/^anticheatexpert|^ace-base|^sguard/i, 'Anti-Cheat Expert'], [/^faceit/i, 'FACEIT'],
  [/^eac_launcher|^start_protected_game\.exe$/i, 'Easy Anti-Cheat'], [/^ricochet/i, 'Ricochet'], [/^wellbia|^uncheater/i, 'XIGNCODE3'],
  [/anti.?cheat/i, 'un sistema antitrampas']
];

let backend = null; // { base (BigInt), put(addr, buf, n), get(buf, addr, n), tick() }
let shmError = null;

function binDir() {
  let electronApp = null;
  try { electronApp = require('electron').app; } catch { /* pruebas */ }
  if (electronApp && electronApp.isPackaged) return path.join(process.resourcesPath, 'overlay');
  return path.join(__dirname, '..', 'native', 'bin');
}

const bin = (name) => path.join(binDir(), name);

/** La barra dentro del juego solo existe en Windows. */
function supported() {
  return process.platform === 'win32';
}

/** ¿Está compilado el módulo (DLL e inyector)? Solo Windows. */
function available() {
  return supported() && fs.existsSync(bin('aurora_overlay64.dll')) && fs.existsSync(bin('aurora_inject64.exe'));
}

function vulkanAvailable() {
  return process.platform === 'win32' && fs.existsSync(bin('aurora_vk64.dll'));
}

// ---------- memoria compartida ----------

function openShm() {
  if (backend) return true;
  if (process.platform !== 'win32') return false;
  try {
    const koffi = require('koffi');
    const k32 = koffi.load('kernel32.dll');
    const CreateFileMappingW = k32.func('__stdcall', 'CreateFileMappingW', 'void *', ['intptr_t', 'void *', 'uint32_t', 'uint32_t', 'uint32_t', 'str16']);
    const MapViewOfFile = k32.func('__stdcall', 'MapViewOfFile', 'void *', ['void *', 'uint32_t', 'uint32_t', 'uint32_t', 'size_t']);
    const put = k32.func('__stdcall', 'RtlMoveMemory', 'void', ['uint64_t', 'const uint8_t *', 'size_t']);
    const get = k32.func('__stdcall', 'RtlMoveMemory', 'void', ['_Out_ uint8_t *', 'uint64_t', 'size_t']);
    const GetTickCount = k32.func('__stdcall', 'GetTickCount', 'uint32_t', []);
    const h = CreateFileMappingW(-1, null, 0x04 /* PAGE_READWRITE */, 0, SIZE, SHM_NAME);
    if (!h) throw new Error('CreateFileMappingW');
    const view = MapViewOfFile(h, 0xf001f /* FILE_MAP_ALL_ACCESS */, 0, 0, SIZE);
    if (!view) throw new Error('MapViewOfFile');
    // el handle y la vista se quedan abiertos mientras Aurora esté abierto
    backend = { base: koffi.address(view), put, get, tick: () => GetTickCount(), keep: [h, view] };
    initHeader();
    return true;
  } catch (e) {
    shmError = e.message;
    backend = null;
    return false;
  }
}

/** Para pruebas: usar otra memoria (p. ej. malloc de libc). */
function _useBackend(b) {
  backend = b;
  initHeader();
}

function initHeader() {
  const h = Buffer.alloc(HEADER_USED);
  h.writeUInt32LE(MAGIC, OFF.magic);
  h.writeUInt32LE(VERSION, OFF.version);
  backend.put(backend.base, h, HEADER_USED);
}

function write32(off, v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  backend.put(backend.base + BigInt(off), b, 4);
}

function header() {
  const b = Buffer.alloc(HEADER_USED);
  backend.get(b, backend.base, HEADER_USED);
  const o = {};
  for (const [k, off] of Object.entries(OFF)) o[k] = b.readUInt32LE(off);
  return o;
}

let seq = 0;

/** Deja un fotograma de la barra (BGRA premultiplicado) para que el juego lo dibuje. */
function writeFrame(bitmap, width, height) {
  if (!backend || !bitmap || !width || !height) return false;
  const stride = width * 4;
  const bytes = stride * height;
  if (bytes > PIXELS || bitmap.length < bytes) return false;
  // contador impar mientras se escribe: el juego no usa un fotograma a medias
  seq = (seq + 1) | 1;
  write32(OFF.seq, seq);
  const dims = Buffer.alloc(12);
  dims.writeUInt32LE(width, 0);
  dims.writeUInt32LE(height, 4);
  dims.writeUInt32LE(stride, 8);
  backend.put(backend.base + BigInt(OFF.width), dims, 12);
  backend.put(backend.base + BigInt(HEADER), bitmap, bytes);
  seq += 1;
  write32(OFF.seq, seq);
  return true;
}

let aliveTimer = null;

/** Señal de vida: el juego solo dibuja la barra si Aurora la renueva (cada segundo). */
function alive() {
  if (backend) write32(OFF.auroraTick, backend.tick());
}

let visibleNow = false;
let blockNow = false;

function keepAlive() {
  clearInterval(aliveTimer);
  aliveTimer = null;
  alive();
  if (visibleNow || blockNow) aliveTimer = setInterval(alive, 1000);
}

/** Barra dentro del juego: se dibuja y el juego no recibe el mando. */
function setVisible(v) {
  if (!backend) return;
  visibleNow = !!v;
  blockNow = !!v;
  keepAlive();
  write32(OFF.blockInput, v ? 1 : 0);
  write32(OFF.visible, v ? 1 : 0);
}

/** Barra normal (ventana encima): solo se le quita el mando al juego, si tiene la DLL. */
function setBlockInput(v) {
  if (!backend) return;
  blockNow = !!v || visibleNow;
  keepAlive();
  write32(OFF.blockInput, blockNow ? 1 : 0);
}

/** Qué está pasando dentro del juego: API enganchada, si dibuja ahora mismo, errores. */
function status() {
  if (!backend) return null;
  const h = header();
  const now = backend.tick();
  const age = h.presentTick ? ((now - h.presentTick) >>> 0) : Infinity;
  const inputAge = h.inputTick ? ((now - h.inputTick) >>> 0) : Infinity;
  return {
    pid: h.gamePid,
    api: API[h.api] || null,
    live: !!h.api && age < 1500,
    age,
    // la DLL está cargada en el juego y puede quitarle el mando
    inputLive: inputAge < 2500,
    hooks: HOOKS.filter(([bit]) => h.hooks & bit).map(([, name]) => name),
    error: h.error ? (ERRORS[h.error] || `error ${h.error}`) : null,
    resolution: h.backWidth ? `${h.backWidth}x${h.backHeight}` : null,
    drawnSeq: h.drawnSeq,
    seq
  };
}

/** ¿La barra se puede dibujar ahora mismo dentro del juego? */
function hooked(pids) {
  const s = status();
  if (!s || !s.live) return false;
  return !pids || !pids.length || pids.includes(s.pid);
}

// ---------- cargar la DLL en el juego ----------

const INJECT_ERRORS = {
  1: 'faltan archivos del módulo', 2: 'el proceso del juego ya no existe',
  3: 'el juego se está ejecutando como administrador (abre Aurora como administrador para usarlo dentro)',
  4: 'Windows no dejó crear el hilo en el juego', 5: 'la DLL no se pudo cargar en el juego (¿antivirus?)',
  6: 'el juego es de otro tipo (32/64 bits)', 7: 'no se pudo escribir en la memoria del juego'
};

function run(exe, args) {
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: 30000 }, (err) => {
      if (!err) return resolve(0);
      resolve(typeof err.code === 'number' ? err.code : -1);
    });
  });
}

async function inject(pid) {
  if (!available()) return { ok: false, code: 1, message: INJECT_ERRORS[1] };
  let code = await run(bin('aurora_inject64.exe'), [String(pid), bin('aurora_overlay64.dll')]);
  let bits = 64;
  if (code === 6 && fs.existsSync(bin('aurora_inject32.exe')) && fs.existsSync(bin('aurora_overlay32.dll'))) {
    code = await run(bin('aurora_inject32.exe'), [String(pid), bin('aurora_overlay32.dll')]);
    bits = 32;
  }
  return { ok: code === 0, code, bits, message: code === 0 ? null : (INJECT_ERRORS[code] || `código ${code}`) };
}

// ---------- capa de Vulkan ----------

/**
 * Registra la capa de Vulkan para el usuario actual (sin permisos de administrador).
 * Solo se activa en procesos con AURORA_OVERLAY=1, es decir, los juegos que abre Aurora
 * con la barra dentro del juego activada.
 */
async function registerVulkanLayer(dataDir) {
  if (!vulkanAvailable()) return false;
  const dir = path.join(dataDir, 'vulkan');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, 'aurora_vk_layer.json');
  const json = {
    file_format_version: '1.1.2',
    layer: {
      name: 'VK_LAYER_AURORA_overlay',
      type: 'GLOBAL',
      library_path: bin('aurora_vk64.dll'),
      library_arch: '64',
      api_version: '1.3.290',
      implementation_version: '1',
      description: 'Aurora Launcher: barra rápida dentro del juego',
      functions: {
        vkGetInstanceProcAddr: 'AuroraVk_GetInstanceProcAddr',
        vkGetDeviceProcAddr: 'AuroraVk_GetDeviceProcAddr',
        vkNegotiateLoaderLayerInterfaceVersion: 'AuroraVk_NegotiateLoaderLayerInterfaceVersion'
      },
      enable_environment: { AURORA_OVERLAY: '1' },
      disable_environment: { DISABLE_AURORA_OVERLAY: '1' }
    }
  };
  const text = JSON.stringify(json, null, 2);
  let old = null;
  try { old = fs.readFileSync(manifest, 'utf8'); } catch { /* nuevo */ }
  if (old !== text) fs.writeFileSync(manifest, text);
  const code = await run('reg.exe', ['add', 'HKCU\\Software\\Khronos\\Vulkan\\ImplicitLayers', '/v', manifest, '/t', 'REG_DWORD', '/d', '0', '/f']);
  return code === 0;
}

// ---------- antitrampas ----------

/** Busca un sistema antitrampas en la carpeta del juego (2 niveles). Devuelve su nombre o null. */
function antiCheat(dir) {
  if (!dir) return null;
  const seen = (name) => { for (const [re, label] of ANTICHEAT) if (re.test(name)) return label; return null; };
  const walk = (d, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      const hit = seen(e.name);
      if (hit) return hit;
    }
    if (depth <= 0) return null;
    for (const e of entries) {
      if (e.isDirectory()) {
        const hit = walk(path.join(d, e.name), depth - 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(dir, 2);
}

module.exports = {
  supported, available, vulkanAvailable, openShm, writeFrame, setVisible, setBlockInput, status, hooked, inject,
  registerVulkanLayer, antiCheat, binDir, shmError: () => shmError, _useBackend
};
