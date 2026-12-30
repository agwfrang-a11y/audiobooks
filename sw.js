// Lets the app open with no signal: keeps its own files, and every cover it has shown.
const SHELL = 'shell-7', COVERS = 'covers-1'
const FILES = ['./', 'app.js', 'plex.js', 'player.js', 'hush.js', 'places.js', 'titles.js', 'store.js', 'text.js', 'style.css', 'icon-180.png', 'manifest.webmanifest']

self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())))
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (![SHELL, COVERS].includes(name)) await caches.delete(name)
  await clients.claim()
})()))

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET') return
  if (url.origin === location.origin) e.respondWith(fresh(e.request))
  else if (url.pathname === '/photo/:/transcode') e.respondWith(cover(e.request, url))
})

async function fresh(request) {
  const cache = await caches.open(SHELL)
  try {
    const answer = await fetch(request)
    if (answer.ok) await cache.put(request, answer.clone())
    return answer
  } catch (error) {
    const kept = await cache.match(request, { ignoreSearch: true })
    if (kept) return kept
    throw error
  }
}

async function cover(request, url) {
  const cache = await caches.open(COVERS)
  // The address without the server and the Plex key, which both change.
  const key = new URL('cover/' + encodeURIComponent(url.searchParams.get('url')), location.href).href
  const kept = await cache.match(key)
  if (kept) return kept
  const answer = await fetch(request)
  if (answer.ok) await cache.put(key, answer.clone())
  return answer
}
