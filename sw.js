// Service Worker: App offline verfügbar machen.
// App-Shell wird beim Installieren gecacht; alles Weitere (ONNX-Laufzeit,
// Erkennungs-Daten) beim ersten Abruf. Das Modell selbst cacht recognizer.js.
const VERSION = 'teller-v16';
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/nutrition.js',
  'js/store.js',
  'js/foods.js',
  'js/recognizer.js',
  'js/body.js',
  'js/chart.js',
  'js/online.js',
  'js/gemini.js',
  'js/off.js',
  'js/scanner.js',
  'js/supplements.js',
  'js/vendor/barcode-detector.mjs',
  'js/vendor/anthropic-sdk.mjs',
  'data/foods.json',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' umgeht den HTTP-Cache (GitHub Pages: max-age 10 min), damit nach einem Update
  // garantiert alle Dateien aus derselben Version stammen (sonst z. B. neue app.js + alte store.js).
  event.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('teller-v') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Fremde Server (Hugging Face, Anthropic-API, Open Food Facts) nie über den Cache: immer direkt ins Netz
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('.onnx')) return; // Modell: eigener Cache in recognizer.js

  // Navigation: Netz zuerst (für Updates), offline -> gecachte Shell
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put('index.html', copy));
          return res;
        })
        .catch(() => caches.match('index.html'))
    );
    return;
  }

  // Sonst: Cache zuerst, im Hintergrund aktualisieren (stale-while-revalidate)
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      if (hit) {
        event.waitUntil(net);
        return hit;
      }
      const res = await net;
      return res || new Response('Offline und nicht im Cache', { status: 503, statusText: 'Offline' });
    })
  );
});
