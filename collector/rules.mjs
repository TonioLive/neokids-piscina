import { describeSchedule } from './sources/vistapool.mjs';
import { sameMadridDay } from './time.mjs';
// Evaluación de rangos, salud de fuentes e incidencias (port de status-model.php + admin-alerts.php,
// ampliado: ahora también genera incidencias por valores fuera de rango, no solo por desconexión).

const LABELS = { ok: 'En rango', low: 'Por debajo', high: 'Por encima', info: 'Informativo', missing: 'Sin lectura', offline: 'Sin conexión', stale: 'Dato antiguo' };

export function sourceHealth(source, data, now, staleSec) {
  // Registro diario a mano: vale durante el día en que se apuntó (hora de Madrid).
  if (source === 'manual') {
    if (!data?.updated_at) return { state: 'missing', label: 'Sin registrar', time: null, error: null };
    return sameMadridDay(data.updated_at, now)
      ? { state: 'current', label: 'Registrado hoy', time: data.updated_at, error: null }
      : { state: 'stale', label: 'Pendiente de hoy', time: data.updated_at, error: null };
  }
  if (!data || !data.updated_at) return { state: 'missing', label: 'Sin lecturas', time: null, error: data?.error ?? null };
  const time = source === 'vista' ? (data.source_time || 0) : data.updated_at;
  if (!data.ok) return { state: 'offline', label: 'No se ha podido conectar', time: time || null, error: data.error };
  if (source === 'vista' && data.device_online === false) return { state: 'offline', label: 'Equipo desconectado', time: time || null, error: null };
  if (!time || time > now + 120 || now - time > staleSec) return { state: 'stale', label: 'Lectura sin actualizar', time: time || null, error: null };
  return { state: 'current', label: 'Conectado', time, error: null };
}

export function evaluate(config, sources, now) {
  const staleSec = (config.stale_minutes || 20) * 60;
  const health = {};
  for (const s of Object.keys(config.sources)) health[s] = { name: config.sources[s], ...sourceHealth(s, sources[s], now, staleSec) };
  const metrics = {};
  const counts = { ok: 0, outside: 0, unknown: 0 };
  for (const [key, def] of Object.entries(config.metrics)) {
    const data = sources[def.source] || {};
    const raw = data.values?.[key];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const monitored = def.min !== null && def.max !== null;
    let range = 'info';
    if (monitored && value !== null) range = value < def.min ? 'low' : value > def.max ? 'high' : 'ok';
    const h = health[def.source];
    const state = value === null ? 'missing' : h.state === 'current' ? range : h.state;
    const label = def.source === 'manual' && h.state !== 'current' ? h.label : LABELS[state];
    metrics[key] = { ...def, key, value, state, range_state: range, label, time: h.time, monitored };
    // Los valores del registro diario solo cuentan para el resumen cuando son de hoy.
    if (monitored && !(def.source === 'manual' && h.state !== 'current')) {
      if (state === 'ok') counts.ok++;
      else if (state === 'low' || state === 'high') counts.outside++;
      else counts.unknown++;
    }
  }
  const total = counts.ok + counts.outside + counts.unknown;
  const state = counts.outside ? 'attention' : counts.unknown ? 'unknown' : 'ok';
  const title = state === 'ok' ? `Los ${total} parámetros están en rango` : state === 'attention' ? 'Hay valores que revisar' : 'Faltan lecturas actuales';
  const schedule = sources.vista?.values?.filtration_schedule ?? null;
  const filtration = { value: sources.vista?.values?.filtration ?? 'Sin lectura', state: health.vista?.state ?? 'missing', schedule, detail: describeSchedule(schedule) };
  const dehumidifier = { ...dehumidifierStatus(sources.air?.values?.states, health.air?.state ?? 'missing'), weekly: sources.air?.values?.weekly?.days ?? null };
  return { state, title, counts, metrics, sources: health, filtration, dehumidifier };
}

// Deshumectadora (controlador 8086). «En marcha» = el ventilador de impulsión confirma marcha
// (si no hay confirmación, la orden de marcha). El compresor en marcha indica que está deshumidificando.
export function dehumidifierStatus(st, sourceState) {
  const main = st?.running ?? st?.order;
  if (!main) return { value: 'Sin lectura', detail: '', running: null, fault: false, state: sourceState === 'current' ? 'missing' : sourceState };
  const fault = !!st.fault?.on;
  const running = main.on;
  let detail = '';
  if (fault) detail = 'Avería de la máquina';
  else if (running && st.compressor) detail = st.compressor.on ? 'Deshumidificando' : 'Solo ventilación';
  else if (!running && st.schedule && !st.schedule.on) detail = 'Fuera de horario';
  const state = sourceState !== 'current' ? sourceState : fault ? 'attention' : running ? 'ok' : 'idle';
  return { value: fault ? 'Avería' : running ? 'En marcha' : 'Parada', detail, running, fault, state };
}

// Problemas detectados en este ciclo → { id: {kind, name, reason} }
export function detectProblems(dash) {
  const out = {};
  for (const [src, h] of Object.entries(dash.sources)) {
    if (src === 'manual') continue; // el registro pendiente se avisa con el recordatorio de las 9:00
    if (h.state !== 'current') out[`src:${src}`] = { kind: 'source', name: h.name, reason: h.error ? `${h.label} (${h.error})` : h.label };
  }
  if (dash.dehumidifier?.fault && dash.sources.air?.state === 'current') {
    out['dev:dehumidifier'] = { kind: 'device', name: 'Deshumectadora', reason: 'El controlador indica avería de la máquina' };
  }
  for (const m of Object.values(dash.metrics)) {
    if (m.monitored && (m.state === 'low' || m.state === 'high')) {
      const fmt = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
      out[`metric:${m.key}`] = { kind: 'metric', name: m.title, reason: `${fmt(m.value)} ${m.unit} · ${m.label.toLowerCase()} del rango ${fmt(m.min)}–${fmt(m.max)}` };
    }
  }
  return out;
}

// Máquina de estados de incidencias. Devuelve {incidents, events} donde events son avisos a enviar.
export function updateIncidents(prev = {}, problems, now) {
  const incidents = { ...prev };
  const events = [];
  for (const [id, p] of Object.entries(problems)) {
    const cur = incidents[id];
    if (!cur || !cur.active) {
      incidents[id] = { id, ...p, since: now, active: true };
      events.push({ type: 'open', ...incidents[id] });
    } else {
      incidents[id] = { ...cur, reason: p.reason };
    }
  }
  for (const [id, cur] of Object.entries(incidents)) {
    if (cur.active && !problems[id]) {
      incidents[id] = { ...cur, active: false, resolved: now };
      events.push({ type: 'resolved', ...incidents[id] });
    }
    // Olvida incidencias resueltas hace más de 7 días.
    if (!incidents[id].active && incidents[id].resolved && now - incidents[id].resolved > 7 * 86400) delete incidents[id];
  }
  return { incidents, events };
}
