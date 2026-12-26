// Lets the app and saved hikes open with no signal.
const SHELL = 'shell-1', RECENT = 'map-recent';
const TILES = /^https:\/\/(tiles\.openfreemap\.org|s3\.amazonaws\.com\/elevation-tiles-prod)\//;

// Map tiles carry the date of the map in their address. Leave it out, so a tile saved for a hike
// is still found after the map has been updated.
const keyOf = (url) => url.replace(/(tiles\.openfreemap\.org\/planet)\/[^/]+(\/\d+\/\d+\/\d+)/, '$1$2');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));

const store = async (cache, key, res) => { try { await (await caches.open(cache)).put(key, res); } catch { /* storage full: carry on without */ } };

async function fresh(req, key, cache) {
  const saved = await caches.match(key);
  try {
    const res = await fetch(req, saved ? { signal: AbortSignal.timeout(5000) } : {});
    if (res.ok) await store(cache, key, res.clone());
    return res.ok || !saved ? res : saved;
  } catch (e) { if (saved) return saved; throw e; }
}
async function kept(req, key, cache) {
  const saved = await caches.match(key);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.ok) await store(cache, key, res.clone());
  return res;
}

let since = 0;
async function trim() {
  if (++since % 100) return;
  const c = await caches.open(RECENT), keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - 700))) await c.delete(k);
}

self.addEventListener('fetch', (e) => {
  const { request: req } = e, url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (url.origin === location.origin) {
    if (/^\/(api|auth)\//.test(url.pathname)) return;
    if (req.mode === 'navigate' || !url.pathname.includes('/assets/')) e.respondWith(fresh(req, url.origin + url.pathname, SHELL));
    else e.respondWith(kept(req, url.origin + url.pathname, SHELL));
  } else if (TILES.test(req.url)) {
    const changing = /\/styles\/|\/planet$/.test(url.pathname);
    e.respondWith((changing ? fresh : kept)(req, keyOf(req.url), RECENT));
    e.waitUntil(trim());
  }
});
