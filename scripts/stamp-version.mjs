// Sella la app con su versión antes de publicarla (lo ejecuta el workflow).
// La versión es una huella de los archivos de web/ (sin data/ ni version.json): solo cambia
// cuando cambia la app, no cuando cambian las lecturas.
//   - escribe web/version.json  → la app lo consulta para saber si hay versión nueva
//   - sustituye __APP_VERSION__ en app.js y sw.js → cada versión tiene su propia caché
// Uso: node scripts/stamp-version.mjs [carpeta web]
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLACEHOLDER = '__APP_VERSION__';

function files(dir, root = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    const rel = relative(root, p).split(sep).join('/');
    if (rel === 'data' || rel === 'version.json') continue;
    if (e.isDirectory()) out.push(...files(p, root)); else out.push(rel);
  }
  return out.sort();
}

export function computeVersion(webDir) {
  const h = createHash('sha256');
  for (const rel of files(webDir)) {
    // Normaliza saltos de línea: la misma app da la misma versión en Windows y en Linux.
    const buf = readFileSync(join(webDir, rel));
    const norm = /\.(js|css|html|json|webmanifest|txt)$/.test(rel) ? Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n')) : buf;
    h.update(rel).update('\0').update(norm).update('\0');
  }
  return h.digest('hex').slice(0, 10);
}

export function stamp(webDir) {
  const version = computeVersion(webDir);
  writeFileSync(join(webDir, 'version.json'), JSON.stringify({ version, built_at: Math.floor(Date.now() / 1000) }) + '\n');
  for (const f of ['app.js', 'sw.js']) {
    const p = join(webDir, f);
    writeFileSync(p, readFileSync(p, 'utf8').split(PLACEHOLDER).join(version));
  }
  return version;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2] || join(fileURLToPath(new URL('..', import.meta.url)), 'web');
  console.log(`Versión de la app: ${stamp(dir)}`);
}
