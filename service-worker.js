const CACHE_NAME = 'market-near-home-v1';
const APP_FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './catalog.js',
  './routing.js',
  './route-map.js',
  './order-position.js',
  './address-lookup.js',
  './app.js',
  './assets/app-icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/hero.jpg',
  './assets/sheet-1.jpg',
  './assets/sheet-2.jpg',
  './assets/sheet-3.jpg',
  './assets/sheet-4.jpg',
  './assets/sheet-5.jpg'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames
      .filter(name => name.startsWith('market-near-home-') && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const requestUrl = new URL(request.url);
  const appScope = new URL(self.registration.scope);

  // Оставляем запросы к погоде, картам и другим сайтам обычными сетевыми запросами.
  if (request.method !== 'GET' || requestUrl.origin !== self.location.origin ||
      !requestUrl.pathname.startsWith(appScope.pathname)) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(new URL('./', appScope), response.clone());
        }
        return response;
      } catch {
        return (await caches.match(new URL('./index.html', appScope))) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      return Response.error();
    }
  })());
});
