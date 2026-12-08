import { assets, immutable, prerendered } from '$app/manifest';
import { version } from '$app/environment';
import { self as worker } from '$app/service-worker';

const name = 'boreal-app-' + version;
const resources = new Set([...immutable, ...assets, ...prerendered]
  .map(({ path }) => new URL(path.replace(/^\//, ''), worker.registration.scope).href));
resources.add(worker.registration.scope);
worker.addEventListener('install', (event) => {
  event.waitUntil(caches.open(name).then((cache) => cache.addAll([...resources])));
});
worker.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith('boreal-app-') && key !== name).map((key) => caches.delete(key)))));
});
worker.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== worker.location.origin) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(async () =>
      (await (await caches.open(name)).match(worker.registration.scope)) ?? Response.error()));
  } else if (resources.has(url.href)) {
    event.respondWith(caches.open(name).then(async (cache) => (await cache.match(event.request)) ?? fetch(event.request)));
  }
});
