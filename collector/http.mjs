// Cliente HTTP mínimo con cookie jar y timeouts (equivalente a pool_http de connector.php).
export class CookieJar {
  constructor() { this.cookies = new Map(); }
  store(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const line of list) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
}

export async function http(url, { post = null, headers = {}, jar = null, timeout = 10000 } = {}) {
  const h = { 'User-Agent': 'NeoKids-PoolMonitor/2.0', ...headers };
  if (jar && jar.cookies.size) h.Cookie = jar.header();
  let body;
  if (post !== null) {
    if (typeof post === 'string') body = post;
    else { body = new URLSearchParams(post).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  }
  const ctrl = AbortSignal.timeout(timeout);
  let res;
  try {
    res = await fetch(url, { method: post !== null ? 'POST' : 'GET', headers: h, body, redirect: 'manual', signal: ctrl });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'El equipo no responde (tiempo agotado).' : 'No se ha podido conectar con el equipo.');
  }
  if (jar) jar.store(res);
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) throw new Error(`No se ha podido consultar el equipo (HTTP ${res.status}).`);
  return text;
}
