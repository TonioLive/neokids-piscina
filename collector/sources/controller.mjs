// Controladores de clima/agua (puertos 8085 y 8086). Solo lectura: login, leer lista de puntos, logout.
// Protocolo idéntico a pool_controller() de gestion/piscina/connector.php.
import { createHash } from 'node:crypto';
import { http, CookieJar } from '../http.mjs';

const md5 = (s) => createHash('md5').update(s).digest('hex');

export const CONTROLLERS = {
  water: { port: 8085, objectId: '2252341265', points: { water_temperature: 3, water_supply: 2 }, optional: { acs_temperature: 11, solar_temperature: 13 } },
  // optional: si falla su lectura no se invalida el resto del controlador.
  air:   { port: 8086, objectId: '2252341267', points: { humidity: 49, air_temperature: 48 }, optional: { outdoor_temperature: 47, outdoor_humidity: 46 },
    // Estados binarios (página de puntos del XL Web, por nombre). Opcionales: si fallan no invalidan el controlador.
    states: { running: 'Estado_Ventilador_Impulsion', order: 'MP_Deshumectadora', schedule: 'Horario_Deshumectadora', compressor: 'Estado_Compresor', fault: 'Averia_Deshumectadora' },
    // Horario semanal (BACnet Schedule «Horario_Deshumectadora», planta Deshumectadora). Solo lectura (GET).
    weekly: { plant: '67108877', objectId: '71303177' } },
};

export function strongPassword(user, password) {
  let strong = md5(md5(password) + user);
  for (let i = 0; i < 50; i++) strong = md5(strong);
  return strong;
}

export function parsePresentValue(html, point) {
  const tag = html.match(new RegExp(`<input[^>]*name\\s*=\\s*["']PresentValue${Number(point)}["'][^>]*>`, 'i'));
  if (!tag) throw new Error('La lectura del sensor no está disponible.');
  const val = tag[0].match(/value\s*=\s*["']([^"']*)["']/i);
  const num = val && val[1].match(/^\s*(-?\d+(?:[.,]\d+)?)/);
  if (!num) throw new Error('Formato de sensor no reconocido.');
  return parseFloat(num[1].replace(',', '.'));
}

// Abre sesión de solo lectura, ejecuta fn({ get, sid, home, def }) y cierra sesión siempre.
export async function withSession(source, { host, user, password }, fn) {
  const def = CONTROLLERS[source];
  if (!def) throw new Error('Fuente no válida.');
  const base = `http://${host}:${def.port}`;
  const jar = new CookieJar();
  let sid = '';
  try {
    await http(`${base}/standard/mainframe.php`, { jar });
    const challenge = await http(`${base}/standard/login/session.php`, { jar });
    const m = challenge.match(/onSessionCreated\s*\(\s*"4194561"\s*,\s*"([a-zA-Z0-9]+)"/);
    if (!m) throw new Error('El controlador no ha abierto una sesión de lectura.');
    sid = m[1];
    const strong = strongPassword(user, password);
    const auth = await http(`${base}/standard/mainframe.php`, {
      jar,
      post: {
        SessionID: sid, LocaleID: '1034', LoginSessionID: sid,
        LoginUserNameMD5: md5(user), LoginPasswordMD5: md5(sid + user + strong),
        LoginStrongPassword: strong, LoginCommand: 'Login', LoginUserName: '', LoginPassword: '',
      },
    });
    const s2 = auth.match(/name="SessionID"\s+value="([a-zA-Z0-9]+)"/);
    if (s2) sid = s2[1];
    const get = (path) => http(`${base}${path.replace('{SID}', encodeURIComponent(sid))}`, { jar });
    const post = (path, body) => http(`${base}${path}`, { jar, post: body });
    return await fn({ get, post, sid, home: auth, def });
  } finally {
    if (sid) {
      try {
        await http(`${base}/standard/footer/footer.php`, { jar, post: { SessionID: sid, OldSessionID: sid, LocaleID: '1034', Command: 'Logout' } });
      } catch { /* cierre best-effort */ }
    }
  }
}

export const listPath = (def, pointInName = 0) =>
  `/standard/fastaccesslists/pointsparameterslist.php?Locale=1034&ObjectID=${def.objectId}&Node=2&PointinName=${pointInName}&Session={SID}`;

export function readController(source, cfg) {
  return withSession(source, cfg, async ({ get, post, def }) => {
    const html = await get(listPath(def));
    const values = {};
    for (const [key, point] of Object.entries(def.points)) values[key] = parsePresentValue(html, point);
    for (const [key, point] of Object.entries(def.optional || {})) {
      try { values[key] = parsePresentValue(html, point); } catch { /* sonda opcional sin lectura */ }
    }
    if (def.weekly) {
      try { values.weekly = parseWeeklySchedule(await get(`/standard/timeprograms/schedule.php?Locale=1034&Plant=${def.weekly.plant}&ObjectID=${def.weekly.objectId}`)); } catch { /* horario opcional */ }
    }
    if (def.states) {
      try { values.states = await readBinaryStates({ get, post }, def.states); } catch { /* estados opcionales */ }
    }
    return { values, source_time: null };
  });
}

const DATAPOINTS = '/standard/datapoints/datapoints.php?Locale=1034';

// Lee estados binarios por nombre de punto: { clave: { on: bool, value: 0|1, text } }.
// La lista va paginada (50 por hoja); si falta algún punto se piden las hojas siguientes.
export async function readBinaryStates({ get, post }, names) {
  const want = new Map(Object.entries(names).map(([k, n]) => [n, k]));
  const out = {};
  let html = await get(`${DATAPOINTS}&Node=2`);
  for (let page = 2; ; page++) {
    Object.assign(out, parseBinaryStates(html, want));
    if (Object.keys(out).length === want.size || page > 6) break;
    const form = parseHiddenInputs(html);
    if (!form.Session || !new RegExp(`goToPage \\(${page}\\)`).test(html)) break;
    html = await post(DATAPOINTS, { ...form, Command: 'GoToPage', Page: String(page) });
  }
  if (!Object.keys(out).length) throw new Error('Estados no disponibles.');
  return out;
}

export function parseBinaryStates(html, want) {
  const out = {};
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
    const n = tr.match(/openDatapointDetails \('\d+', '\d+', '([^']+)'\)/);
    if (!n || !want.has(n[1])) continue;
    const sel = tr.match(/<select[^>]*PresentValue[\s\S]*?<\/select>/i);
    const o = sel && sel[0].match(/<option\s+selected[^>]*value="(\d+)"[^>]*>([^<]*)/i);
    if (o) out[want.get(n[1])] = { on: o[1] === '1', value: Number(o[1]), text: o[2].trim() };
  }
  return out;
}

