// Utilidades compartidas por la app y la administración del panel de TV.
// `base` es la URL raíz de la app (donde están key.json y data/).
export const KEY_STORE = 'nk-data-key';
export const getKey = () => { try { return localStorage.getItem(KEY_STORE); } catch { return null; } };
export const setKey = (k) => { try { k ? localStorage.setItem(KEY_STORE, k) : localStorage.removeItem(KEY_STORE); } catch { /* modo privado */ } };

export const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function decryptBox(box, k) {
  const key = await crypto.subtle.importKey('raw', b64u(k), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u(box.iv) }, key, b64u(box.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

export function extractKey(text) {
  const t = (text || '').trim();
  const m = t.match(/[#&?]k=([A-Za-z0-9_-]{43})/) || t.match(/^([A-Za-z0-9_-]{43})$/);
  return m ? m[1] : null;
}

// Contraseña → clave de datos (key.json guarda la DATA_KEY envuelta con PBKDF2 + AES-GCM).
export async function keyFromPassword(password, base) {
  const r = await fetch(new URL(`key.json?t=${Date.now()}`, base), { cache: 'no-store' });
  if (!r.ok) throw new Error('La entrada con contraseña no está configurada.');
  const w = await r.json();
  const pass = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  const kek = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64u(w.salt), iterations: w.iter }, pass, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  try {
    const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u(w.iv) }, kek, b64u(w.ct));
    return new TextDecoder().decode(raw);
  } catch { throw new Error('Contraseña incorrecta.'); }
}

// ——— Lectura rápida ———
// El monitor publica las lecturas en la rama «datos» del repositorio. Se leen por la API de GitHub,
// que las sirve al instante (GitHub Pages tarda hasta 20 min en servir un despliegue nuevo).
// Orden: API con el token de la app (5000 peticiones/h) → API sin token (60/h por conexión) →
// raw.githubusercontent.com (caché de 5 min) → GitHub Pages (copia de respaldo, cada 30 min).
// Con ETag: si nada ha cambiado GitHub responde 304 sin datos, así que recargar cuesta muy poco.
export const REPO = 'TonioLive/neokids-piscina';
export const DATA_BRANCH = 'datos';
const CACHE_PREFIX = 'nk-cache:';
const memo = new Map();

const store = {
  get(name) {
    if (memo.has(name)) return memo.get(name);
    try { const v = JSON.parse(localStorage.getItem(CACHE_PREFIX + name)); if (v) memo.set(name, v); return v; } catch { return null; }
  },
  set(name, v) { memo.set(name, v); try { localStorage.setItem(CACHE_PREFIX + name, JSON.stringify(v)); } catch { /* lleno o modo privado */ } },
  clear() { memo.clear(); try { for (const k of Object.keys(localStorage)) if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k); } catch { /* nada */ } },
};
export const clearCache = () => store.clear();

async function timed(url, opts = {}, ms = 6000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal, cache: 'no-store' }); } finally { clearTimeout(t); }
}

