// VistaPool (Hayward/Sugar Valley): Firebase Auth + Firestore REST. Solo lectura.
// Equivalente a pool_vista() de gestion/piscina/connector.php.
import { http } from '../http.mjs';

// Clave web pública de la app vistapool.es (no es un secreto; está en su JS público).
const FIREBASE_WEB_KEY = 'AIzaSyBLaxiyZ2nS1KgRBqWe-NY4EG7OzG5fKpE';
const PROJECT = 'hayward-europe';

export function firestoreValue(v) {
  if (v == null) return null;
  if ('mapValue' in v) {
    const out = {};
    for (const [k, x] of Object.entries(v.mapValue.fields || {})) out[k] = firestoreValue(x);
    return out;
  }
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(firestoreValue);
  const first = Object.values(v)[0];
  return first === undefined ? null : first;
}

const num = (x) => (x !== null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);

export function parsePool(doc) {
  if (!doc || !doc.fields) throw new Error('VistaPool no ha devuelto lecturas.');
  const pool = {};
  for (const [k, v] of Object.entries(doc.fields)) pool[k] = firestoreValue(v);
  const main = pool.main || {};
  const values = {};
  const ph = num(pool.modules?.ph?.current);
  if (main.hasPH && ph !== null) values.ph = ph / 100;
  const rx = num(pool.modules?.rx?.current);
  if (main.hasRX && rx !== null) values.rx = rx;
  if (pool.filtration?.status !== undefined) {
    const s = String(pool.filtration.status);
    values.filtration = s === '1' ? 'Encendida' : s === '0' ? 'Apagada' : 'Estado no reconocido';
  }
  // La sonda de temperatura de VistaPool está oculta en esta instalación: no se muestra.
  return { values, source_time: num(pool.updatedAt), device_online: !!pool.present };
}

export async function readVista({ email, password, poolId }) {
  const raw = await http(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_WEB_KEY}`, {
    post: JSON.stringify({ email, password, returnSecureToken: true }),
    headers: { 'Content-Type': 'application/json', Referer: 'https://vistapool.es/' },
  }).catch(() => { throw new Error('VistaPool no acepta el acceso: revisa la cuenta.'); });
  const token = JSON.parse(raw).idToken;
  if (!token) throw new Error('VistaPool no acepta el acceso: revisa la cuenta.');
  const doc = await http(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/pools/${encodeURIComponent(poolId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parsePool(JSON.parse(doc));
}