const decodeEntities = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
function parseHiddenInputs(html) {
  const form = {};
  for (const tag of html.match(/<input type="hidden"[^>]*>/gi) || []) {
    const n = tag.match(/name="([^"]+)"/), v = tag.match(/value="([^"]*)"/);
    if (n) form[n[1]] = v ? decodeEntities(v[1]) : '';
  }
  return form;
}

// Todas las filas de la lista de puntos: número de punto, texto de la fila y campos del formulario.
export function parsePointRows(html) {
  const rows = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
    const pv = tr.match(/name\s*=\s*["']PresentValue(\d+)["']/i);
    if (!pv) continue;
    const inputs = {};
    for (const tag of tr.match(/<(?:input|select)[^>]*>/gi) || []) {
      const n = tag.match(/name\s*=\s*["']([^"']+)["']/i), v = tag.match(/value\s*=\s*["']([^"']*)["']/i);
      if (n) inputs[n[1]] = v ? v[1] : '';
    }
    const text = tr.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    rows.push({ point: Number(pv[1]), text, inputs });
  }
  return rows;
}

// Horario semanal del XL Web: el campo oculto «Session» lleva el BACnet WeeklySchedule (7 días, lunes primero)
// con puntos de cambio hora→valor. Devuelve { days: [[{ from: 'HH:MM', to: 'HH:MM' }, ...] × 7], exceptions }.
export function parseWeeklySchedule(html) {
  const raw = html.match(/name="Session" value="([^"]*)"/);
  if (!raw) throw new Error('Horario no disponible.');
  const xml = decodeEntities(raw[1]);
  const weekly = xml.match(/<WeeklySchedule>([\s\S]*?)<\/WeeklySchedule>/);
  if (!weekly) throw new Error('Horario no disponible.');
  const defOn = (xml.match(/<ScheduleDefaultValue>([^<]*)</) || [])[1] === '1';
  const days = [...weekly[1].matchAll(/<DailySchedule>([\s\S]*?)<\/DailySchedule>/g)].map((d) => {
    const points = [...d[1].matchAll(/<Time>(\d{1,2}):(\d{2})[^<]*<\/Time>\s*<Value>\s*<Type>\d+<\/Type>\s*<Value>([^<]*)<\/Value>/g)]
      .map((m) => ({ t: `${Number(m[1])}:${m[2]}`, on: m[3].trim() === '1' }));
    const out = [];
    let start = defOn ? '0:00' : null;
    for (const p of points) {
      if (p.on && start === null) start = p.t;
      else if (!p.on && start !== null) { out.push({ from: start, to: p.t }); start = null; }
    }
    if (start !== null) out.push({ from: start, to: '24:00' });
    return out;
  });
  if (days.length !== 7) throw new Error('Horario incompleto.');
  const exc = xml.match(/<ExceptionSchedule>([\s\S]*?)<\/ExceptionSchedule>/);
  return { days, exceptions: exc && exc[1].trim() ? (exc[1].match(/<SpecialEvent>/g) || [1]).length : 0 };
}