let apiBlockedUntil = 0; // si la API dice «límite superado», se usa el respaldo un rato
let tokenCantRead = false; // token sin permiso de lectura: se deja de usar para leer
async function fromApi(name, token) {
  if (Date.now() < apiBlockedUntil) throw new Error('API en pausa');
  if (token && tokenCantRead) throw new Error('token sin lectura');
  const cached = store.get(name);
  const headers = { Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cached?.etag) headers['If-None-Match'] = cached.etag;
  const r = await timed(`https://api.github.com/repos/${REPO}/contents/${name}?ref=${DATA_BRANCH}`, { headers });
  if (r.status === 304 && cached) return { body: cached.body, changed: false };
  if (r.status === 403 || r.status === 429) {
    if (r.headers.get('x-ratelimit-remaining') === '0') { if (!token) apiBlockedUntil = Date.now() + 10 * 60000; }
    else if (token) tokenCantRead = true;
    throw new Error(`API ${r.status}`);
  }
  if (r.status === 401) throw Object.assign(new Error('token'), { badToken: true });
  if (!r.ok) throw new Error(`API ${r.status}`);
  const body = await r.text();
  store.set(name, { body, etag: r.headers.get('etag'), at: Date.now() });
  return { body, changed: body !== cached?.body };
}
async function fromUrl(name, url) {
  const r = await timed(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = await r.text();
  // El respaldo puede ir por detrás de la copia guardada: no la sustituye (quien descifra compara
  // generated_at y se queda con la más reciente).
  return { body, changed: body !== store.get(name)?.body };
}

// Devuelve el texto del fichero de datos `name` (p. ej. now.enc.json) por la vía más rápida disponible.
export async function fetchData(name, base, { token = getWriterToken() } = {}) {
  const tries = [];
  if (token) tries.push(() => fromApi(name, token));
  tries.push(() => fromApi(name, null));
  tries.push(() => fromUrl(name, `https://raw.githubusercontent.com/${REPO}/${DATA_BRANCH}/${name}`));
  tries.push(() => fromUrl(name, new URL(`data/${name}?t=${Date.now()}`, base)));
  let last;
  for (const t of tries) {
    try { return await t(); } catch (e) { last = e; if (e.badToken) forgetWriter(); }
  }
  throw last || new Error('Sin conexión');
}

// Última copia guardada en el dispositivo (para pintar al instante al abrir la app).
export const cachedData = (name) => store.get(name)?.body ?? null;

export async function openBox(text, key = getKey()) {
  try { return await decryptBox(JSON.parse(text), key); }
  catch { throw Object.assign(new Error('La clave de este dispositivo no abre las lecturas.'), { badKey: true }); }
}

// Estado ligero (sin historial). Compatible con el formato antiguo (status.enc.json en Pages).
export async function loadStatus(base, key = getKey()) {
  try {
    const { body } = await fetchData('now.enc.json', base);
    return await openBox(body, key);
  } catch (e) {
    if (e.badKey) throw e;
    const r = await timed(new URL(`data/status.enc.json?t=${Date.now()}`, base));
    if (!r.ok) throw new Error(`No se pueden descargar las lecturas (HTTP ${r.status}).`);
    return openBox(await r.text(), key);
  }
}

// ——— Escritura: órdenes al monitor (workflow_dispatch con un token limitado a este workflow) ———
// El token de escritura se guarda descifrado solo en memoria/almacenamiento del dispositivo, igual
// que la clave de datos (quien tiene la clave de datos ya puede abrir write.enc.json).
const WRITER_STORE = 'nk-writer';
let writerMemo = null;
export function getWriterToken() {
  if (writerMemo) return writerMemo.token;
  try { writerMemo = JSON.parse(localStorage.getItem(WRITER_STORE)); } catch { writerMemo = null; }
  return writerMemo?.token || null;
}
function forgetWriter() { writerMemo = null; try { localStorage.removeItem(WRITER_STORE); } catch { /* nada */ } }

export async function loadWriter(base, key = getKey(), { refresh = false } = {}) {
  if (!refresh && getWriterToken()) return writerMemo;
  let text;
  try { text = (await fromApi('write.enc.json', null)).body; }
  catch {
    const r = await timed(new URL(`data/write.enc.json?t=${Date.now()}`, base));
    if (!r.ok) throw new Error('Falta configurar la clave de escritura del monitor (WRITE_TOKEN).');
    text = await r.text();
  }
  writerMemo = await decryptBox(JSON.parse(text), key);
  try { localStorage.setItem(WRITER_STORE, JSON.stringify(writerMemo)); } catch { /* nada */ }
  return writerMemo;
}

export async function sendCommand(writer, cmd) {
  const r = await fetch(`https://api.github.com/repos/${writer.repo}/actions/workflows/${writer.workflow}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${writer.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: writer.ref || 'main', inputs: { cmd: JSON.stringify(cmd) } }),
  });
  if (r.status === 204) return;
  if (r.status === 401 || r.status === 403) throw new Error('La clave de escritura ha caducado o no tiene permiso. Hay que renovarla.');
  throw new Error(`GitHub no ha aceptado la orden (HTTP ${r.status}).`);
}

// Envía la orden y espera a que el monitor la publique (check(datos) === true). Si una ejecución
// se pierde (GitHub descarta una en cola cuando llega otra), la reenvía una vez.
export async function commandAndWait(base, writer, cmd, check, { onTick, timeoutMs = 4 * 60000, resendAfterMs = 120000, everyMs = 3000 } = {}) {
  const start = Date.now();
  await sendCommand(writer, cmd);
  let resent = false;
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, everyMs));
    onTick?.(Math.round((Date.now() - start) / 1000));
    try { const d = await loadStatus(base); if (check(d)) return d; } catch { /* reintenta */ }
    if (!resent && Date.now() - start > resendAfterMs) { resent = true; await sendCommand(writer, cmd).catch(() => {}); }
  }
  throw new Error('El monitor no ha confirmado el cambio todavía. Revísalo en unos minutos.');
}

// Mismo identificador de dispositivo que calcula el colector (sha256 del endpoint, 16 hex).
export async function deviceId(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
