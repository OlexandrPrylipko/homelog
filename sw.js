/* HomeLOG service worker: офлайн-оболонка. Мережа першою (оновлення приходять одразу), кеш — якщо офлайн або мережа не відповіла за 3 с. */
const CACHE = 'homelog-202612231335';   // міняється з кожним релізом разом з BUILD у pwa.js і version.json
const SHELL = ['./', 'index.html', 'pwa.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'img/empty-light.jpg', 'img/empty-dark.jpg', 'img/meters-light.jpg', 'img/meters-dark.jpg', 'img/analytics-light.jpg', 'img/analytics-dark.jpg', 'img/profile-light.jpg', 'img/profile-dark.jpg', 'img/services-light.jpg', 'img/services-dark.jpg', 'supabase.js', 'cloud.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('homelog-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url); if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('/version.json')) return;   // файл версії — лише з мережі
  const net = fetch(req, { cache: 'no-cache' }).then(res => { if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); } return res; });
  const cached = () => caches.match(req, { ignoreSearch: true }).then(h => h || (req.mode === 'navigate' ? caches.match('index.html') : undefined));
  e.respondWith(new Promise(resolve => {
    let done = false; const finish = r => { if (!done && r) { done = true; resolve(r); } };
    const t = setTimeout(() => cached().then(finish), 3000);
    net.then(r => { clearTimeout(t); finish(r); }).catch(() => { clearTimeout(t); cached().then(h => finish(h || Response.error())); });
  }));
  e.waitUntil(net.catch(() => {}));
});
