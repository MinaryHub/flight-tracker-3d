// Lightweight PWA Service Worker for AeroGlobe 3D.
// Caches static UI assets & 310 KB world-geo.json for instant repeat loads while keeping all live /api/* feeds network-only.

const CACHE_NAME = 'aeroglobe-static-v11';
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
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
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

  // Stale-while-revalidate for HTML/JS/CSS so updates roll out cleanly without blocking startup
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || networkFetch;
    })
  );
});
