// Ciclo completo del colector contra controladores simulados: ficheros ligeros para la app,
// confirmación rápida de problemas nuevos (segunda lectura en el mismo ciclo) y órdenes rápidas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { strongPassword } from '../collector/sources/controller.mjs';
import { decrypt } from '../collector/crypto.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = `${ROOT}web/data/`;
const md5 = (s) => createHash('md5').update(s).digest('hex');
const KEY = randomBytes(32).toString('base64url');

function mock(port, points) {
  let logins = 0;
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      res.setHeader('Connection', 'close');
      if (u.pathname.endsWith('session.php')) return res.end('onSessionCreated("4194561","S1")');
      if (u.pathname.endsWith('mainframe.php') && req.method === 'POST') {
        logins++;
        const f = new URLSearchParams(b);
        return res.end(f.get('LoginPasswordMD5') === md5('S1' + 'SystemAdmin' + strongPassword('SystemAdmin', 'x')) ? '<input name="SessionID" value="S2">' : '');
      }
      if (u.pathname.includes('pointsparameterslist')) return res.end(Object.entries(points).map(([p, v]) => `<input name="PresentValue${p}" value="${v}">`).join(''));
      if (u.pathname.endsWith('mainframe.php') || u.pathname.endsWith('footer.php')) return res.end('');
      res.statusCode = 404; res.end();
    });
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ srv, logins: () => logins })));
}
const stop = (srv) => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); });

function cycle(extra = {}) {
  const env = {
    ...process.env, DATA_KEY: KEY, CONTROLLER_HOST: '127.0.0.1', CONTROLLER_USER: 'SystemAdmin', CONTROLLER_PASSWORD: 'x',
    APP_URL: 'http://127.0.0.1:9/', RECHECK_SECONDS: '1', VISTA_USER: '', VISTA_PASSWORD: '', VISTA_POOL_ID: '', ...extra,
  };
  return new Promise((ok, ko) => execFile('node', ['collector/index.mjs'], { cwd: ROOT, env, timeout: 60000 }, (e, out, err) => (e ? ko(new Error(err || e.message)) : ok(out))));
}
const read = (f) => decrypt(JSON.parse(readFileSync(DATA + f, 'utf8')), KEY);

test('ciclo: confirma en la segunda lectura, publica ficheros ligeros y aplica órdenes sin releer', async () => {
  rmSync(DATA, { recursive: true, force: true });
  const w = await mock(8085, { 3: '27.4 °C', 2: '30.1' });   // agua por debajo de 29 °C
  const a = await mock(8086, { 49: '41', 48: '32' });
  try {
    const out1 = await cycle();
    assert.match(out1, /se vuelve a leer/);
    assert.match(out1, /Confirmado en la segunda lectura/);
    const now = read('now.enc.json');
    const active = now.incidents.filter((i) => i.active).map((i) => i.id).sort();
    assert.ok(active.includes('metric:water_temperature'), 'el aviso sale en el primer ciclo, no en el segundo');
    assert.equal(now.history, undefined, 'now.enc.json no lleva el historial entero');
    assert.equal(now._state, undefined, 'ni el estado interno');
    assert.equal(now.history_tail.length, 1);
    assert.equal(read('history.enc.json').history.length, 1);
    assert.ok(existsSync(DATA + 'status.enc.json') && existsSync(DATA + 'tv.json'));
    const small = readFileSync(DATA + 'now.enc.json').length, full = readFileSync(DATA + 'status.enc.json').length;
    assert.ok(small < full, `now ${small} B < status ${full} B`);

    // Segundo ciclo: sigue mal → no se repite el aviso ni la segunda lectura.
    const out2 = await cycle();
    assert.doesNotMatch(out2, /se vuelve a leer/);
    assert.equal(read('history.enc.json').history.length, 2);
    assert.equal(read('now.enc.json').history_tail.length, 2);

    // Orden de la app con lecturas recientes: no vuelve a entrar en los controladores.
    const before = w.logins() + a.logins();
    const out3 = await cycle({ CMD: JSON.stringify({ type: 'manual', values: { free_chlorine: 1.2 }, by: 'Test' }) });
    assert.match(out3, /se reutilizan las lecturas/);
    assert.equal(w.logins() + a.logins(), before);
    assert.equal(read('now.enc.json').manual.values.free_chlorine, 1.2);
  } finally { await stop(w.srv); await stop(a.srv); rmSync(DATA, { recursive: true, force: true }); }
});

test('ciclo: un fallo puntual que se recupera en la segunda lectura no avisa', async () => {
  rmSync(DATA, { recursive: true, force: true });
  // El agua no responde la primera vez y sí la segunda.
  let calls = 0;
  const flaky = http.createServer((req, res) => {
    res.setHeader('Connection', 'close');
    if (req.url.includes('session.php') && ++calls === 1) { res.statusCode = 503; return res.end(); }
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname.endsWith('session.php')) return res.end('onSessionCreated("4194561","S1")');
      if (u.pathname.endsWith('mainframe.php') && req.method === 'POST') return res.end('<input name="SessionID" value="S2">');
      if (u.pathname.includes('pointsparameterslist')) return res.end('<input name="PresentValue3" value="29.9"><input name="PresentValue2" value="30.2">');
      res.end('');
    });
  });
  await new Promise((r) => flaky.listen(8085, '127.0.0.1', r));
  const a = await mock(8086, { 49: '41', 48: '32' });
  try {
    const out = await cycle();
    assert.match(out, /Falsa alarma|Confirmado/);
    const now = read('now.enc.json');
    assert.ok(!now.incidents.some((i) => i.active && i.id === 'src:water'), 'sin aviso por el fallo puntual del agua');
    assert.equal(now.sources.water.state, 'current');
  } finally { await stop(flaky); await stop(a.srv); rmSync(DATA, { recursive: true, force: true }); }
});
