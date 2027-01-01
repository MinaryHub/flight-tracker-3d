// Lightweight PWA Service Worker for AeroGlobe 3D.
// Caches static UI assets & 310 KB world-geo.json for instant repeat loads while keeping all live /api/* feeds network-only.

const CACHE_NAME = 'aeroglobe-static-v14';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './globe.js',
  './i18n.js',
  './aviation-meta.js',
  './flight-engine.js',
  './places-data.js',
  './world-data.js',
  './world-geo.json',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        STATIC_ASSETS.map((asset) => cache.add(new Request(asset, { cache: 'reload' })))
      ))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const hadBrokenCache = keys.includes('aeroglobe-static-v12') || keys.includes('aeroglobe-static-v13');
    await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
    await self.clients.claim();
    if (hadBrokenCache) {
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) {
        if (typeof client.navigate === 'function') {
          client.navigate(client.url).catch(() => {});
        }
      }
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Strictly network-only for all live API & cross-origin ADS-B / enrichment / METAR calls
  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) {
    return;
  }

  // Cache-first for heavy immutable vector geography & icons
  if (url.pathname.endsWith('/world-geo.json') || url.pathname.includes('/icons/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      }))
    );
    return;
  }

  // Network-first for HTML/JS/CSS so bug fixes take effect immediately on mobile & desktop, with offline cache fallback
  event.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok) {
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
