// Service worker: app shell offline + avisos push. Las lecturas siempre van a red.
// __APP_VERSION__ lo sustituye scripts/stamp-version.mjs al publicar: cada versión tiene su caché.
const CACHE = 'nk-piscina-__APP_VERSION__';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'lib.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/data/')) return;
  // Red primero y sin usar la caché HTTP (no-cache = revalidar siempre): así un cambio publicado
  // se ve al abrir la app, no 10 minutos después. Caché propia solo si no hay conexión.
  const req = e.request.mode === 'navigate' ? new Request(e.request.url, { cache: 'no-cache' }) : new Request(e.request, { cache: 'no-cache' });
  e.respondWith(fetch(req).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { /* sin datos */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Piscina NeoKids', {
    body: d.body || 'Hay una incidencia que revisar.',
    icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
    tag: d.tag || 'nk-piscina', renotify: true, data: { url: d.url || './' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const scope = new URL('./', self.registration.scope).href;
  let target = scope;
  try { const u = new URL(e.notification.data?.url || scope, scope); if (u.href.startsWith(scope)) target = u.href; } catch { /* url no válida */ }
  const goUpdate = new URL(target).hash === '#actualizar';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
    for (const w of ws) {
      if (!w.url.startsWith(scope)) continue;
      // Aviso de versión nueva: se recarga la ventana abierta y se va a Ajustes.
      // Aviso de versión nueva o de otra página (p. ej. el registro diario): se lleva la ventana allí.
      const other = new URL(target).pathname !== new URL(w.url).pathname;
      if ((goUpdate || other) && 'navigate' in w) return w.navigate(target).then((x) => (x || w).focus());
      return w.focus();
    }
    return clients.openWindow(target);
  }));
});
