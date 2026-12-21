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

function selector(folder, pid, name) {
  const parts = [];
  // por nombre del ejecutable: sirve aunque Windows no deje leer la ruta
  // (juegos abiertos como administrador o con antitrampas)
  if (name) parts.push(`($_.ProcessName -eq ${quote(name)})`);
  if (folder) parts.push(`($_.Path -and $_.Path.StartsWith(${quote(folder + path.sep)}, [StringComparison]::OrdinalIgnoreCase))`);
  if (pid) parts.push(`($_.Id -eq ${Number(pid)})`);
  return `Get-Process | Where-Object { $_.Id -ne ${process.pid} -and (${parts.join(' -or ') || '$false'}) }`;
}

/** ¿Hay algún proceso del juego abierto? */
function exeName(exe) {
  const name = exe ? path.basename(exe).replace(/\.(exe|lnk)$/i, '') : '';
  return name.length >= 3 && !/^(launcher|start|play|game|setup|run)$/i.test(name) ? name : null;
}

async function isRunning({ folder, pid, exe }) {
  const name = exeName(exe);
  if (process.platform !== 'win32' || (!folder && !pid && !name)) return false;
  const out = await ps(`@(${selector(folder, pid, name)}).Count`);
  return Number(out.trim()) > 0;
}

/**
 * Estado del juego mientras carga: 'window' si ya tiene ventana visible,
 * 'running' si está abierto pero aún sin ventana, 'none' si no hay nada.
 */
async function windowState({ folder, pid, exe }) {
  const useName = exeName(exe);
  if (process.platform !== 'win32' || (!folder && !pid && !useName)) return 'unknown';
  const out = await ps(`$p = @(${selector(folder, pid, useName)}); if (@($p | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0) { 'window' } elseif ($p.Count -gt 0) { 'running' } else { 'none' }`, 8000);
  const v = out.trim();
  return ['window', 'running', 'none'].includes(v) ? v : 'unknown';
}

/** Cierra el juego: primero le pide que se cierre y, si no lo hace, lo fuerza. */
async function closeGame({ folder, pid }) {
  if (process.platform !== 'win32' || (!folder && !pid)) return false;
  const sel = selector(folder, pid);
  await ps(`
    $p = @(${sel})
    foreach ($x in $p) { try { [void]$x.CloseMainWindow() } catch {} }
    $t = 0
    while ($t -lt 30 -and @($p | Where-Object { -not $_.HasExited }).Count -gt 0) { Start-Sleep -Milliseconds 100; $t++ }
    $p | Where-Object { -not $_.HasExited } | Stop-Process -Force -ErrorAction SilentlyContinue
  `);
  if (pid) {
    await new Promise((r) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => r()));
  }
  return true;
}

module.exports = { folderFor, safeFolder, isRunning, closeGame, windowState };
