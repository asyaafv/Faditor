// Keeps a copy of the whole app on the device, so it opens without internet.
// The build replaces FILES with every file and its SHA-256, so an update downloads only what changed.
const FILES = {}
const CACHE = 'petal'
const root = new URL('./', self.location)
const key = (path) => `${new URL(path, root).href}?sha=${FILES[path]}`

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE)
  // One at a time: phones have little memory to spare.
  for (const path of Object.keys(FILES)) {
    if (await cache.match(key(path))) continue
    const res = await fetch(new URL(path, root), { cache: 'no-cache' })
    if (!res.ok) throw new Error(`${path}: ${res.status}`)
    const body = await res.arrayBuffer(), sum = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
    // Right after a release the host may still hand out an old file. Give up now; the browser tries again later.
    if ([...sum].map((b) => b.toString(16).padStart(2, '0')).join('') !== FILES[path]) throw new Error(`${path} does not match this version`)
    await cache.put(key(path), new Response(body, { headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/octet-stream' } }))
  }
})()))

// A new version takes over only once every open copy is closed, so it never interrupts an edit.
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const cache = await caches.open(CACHE), keep = new Set(Object.keys(FILES).map(key))
  for (const r of await cache.keys()) if (!keep.has(r.url)) await cache.delete(r)
  await self.clients.claim()
})()))

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || !url.href.startsWith(root.href)) return
  const path = decodeURIComponent(url.pathname.slice(root.pathname.length)) || 'index.html'
  if (Object.hasOwn(FILES, path)) e.respondWith(caches.open(CACHE).then((c) => c.match(key(path))).then((r) => r ?? fetch(e.request)))
})
