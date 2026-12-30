// Piscina NeoKids — PWA. Descifra data/status.enc.json con la clave guardada en el dispositivo.
const KEY_STORE = 'nk-data-key';
// Versión de esta copia de la app: la sustituye scripts/stamp-version.mjs al publicar.
const APP_VERSION = '__APP_VERSION__';
const STAMPED = !APP_VERSION.startsWith('__');
const REPO = 'TonioLive/neokids-piscina';
import { loadWriter, commandAndWait, deviceId, loadStatus, fetchData, cachedData, openBox, clearCache } from './lib.js';
const BASE = new URL('./', location.href);
const $ = (s) => document.querySelector(s);
const nf = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
const nf1 = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const demo = new URLSearchParams(location.search).has('demo');
let data = null, hours = 24, timer = null;

const ICONS = {
  drop: '<path d="M12 3s-6 6.5-6 10.5a6 6 0 0 0 12 0C18 9.5 12 3 12 3z"/>',
  thermo: '<path d="M10 14.5V5a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 9v7"/>',
  humidity: '<path d="M7 4s-3.5 4-3.5 6.5a3.5 3.5 0 0 0 7 0C10.5 8 7 4 7 4zM16.5 10s-4 4.4-4 7a4 4 0 0 0 8 0c0-2.6-4-7-4-7z"/>',
  ph: '<path d="M9 3h6M10 3v6.5L5 19a1.5 1.5 0 0 0 1.3 2h11.4A1.5 1.5 0 0 0 19 19l-5-9.5V3"/><path d="M7.5 15h9"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  flow: '<path d="M3 8h12a3 3 0 1 0-3-3M3 16h15a3 3 0 1 1-3 3M3 12h9"/>',
  tap: '<path d="M4 9h9a3 3 0 0 1 3 3v2M8 9V6M5 6h6M16 14h2M17 18.5c0 1-1 2-1 2s-1-1-1-2a1 1 0 0 1 2 0z"/>',
  fan: '<circle cx="12" cy="12" r="1.6"/><path d="M12 10.4c-.6-3.2.4-6.4 3-6.4 2.4 0 2.6 3.6-1.4 6.6M13.6 12c3.2-.6 6.4.4 6.4 3 0 2.4-3.6 2.6-6.6-1.4M12 13.6c.6 3.2-.4 6.4-3 6.4-2.4 0-2.6-3.6 1.4-6.6M10.4 12c-3.2.6-6.4-.4-6.4-3 0-2.4 3.6-2.6 6.6 1.4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
};

