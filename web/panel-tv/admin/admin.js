// Administración del panel de TV: registro diario de los valores que no miden los equipos.
import { getKey, setKey, keyFromPassword, loadStatus, loadWriter, commandAndWait } from '../../lib.js';

const BASE = new URL('../../', location.href);
const $ = (s) => document.querySelector(s);
const TZ = 'Europe/Madrid';
const BY_STORE = 'nk-registro-por';
const FIELDS = {
  free_chlorine: { label: 'Cloro libre', unit: 'mg/l', min: 0.5, max: 2, dec: 2 },
  combined_chlorine: { label: 'Cloro combinado', unit: 'mg/l', min: 0, max: 0.6, dec: 2 },
  co2: { label: 'CO₂', unit: 'ppm', dec: 0 },
  turbidity: { label: 'Turbidez', unit: 'UNF', min: 0, max: 5, dec: 2 },
};
const AUTO = {
  ph: { label: 'pH', unit: '', dec: 1 },
  water_temperature: { label: 'Agua', unit: '°C', dec: 1 },
  air_temperature: { label: 'Aire', unit: '°C', dec: 1 },
  humidity: { label: 'Humedad', unit: '%', dec: 0 },
};
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hm = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dm = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
const num = (v, dec) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(v);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isToday = (ts) => !!ts && dayKey.format(new Date(ts * 1000)) === dayKey.format(new Date());
const parse = (s) => { const t = String(s).trim().replace(',', '.'); return t === '' ? null : Number(t); };
const outOfRange = (k, v) => v != null && ((FIELDS[k].min != null && v < FIELDS[k].min) || (FIELDS[k].max != null && v > FIELDS[k].max));

let data = null;

function render() {
  const m = data.manual;
  const done = m && isToday(m.at);
  const metrics = data.metrics || {};
  const cell = (k, def, v, old) => {
    const bad = v != null && ((metrics[k]?.min != null && v < metrics[k].min) || (metrics[k]?.max != null && v > metrics[k].max));
    return `<div><small>${esc(def.label)}</small><b class="${old ? 'old' : bad ? 'bad' : ''}">${v == null ? '—' : `${num(v, def.dec)} ${esc(def.unit)}`}</b></div>`;
  };
  $('#today').innerHTML = `
    <p class="state ${done ? 'done' : 'todo'}">${done ? `Registrado hoy a las ${hm.format(new Date(m.at * 1000))}${m.by ? ` por ${esc(m.by)}` : ''}` : 'Pendiente de registrar hoy'}</p>
    <div class="today-grid">
      ${Object.entries(FIELDS).map(([k, d]) => cell(k, d, m?.values?.[k] ?? null, !done)).join('')}
      ${Object.entries(AUTO).map(([k, d]) => cell(k, d, metrics[k]?.value ?? null, false)).join('')}
    </div>`;
  const log = data.manual_log || [];
  $('#log').innerHTML = log.length
    ? log.slice(0, 15).map((e) => `<li><div class="cell"><div class="lhs"><span>${esc(dm.format(new Date(e.at * 1000)))} · ${hm.format(new Date(e.at * 1000))}</span><small>${Object.entries(e.values).map(([k, v]) => `${FIELDS[k]?.label ?? k} ${num(v, FIELDS[k]?.dec ?? 2)}`).join(' · ')}</small></div><small>${esc(e.by || '')}</small></div></li>`).join('')
    : '<li><p class="empty">Todavía no hay registros.</p></li>';
}

async function refresh() {
  try { data = await loadStatus(BASE); render(); }
  catch (e) {
    if (e.badKey) { setKey(null); return showLock(e.message); }
    $('#today').innerHTML = `<p>${esc(e.message)}</p>`;
  }
}

function checkInputs() {
  const form = $('#form');
  const warn = [];
  for (const k of Object.keys(FIELDS)) {
    const inp = form.elements[k];
    const v = parse(inp.value);
    const invalid = v !== null && (!Number.isFinite(v) || v < 0);
    inp.setAttribute('aria-invalid', String(invalid || outOfRange(k, v)));
    if (!invalid && outOfRange(k, v)) warn.push(FIELDS[k].label);
  }
  const hint = $('#hint');
  hint.className = 'hint' + (warn.length ? ' bad' : '');
  hint.textContent = warn.length ? `Fuera del rango sanitario: ${warn.join(', ')}. Se puede guardar igualmente.` : '';
}

async function save(e) {
  e.preventDefault();
  const form = $('#form'), btn = $('#save'), hint = $('#hint');
  const values = {};
  for (const k of Object.keys(FIELDS)) {
    const v = parse(form.elements[k].value);
    if (v === null) continue;
    if (!Number.isFinite(v) || v < 0) { hint.className = 'hint bad'; hint.textContent = `Revisa el valor de ${FIELDS[k].label}.`; form.elements[k].focus(); return; }
    values[k] = v;
  }
  if (!Object.keys(values).length) { hint.className = 'hint bad'; hint.textContent = 'Escribe al menos un valor.'; return; }
  const by = form.elements.by.value.trim();
  try { localStorage.setItem(BY_STORE, by); } catch { /* sin almacenamiento */ }
  btn.disabled = true; hint.className = 'hint'; hint.textContent = 'Enviando al monitor…';
  const t0 = Math.floor(Date.now() / 1000) - 5;
  try {
    const writer = await loadWriter(BASE);
    data = await commandAndWait(BASE, writer, { type: 'manual', values, by }, (d) => (d.manual?.at ?? 0) >= t0, {
      onTick: (s) => { hint.textContent = `Guardando… (${s} s). Suele tardar entre 30 segundos y 2 minutos.`; },
    });
    render();
    for (const k of Object.keys(FIELDS)) { form.elements[k].value = ''; form.elements[k].setAttribute('aria-invalid', 'false'); }
    hint.className = 'hint ok'; hint.textContent = 'Guardado. Ya aparece en las pantallas de la piscina.';
  } catch (err) {
    hint.className = 'hint bad'; hint.textContent = err.message;
  } finally { btn.disabled = false; }
}

function showLock(msg = '') { $('#app').hidden = true; $('#lock').hidden = false; $('#lock-error').textContent = msg; }
function start() {
  $('#lock').hidden = true; $('#app').hidden = false;
  try { $('#form').elements.by.value = localStorage.getItem(BY_STORE) || ''; } catch { /* nada */ }
  refresh(); setInterval(refresh, 60000);
}

$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('#lock-input').value;
  if (!v.trim()) { $('#lock-error').textContent = 'Escribe la contraseña.'; return; }
  $('#lock-submit').disabled = true; $('#lock-error').textContent = '';
  try { setKey(await keyFromPassword(v, BASE)); $('#lock-input').value = ''; start(); }
  catch (err) { $('#lock-error').textContent = err.message; }
  finally { $('#lock-submit').disabled = false; }
});
$('#form').addEventListener('submit', save);
$('#form').addEventListener('input', checkInputs);

if (getKey()) start(); else showLock();
