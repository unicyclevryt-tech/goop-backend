// Goop offline mode. Goop always loads fresh from the network; this only keeps a copy of the page so that,
// with no internet at all, Goop still opens and its built-in games still work.
const CACHE = 'goop-offline-v2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
const isPage = url => /\/(page|index\.svg|index\.html|Goop\.svg|u\/[\w-]{1,40}\/?)?$/.test(url.pathname);
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  if (req.mode !== 'navigate' && !isPage(url)) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: 'no-store' });
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(url.pathname, copy)).catch(() => {}); }
      return res;
    } catch (e) {
      const cached = await caches.match(url.pathname, { ignoreSearch: true });
      if (cached) return cached;
      throw e;
    }
  })());
});
