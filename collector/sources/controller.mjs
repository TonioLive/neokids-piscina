// Controladores de clima/agua (puertos 8085 y 8086). Solo lectura: login, leer lista de puntos, logout.
// Protocolo idéntico a pool_controller() de gestion/piscina/connector.php.
import { createHash } from 'node:crypto';
import { http, CookieJar } from '../http.mjs';

const md5 = (s) => createHash('md5').update(s).digest('hex');

export const CONTROLLERS = {
  water: { port: 8085, objectId: '2252341265', points: { water_temperature: 3, water_supply: 2 } },
  // optional: si falla su lectura no se invalida el resto del controlador.
  air:   { port: 8086, objectId: '2252341267', points: { humidity: 49, air_temperature: 48 }, optional: { outdoor_temperature: 47, outdoor_humidity: 46 } },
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
    return await fn({ get, sid, home: auth, def });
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
  return withSession(source, cfg, async ({ get, def }) => {
    const html = await get(listPath(def));
    const values = {};
    for (const [key, point] of Object.entries(def.points)) values[key] = parsePresentValue(html, point);
    for (const [key, point] of Object.entries(def.optional || {})) {
      try { values[key] = parsePresentValue(html, point); } catch { /* sonda opcional sin lectura */ }
    }
    return { values, source_time: null };
  });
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
