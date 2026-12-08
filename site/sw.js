// Goop offline mode. Goop always loads fresh from the network; this only keeps a copy of the page so that,
// with no internet at all, Goop still opens and its built-in games still work.
const CACHE = 'goop-offline-v2';
// Built-in games whose files come from a fixed version of a repository on jsDelivr: those files never change,
// so after the first play they are kept and served from here, and the game also works offline.
const GAMES_CACHE = 'goop-games-v1';
const GAME_ROOTS = ['https://cdn.jsdelivr.net/gh/focus-solutions/snow-rider@d330d523211b4f3c454fc04a42aabca022ef5aad/'];
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key !== CACHE && key !== GAMES_CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
const isPage = url => /\/(page|index\.svg|index\.html|Goop\.svg|u\/[\w-]{1,40}\/?)?$/.test(url.pathname);
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (GAME_ROOTS.some(root => req.url.startsWith(root))) {
    event.respondWith((async () => {
      // Kept once per file: some games add a changing ?query (a time) to the same small file.
      const key = req.url.split(/[?#]/)[0];
      const cache = await caches.open(GAMES_CACHE);
      const hit = await cache.match(key);
      if (hit) return hit;
      const res = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
      if (res.ok) cache.put(key, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }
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