// ——— Clave y descifrado ———
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
function extractKey(text) {
  const t = (text || '').trim();
  const m = t.match(/[#&?]k=([A-Za-z0-9_-]{43})/) || t.match(/^([A-Za-z0-9_-]{43})$/);
  return m ? m[1] : null;
}
async function decryptBox(box, k) {
  const key = await crypto.subtle.importKey('raw', b64u(k), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u(box.iv) }, key, b64u(box.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}
// Contraseña → clave de datos: key.json guarda la DATA_KEY cifrada con una clave derivada (PBKDF2).
async function keyFromPassword(password) {
  const r = await fetch(`key.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('La entrada con contraseña no está configurada. Usa el enlace de activación.');
  const w = await r.json();
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  const kek = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64u(w.salt), iterations: w.iter }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u(w.iv) }, kek, b64u(w.ct));
    return new TextDecoder().decode(plain);
  } catch { throw new Error('Contraseña incorrecta.'); }
}
const getKey = () => { try { return localStorage.getItem(KEY_STORE); } catch { return null; } };
const setKey = (k) => { try { k ? localStorage.setItem(KEY_STORE, k) : localStorage.removeItem(KEY_STORE); } catch { /* modo privado */ } };

// ——— Carga ———
// now.enc.json trae el estado y la última hora de historial; el historial de 48 h se guarda en el
// dispositivo y solo se descarga entero si falta un tramo. Así cada recarga baja unos pocos KB
// (o nada: si no hay lectura nueva GitHub responde 304).
let hist = [];
function mergeHistory(points) {
  if (!points?.length) return;
  const byAt = new Map(hist.map((p) => [p.at, p]));
  for (const p of points) byAt.set(p.at, p);
  const since = Date.now() / 1000 - 49 * 3600;
  hist = [...byAt.values()].filter((p) => p.at >= since).sort((a, b) => a.at - b.at);
}
let needHistory = false;
function adopt(d) {
  if (d.history) mergeHistory(d.history); // formato antiguo (status.enc.json completo)
  const tail = d.history_tail || [];
  if (tail.length) {
    // ¿Falta un tramo entre lo guardado y la última hora? (app cerrada un rato, primera vez…)
    const before = hist.filter((p) => p.at < tail[0].at).at(-1);
    needHistory = before ? tail[0].at - before.at > ((d.interval_minutes || 5) * 3 + 1) * 60 : tail.length >= 12;
  }
  mergeHistory(tail);
  d.history = hist;
  data = d;
}
let histBusy = false;
async function ensureHistory() {
  if (demo || histBusy || !data || !needHistory) return;
  histBusy = true;
  try {
    const { body } = await fetchData('history.enc.json', BASE);
    const h = await openBox(body, getKey());
    mergeHistory(h.history);
    data.history = hist; needHistory = false;
    render();
  } catch { /* se queda con lo que hay */ } finally { histBusy = false; }
}
async function load() {
  if (demo) return (await import('./demo.js')).demoData();
  return loadStatus(BASE, getKey());
}
// Al abrir la app se pinta al momento la última copia guardada; luego llega la de red.
async function paintCached() {
  if (demo || data) return;
  try {
    const hb = cachedData('history.enc.json');
    if (hb) mergeHistory((await openBox(hb, getKey())).history);
    const nb = cachedData('now.enc.json');
    if (nb) { adopt(await openBox(nb, getKey())); render(); }
  } catch { /* copia ilegible: se espera a la red */ }
}

// ——— Actualizaciones de la app ———
let latestVersion = null;
async function checkUpdate() {
  if (!STAMPED || demo) return showUpdate(null);
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (r.ok) latestVersion = (await r.json()).version || null;
  } catch { /* sin conexión: se mantiene lo último conocido */ }
  showUpdate(latestVersion);
}
function showUpdate(latest) {
  const available = !!(STAMPED && latest && latest !== APP_VERSION);
  $('#upd-dot').hidden = !available;
  $('#upd-dot2').hidden = !available;
  const btn = $('#update-btn');
  if (available) btn.dataset.available = ''; else delete btn.dataset.available;
  $('#update-msg').textContent = !STAMPED ? 'Versión de desarrollo'
    : available ? 'Hay una versión nueva. Pulsa para instalarla.'
    : latest ? 'Tienes la última versión.' : 'No se ha podido comprobar.';
  $('#app-version').textContent = STAMPED ? APP_VERSION : 'desarrollo';
}
async function updateApp() {
  const btn = $('#update-btn');
  btn.disabled = true; $('#update-msg').textContent = 'Actualizando…';
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.update().catch(() => {});
      const sw = reg.installing || reg.waiting;
      // Espera (como mucho 8 s) a que el service worker nuevo tome el control.
      if (sw) await new Promise((ok) => { const t = setTimeout(ok, 8000); sw.addEventListener('statechange', () => { if (sw.state === 'activated') { clearTimeout(t); ok(); } }); });
    }
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* se recarga igualmente */ }
  location.replace(location.pathname + location.search);
}
$('#update-btn').addEventListener('click', updateApp);

let inflight = null, lastUpdateCheck = 0;
// Devuelve 'new' si ha llegado una lectura nueva, 'same' si no hay cambios.
function refresh({ force = false } = {}) {
  if (Date.now() - lastUpdateCheck > 5 * 60000 || force) { lastUpdateCheck = Date.now(); checkUpdate(); }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const d = await load();
      // Nunca se retrocede a una copia más antigua (p. ej. si responde el respaldo de Pages).
      if (data && d.generated_at < data.generated_at) return 'same';
      const isNew = !data || d.generated_at !== data.generated_at;
      adopt(d); render(); ensureHistory();
      return isNew ? 'new' : 'same';
    } catch (e) {
      if (e.badKey) { setKey(null); clearCache(); showLock(e.message); return 'error'; }
      if (!data) $('#hero-title').textContent = 'Sin conexión con el monitor';
      $('#updated').textContent = data ? `Sin conexión · mostrando la lectura de ${ago(data.generated_at)}` : e.message;
      return 'error';
    } finally { schedule(); }
  })().finally(() => { inflight = null; });
  return inflight;
}
// Próxima comprobación: justo cuando se espera la lectura siguiente (cada ciclo publica a los ~30 s
// de empezar). Entre medias no se pregunta, y si se retrasa se mira cada 20 s.
function schedule() {
  clearTimeout(timer);
  if (demo || !data || document.hidden) return;
  const expected = (data.generated_at + (data.interval_minutes || 5) * 60 + 35) * 1000;
  const wait = expected - Date.now();
  timer = setTimeout(refresh, wait > 0 ? Math.min(wait, 120000) : 20000);
}
function nextReadingText() {
  if (!data) return '';
  const s = Math.round(data.generated_at + (data.interval_minutes || 5) * 60 + 35 - Date.now() / 1000);
  return s > 60 ? `la siguiente llega en unos ${Math.ceil(s / 60)} min` : s > 0 ? 'la siguiente llega en menos de un minuto' : 'la siguiente está a punto de llegar';
}

// ——— Utilidades ———
// Horario semanal (lunes primero) → texto de hoy: «Hoy 8:30–13:00 · 16:00–20:00».
const todaySchedule = (week) => {
  if (!Array.isArray(week) || week.length !== 7) return '';
  const day = week[(new Date().getDay() + 6) % 7] || [];
  return day.length ? 'Hoy ' + day.map((t) => `${t.from}–${t.to}`).join(' · ') : 'Hoy sin horario';
};
const ago = (ts) => {
  if (!ts) return 'sin registro';
  const m = Math.round((Date.now() / 1000 - ts) / 60);
  if (m < 1) return 'ahora mismo';
  if (m < 60) return `hace ${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `hace ${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim() : new Date(ts * 1000).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const clamp = (x) => Math.max(0, Math.min(1, x));
const el = (tag, attrs = {}, html = '') => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (html) e.innerHTML = html; return e; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function series(key, h) {
  const since = Date.now() / 1000 - h * 3600;
  return (data.history || []).filter((p) => p.at >= since && typeof p.v?.[key] === 'number').map((p) => [p.at, p.v[key]]);
}

function sparkPath(pts, w = 100, h = 30) {
  if (pts.length < 2) return { line: '', area: '' };
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs); let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 - y0 < 1e-6) { y0 -= 1; y1 += 1; }
  const P = pts.map(([x, y]) => [((x - x0) / (x1 - x0 || 1)) * w, h - ((y - y0) / (y1 - y0)) * h]);
  const line = 'M' + P.map((p) => p.map((n) => n.toFixed(1)).join(' ')).join(' L');
  return { line, area: `${line} L${w} ${h} L0 ${h} Z` };
}

// ——— Render principal ———
function render() {
  const d = data;
  const water = d.metrics.water_temperature;
  $('#hero-temp .num').textContent = water?.value == null ? '—' : nf1.format(water.value);
  const ht = $('#hero-title');
  ht.textContent = d.title; ht.dataset.state = d.state;
  $('#updated').textContent = `Actualizado ${ago(d.generated_at)}`;
  // La dirección de los controladores solo viaja dentro de los datos cifrados (no está en el repo).
  for (const a of document.querySelectorAll('[data-controller-port]')) {
    if (d.controller_host) a.href = `http://${d.controller_host}:${a.dataset.controllerPort}/standard/default.php`;
  }

  const late = Date.now() / 1000 - d.generated_at > (d.interval_minutes * 3 + 5) * 60;
  const banner = $('#stale-banner');
  banner.hidden = !late;
  if (late) banner.textContent = `El monitor no publica lecturas desde ${ago(d.generated_at)}. Revisa la pestaña Actions del repositorio.`;

  // Tiles
  const tiles = $('#tiles'); tiles.replaceChildren();
  const order = ['ph', 'rx', 'free_chlorine', 'combined_chlorine', 'turbidity', 'co2', 'air_temperature', 'humidity', 'outdoor_temperature', 'outdoor_humidity', 'acs_temperature', 'solar_temperature', 'water_supply'];
  const pair = new Set(['co2', 'outdoor_temperature', 'outdoor_humidity', 'acs_temperature', 'solar_temperature']); // informativos en media anchura
  for (const key of order) {
    const m = d.metrics[key]; if (!m) continue;
    const label = m.state === 'info' && m.tile_label ? m.tile_label : m.label;
    const t = el('article', { class: m.monitored || pair.has(key) ? 'tile glass' : 'tile glass wide', 'data-state': m.state, 'aria-label': `${m.title}: ${m.value == null ? 'sin lectura' : nf.format(m.value) + ' ' + m.unit}, ${label}` });
    const unit = m.unit === 'pH' ? '' : `<small>${esc(m.unit)}</small>`;
    const s = sparkPath(series(key, 24));
    let range = '';
    if (m.monitored) {
      const span = m.scale_max - m.scale_min;
      const lo = clamp((m.min - m.scale_min) / span) * 100, hi = clamp((m.max - m.scale_min) / span) * 100;
      const pos = m.value == null ? null : clamp((m.value - m.scale_min) / span) * 100;
      range = `<div class="tile-range"><div class="track"><span class="band" data-l="${lo}" data-w="${hi - lo}"></span>${pos == null ? '' : `<span class="dot" data-l="${pos}"></span>`}</div><div class="track-legend"><span>${nf.format(m.min)}</span><span>${nf.format(m.max)}</span></div></div>`;
    } else {
      range = `<div class="tile-range"><svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none"><path class="area" d="${s.area}"/><path d="${s.line}"/></svg></div>`;
    }
    t.innerHTML = `<div class="tile-head"><svg viewBox="0 0 24 24">${ICONS[m.icon] || ''}</svg>${esc(m.short)}</div>
      <div class="tile-value">${m.value == null ? '—' : nf.format(m.value)}${unit}</div>
      <div class="tile-state">${esc(label)}</div>${range}`;
    tiles.append(t);
  }
  for (const b of tiles.querySelectorAll('[data-l]')) { b.style.left = b.dataset.l + '%'; if (b.dataset.w) b.style.width = b.dataset.w + '%'; }

  const f = el('article', { class: 'tile glass wide filtration', 'data-state': d.filtration.state === 'current' ? (d.filtration.value === 'Encendida' ? 'ok' : 'unknown') : d.filtration.state });
  f.innerHTML = `<div class="lhs"><b>Filtración</b>${d.filtration.detail ? `<small>${esc(d.filtration.detail)}</small>` : ''}</div><span class="pump">${esc(d.filtration.value)}</span>`;
  f.setAttribute('aria-label', `Filtración: ${d.filtration.value}${d.filtration.detail ? ', ' + d.filtration.detail : ''}`);
  const dh = d.dehumidifier;
  if (dh) {
    const g = el('article', { class: 'tile glass wide filtration', 'data-state': dh.state, 'aria-label': `Deshumectadora: ${dh.value}${dh.detail ? ', ' + dh.detail : ''}` });
    const sched = todaySchedule(dh.weekly);
    g.innerHTML = `<div class="lhs"><b>Deshumectadora</b>${dh.detail ? `<small>${esc(dh.detail)}</small>` : ''}${sched ? `<small>${esc(sched)}</small>` : ''}</div><span class="pump">${esc(dh.value)}</span>`;
    g.setAttribute('aria-label', `Deshumectadora: ${dh.value}${dh.detail ? ', ' + dh.detail : ''}${sched ? ', ' + sched : ''}`);
    tiles.prepend(g);
  }
  tiles.prepend(f);

  // Equipos
  const src = $('#sources'); src.replaceChildren();
  for (const s of Object.values(d.sources)) {
    const li = el('li');
    li.innerHTML = `<div class="cell" data-state="${s.state}"><div class="lhs"><span>${esc(s.name)}</span><small>${s.error ? esc(s.error) : 'Último dato ' + ago(s.time)}</small></div><span class="status">${esc(s.label)}</span></div>`;
    src.append(li);
  }

  renderIncidents(); renderHistory(); renderMonitor(); renderMute();
}

function renderIncidents() {
  const list = $('#incidents'); list.replaceChildren();
  const all = data.incidents || [];
  const active = all.filter((i) => i.active);
  const badge = $('#badge'); badge.hidden = !active.length; badge.textContent = active.length;
  if (!all.length) { list.append(el('li', {}, '<p class="empty">Sin incidencias en los últimos 7 días.</p>')); return; }
  for (const i of all.slice(0, 20)) {
    const when = i.active ? `Desde ${ago(i.since)}` : `Resuelta ${ago(i.resolved)}`;
    list.append(el('li', {}, `<div class="cell" data-state="${i.active ? 'attention' : 'ok'}"><div class="lhs"><span>${esc(i.name)}</span><small>${esc(i.reason)}</small></div><span class="status">${when}</span></div>`));
  }
}

function renderHistory() {
  const box = $('#charts'); box.replaceChildren();
  for (const key of ['water_temperature', 'air_temperature', 'humidity', 'ph', 'rx', 'free_chlorine', 'combined_chlorine', 'turbidity', 'co2', 'outdoor_temperature', 'outdoor_humidity', 'acs_temperature', 'solar_temperature', 'water_supply']) {
    const m = data.metrics[key]; if (!m) continue;
    const pts = series(key, hours);
    const card = el('article', { class: 'chart glass' });
    if (pts.length < 2) { card.innerHTML = `<h3>${esc(m.title)}</h3><p class="empty">Aún no hay suficientes lecturas.</p>`; box.append(card); continue; }
    const W = 300, H = 100;
    const ys = pts.map((p) => p[1]);
    let y0 = Math.min(...ys, m.min ?? Infinity), y1 = Math.max(...ys, m.max ?? -Infinity);
    const pad = (y1 - y0) * 0.15 || 1; y0 -= pad; y1 += pad;
    const x0 = Date.now() / 1000 - hours * 3600, x1 = Date.now() / 1000;
    const X = (t) => ((t - x0) / (x1 - x0)) * W, Y = (v) => H - ((v - y0) / (y1 - y0)) * H;
    const line = 'M' + pts.map(([t, v]) => `${X(t).toFixed(1)} ${Y(v).toFixed(1)}`).join(' L');
    const band = m.monitored ? `<rect class="okband" x="0" width="${W}" y="${Y(m.max)}" height="${Y(m.min) - Y(m.max)}"/>` : '';
    // Los textos van en HTML (no dentro del SVG): el SVG se estira al ancho y deformaría las letras.
    const hhmm = (t) => new Date(t * 1000).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    const ticks = [0, 0.5, 1].map((f) => `<span>${f === 1 ? 'ahora' : hhmm(x0 + f * (x1 - x0))}</span>`).join('');
    const last = pts[pts.length - 1][1];
    const unit = esc(m.unit);
    const yd = y1 - y0 >= 20 ? 0 : 1;
    const yf = new Intl.NumberFormat('es-ES', { minimumFractionDigits: yd, maximumFractionDigits: yd });
    const yLabels = `<span>${yf.format(y1)}</span><span>${yf.format(y0)}</span>`;
    card.innerHTML = `<header class="chart-head"><h3>${esc(m.title)}</h3><p class="chart-last">${nf.format(last)}<small>${unit}</small></p></header>
      <p class="chart-range">Mín. ${nf.format(Math.min(...ys))} · Máx. ${nf.format(Math.max(...ys))} ${unit}</p>
      <div class="chart-plot">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(m.title)}: último valor ${nf.format(last)} ${unit}">${band}<line class="grid" x1="0" x2="${W}" y1="${H}" y2="${H}"/><line class="grid" x1="0" x2="${W}" y1="0" y2="0"/><path class="line" d="${line}"/></svg>
        <div class="chart-y" aria-hidden="true">${yLabels}</div>
      </div>
      <div class="chart-x" aria-hidden="true">${ticks}</div>`;
    box.append(card);
  }
}

function renderMonitor() {
  const ul = $('#monitor-info');
  const rows = [
    ['Última publicación', ago(data.generated_at)],
    ['Frecuencia', `cada ${data.interval_minutes} min`],
    ['Dispositivos con avisos', String(data.devices ?? 0)],
    ['Modo', demo ? 'Datos de ejemplo' : 'Lecturas reales cifradas'],
  ];
  ul.innerHTML = rows.map(([a, b]) => `<li><div class="cell"><span>${esc(a)}</span><small>${esc(b)}</small></div></li>`).join('');
}

// ——— Avisos push ———
async function setupPush() {
  const msg = $('#push-msg'), btn = $('#push-btn');
  if (demo) { msg.textContent = 'Los avisos no se activan en el modo de ejemplo.'; return; }
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    msg.textContent = /iPhone|iPad/.test(navigator.userAgent) && !standalone
      ? 'En iPhone, pulsa Compartir y «Añadir a pantalla de inicio». Abre la app desde ese icono y vuelve aquí para activar los avisos.'
      : 'Este navegador no admite avisos.';
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (existing) { showCode(existing); return setupMute(existing); }
  if (!data?.vapid_public_key) { msg.textContent = 'Falta configurar las claves de avisos en el repositorio (VAPID_PUBLIC_KEY).'; return; }
  msg.textContent = 'Recibe un aviso cuando algo falle, aunque la app esté cerrada.';
  btn.hidden = false;
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      if (await Notification.requestPermission() !== 'granted') throw new Error('Permite las notificaciones para esta app en Ajustes del iPhone.');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(data.vapid_public_key) });
      btn.hidden = true; showCode(sub);
    } catch (e) { msg.textContent = e.message; } finally { btn.disabled = false; }
  };
}
function showCode(sub) {
  const j = sub.toJSON();
  const code = 'NKP1.' + btoa(JSON.stringify({ endpoint: j.endpoint, keys: j.keys })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  $('#push-msg').textContent = 'Avisos permitidos en este dispositivo.';
  $('#push-code').value = code;
  $('#push-gh').href = `https://github.com/${REPO}/settings/variables/actions`;
  $('#push-code-box').hidden = false;
  $('#push-copy').onclick = async () => { try { await navigator.clipboard.writeText(code); $('#push-copy').textContent = 'Copiado'; } catch { $('#push-code').select(); } };
}

// ——— Silenciar este dispositivo ———
let muteId = null, muteBusy = false;
async function setupMute(sub) {
  muteId = await deviceId(sub.endpoint);
  // Si el monitor ya conoce este dispositivo, sobra el código de alta y se ofrece silenciarlo.
  if (!(data?.device_ids || []).includes(muteId)) { $('#mute-sec').hidden = true; return; }
  $('#push-code-box').hidden = true;
  $('#push-msg').textContent = 'Este dispositivo recibe los avisos de la piscina.';
  $('#mute-sec').hidden = false;
  renderMute();
}
function muteUntil(kind) {
  const now = Math.floor(Date.now() / 1000);
  if (kind === '1h') return now + 3600;
  if (kind === '2h') return now + 7200;
  if (kind === '6h') return now + 6 * 3600;
  if (kind === 'day') { const d = new Date(); d.setHours(23, 59, 59, 0); return Math.floor(d / 1000); }
  return -1;
}
function renderMute() {
  if (!muteId || !data || muteBusy) return;
  const u = data.mutes?.[muteId];
  const muted = u === -1 || u > Date.now() / 1000;
  const end = muted && u !== -1 ? new Date(u * 1000) : null;
  const sameDay = end && end.toDateString() === new Date().toDateString();
  const t = end && end.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  $('#mute-msg').textContent = !muted ? 'Los avisos llegan a este dispositivo.'
    : u === -1 ? 'Avisos desactivados en este dispositivo hasta que los reactives.'
    : `Avisos silenciados hasta las ${t}${sameDay ? '' : ' del ' + end.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}.`;
  $('#unmute-btn').hidden = !muted;
}
async function applyMute(until) {
  const hint = $('#mute-hint');
  const btns = [...document.querySelectorAll('#mute-btns button, #unmute-btn')];
  // Se muestra ya como aplicado; el monitor lo confirma en segundo plano (unos 20–40 s).
  const before = data.mutes?.[muteId];
  const setLocal = (v) => { data.mutes = { ...(data.mutes || {}) }; if (v === undefined || v === 0) delete data.mutes[muteId]; else data.mutes[muteId] = v; renderMute(); };
  setLocal(until);
  muteBusy = true; btns.forEach((b) => (b.disabled = true));
  hint.className = 'mute-hint'; hint.textContent = 'Confirmando con el monitor…';
  try {
    const writer = await loadWriter(BASE);
    const ok = (d) => { const v = d.mutes?.[muteId]; return until === 0 ? v === undefined : until === -1 ? v === -1 : Math.abs((v ?? 0) - until) < 5; };
    const d = await commandAndWait(BASE, writer, { type: 'mute', device: muteId, until }, ok, { onTick: (s) => { hint.textContent = `Confirmando con el monitor… (${s} s)`; } });
    adopt(d); render();
    hint.textContent = until === 0 ? 'Avisos reactivados.' : 'Hecho: el monitor ya no te enviará avisos durante ese tiempo.';
  } catch (e) { muteBusy = false; setLocal(before); hint.className = 'mute-hint bad'; hint.textContent = `${e.message} No se ha aplicado.`; }
  finally { muteBusy = false; btns.forEach((b) => (b.disabled = false)); renderMute(); }
}
$('#mute-btns').addEventListener('click', (e) => { const b = e.target.closest('button[data-mute]'); if (b && !muteBusy) applyMute(muteUntil(b.dataset.mute)); });
$('#unmute-btn').addEventListener('click', () => { if (!muteBusy) applyMute(0); });

// ——— Navegación ———
function go(view) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${view}`;
  for (const b of document.querySelectorAll('.tabbar button')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  scrollTo({ top: 0 });
  if (view === 'avisos') setupPush().catch(() => {});
}
document.querySelector('.tabbar').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.view); });
$('#range-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  hours = Number(b.dataset.h);
  for (const x of $('#range-seg').children) x.setAttribute('aria-selected', String(x === b));
  if (data) renderHistory();
});
$('#refresh-btn').addEventListener('click', () => refresh({ force: true }));
$('#forget-btn').addEventListener('click', () => { setKey(null); clearCache(); try { localStorage.removeItem('nk-writer'); } catch { /* nada */ } data = null; hist = []; showLock(); });

// ——— Deslizar hacia abajo (desde arriba del todo) para recargar ———
(function pullToRefresh() {
  const ptr = $('#ptr'), TH = 70, MAX = 110;
  let y0 = null, d = 0, busy = false;
  const set = (px) => { ptr.style.setProperty('--pull', px + 'px'); ptr.style.setProperty('--turn', (px / TH) * 300 + 'deg'); };
  const reset = () => { y0 = null; d = 0; ptr.classList.add('settle'); ptr.classList.remove('show', 'ready'); set(0); };
  addEventListener('touchstart', (e) => {
    if (busy || $('#app').hidden || window.scrollY > 0 || e.touches.length !== 1) return;
    y0 = e.touches[0].clientY; d = 0; ptr.classList.remove('settle');
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    const dy = e.touches[0].clientY - y0;
    if (dy <= 0 || window.scrollY > 0) { if (d) reset(); else y0 = null; return; }
    d = Math.min(MAX, dy * 0.55);
    ptr.classList.add('show'); ptr.classList.toggle('ready', d >= TH); set(d);
  }, { passive: true });
  const end = async () => {
    if (y0 === null) return;
    if (d < TH) return reset();
    y0 = null; busy = true;
    ptr.classList.add('settle', 'loading'); set(TH);
    const [res] = await Promise.all([refresh(), new Promise((r) => setTimeout(r, 300))]);
    ptr.classList.remove('loading'); busy = false; reset();
    if (res === 'same' && data) flash(`Ya tienes la última lectura (${ago(data.generated_at)}); ${nextReadingText()}.`);
    else if (res === 'new') flash('Lectura nueva cargada.');
  };
  addEventListener('touchend', end, { passive: true });
  addEventListener('touchcancel', reset, { passive: true });
})();

// ——— Activación ———
let flashT = null;
function flash(msg) {
  const u = $('#updated');
  u.textContent = msg; u.classList.add('flash');
  clearTimeout(flashT);
  flashT = setTimeout(() => { u.classList.remove('flash'); if (data) u.textContent = `Actualizado ${ago(data.generated_at)}`; }, 4000);
}
function showLock(error = '') { $('#app').hidden = true; $('#lock').hidden = false; $('#lock-error').textContent = error; }
function start() {
  $('#lock').hidden = true; $('#app').hidden = false;
  paintCached().finally(() => refresh());
  // Con el token de la app las lecturas van autenticadas (sin el límite de 60 consultas/h por conexión).
  if (!demo) loadWriter(BASE).catch(() => {});
}
$('#lock-paste').addEventListener('click', async () => { try { $('#lock-input').value = await navigator.clipboard.readText(); } catch { $('#lock-input').focus(); } });
$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const value = $('#lock-input').value;
  if (!value.trim()) { $('#lock-error').textContent = 'Escribe la contraseña.'; return; }
  const btn = $('#lock-submit');
  btn.disabled = true; $('#lock-error').textContent = '';
  try {
    setKey(extractKey(value) || await keyFromPassword(value));
    $('#lock-input').value = '';
    start();
  } catch (err) {
    $('#lock-error').textContent = err.message;
  } finally { btn.disabled = false; }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return clearTimeout(timer);
  if (!$('#app').hidden) refresh();
});
// Al recuperar la conexión (p. ej. al salir del ascensor o del sótano) se recarga sin esperar.
addEventListener('online', () => { if (!$('#app').hidden) refresh(); });

// La clave puede llegar en el fragmento (#k=…): nunca viaja al servidor. Se guarda y se borra de la URL.
const fromHash = extractKey(location.hash);
if (fromHash) { setKey(fromHash); history.replaceState(null, '', location.pathname + location.search); }
// Llega desde el aviso de versión nueva (#actualizar): se abre directamente Ajustes.
const openUpdate = location.hash === '#actualizar';
if (openUpdate) history.replaceState(null, '', location.pathname + location.search);
// Mismo caso con la app ya abierta (solo cambia el #): no hay recarga, así que se escucha el cambio.
addEventListener('hashchange', () => {
  if (location.hash !== '#actualizar') return;
  history.replaceState(null, '', location.pathname + location.search);
  if (!$('#app').hidden) { go('ajustes'); checkUpdate(); }
});
if ('serviceWorker' in navigator && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
if (demo || getKey()) { start(); if (openUpdate) go('ajustes'); } else showLock();

// Cáusticas: único movimiento ambiental, lento. Se desactiva con «reducir movimiento».
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const turb = document.getElementById('turb'); let t = 0;
  setInterval(() => { if (document.hidden) return; t += 0.02; turb.setAttribute('baseFrequency', `${(0.009 + Math.sin(t) * 0.0015).toFixed(5)} ${(0.014 + Math.cos(t * 0.8) * 0.002).toFixed(5)}`); }, 120);
}
