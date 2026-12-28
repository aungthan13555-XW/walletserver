/* X-WALLET PWA service worker: cache only public app metadata and icons. */
'use strict';
const XW_PWA_CACHE = 'xwallet-pwa-static-v5-auto-update';
const XW_PWA_ASSETS = [
  '/favicon-96.png',
  '/assets/xwallet-mark.png',
  '/manifest.webmanifest',
  '/assets/pwa-icon-192.png',
  '/assets/pwa-icon-512.png',
  '/assets/apple-touch-icon.png',
  '/assets/install-guide/ios-1.png',
  '/assets/install-guide/ios-2.png',
  '/assets/install-guide/ios-3.png',
  '/assets/install-guide/android-1.png',
  '/assets/install-guide/android-2.png',
  '/assets/install-guide/android-3.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(XW_PWA_CACHE)
      .then((cache) => Promise.all(XW_PWA_ASSETS.map((asset) =>
        cache.add(asset).catch((error) => {
          // A missing optional guide image must not block the entire app update.
          console.warn('[X-WALLET PWA] Optional asset cache skipped:', asset, error);
        })
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('xwallet-pwa-static-') && key !== XW_PWA_CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!XW_PWA_ASSETS.includes(url.pathname)) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => cached || fetch(request))
  );
});
