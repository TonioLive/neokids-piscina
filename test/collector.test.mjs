import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { readController, parsePresentValue, strongPassword, parseWeeklySchedule } from '../collector/sources/controller.mjs';
import { parsePool, describeSchedule } from '../collector/sources/vistapool.mjs';
import { evaluate, detectProblems, updateIncidents, dehumidifierStatus } from '../collector/rules.mjs';
import { encrypt, decrypt } from '../collector/crypto.mjs';
import { parseSubscriptions } from '../collector/push.mjs';
import { readFileSync } from 'node:fs';

const md5 = (s) => createHash('md5').update(s).digest('hex');
const config = JSON.parse(readFileSync(new URL('../config/thresholds.json', import.meta.url)));

// Simulador del controlador: valida el login como lo haría el equipo.
const stop = (srv) => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); });

function mockController(port, user, pass, points, dpPages = null) {
  const SID = 'abc123SID', SID2 = 'zz99SID';
  let loggedOut = false;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      res.setHeader('Set-Cookie', 'PHPSESSID=cookie1; path=/');
      res.setHeader('Connection', 'close');
      if (u.pathname === '/standard/login/session.php') return res.end(`<script>onSessionCreated("4194561","${SID}")</script>`);
      if (u.pathname === '/standard/mainframe.php' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        const strong = strongPassword(user, pass);
        if (f.get('LoginPasswordMD5') !== md5(SID + user + strong) || f.get('LoginUserNameMD5') !== md5(user)) { res.statusCode = 403; return res.end('bad'); }
        return res.end(`<input type="hidden" name="SessionID" value="${SID2}">`);
      }
      if (u.pathname === '/standard/mainframe.php') return res.end('<html></html>');
      if (u.pathname === '/standard/fastaccesslists/pointsparameterslist.php') {
        if (u.searchParams.get('Session') !== SID2 || req.headers.cookie !== 'PHPSESSID=cookie1') { res.statusCode = 401; return res.end(); }
        return res.end(Object.entries(points).map(([p, v]) => `<tr><td><input class="x" value="${v}" name="PresentValue${p}" readonly></td></tr>`).join(''));
      }
      if (u.pathname === '/standard/datapoints/datapoints.php' && dpPages) {
        if (req.headers.cookie !== 'PHPSESSID=cookie1') { res.statusCode = 401; return res.end(); }
        const page = req.method === 'POST' ? Number(new URLSearchParams(body).get('Page')) : 1;
        if (req.method === 'POST' && new URLSearchParams(body).get('Session') !== '<Session><Page>1</Page></Session>') { res.statusCode = 400; return res.end(); }
        return res.end(dpPages[page - 1]);
      }
      if (u.pathname === '/standard/footer/footer.php') { loggedOut = true; return res.end('ok'); }
      res.statusCode = 404; res.end();
    });
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ srv, loggedOut: () => loggedOut })));
}

test('controlador: login challenge, lectura y logout', async () => {
  const w = await mockController(8085, 'SystemAdmin', 'secreto', { 3: '29,99 °C', 2: '30.42 °C' });
  const a = await mockController(8086, 'SystemAdmin', 'secreto', { 49: '39.66 %rH', 48: '32.45 °C' });
  try {
    const water = await readController('water', { host: '127.0.0.1', user: 'SystemAdmin', password: 'secreto' });
    assert.deepEqual(water.values, { water_temperature: 29.99, water_supply: 30.42 });
    assert.ok(w.loggedOut());
    const air = await readController('air', { host: '127.0.0.1', user: 'SystemAdmin', password: 'secreto' });
    assert.deepEqual(air.values, { humidity: 39.66, air_temperature: 32.45 });
    await assert.rejects(readController('air', { host: '127.0.0.1', user: 'SystemAdmin', password: 'mal' }), /HTTP 403/);
  } finally { await stop(w.srv); await stop(a.srv); }
});

test('controlador ambiente: sondas exteriores opcionales', async () => {
  const a = await mockController(8086, 'SystemAdmin', 'secreto', { 49: '39.66', 48: '32.45 °C', 47: '16.20', 46: '40.71' });
  try {
    const air = await readController('air', { host: '127.0.0.1', user: 'SystemAdmin', password: 'secreto' });
    assert.deepEqual(air.values, { humidity: 39.66, air_temperature: 32.45, outdoor_temperature: 16.2, outdoor_humidity: 40.71 });
  } finally { await stop(a.srv); }
});

