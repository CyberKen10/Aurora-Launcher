'use strict';

/**
 * Saber si un juego sigue abierto y cerrarlo (Windows).
 *
 * Muchos juegos se abren a través de un lanzador intermedio que se cierra
 * enseguida, así que no basta con el proceso que abrimos: se buscan los procesos
 * cuyo ejecutable está dentro de la carpeta del juego. Por seguridad nunca se
 * usa una carpeta demasiado general (la raíz de un disco, la carpeta de la
 * biblioteca, Windows, Archivos de programa…).
 */

const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const UNSAFE = /^[a-z]:\\(windows|program files( \(x86\))?|programdata|users)?\\?$/i;

function safeFolder(folder, libraryRoots = []) {
  if (!folder) return null;
  const f = path.resolve(folder);
  if (UNSAFE.test(f)) return null;
  if (f.split(/[\\/]+/).filter(Boolean).length < 2) return null;
  const norm = (x) => path.resolve(x).toLowerCase().replace(/[\\/]+$/, '');
  if (libraryRoots.some((r) => norm(r) === norm(f))) return null;
  if (/[\\/](steamapps[\\/]common|steamapps)$/i.test(f)) return null;
  // ni la carpeta de usuario ni sus carpetas principales (Escritorio, Descargas, AppData…)
  const home = norm(os.homedir());
  if (norm(f) === home || norm(path.dirname(f)) === home) return null;
  if (/[\\/]appdata([\\/](local|roaming|locallow))?$/i.test(f)) return null;
  return f;
}

/** Carpeta que contiene el juego: la que encontró el escáner o la del ejecutable. */
function folderFor(game, exe, libraryRoots) {
  return safeFolder(game.dir, libraryRoots) || safeFolder(exe && path.dirname(exe), libraryRoots);
}

function ps(script, timeout = 15000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout }, (_err, stdout) => resolve(String(stdout || '')));
  });
}

const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

// nombres de programas que no son del juego aunque vengan en su carpeta (motores,
// navegadores, instaladores…): nunca se usan para buscar ni cerrar procesos
const GENERIC = /^(java|javaw|python\d*|pythonw|node|electron|dotnet|cmd|conhost|powershell|pwsh|explorer|rundll32|svchost|steam|steamwebhelper|steamservice|epicgameslauncher|epicwebhelper|galaxyclient|eadesktop|origin|ubisoftconnect|upc|battle\.net|chrome|msedge|msedgewebview2|firefox|crashpad_handler|unitycrashhandler(32|64)?|crashreportclient|crashsender|cefsharp\..*|qtwebengineprocess|ffmpeg|7z|7za|unins\d+|uninstall|vc_?redist.*|dxsetup|dxwebsetup|ue4prereqsetup.*|ueprereqsetup.*|easyanticheat.*|beservice.*|battleye.*|vcredist.*|oalinst|physx.*|dotnetfx.*|directx.*|setup|install(er)?|launcher|start|play|game|run|update(r)?|patcher|config|settings|helper|reporter)$/i;

function exeName(exe) {
  const name = exe ? path.basename(String(exe)).replace(/\.(exe|lnk)$/i, '') : '';
  return name.length >= 3 && !GENERIC.test(name) ? name : null;
}

function allNames({ exe, names } = {}) {
  return [...new Set([exeName(exe), ...(names || []).map(exeName)].filter(Boolean).map((n) => n.toLowerCase()))];
}

/**
 * Procesos del juego: los que tienen su ejecutable dentro de la carpeta del juego,
 * el proceso que abrimos y, por nombre, los ejecutables del juego. El nombre sirve
 * aunque Windows no deje leer la ruta (juegos abiertos como administrador), pero
 * si sabemos la carpeta solo se acepta cuando la ruta no se puede leer o está dentro
 * de ella: así nunca se toca otro programa que se llame igual.
 */
function selector({ folder, pid, exe, names } = {}) {
  const parts = [];
  const nm = allNames({ exe, names });
  const inFolder = folder ? `($_.Path -and $_.Path.StartsWith(${quote(folder + path.sep)}, [StringComparison]::OrdinalIgnoreCase))` : null;
  if (nm.length) {
    const byName = `(@(${nm.map(quote).join(',')}) -contains $_.ProcessName)`;
    parts.push(inFolder ? `(${byName} -and (-not $_.Path -or ${inFolder}))` : byName);
  }
  if (inFolder) parts.push(inFolder);
  if (pid) parts.push(`($_.Id -eq ${Number(pid)})`);
  return `Get-Process | Where-Object { $_.Id -ne ${process.pid} -and (${parts.join(' -or ') || '$false'}) }`;
}

const canWatch = (g) => !!(g && (g.folder || g.pid || allNames(g).length));

