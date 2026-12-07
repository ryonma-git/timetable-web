// Build prepends a content-addressed manifest. Development never registers this file.
const manifest = self.__TIMETABLE_PRECACHE;
if (!manifest || !manifest.buildId || !Array.isArray(manifest.assets)) {
  throw new Error('Missing timetable precache manifest');
}
const SCOPE = new URL(self.registration.scope);
const CACHE_PREFIX = `timetable-pwa:${encodeURIComponent(SCOPE.pathname)}:`;
const CACHE_NAME = `${CACHE_PREFIX}${manifest.buildId}`;
const SHELL_URL = new URL(manifest.shell, SCOPE).href;
const ON_DEMAND = new Set((manifest.onDemand || []).map(asset => new URL(asset, SCOPE).href));
const ASSET_URLS = new Set(manifest.assets.map(asset => new URL(asset, SCOPE).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      // Commit only after every required response succeeds, bypassing HTTP cache.
      await cache.addAll([...ASSET_URLS].map(url => new Request(url, { cache: 'reload' })));
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
  // No skipWaiting: edited/open documents stay on their current app version.
  // An update activates once all tabs/windows using the old version close.
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const relative = url.pathname.slice(SCOPE.pathname.length);
  if (relative.startsWith('api/') || url.pathname.startsWith('/api/')) return;
  const canonicalUrl = `${url.origin}${url.pathname}`;
  if (ASSET_URLS.has(canonicalUrl)) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache =>
      (await cache.match(canonicalUrl)) || fetch(event.request)));
    return;
  }
  if (event.request.mode === 'navigate') {
    // App routes share a shell. Named public pages above use their own HTML.
    event.respondWith(caches.open(CACHE_NAME).then(async cache =>
      (await cache.match(SHELL_URL)) || fetch(event.request)));
    return;
  }
  if (ON_DEMAND.has(canonicalUrl)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(canonicalUrl);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) await cache.put(canonicalUrl, response.clone()).catch(() => {});
      return response;
    })());
    return;
  }
  // Cache only explicitly public resources. API/user/OAuth data never enters it.
  if (relative.startsWith('templates/teaching/') || relative.startsWith('samples/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(event.request);
        if (response.ok) await cache.put(event.request, response.clone());
        return response;
      } catch (error) {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        throw error;
      }
    })());
  }
});
