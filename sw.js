// Namespace cache unik agar tidak bentrok dengan aplikasi kasir lama di domain github.io yang sama
const CACHE_PREFIX = 'kasirvip-cache-';
const CACHE_NAME = `${CACHE_PREFIX}v67`;
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json?v=20261227-tenant1',
  './icon-192x192.png?v=20261221-vip1',
  './icon-512x512.png?v=20261221-vip1'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch((err) => console.log('[kasirvip-sw] Gagal menyimpan cache:', err))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first agar update HTML/JS/CSS/manifest terbaru langsung terpakai, cache jadi fallback offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        if (req.mode === 'navigate') {
          const shell = await caches.match('./index.html');
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});