// AES-256-GCM. La clave (32 bytes, base64url) vive en el secreto DATA_KEY y en el móvil, nunca en el repo.
// Formato compatible con WebCrypto en el navegador: ciphertext||tag.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const b64u = { enc: (b) => Buffer.from(b).toString('base64url'), dec: (s) => Buffer.from(s, 'base64url') };

function key(k) {
  const raw = b64u.dec(k || '');
  if (raw.length !== 32) throw new Error('DATA_KEY debe ser una clave de 32 bytes en base64url.');
  return raw;
}

export function encrypt(obj, k) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(k), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
  return { v: 1, alg: 'A256GCM', iv: b64u.enc(iv), ct: b64u.enc(ct) };
}

export function decrypt(box, k) {
  const iv = b64u.dec(box.iv), all = b64u.dec(box.ct);
  const d = createDecipheriv('aes-256-gcm', key(k), iv);
  d.setAuthTag(all.subarray(all.length - 16));
  return JSON.parse(Buffer.concat([d.update(all.subarray(0, all.length - 16)), d.final()]).toString('utf8'));
}
