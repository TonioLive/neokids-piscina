// Panel de TV: reloj (hora de Madrid) y valores de la piscina desde data/tv.json (público, sin clave).
const TZ = 'Europe/Madrid';
const DATA = new URL('../data/tv.json', location.href);
const $ = (s) => document.querySelector(s);
const demo = new URLSearchParams(location.search).has('demo');

// Orden y formato de las nubes (como el cartel actual de la piscina).
const CARDS = [
  { key: 'air_temperature', label: 'Temperatura', dec: 1, unit: 'º' },
  { key: 'humidity', label: 'Humedad', dec: 0, unit: ' %' },
  { key: 'co2', label: 'CO₂', dec: 0, unit: '', small: 'ppm' },
  { key: 'turbidity', label: 'Turbidez', dec: 2, unit: '', small: 'UNF' },
  { key: 'free_chlorine', label: 'Cloro libre', dec: 2, unit: '', small: 'mg/l' },
  { key: 'combined_chlorine', label: 'Cloro combinado', dec: 2, unit: '', small: 'mg/l' },
  { key: 'ph', label: 'pH', dec: 1, unit: '' },
  { key: 'water_temperature', label: 'Temperatura agua', dec: 1, unit: 'º' },
];
const MANUAL = new Set(['co2', 'turbidity', 'free_chlorine', 'combined_chlorine']);

const fmt = (v, dec) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(v);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const timeFmt = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dateFmt = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const hmFmt = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dmFmt = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, day: 'numeric', month: 'long' });

function tick() {
  const now = new Date();
  $('#clock').textContent = timeFmt.format(now);
  const d = dateFmt.format(now);
  $('#date').textContent = d.charAt(0).toUpperCase() + d.slice(1);
}

function render(tv) {
  const today = dayKey.format(new Date());
  const manualToday = tv.manual_at && dayKey.format(new Date(tv.manual_at * 1000)) === today;
  $('#grid').innerHTML = CARDS.map((c) => {
    const v = tv.values?.[c.key];
    const old = v == null || (MANUAL.has(c.key) ? !manualToday : tv.fresh?.[c.key] === false);
    const val = v == null ? '—' : `${fmt(v, c.dec)}${c.unit}${c.small ? `<small>${c.small}</small>` : ''}`;
    return `<div class="cloud${old ? ' old' : ''}"><svg viewBox="-6 -2 232 136" aria-hidden="true"><use href="#cloud"/></svg>
      <div class="txt"><h2>${esc(c.label)}</h2><div class="val">${val}</div></div></div>`;
  }).join('');
  const note = $('#note');
  if (manualToday) note.textContent = `Cloro, CO₂ y turbidez registrados hoy a las ${hmFmt.format(new Date(tv.manual_at * 1000))}`;
  else if (tv.manual_at) note.textContent = `Cloro, CO₂ y turbidez: último registro el ${dmFmt.format(new Date(tv.manual_at * 1000))}`;
  else note.textContent = 'Cloro, CO₂ y turbidez: pendiente de registrar';
  $('#offline').hidden = Date.now() / 1000 - tv.generated_at < 20 * 60;
}

async function load() {
  try {
    if (demo) {
      const now = Date.now() / 1000;
      return render({ generated_at: now, manual_at: now - 3 * 3600, values: { air_temperature: 31.6, humidity: 58, co2: 82, turbidity: 0.26, free_chlorine: 1.1, combined_chlorine: 0.43, ph: 7.2, water_temperature: 29.8 }, fresh: {} });
    }
    const r = await fetch(`${DATA}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    render(await r.json());
  } catch {
    $('#offline').hidden = false;
  }
}

tick(); setInterval(tick, 1000);
load(); setInterval(load, 60000);
// Recarga completa cada 6 h para coger mejoras del panel sin tocar la TV.
setTimeout(() => location.reload(), 6 * 3600 * 1000);
// Que la pantalla no se apague (si el navegador de la TV lo permite).
const keepAwake = () => navigator.wakeLock?.request('screen').catch(() => {});
keepAwake(); document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