/** ¿Hay algún proceso del juego abierto? */
async function isRunning(g) {
  if (process.platform !== 'win32' || !canWatch(g)) return false;
  const out = await ps(`@(${selector(g)}).Count`);
  return Number(out.trim()) > 0;
}

/**
 * Estado del juego mientras carga: 'window' si ya tiene ventana visible,
 * 'running' si está abierto pero aún sin ventana, 'none' si no hay nada.
 */
async function windowState(g) {
  if (process.platform !== 'win32' || !canWatch(g)) return 'unknown';
  const out = await ps(`$p = @(${selector(g)}); if (@($p | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0) { 'window' } elseif ($p.Count -gt 0) { 'running' } else { 'none' }`, 8000);
  const v = out.trim();
  return ['window', 'running', 'none'].includes(v) ? v : 'unknown';
}

/**
 * Procesos del juego: [{ pid, window, mem, path }] ordenados de más a menos memoria
 * (el que tiene ventana y más memoria suele ser el juego de verdad, no su lanzador).
 * path puede venir vacío si Windows no deja leerlo (juegos abiertos como administrador).
 */
async function processes(g) {
  if (process.platform !== 'win32' || !canWatch(g)) return [];
  const out = await ps(`@(${selector(g)}) | Sort-Object WorkingSet64 -Descending | ForEach-Object { "$($_.Id)|$([int]($_.MainWindowHandle -ne 0))|$($_.WorkingSet64)|$($_.Path)" }`, 10000);
  return out.split(/\r?\n/).map((l) => l.trim().split('|')).filter((x) => x.length >= 4 && Number(x[0]) > 0)
    .map(([pid, w, mem, ...p]) => ({ pid: Number(pid), window: w === '1', mem: Number(mem), path: p.join('|') || null }));
}

// Servicios de antitrampas a nivel de sistema: si alguno está en marcha, no se mete
// nada en ningún juego (aunque no se haya encontrado en su carpeta)
const AC_PROCESSES = /^(eaanticheat\.gameservice.*|easyanticheat.*|eac_launcher|beservice.*|faceit.*|ace-.*|sguard.*|neac.*|xigncode.*|gameguard|gamemon.*|equ8.*|blackcipher.*|mhyprot.*|zakynthos.*)$/i;

/** Nombre del primer proceso de antitrampas en marcha, o null. */
async function runningAntiCheat() {
  if (process.platform !== 'win32') return null;
  const out = await ps('Get-Process | ForEach-Object { $_.ProcessName }', 10000);
  const hit = out.split(/\r?\n/).map((l) => l.trim()).find((n) => n && AC_PROCESSES.test(n));
  return hit || null;
}

/**
 * Cierra el juego: primero le pide que se cierre, a los 3 s lo fuerza y, si aún
 * queda algo (juegos abiertos como administrador, que Windows no deja cerrar
 * desde un programa normal), lo cierra con permisos de administrador (Windows
 * pide confirmación). Devuelve 'closed', 'none' (no había nada abierto) o 'left'.
 */
async function closeGame(g) {
  if (process.platform !== 'win32' || !canWatch(g)) return 'none';
  const sel = selector(g);
  if (g.pid) await new Promise((r) => execFile('taskkill', ['/PID', String(g.pid), '/T'], { windowsHide: true }, () => r()));
  const out = await ps(`
    $p = @(${sel})
    if ($p.Count -eq 0) { 'none' } else {
      foreach ($x in $p) { try { [void]$x.CloseMainWindow() } catch {} }
      $t = 0
      while ($t -lt 30 -and @($p | Where-Object { -not $_.HasExited }).Count -gt 0) { Start-Sleep -Milliseconds 100; $t++ }
      $p | Where-Object { -not $_.HasExited } | Stop-Process -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 500
      $left = @(${sel})
      if ($left.Count -gt 0) { 'left:' + (($left | ForEach-Object { $_.Id }) -join ',') } else { 'closed' }
    }
  `, 25000);
  const res = out.trim().split(/\r?\n/).pop() || '';
  if (!res.startsWith('left:')) return res === 'none' ? 'none' : 'closed';
  const ids = res.slice(5).split(',').map(Number).filter((n) => n > 0 && n !== process.pid);
  if (!ids.length) return 'closed';
  // con permisos de administrador (aparece el aviso de Windows)
  const args = ['/F', '/T', ...ids.flatMap((id) => ['/PID', String(id)])].join(' ');
  await ps(`try { Start-Process -FilePath 'taskkill.exe' -ArgumentList ${quote(args)} -Verb RunAs -WindowStyle Hidden -Wait } catch {}`, 120000);
  const still = await ps(`@(${sel}).Count`);
  return Number(still.trim()) > 0 ? 'left' : 'closed';
}

module.exports = { folderFor, safeFolder, isRunning, closeGame, windowState, exeName, processes, runningAntiCheat };
