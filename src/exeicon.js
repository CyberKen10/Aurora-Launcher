'use strict';

/**
 * Saca el icono más grande (normalmente 256×256) que lleva dentro un .exe,
 * sin internet y sin claves. Windows solo da iconos de 32 px con
 * app.getFileIcon, que se ven borrosos en las casillas grandes.
 */

const fs = require('fs');
const path = require('path');
// pe-library y resedit son módulos ES: se cargan con import() la primera vez
let libs = null;
async function load() {
  if (!libs) {
    const [pe, re] = await Promise.all([import('pe-library'), import('resedit')]);
    libs = { NtExecutable: pe.NtExecutable, NtExecutableResource: pe.NtExecutableResource, Resource: re.Resource };
  }
  return libs;
}

const RT_ICON = 3;
const MAX_EXE_BYTES = 512 * 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

async function largestIcon(exeFile) {
  const { NtExecutable, NtExecutableResource, Resource } = await load();
  const st = fs.statSync(exeFile);
  if (st.size > MAX_EXE_BYTES) return null;
  const exe = NtExecutable.from(fs.readFileSync(exeFile), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  if (!groups.length) return null;
  // el icono principal suele ser el grupo con el identificador más bajo
  groups.sort((a, b) => {
    const na = typeof a.id === 'number' ? a.id : Infinity;
    const nb = typeof b.id === 'number' ? b.id : Infinity;
    return na - nb;
  });
  const size = (i) => (i.width || 256) * (i.height || 256);
  const best = [...groups[0].icons].sort((a, b) => size(b) - size(a) || b.bitCount - a.bitCount)[0];
  if (!best) return null;
  const entry = res.entries.find((e) => e.type === RT_ICON && e.id === best.iconID);
  if (!entry) return null;
  return { info: best, data: Buffer.from(entry.bin) };
}

/** Escribe el icono en outBase(.png|.ico). Devuelve la ruta o null si no hay uno de al menos minSize px. */
async function extractIcon(exeFile, outBase, minSize = 64) {
  try {
    const icon = await largestIcon(exeFile);
    if (!icon) return null;
    const w = icon.info.width || 256;
    if (w < minSize) return null;
    fs.mkdirSync(path.dirname(outBase), { recursive: true });
    if (icon.data.subarray(0, 4).equals(PNG_SIG)) {
      fs.writeFileSync(`${outBase}.png`, icon.data);
      return `${outBase}.png`;
    }
    // imagen BMP: se envuelve en un .ico de una sola imagen
    const header = Buffer.alloc(22);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);
    header.writeUInt8(w >= 256 ? 0 : w, 6);
    header.writeUInt8((icon.info.height || 256) >= 256 ? 0 : icon.info.height, 7);
    header.writeUInt8(icon.info.colorCount || 0, 8);
    header.writeUInt8(0, 9);
    header.writeUInt16LE(icon.info.planes || 1, 10);
    header.writeUInt16LE(icon.info.bitCount || 32, 12);
    header.writeUInt32LE(icon.data.length, 14);
    header.writeUInt32LE(22, 18);
    fs.writeFileSync(`${outBase}.ico`, Buffer.concat([header, icon.data]));
    return `${outBase}.ico`;
  } catch {
    return null; // ejecutable raro o protegido: se usa el icono de Windows
  }
}

module.exports = { extractIcon, largestIcon };
