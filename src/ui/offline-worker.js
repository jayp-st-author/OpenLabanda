/**
 * The service worker: serves the studio from this browser, so it opens without internet. The build writes the real
 * list of files in (see vite.config.ts) and puts this next to index.html as sw.js. It keeps nothing but those files.
 */
/** Path from here to its SHA-256, as in the integrity attribute. */
const FILES = {};
const VERSION = '';

// Other pages on the same address have their own caches, so ours are named after where the studio is.
const OURS = `openlab ${self.registration.scope} `;
const CACHE = OURS + VERSION;

/** From an older copy when it is the same file, and otherwise from the network, checked against the list. */
async function get(path, integrity) {
  // Names under assets/ change with their contents.
  const known = path.startsWith('assets/') && await caches.match(path);
  if (known) return known;
  // Asked for as the folder, because some servers answer index.html with a redirect, which can't be kept.
  const response = await fetch(path === 'index.html' ? './' : path, { integrity, cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      await Promise.all(Object.entries(FILES).map(async ([path, hash]) => cache.put(path, await get(path, hash))));
    } catch (error) {
      // Half a version is no version. The browser tries again later.
      await caches.delete(CACHE);
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((name) => name.startsWith(OURS) && name !== CACHE);
    // The last two stay: another tab may still run one of them, and load the rest of its code later.
    await Promise.all(old.slice(0, -2).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

// A new version waits until the studio says it may take over, or until all its tabs are closed.
self.addEventListener('message', (event) => { if (event.data === 'update') void self.skipWaiting(); });

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { scope } = self.registration;
  const url = request.url.split(/[?#]/)[0];
  if (request.method !== 'GET' || !url.startsWith(scope)) return;
  const path = url.slice(scope.length) || 'index.html';
  if (!Object.hasOwn(FILES, path) && !path.startsWith('assets/')) return;
  // Code from another version is for a tab that still runs it. The page itself never comes from there: that would be the old studio.
  const find = async () => await (await caches.open(CACHE)).match(path) ?? (path.startsWith('assets/') ? caches.match(path) : undefined);
  // A browser whose storage is broken still gets the studio while it is online.
  event.respondWith(find().catch(() => undefined).then((kept) => kept ?? fetch(request)));
});
