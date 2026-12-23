/**
 * Zero-dependency Progressive Web App (PWA) manifest and Service Worker.
 * Enables install-to-home-screen on mobile/desktop and instant offline shell loading.
 */
export function renderWebManifest(botName = 'Doom Bot'): string {
  return JSON.stringify(
    {
      name: botName,
      short_name: botName,
      description: 'Fast AI workspace with encrypted per-user keys, multi-session chat, and offline support.',
      start_url: '/',
      display: 'standalone',
      background_color: '#09090b',
      theme_color: '#09090b',
      orientation: 'portrait-primary',
      icons: [],
    },
    null,
    2,
  );
}

export function renderServiceWorker(): string {
  return `const CACHE_NAME = 'doom-bot-shell-v1';
const SHELL_URLS = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  // Never cache authenticated or dynamic API responses in the SW cache.
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for app shell so updates ship immediately while staying usable offline.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('/'))),
  );
});
`;
}
