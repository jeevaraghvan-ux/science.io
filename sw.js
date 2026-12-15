const CACHE_NAME = 'scienceio-cache-v184';
const urlsToCache = [
  './',
  './index.html',
  './styles.css?v=148.0',
  './ios27.css?v=101.0',
  './published_notes.js?v=68.0',
  './app.js?v=184.0',
  './manifest.json',
  './logo.svg'
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await Promise.allSettled(
        urlsToCache.map(async u => {
          const req = new Request(u, { cache: 'reload' });
          const res = await fetch(req);
          if (res && res.status === 200) {
            await cache.put(u, res);
          }
        })
      );
    })
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(cacheNames => Promise.all(cacheNames.filter(n => n !== CACHE_NAME).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, ms = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SW network timeout')), ms);
    fetch(request).then(
      res => { clearTimeout(timer); resolve(res); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Only handle same-origin HTTP(S) GET requests; bypass /api/ and blob:/data:
  if (
    !url.protocol.startsWith('http') ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    event.request.method !== 'GET'
  ) {
    return;
  }

  event.respondWith(
    (async () => {
      try {
        const response = await fetchWithTimeout(event.request, event.request.mode === 'navigate' ? 2500 : 4000);
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, clone);
            if (event.request.mode === 'navigate') {
              cache.put('./', clone.clone()).catch(() => {});
            }
          });
        }
        return response;
      } catch (_) {
        const cached = await caches.match(event.request, { ignoreSearch: false })
          || await caches.match(event.request, { ignoreSearch: true });
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          return (await caches.match('./', { ignoreSearch: true }))
            || (await caches.match('./index.html', { ignoreSearch: true }));
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      }
    })()
  );
});
