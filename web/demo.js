// Datos de ejemplo (?demo): basados en las lecturas reales del 14/12/2026 a las 11:44.
export function demoData() {
  const now = Math.floor(Date.now() / 1000);
  const base = { water_temperature: 29.99, air_temperature: 32.45, humidity: 39.66, ph: 7.41, rx: 761, water_supply: 30.42, outdoor_temperature: 16.2, outdoor_humidity: 40.71, acs_temperature: 63.13, solar_temperature: 63.83 };
  const wob = { water_temperature: 0.25, air_temperature: 0.8, humidity: 4, ph: 0.06, rx: 18, water_supply: 0.5, outdoor_temperature: 4, outdoor_humidity: 12, acs_temperature: 2, solar_temperature: 5 };
  const history = [];
  for (let i = 288; i >= 0; i--) {
    const at = now - i * 600, v = {};
    for (const [k, b] of Object.entries(base)) v[k] = Math.round((b + Math.sin(i / 14 + k.length) * wob[k] + Math.sin(i / 3.1) * wob[k] * 0.2) * 100) / 100;
    history.push({ at, s: 'ok', v });
  }
  const M = (key, title, short, unit, source, min, max, smin, smax, icon) => ({ key, title, short, unit, source, min, max, scale_min: smin, scale_max: smax, icon, value: base[key], monitored: min !== null, state: min === null ? 'info' : 'ok', label: min === null ? 'Informativo' : 'En rango', time: now - 120 });
  return {
    generated_at: now - 120, interval_minutes: 10, stale_minutes: 20,
    state: 'ok', title: 'Los 5 parámetros están en rango', counts: { ok: 5, outside: 0, unknown: 0 },
    metrics: {
      water_temperature: M('water_temperature', 'Temperatura del agua', 'Agua', '°C', 'water', 29, 30.5, 25, 35, 'drop'),
      air_temperature: M('air_temperature', 'Temperatura ambiente', 'Aire', '°C', 'air', 28, 34, 20, 40, 'thermo'),
      humidity: M('humidity', 'Humedad ambiente', 'Humedad', '%', 'air', 35, 65, 0, 100, 'humidity'),
      ph: M('ph', 'pH del agua', 'pH', 'pH', 'vista', 7.2, 8, 6, 9, 'ph'),
      rx: M('rx', 'Desinfección · Redox', 'Redox', 'mV', 'vista', 680, 780, 500, 900, 'bolt'),
      outdoor_temperature: { ...M('outdoor_temperature', 'Temperatura exterior', 'Temp. exterior', '°C', 'air', null, null, -5, 45, 'sun'), tile_label: 'Exterior' },
      outdoor_humidity: { ...M('outdoor_humidity', 'Humedad exterior', 'Hum. exterior', '%', 'air', null, null, 0, 100, 'humidity'), tile_label: 'Exterior' },
      acs_temperature: { ...M('acs_temperature', 'Agua caliente sanitaria (ACS)', 'ACS', '°C', 'water', null, null, 20, 80, 'tap'), tile_label: 'Acumulador' },
      solar_temperature: { ...M('solar_temperature', 'Depósito solar de ACS', 'ACS solar', '°C', 'water', null, null, 20, 90, 'sun'), tile_label: 'Depósito solar' },
      water_supply: M('water_supply', 'Impulsión de agua', 'Impulsión', '°C', 'water', null, null, 20, 40, 'flow'),
    },
    sources: {
      water: { name: 'Agua y calefacción', state: 'current', label: 'Conectado', time: now - 120 },
      air: { name: 'Ambiente y deshumidificación', state: 'current', label: 'Conectado', time: now - 120 },
      vista: { name: 'Tratamiento del agua · VistaPool', state: 'current', label: 'Conectado', time: now - 125 },
    },
    filtration: { value: 'Encendida', state: 'current', detail: 'Automático · 6:30–20:00' },
    dehumidifier: { value: 'En marcha', detail: 'Deshumidificando', running: true, fault: false, state: 'ok',
      weekly: [[['9:00', '13:00'], ['15:00', '20:00']], [['8:30', '13:00'], ['16:00', '20:00']], [['8:30', '13:00'], ['16:00', '20:10']], [['8:30', '13:00'], ['16:00', '20:00']], [['8:30', '13:00'], ['16:00', '20:00']], [['9:00', '17:00']], [['9:00', '13:15']]]
        .map((d) => d.map(([from, to]) => ({ from, to }))) },
    incidents: [{ id: 'src:air', name: 'Ambiente y deshumidificación', reason: 'No se ha podido conectar (tiempo agotado)', since: now - 30 * 3600, active: false, resolved: now - 29.5 * 3600 }],
    devices: 1, vapid_public_key: null, history,
  };
}
