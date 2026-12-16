import { createHash } from 'node:crypto';
// Web Push (VAPID). Los dispositivos se dan de alta con un "código de dispositivo" que genera la app
// y que se guarda en la variable/secreto PUSH_SUBSCRIPTIONS (un código por línea).
import webpush from 'web-push';

// Identificador corto y estable de un dispositivo (la app calcula el mismo con WebCrypto).
export const deviceId = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

export function parseSubscriptions(raw) {
  if (!raw || !raw.trim()) return [];
  const subs = [];
  for (const line of raw.split(/[\s,]+/)) {
    const code = line.trim().replace(/^NKP1\./, '');
    if (!code) continue;
    try {
      const s = JSON.parse(Buffer.from(code, 'base64url').toString('utf8'));
      if (s && typeof s.endpoint === 'string' && s.endpoint.startsWith('https://') && s.keys?.p256dh && s.keys?.auth) subs.push({ ...s, id: deviceId(s.endpoint) });
    } catch { /* código inválido: se ignora */ }
  }
  return subs;
}

export function buildMessage(ev, appUrl) {
  if (ev.type === 'test') return { title: 'NeoKids Piscina', body: 'Avisos activados correctamente en este dispositivo.', tag: 'nk-test', url: appUrl };
  if (ev.type === 'reminder') return { title: '📝 Registro diario de la piscina', body: 'Son las 9:00: apunta el cloro libre, cloro combinado, CO₂ y turbidez de hoy.', tag: 'nk-reminder', url: `${appUrl || './'}panel-tv/admin/` };
  if (ev.type === 'update') return { title: '🆕 Nueva versión de la app', body: 'Toca para abrir Ajustes y pulsar «Actualizar app».', tag: 'nk-update', url: `${appUrl || './'}#actualizar` };
  const open = ev.type === 'open';
  const icon = open ? (ev.kind === 'source' ? '🔌' : '⚠️') : '✅';
  return {
    title: `${icon} ${open ? '' : 'Recuperado · '}${ev.name}`,
    body: open ? `${ev.reason}. Revisa la piscina.` : 'Vuelve a estar dentro de lo normal.',
    tag: `nk-${ev.id}`,
    url: appUrl,
  };
}

export async function sendAll(events, { publicKey, privateKey, subject, subscriptions, appUrl }) {
  if (!events.length) return { sent: 0, failed: 0, gone: 0 };
  if (!publicKey || !privateKey) { console.log('Push: sin claves VAPID, no se envían avisos.'); return { sent: 0, failed: 0, gone: 0 }; }
  if (!subscriptions.length) { console.log('Push: no hay dispositivos dados de alta.'); return { sent: 0, failed: 0, gone: 0 }; }
  webpush.setVapidDetails(subject || 'mailto:monitor@localhost', publicKey, privateKey);
  const r = { sent: 0, failed: 0, gone: 0 };
  for (const ev of events) {
    const payload = JSON.stringify(buildMessage(ev, appUrl));
    await Promise.all(subscriptions.map(async (s) => {
      const { id, ...sub } = s;
      try { await webpush.sendNotification(sub, payload, { TTL: ev.type === 'update' ? 86400 : ev.type === 'reminder' ? 6 * 3600 : 3600, urgency: ev.type === 'open' || ev.type === 'reminder' ? 'high' : 'normal' }); r.sent++; }
      catch (e) { if (e.statusCode === 404 || e.statusCode === 410) r.gone++; else r.failed++; }
    }));
  }
  if (r.gone) console.log(`Push: ${r.gone} envíos a dispositivos caducados. Quita sus códigos de PUSH_SUBSCRIPTIONS.`);
  return r;
}
