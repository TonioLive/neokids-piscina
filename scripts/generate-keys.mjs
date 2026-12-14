// Genera la clave de datos (AES-256) y las claves VAPID para avisos. Salida JSON.
import { randomBytes } from 'node:crypto';
import webpush from 'web-push';

const vapid = webpush.generateVAPIDKeys();
process.stdout.write(JSON.stringify({
  DATA_KEY: randomBytes(32).toString('base64url'),
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
}));
