/*
 * Keeps the app itself (index.html and the built JS/CSS) in the browser, so Zeitify opens even
 * when the server can't be reached. Data is not handled here: /api requests pass through, and
 * the offline mode in src/offline/ answers them from IndexedDB.
 *
 * Pages: network first (a deploy shows up at once), the cached copy when offline.
 * /assets/*: cache first (file names change with every build); after each fresh page load the
 * assets it references are cached and the others removed.
 */
const CACHE = 'zeitify-app'

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(refreshPage())
})

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  if (req.mode === 'navigate') {
    event.respondWith(refreshPage().catch(async () => (await caches.match('/')) || Response.error()))
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetchAndCache(req)))
  } else {
    event.respondWith(fetchAndCache(req).catch(async () => (await caches.match(req)) || Response.error()))
  }
})

async function fetchAndCache(req) {
  const res = await fetch(req)
  if (res.ok) (await caches.open(CACHE)).put(req, res.clone())
  return res
}

// Loads index.html, caches it with the assets it references, and drops assets of older builds.
async function refreshPage() {
  const res = await fetch('/', { cache: 'no-store' })
  if (!res.ok) throw new Error(`index.html: ${res.status}`)
  const html = await res.clone().text()
  const cache = await caches.open(CACHE)
  await cache.put('/', res.clone())
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))]
  await Promise.all(assets.map(async (a) => (await cache.match(a)) || cache.add(a)))
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname
    if (path.startsWith('/assets/') && !assets.includes(path)) await cache.delete(req)
  }
  return res
}
