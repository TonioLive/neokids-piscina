// Órdenes que llegan desde la app o la administración del panel de TV (workflow_dispatch, input «cmd»).
// Todo se valida aquí: lo que no cumple los límites se descarta sin tocar el estado.
import { madrid, sameMadridDay } from './time.mjs';

// Valores del registro diario que no se pueden leer de los equipos. [mínimo, máximo] admisibles al teclear.
export const MANUAL_FIELDS = { free_chlorine: [0, 10], combined_chlorine: [0, 10], turbidity: [0, 100], co2: [0, 10000] };
export const FOREVER = -1;

export function parseCommand(raw, { deviceIds = [], now }) {
  if (!raw || !String(raw).trim()) return null;
  let c;
  try { c = JSON.parse(raw); } catch { throw new Error('Orden no válida.'); }
  if (c?.type === 'manual') {
    const values = {};
    for (const [k, [lo, hi]] of Object.entries(MANUAL_FIELDS)) {
      const v0 = c.values?.[k];
      if (v0 === undefined || v0 === null || String(v0).trim() === '') continue;
      const v = Number(String(v0).replace(',', '.'));
      if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`Valor fuera de límites (${k}).`);
      values[k] = Math.round(v * 1000) / 1000;
    }
    if (!Object.keys(values).length) throw new Error('No hay valores que registrar.');
    const by = String(c.by ?? '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 40);
    return { type: 'manual', values, by, at: now };
  }
  if (c?.type === 'mute') {
    const device = String(c.device ?? '');
    if (!/^[0-9a-f]{16}$/.test(device) || !deviceIds.includes(device)) throw new Error('Dispositivo desconocido.');
    let until = Number(c.until);
    if (!Number.isFinite(until)) throw new Error('Duración no válida.');
    if (until !== FOREVER) until = until <= now ? 0 : Math.min(Math.round(until), now + 7 * 86400);
    return { type: 'mute', device, until };
  }
  throw new Error('Tipo de orden desconocido.');
}

export const isMuted = (until, now) => until === FOREVER || (Number(until) || 0) > now;

// Aplica la orden al estado guardado. Devuelve { manual, manualLog, mutes }.
export function applyCommand(cmd, { manual = null, manualLog = [], mutes = {} }, now) {
  mutes = Object.fromEntries(Object.entries(mutes).filter(([, u]) => isMuted(u, now)));
  if (cmd?.type === 'manual') {
    // Varios registros el mismo día se completan entre sí (p. ej. primero el cloro, luego el CO₂).
    const base = manual && sameMadridDay(manual.at, now) ? manual.values : {};
    manual = { values: { ...base, ...cmd.values }, at: now, by: cmd.by || manual?.by || '' };
    manualLog = [{ at: now, by: cmd.by, values: cmd.values }, ...manualLog].slice(0, 120);
  }
  if (cmd?.type === 'mute') {
    if (cmd.until === 0) delete mutes[cmd.device];
    else mutes[cmd.device] = cmd.until;
  }
  return { manual, manualLog, mutes };
}

// Aviso diario del registro sanitario: a partir de las 9:00 (hora de Madrid), una vez al día y solo
// si aún no se han registrado los valores de hoy.
export function dailyReminder({ manual, reminderDate }, now, hour = 9) {
  const t = madrid(now);
  const done = !!manual && sameMadridDay(manual.at, now);
  if (done) return { send: false, reminderDate: t.date };
  if (t.hour >= hour && reminderDate !== t.date) return { send: true, reminderDate: t.date };
  return { send: false, reminderDate };
}
