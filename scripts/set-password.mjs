// Publica web/key.json: la clave de datos (DATA_KEY) cifrada con una contraseña sencilla,
// para entrar en la app escribiendo la contraseña en lugar de pegar el enlace de activación.
// La contraseña no se guarda en ningún sitio: solo se usa para derivar la clave (PBKDF2).
//
// Uso (PowerShell):
//   $env:APP_PASSWORD='…'; node scripts/set-password.mjs; Remove-Item Env:APP_PASSWORD
// DATA_KEY se toma de la variable DATA_KEY o del enlace de activación del Escritorio.
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const ITERATIONS = 600000;

export function wrapKey(dataKey, password, iterations = ITERATIONS) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(dataKey || '')) throw new Error('DATA_KEY no válida.');
  if (!password) throw new Error('Falta la contraseña.');
  const salt = randomBytes(16), iv = randomBytes(12);
  const kek = pbkdf2Sync(password.normalize('NFC'), salt, iterations, 32, 'sha256');
  const c = createCipheriv('aes-256-gcm', kek, iv);
  const ct = Buffer.concat([c.update(dataKey, 'utf8'), c.final(), c.getAuthTag()]);
  const b = (x) => x.toString('base64url');
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: iterations, salt: b(salt), iv: b(iv), ct: b(ct) };
}

function findDataKey() {
  if (process.env.DATA_KEY) return process.env.DATA_KEY.trim();
  const file = join(process.env.USERPROFILE || homedir(), 'Desktop', 'enlace-activacion-piscina.txt');
  const m = readFileSync(file, 'utf8').match(/#k=([A-Za-z0-9_-]{43})/);
  if (!m) throw new Error(`No encuentro la clave en ${file}`);
  return m[1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'key.json');
  writeFileSync(out, JSON.stringify(wrapKey(findDataKey(), process.env.APP_PASSWORD)) + '\n');
  console.log('web/key.json generado. Haz commit y push para publicarlo.');
}
