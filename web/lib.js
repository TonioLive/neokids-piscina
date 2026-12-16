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

export async function loadStatus(base, key = getKey()) {
  const r = await fetch(new URL(`data/status.enc.json?t=${Date.now()}`, base), { cache: 'no-store' });
  if (!r.ok) throw new Error(`No se pueden descargar las lecturas (HTTP ${r.status}).`);
  try { return await decryptBox(await r.json(), key); }
  catch { throw Object.assign(new Error('La clave de este dispositivo no abre las lecturas.'), { badKey: true }); }
}

// ——— Escritura: órdenes al monitor (workflow_dispatch con un token limitado a este workflow) ———
export async function loadWriter(base, key = getKey()) {
  const r = await fetch(new URL(`data/write.enc.json?t=${Date.now()}`, base), { cache: 'no-store' });
  if (!r.ok) throw new Error('Falta configurar la clave de escritura del monitor (WRITE_TOKEN).');
  return decryptBox(await r.json(), key);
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
export async function commandAndWait(base, writer, cmd, check, { onTick, timeoutMs = 5 * 60000, resendAfterMs = 150000 } = {}) {
  const start = Date.now();
  await sendCommand(writer, cmd);
  let resent = false;
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 10000));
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
