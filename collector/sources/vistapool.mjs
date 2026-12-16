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
  const schedule = filtrationSchedule(pool.filtration);
  if (schedule) values.filtration_schedule = schedule;
  // La sonda de temperatura de VistaPool está oculta en esta instalación: no se muestra.
  return { values, source_time: num(pool.updatedAt), device_online: !!pool.present };
}

// Modos de filtración de los equipos NeoPool (Sugar Valley) que usa VistaPool.
const FILT_MODES = { 0: 'Manual', 1: 'Automático', 2: 'Calefacción', 3: 'Smart', 4: 'Inteligente', 13: 'Lavado de filtro' };

// Horario de filtración: hasta 3 tramos en segundos desde las 0:00 (hora del equipo). 0–0 = tramo sin usar.
export function filtrationSchedule(f) {
  if (!f || f.mode === undefined) return null;
  const mode = num(f.mode);
  const intervals = [1, 2, 3].map((i) => f[`interval${i}`]).filter(Boolean)
    .map((t) => ({ from: num(t.from), to: num(t.to) }))
    .filter((t) => t.from !== null && t.to !== null && t.from !== t.to);
  const intelMinutes = num(f.intel?.time);
  return { mode, mode_label: FILT_MODES[mode] ?? 'Modo desconocido', intervals, intel_minutes: mode === 4 ? intelMinutes : null };
}

const hhmm = (sec) => `${Math.floor(sec / 3600) % 24}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;
// Texto corto para la app: «Automático · 6:30–20:00».
export function describeSchedule(s) {
  if (!s) return '';
  if (s.mode === 0) return 'Manual · sin horario';
  if (s.mode === 13) return 'Lavado de filtro';
  if (s.mode === 4) return s.intel_minutes ? `Inteligente · ${Math.round(s.intel_minutes / 60 * 10) / 10} h al día` : 'Inteligente';
  const tramos = s.intervals.map((t) => `${hhmm(t.from)}–${hhmm(t.to)}`).join(' · ');
  return tramos ? `${s.mode_label} · ${tramos}` : `${s.mode_label} · sin tramos`;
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
