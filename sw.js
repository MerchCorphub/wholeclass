// WholeClass service worker: caches only the app's own static files so it opens fast and offline.
// Account data from the database is never cached.
const CACHE = 'wholeclass-static-v24';
const STATIC = /\.(?:html|js|css|png|jpe?g|webp|svg|ico|json|woff2?)$/i;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('stripe.com')) return;
  if (url.search.includes('seat=') || url.search.includes('paid=')) return;
  const isStatic = url.pathname.endsWith('/') || STATIC.test(url.pathname) || url.hostname.includes('fonts.g') || url.hostname.includes('jsdelivr.net');
  if (!isStatic) return;
  // same-site files: always ask the server for the newest copy (skips the browser's 10-minute cache)
  const fresh = url.origin === self.location.origin ? fetch(req, { cache: 'no-cache' }) : fetch(req);
  e.respondWith(fresh.then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; })
    .catch(async () => (await caches.match(req)) || (await caches.match(req, { ignoreSearch: true })) || new Response('You are offline. Check your connection and try again.', { status: 503, headers: { 'Content-Type': 'text/plain' } })));
});

// Daily thought notifications
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (er) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'WholeClass', {
    body: d.body || 'Your daily thought is ready.', tag: d.tag || 'wc-thought', renotify: false,
    icon: 'icons/icon-192.png?v=2', badge: 'icons/icon-192.png?v=2', data: { url: d.url || '/thoughts.html' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || '/thoughts.html', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if (c.url.startsWith(self.location.origin) && 'navigate' in c) { return c.navigate(target).then(w => (w || c).focus()); } }
    return self.clients.openWindow(target);
  }));
});
