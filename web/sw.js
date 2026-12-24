// Offline trip: GETs go to the network as usual, and are answered from the offline cache only when the network fails.
// The page fills and empties that cache (saveOffline and clearOffline in app.js); this worker never writes to it.
const CACHE = 'trip-offline';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Fonts and photos from elsewhere are never kept, and this worker may not fetch them (the CSP's connect-src): the page loads them itself.
  if (![self.location.origin, 'https://unpkg.com', 'https://tiles.openfreemap.org'].includes(new URL(request.url).origin)) return;
  event.respondWith(fetch(request).catch(async (error) => {
    const cache = await caches.open(CACHE), url = new URL(request.url); // the page asks for /app.js?v=…, kept as /app.js
    // A map tile's address holds that day's map version; saveOffline keeps tiles under "latest".
    const tile = url.origin === 'https://tiles.openfreemap.org' && url.pathname.match(/^\/planet\/[^/]+(\/\d+\/\d+\/\d+\.pbf)$/);
    const hit = await cache.match(tile ? `${url.origin}/planet/latest${tile[1]}` : request, { ignoreSearch: request.mode === 'navigate' || (url.origin === self.location.origin && !url.pathname.startsWith('/api/')), ignoreVary: true });
    if (hit) return hit;
    // Every page of the app is the same file; web/app.js reads the address. A shared link is a page of its own.
    const page = request.mode === 'navigate' && !/^\/(api|shared)\//.test(url.pathname) && await cache.match('/');
    if (page) return page;
    throw error;
  }));
});
