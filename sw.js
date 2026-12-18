// Hält die App für Funklöcher bereit. Mit Netz wird immer die neueste Fassung geladen,
// ohne Netz (oder bei sehr langsamem Netz) die zuletzt gespeicherte.
// Bei jeder Änderung an den Dateien VERSION erhöhen.
const VERSION = 'stempelzettel-3';
const DATEIEN = [
  './', 'index.html', 'app.js', 'regeln.js', 'firma.js', 'style.css',
  'verbindung.js', 'buero.html', 'buero.js', 'buero.css',
  'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((namen) => Promise.all(namen.filter((n) => n !== VERSION).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const anfrage = e.request;
  // Nur die eigenen Dateien. Die Stempel ans Google-Skript laufen immer direkt.
  if (anfrage.method !== 'GET' || new URL(anfrage.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const ausDemNetz = fetch(anfrage).then((antwort) => {
      if (antwort.ok) cache.put(anfrage, antwort.clone());
      return antwort;
    });
    const gespeichert = await cache.match(anfrage, { ignoreSearch: true });
    if (!gespeichert) return ausDemNetz;
    // Höchstens 3 Sekunden aufs Netz warten, sonst die gespeicherte Fassung.
    const zeitlimit = new Promise((fertig) => setTimeout(() => fertig(gespeichert), 3000));
    return Promise.race([ausDemNetz.catch(() => gespeichert), zeitlimit]);
  })());
});
