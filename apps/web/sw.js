// Service worker (UC-275): lets the installed app open with no network. Which requests it may touch is decided in src/offline/sw-policy.js (never the API, never another origin, GET only).
// Strategy: pages answer with the cached shell; the app's own files come from the cache and are refreshed in the background. Business data is NOT cached here: it lives in the encrypted local
// store of the offline client, which the person unlocks with a PIN.
/* global importScripts */
importScripts('/src/offline/sw-policy.js');
const { VERSION, strategyFor, SHELL } = globalThis.A360SW;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const how = strategyFor(req.url, req.method, self.location.origin, req.mode);
  if (how === 'bypass') return;
  if (how === 'shell') {
    event.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    return;
  }
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(req);
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit);
      return hit ?? fresh;
    }),
  );
});
