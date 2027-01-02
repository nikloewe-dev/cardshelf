// Keeps the app usable offline and downloads card images and the
// text recognition only once.
// Every file the app needs offline. tests/unit.test.js checks this list.
const APP = [
  './',
  'index.html',
  'css/styles.css',
  'src/core/format.js',
  'src/core/dom.js',
  'src/core/csv.js',
  'src/data/store.js',
  'src/data/places.js',
  'src/services/scryfall.js',
  'src/services/sync.js',
  'src/services/card-finder.js',
  'src/services/card-reader.js',
  'src/services/second-reader.js',
  'src/services/voice-names.js',
  'src/services/voice-input.js',
  'src/features/collection.js',
  'src/features/move.js',
  'src/features/card-dialog.js',
  'src/features/search.js',
  'src/features/card-drop.js',
  'src/features/scan-tray.js',
  'src/features/voice.js',
  'src/features/scan.js',
  'src/features/decks.js',
  'src/features/stats.js',
  'src/features/settings.js',
  'src/main.js',
  'manifest.webmanifest',
  'assets/german-names.js',
  'assets/icon-aurora-192.png',
  'assets/icon-aurora-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open('app-v2').then((c) => c.addAll(APP.map((file) => new Request(file, { cache: 'reload' })))));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // The models of second-reader.js. Those of the voice mode are kept by their own library.
  const model = url.hostname === 'huggingface.co' && url.pathname.startsWith('/PaddlePaddle/');
  if (url.hostname === 'cards.scryfall.io' || url.hostname === 'cdn.jsdelivr.net' || model) {
    e.respondWith(caches.open('downloads').then(async (cache) => {
      const hit = await cache.match(e.request);
      // "opaque" copies from earlier versions may be stored errors: replace them when online.
      if (hit && hit.type !== 'opaque') return hit;
      // Asked with CORS, so a failed download can be recognised and is not kept.
      const res = await fetch(e.request.url, { mode: 'cors', credentials: 'omit' }).catch(() => null);
      if (!res) return hit || fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone()).catch(() => {}); // storage full
      return res.ok ? res : hit || res;
    }));
  } else if (url.origin === location.origin && e.request.method === 'GET') {
    // Network first, so a new version of the app arrives on the next start. The server is
    // always asked: the browser's own copies could be older than the other files.
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open('app-v2').then((c) => c.put(e.request, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(e.request)));
  }
});
