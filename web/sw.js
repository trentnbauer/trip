// Offline trip: GETs go to the network as usual, and are answered from the offline cache only when the network fails.
// The page fills and empties that cache (saveOffline and clearOffline in app.js); this worker never writes to it.
const CACHE = 'trip-offline';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  event.respondWith(fetch(request).catch(async (error) => {
    const cache = await caches.open(CACHE), url = new URL(request.url); // the page asks for /app.js?v=…, kept as /app.js
    const hit = await cache.match(request, { ignoreSearch: request.mode === 'navigate' || (url.origin === self.location.origin && !url.pathname.startsWith('/api/')), ignoreVary: true });
    if (hit) return hit;
    throw error;
  }));
});
