// Offline cache: after the first load the app works with no network at all.
const V = 'undertone-v23.12-relay';
const FILES = ['./', './index.html', './relay-wordmark.svg', './relay.svg', './relay-32.png', './relay-180.png', './relay-192.png', './relay-512.png',
  './landscape.js', './music.html', './music.js', './music-ui.js', './music-worker.js', './music-mic.js', './core.js', './longsync.js', './combine.js', './modem.js', './app.js', './seal.js', './jam.js', './msg-ui.js', './rs.js', './chirp.js', './air.js', './mac.js', './capture.js', './manifest.json',
  './range.html', './range.js', './lib/nacl-fast.min.js', './lib/ggwave.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => { e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))); });
