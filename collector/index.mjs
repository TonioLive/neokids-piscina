// Ciclo de monitorización: lee los 3 sistemas, evalúa, gestiona incidencias, envía avisos
// y publica web/data/status.enc.json cifrado para la PWA.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readController } from './sources/controller.mjs';
import { readVista } from './sources/vistapool.mjs';
import { evaluate, detectProblems, updateIncidents } from './rules.mjs';
import { encrypt, decrypt } from './crypto.mjs';
import { parseSubscriptions, sendAll } from './push.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'web', 'data', 'status.enc.json');
const env = process.env;
const now = Math.floor(Date.now() / 1000);
const HISTORY_MAX = 6 * 24 * 2; // 48 h a 10 min

function appUrl() {
  if (env.APP_URL) return env.APP_URL.replace(/\/?$/, '/');
  const [owner, repo] = (env.GITHUB_REPOSITORY || '/').split('/');
  return owner ? `https://${owner.toLowerCase()}.github.io/${repo}/` : '';
}

async function loadPrevious() {
  // 1) Archivo local (ejecuciones en tu PC)  2) Lo último publicado en GitHub Pages
  try { return decrypt(JSON.parse(await readFile(OUT, 'utf8')), env.DATA_KEY); } catch { /* sigue */ }
  const url = appUrl();
  if (!url) return null;
  try {
    const r = await fetch(`${url}data/status.enc.json?t=${now}`, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
    if (r.ok) return decrypt(await r.json(), env.DATA_KEY);
  } catch { /* primera ejecución o clave cambiada */ }
  return null;
}

async function collect(source, fn, prev) {
  try {
    const res = await fn();
    return { ...res, ok: true, source, checked_at: now, updated_at: now, error: null };
  } catch (e) {
    console.log(`[${source}] ${e.message}`);
    const keep = prev || { values: {}, updated_at: null, source_time: null };
    return { ...keep, ok: false, source, checked_at: now, error: e.message };
  }
}

const missing = (...vars) => vars.filter((v) => !env[v]);
const needs = (vars, fn) => async () => {
  const m = missing(...vars);
  if (m.length) throw new Error(`Sin configurar (${m.join(', ')})`);
  return fn();
};

async function main() {
  if (!env.DATA_KEY) throw new Error('Falta el secreto DATA_KEY.');
  const config = JSON.parse(await readFile(join(ROOT, 'config', 'thresholds.json'), 'utf8'));
  const prev = await loadPrevious();
  const st = prev?._state || {};
  const host = env.CONTROLLER_HOST;
  const ctrl = { host, user: env.CONTROLLER_USER, password: env.CONTROLLER_PASSWORD };
  const ctrlVars = ['CONTROLLER_HOST', 'CONTROLLER_USER', 'CONTROLLER_PASSWORD'];

  const [water, air, vista] = await Promise.all([
    collect('water', needs(ctrlVars, () => readController('water', ctrl)), st.raw?.water),
    collect('air', needs(ctrlVars, () => readController('air', ctrl)), st.raw?.air),
    collect('vista', needs(['VISTA_USER', 'VISTA_PASSWORD', 'VISTA_POOL_ID'], () => readVista({ email: env.VISTA_USER, password: env.VISTA_PASSWORD, poolId: env.VISTA_POOL_ID })), st.raw?.vista),
  ]);
  const raw = { water, air, vista };
  const dash = evaluate(config, raw, now);

  // Confirmación: un problema debe repetirse N ciclos seguidos antes de avisar (evita falsas alarmas).
  const confirm = Math.max(1, Number(env.CONFIRM_CYCLES || config.confirm_cycles || 2));
  const seen = detectProblems(dash);
  const pending = {};
  const confirmed = {};
  for (const [id, p] of Object.entries(seen)) {
    pending[id] = (st.pending?.[id] || 0) + 1;
    if (pending[id] >= confirm || st.incidents?.[id]?.active) confirmed[id] = p;
  }
  const { incidents, events } = updateIncidents(st.incidents, confirmed, now);

  // Versión de la app publicada en este ciclo (la escribe scripts/stamp-version.mjs). Si cambia
  // respecto a la última publicada, se avisa a los dispositivos para que actualicen.
  let appVersion = null;
  try { appVersion = JSON.parse(await readFile(join(ROOT, 'web', 'version.json'), 'utf8')).version || null; } catch { /* sin sellar (local) */ }
  const appUpdated = !!(appVersion && prev && prev.app_version !== appVersion);

  const subs = parseSubscriptions(env.PUSH_SUBSCRIPTIONS);
  if (env.TEST_PUSH === 'true') events.push({ type: 'test', id: 'test' });
  if (appUpdated) events.push({ type: 'update', id: 'update' });
  const push = await sendAll(events, { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT, subscriptions: subs, appUrl: appUrl() });

  const values = {};
  for (const [k, m] of Object.entries(dash.metrics)) values[k] = m.value;
  const history = [...(prev?.history || []), { at: now, s: dash.state, v: values }].slice(-HISTORY_MAX);

  const payload = {
    generated_at: now,
    interval_minutes: config.interval_minutes,
    stale_minutes: config.stale_minutes,
    ...dash,
    incidents: Object.values(incidents).sort((a, b) => (b.active - a.active) || (b.since - a.since)),
    devices: subs.length,
    vapid_public_key: env.VAPID_PUBLIC_KEY || null,
    controller_host: host || null,
    app_version: appVersion,
    history,
    _state: { incidents, pending, raw },
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(encrypt(payload, env.DATA_KEY)));

  const line = Object.values(dash.metrics).map((m) => `${m.short}=${m.value ?? '—'}`).join(' ');
  console.log(`Estado: ${dash.state} · ${line}`);
  console.log(`Fuentes: ${Object.entries(dash.sources).map(([k, s]) => `${k}:${s.state}`).join(' ')}`);
  console.log(`Incidencias activas: ${Object.values(incidents).filter((i) => i.active).length} · avisos: ${events.length} (${push.sent} enviados, ${push.failed} fallidos)`);
  console.log(`App: versión ${appVersion ?? 'sin sellar'}${appUpdated ? ` · NUEVA (antes ${prev.app_version ?? 'sin versión'}), aviso enviado` : ''}`);
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