test('parsePresentValue tolera orden de atributos y errores', () => {
  assert.equal(parsePresentValue('<input name="PresentValue3" value="-1.5">', 3), -1.5);
  assert.throws(() => parsePresentValue('<input name="PresentValue4" value="1">', 3), /no está disponible/);
  assert.throws(() => parsePresentValue('<input name="PresentValue3" value="???">', 3), /no reconocido/);
});

test('VistaPool: parseo del documento Firestore', () => {
  const doc = { fields: {
    main: { mapValue: { fields: { hasPH: { booleanValue: true }, hasRX: { booleanValue: true } } } },
    modules: { mapValue: { fields: { ph: { mapValue: { fields: { current: { integerValue: '741' } } } }, rx: { mapValue: { fields: { current: { integerValue: '761' } } } } } } },
    filtration: { mapValue: { fields: { status: { integerValue: '1' } } } },
    updatedAt: { integerValue: '1797245051' }, present: { booleanValue: true },
  } };
  assert.deepEqual(parsePool(doc), { values: { ph: 7.41, rx: 761, filtration: 'Encendida' }, source_time: 1797245051, device_online: true });
});

test('reglas: rango, desconexión e incidencias con recuperación', () => {
  const now = 1797245100;
  const src = (values, extra = {}) => ({ ok: true, values, updated_at: now, checked_at: now, source_time: now, device_online: true, ...extra });
  let d = evaluate(config, { water: src({ water_temperature: 29.99, water_supply: 30.4 }), air: src({ humidity: 39.6, air_temperature: 32.4 }), vista: src({ ph: 7.41, rx: 761, filtration: 'Encendida' }) }, now);
  assert.equal(d.state, 'ok'); assert.equal(d.counts.ok, 5);
  d = evaluate(config, { water: src({ water_temperature: 27.1 }), air: src({}, { ok: false, error: 'tiempo agotado' }), vista: src({ ph: 7.41, rx: 761 }) }, now);
  assert.equal(d.metrics.water_temperature.state, 'low');
  assert.equal(d.sources.air.state, 'offline');
  const p = detectProblems(d);
  assert.ok(p['metric:water_temperature'] && p['src:air']);
  let r = updateIncidents({}, p, now);
  assert.equal(r.events.filter((e) => e.type === 'open').length, 2);
  r = updateIncidents(r.incidents, p, now + 600);
  assert.equal(r.events.length, 0, 'no repite avisos');
  r = updateIncidents(r.incidents, {}, now + 1200);
  assert.equal(r.events.filter((e) => e.type === 'resolved').length, 2);
});

test('cifrado AES-GCM ida y vuelta', () => {
  const k = Buffer.alloc(32, 7).toString('base64url');
  const box = encrypt({ a: 1, t: 'ñ' }, k);
  assert.deepEqual(decrypt(box, k), { a: 1, t: 'ñ' });
  assert.throws(() => decrypt(box, Buffer.alloc(32, 8).toString('base64url')));
});

test('códigos de dispositivo', () => {
  const code = 'NKP1.' + Buffer.from(JSON.stringify({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'a', auth: 'b' } })).toString('base64url');
  assert.equal(parseSubscriptions(`${code}\nbasura\n`).length, 1);
});

test('contraseña: key.json de Node se abre con WebCrypto como en la app', async () => {
  const { wrapKey } = await import('../scripts/set-password.mjs');
  const dataKey = Buffer.alloc(32, 9).toString('base64url');
  const w = wrapKey(dataKey, 'Prueba@1', 1000);
  const b64u = (s) => Uint8Array.from(Buffer.from(s, 'base64url'));
  const unwrap = async (pw) => {
    const s = globalThis.crypto.subtle;
    const base = await s.importKey('raw', new TextEncoder().encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    const kek = await s.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64u(w.salt), iterations: w.iter }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    return new TextDecoder().decode(await s.decrypt({ name: 'AES-GCM', iv: b64u(w.iv) }, kek, b64u(w.ct)));
  };
  assert.equal(await unwrap('Prueba@1'), dataKey);
  await assert.rejects(unwrap('prueba@1'));
  assert.ok(!JSON.stringify(w).includes('Prueba@1'));
});

