// Quran Prompter app shell: the page and its own built files open offline after the first visit.
// It only touches this site's own page and /assets/ scripts, styles and images. Everything else
// (Quran.com text and audio, Quran Lab and Tilawa models, Quran Foundation fonts) goes straight to the network untouched.
const CACHE = 'qp-shell-v2'
const SHELL = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png']
const SAFE = /\.(js|css|png|svg|webmanifest|woff2?)$/

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})
self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== location.origin) return
  const scope = new URL(self.registration.scope).pathname
  if (!url.pathname.startsWith(scope)) return
  if (req.mode === 'navigate') {
    // network first, so a new version shows at once; the saved page only when offline
    e.respondWith(
      fetch(req)
        .then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return r })
        .catch(() => caches.match('./')),
    )
    return
  }
  const rel = url.pathname.slice(scope.length)
  if (!(rel.startsWith('assets/') && SAFE.test(rel)) && !SHELL.includes('./' + rel)) return
  // built files carry a content hash in their name: the saved copy is always right
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)) }
      return r
    })),
  )
})