test('versión de la app: huella estable, ignora lecturas y sella app.js/sw.js', async () => {
  const { computeVersion, stamp, PLACEHOLDER } = await import('../scripts/stamp-version.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'nkv-'));
  try {
    writeFileSync(join(dir, 'app.js'), `const V='${PLACEHOLDER}';\n`);
    writeFileSync(join(dir, 'sw.js'), `const C='nk-${PLACEHOLDER}';\r\n`);
    const v1 = computeVersion(dir);
    mkdirSync(join(dir, 'data')); writeFileSync(join(dir, 'data', 'status.enc.json'), '{"x":1}');
    assert.equal(computeVersion(dir), v1, 'las lecturas no cambian la versión');
    writeFileSync(join(dir, 'sw.js'), `const C='nk-${PLACEHOLDER}';\n`);
    assert.equal(computeVersion(dir), v1, 'CRLF y LF dan la misma versión');
    writeFileSync(join(dir, 'app.js'), `const V='${PLACEHOLDER}'; // cambio\n`);
    const v2 = computeVersion(dir);
    assert.notEqual(v2, v1, 'un cambio en la app cambia la versión');
    assert.equal(stamp(dir), v2);
    assert.ok(readFileSync(join(dir, 'app.js'), 'utf8').includes(v2) && !readFileSync(join(dir, 'app.js'), 'utf8').includes(PLACEHOLDER));
    assert.equal(JSON.parse(readFileSync(join(dir, 'version.json'), 'utf8')).version, v2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('aviso de versión nueva abre Ajustes', async () => {
  const { buildMessage } = await import('../collector/push.mjs');
  const m = buildMessage({ type: 'update', id: 'update' }, 'https://x.github.io/app/');
  assert.equal(m.url, 'https://x.github.io/app/#actualizar');
  assert.equal(m.tag, 'nk-update');
});

const dpRow = (id, name, options, sel) => `<tr bgcolor="#FFFFFF"><td nowrap="">&nbsp;<a href="JavaScript:openDatapointDetails ('${id}', '3', '${name}');">${name}</a></td>
  <td align="center" nowrap=""> <select name="PresentValue${id}" style="width:108px;"> ${options.map((o, i) => `<option ${i === sel ? 'selected="" ' : ''}value="${i}">${o}</option>`).join(' ')} </select> </td></tr>`;

test('controlador ambiente: estados de la deshumectadora con paginación', async () => {
  const hidden = '<input type="hidden" name="Session" value="&lt;Session&gt;&lt;Page&gt;1&lt;/Page&gt;&lt;/Session&gt;"/><input type="hidden" name="Page"/>';
  const p1 = hidden + '<a href="JavaScript:goToPage (2)">2</a>' + dpRow(1, 'Averia_Deshumectadora', ['Normal', 'Alarma'], 0) + dpRow(2, 'Estado_Compresor', ['Parado', 'EnMarcha'], 0)
    + dpRow(3, 'Estado_Ventilador_Impulsion', ['Parado', 'EnMarcha'], 0) + dpRow(4, 'Horario_Deshumectadora', ['Off', 'On'], 0);
  const p2 = hidden + dpRow(5, 'MP_Deshumectadora', ['Parar', 'Arrancar'], 0);
  const a = await mockController(8086, 'SystemAdmin', 'secreto', { 49: '39.66', 48: '32.45 °C' }, [p1, p2]);
  try {
    const air = await readController('air', { host: '127.0.0.1', user: 'SystemAdmin', password: 'secreto' });
    assert.deepEqual(Object.keys(air.values.states).sort(), ['compressor', 'fault', 'order', 'running', 'schedule']);
    assert.deepEqual(air.values.states.order, { on: false, value: 0, text: 'Parar' });
    assert.equal(air.values.states.running.text, 'Parado');
    assert.deepEqual(dehumidifierStatus(air.values.states, 'current'), { value: 'Parada', detail: 'Fuera de horario', running: false, fault: false, state: 'idle' });
  } finally { await stop(a.srv); }
});

test('reglas: deshumectadora en marcha, avería e incidencia', () => {
  const on = { on: true }, off = { on: false };
  assert.equal(dehumidifierStatus({ running: on, compressor: on, schedule: on, fault: off }, 'current').detail, 'Deshumidificando');
  assert.equal(dehumidifierStatus({ running: on, compressor: off, schedule: on, fault: off }, 'current').detail, 'Solo ventilación');
  assert.equal(dehumidifierStatus(undefined, 'offline').state, 'offline');
  assert.equal(dehumidifierStatus({ running: on, fault: off }, 'stale').state, 'stale');
  const now = 1797245100;
  const src = (values) => ({ ok: true, values, updated_at: now, checked_at: now, source_time: now, device_online: true });
  const d = evaluate(config, { water: src({ water_temperature: 29.9, acs_temperature: 63.1, solar_temperature: 63.8 }), air: src({ humidity: 40, air_temperature: 31, states: { running: off, fault: on } }), vista: src({ ph: 7.4, rx: 760 }) }, now);
  assert.equal(d.dehumidifier.value, 'Avería'); assert.equal(d.dehumidifier.state, 'attention');
  assert.equal(d.metrics.acs_temperature.value, 63.1); assert.equal(d.metrics.acs_temperature.state, 'info');
  assert.equal(detectProblems(d)['dev:dehumidifier'].name, 'Deshumectadora');
});

test('VistaPool: horario de filtración', () => {
  const S = (x) => ({ stringValue: String(x) });
  const iv = (from, to) => ({ mapValue: { fields: { from: S(from), to: S(to) } } });
  const doc = { fields: {
    main: { mapValue: { fields: {} } },
    filtration: { mapValue: { fields: { status: S(1), mode: S(1), interval1: iv(23400, 72000), interval2: iv(0, 0), interval3: iv(75600, 79200), intel: { mapValue: { fields: { time: S(540) } } } } } },
    updatedAt: { integerValue: '1797245051' }, present: { booleanValue: true },
  } };
  const v = parsePool(doc).values;
  assert.deepEqual(v.filtration_schedule, { mode: 1, mode_label: 'Automático', intervals: [{ from: 23400, to: 72000 }, { from: 75600, to: 79200 }], intel_minutes: null });
  assert.equal(describeSchedule(v.filtration_schedule), 'Automático · 6:30–20:00 · 21:00–22:00');
  assert.equal(describeSchedule({ mode: 0, intervals: [] }), 'Manual · sin horario');
  assert.equal(describeSchedule({ mode: 4, intel_minutes: 540, intervals: [] }), 'Inteligente · 9 h al día');
  const now = 1797245100;
  const src = (values) => ({ ok: true, values, updated_at: now, checked_at: now, source_time: now, device_online: true });
  const d = evaluate(config, { water: src({ water_temperature: 29.9 }), air: src({ humidity: 40, air_temperature: 31 }), vista: src({ ph: 7.4, rx: 760, ...v }) }, now);
  assert.equal(d.filtration.detail, 'Automático · 6:30–20:00 · 21:00–22:00');
});

test('controlador ambiente: horario semanal de la deshumectadora', () => {
  const tv = (t, v) => `<TimeValue><Time>${t}:00.00</Time><Value><Type>9</Type><Value>${v}</Value><FormattedValue>${v}</FormattedValue></Value></TimeValue>`;
  const day = (...p) => `<DailySchedule><ListOfTimeValues>${p.join('')}</ListOfTimeValues></DailySchedule>`;
  const week = [day(tv('09:00', 1), tv('13:00', 0), tv('15:00', 1), tv('20:00', 0))].concat(Array(4).fill(day(tv('08:30', 1), tv('13:00', 0))), day(tv('21:00', 1)), day());
  const xml = `<Session><ScheduleDefaultValue>0</ScheduleDefaultValue><WeeklySchedule>${week.join('')}</WeeklySchedule><ExceptionSchedule></ExceptionSchedule></Session>`;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const r = parseWeeklySchedule(`<input type="hidden" name="Session" value="${esc(xml)}"/>`);
  assert.deepEqual(r.days[0], [{ from: '9:00', to: '13:00' }, { from: '15:00', to: '20:00' }]);
  assert.deepEqual(r.days[5], [{ from: '21:00', to: '24:00' }]);
  assert.deepEqual(r.days[6], []);
  assert.equal(r.exceptions, 0);
  assert.throws(() => parseWeeklySchedule('<html></html>'), /no disponible/);
});

import { parseCommand, applyCommand, dailyReminder, isMuted, FOREVER } from '../collector/commands.mjs';
import { deviceId, buildMessage } from '../collector/push.mjs';

test('órdenes: registro diario validado y completado durante el día', () => {
  const now = Date.UTC(2026, 11, 16, 8, 30) / 1000; // 9:30 en Madrid
  const c = parseCommand(JSON.stringify({ type: 'manual', values: { free_chlorine: '1,10', co2: 82, turbidity: '' }, by: 'Ana <b>' }), { now });
  assert.deepEqual(c, { type: 'manual', values: { free_chlorine: 1.1, co2: 82 }, by: 'Ana b', at: now });
  assert.throws(() => parseCommand('{"type":"manual","values":{"free_chlorine":99}}', { now }), /fuera de límites/);
  assert.throws(() => parseCommand('{"type":"manual","values":{}}', { now }), /No hay valores/);
  assert.throws(() => parseCommand('nada', { now }), /no válida/);
  assert.equal(parseCommand('', { now }), null);
  let s = applyCommand(c, {}, now);
  s = applyCommand(parseCommand('{"type":"manual","values":{"combined_chlorine":0.43}}', { now: now + 600 }), s, now + 600);
  assert.deepEqual(s.manual.values, { free_chlorine: 1.1, co2: 82, combined_chlorine: 0.43 });
  assert.equal(s.manualLog.length, 2);
  // Al día siguiente empieza un registro nuevo.
  const next = applyCommand(parseCommand('{"type":"manual","values":{"turbidity":0.3}}', { now: now + 86400 }), s, now + 86400);
  assert.deepEqual(next.manual.values, { turbidity: 0.3 });
});

test('órdenes: silenciar solo dispositivos conocidos y con límite', () => {
  const now = 1797400000, id = deviceId('https://web.push.apple.com/abc');
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.throws(() => parseCommand(JSON.stringify({ type: 'mute', device: 'ffffffffffffffff', until: now + 3600 }), { deviceIds: [id], now }), /desconocido/);
  const m = parseCommand(JSON.stringify({ type: 'mute', device: id, until: now + 3600 }), { deviceIds: [id], now });
  let s = applyCommand(m, {}, now);
  assert.ok(isMuted(s.mutes[id], now)); assert.ok(!isMuted(s.mutes[id], now + 3601));
  s = applyCommand(parseCommand(JSON.stringify({ type: 'mute', device: id, until: FOREVER }), { deviceIds: [id], now }), s, now);
  assert.equal(s.mutes[id], -1);
  s = applyCommand(parseCommand(JSON.stringify({ type: 'mute', device: id, until: 0 }), { deviceIds: [id], now }), s, now);
  assert.equal(s.mutes[id], undefined);
  const far = parseCommand(JSON.stringify({ type: 'mute', device: id, until: now + 90 * 86400 }), { deviceIds: [id], now });
  assert.equal(far.until, now + 7 * 86400);
  // Los silencios caducados se limpian solos.
  assert.deepEqual(applyCommand(null, { mutes: { [id]: now - 1 } }, now).mutes, {});
});

test('recordatorio diario a las 9:00 (Madrid), una vez y solo si falta el registro', () => {
  const at = (h, m = 0, d = 16) => Date.UTC(2026, 11, d, h - 1, m) / 1000; // diciembre: UTC+1
  assert.deepEqual(dailyReminder({ manual: null, reminderDate: null }, at(8, 55)), { send: false, reminderDate: null });
  const r = dailyReminder({ manual: null, reminderDate: null }, at(9, 2));
  assert.deepEqual(r, { send: true, reminderDate: '2026-12-16' });
  assert.equal(dailyReminder({ manual: null, reminderDate: r.reminderDate }, at(9, 7)).send, false);
  assert.equal(dailyReminder({ manual: { at: at(8, 40) }, reminderDate: null }, at(9, 2)).send, false);
  assert.equal(dailyReminder({ manual: { at: at(9, 30, 15) }, reminderDate: '2026-12-15' }, at(9, 1)).send, true);
  const msg = buildMessage({ type: 'reminder' }, 'https://x.github.io/neokids-piscina/');
  assert.equal(msg.url, 'https://x.github.io/neokids-piscina/panel-tv/admin/');
});

test('reglas: el registro manual solo vale el mismo día y no genera alarma de equipo', () => {
  const now = Date.UTC(2026, 11, 16, 10, 0) / 1000;
  const src = (values, t = now) => ({ ok: true, values, updated_at: t, checked_at: now, source_time: t, device_online: true });
  const base = { water: src({ water_temperature: 29.9 }), air: src({ humidity: 40, air_temperature: 31 }), vista: src({ ph: 7.4, rx: 760 }) };
  let d = evaluate(config, { ...base, manual: src({ free_chlorine: 0.3, combined_chlorine: 0.2, turbidity: 0.3 }) }, now);
  assert.equal(d.sources.manual.state, 'current');
  assert.equal(d.metrics.free_chlorine.state, 'low');
  assert.ok(detectProblems(d)['metric:free_chlorine']);
  d = evaluate(config, { ...base, manual: src({ free_chlorine: 1.1 }, now - 86400) }, now);
  assert.equal(d.sources.manual.state, 'stale'); assert.equal(d.metrics.free_chlorine.label, 'Pendiente de hoy');
  assert.equal(d.state, 'ok');
  assert.equal(detectProblems(d)['src:manual'], undefined);
});
