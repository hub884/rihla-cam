// Offline cache. Bump VERSION whenever any file changes.
const VERSION = 'rihla-v2';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'spots.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/mediapipe/vision_bundle.mjs',
  'vendor/mediapipe/wasm/vision_wasm_internal.js', 'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'vendor/mediapipe/wasm/vision_wasm_module_internal.js', 'vendor/mediapipe/wasm/vision_wasm_module_internal.wasm',
  'models/blaze_face_short_range.tflite', 'models/efficientdet_lite0.tflite', 'models/efficientnet_lite0.tflite',
];

async function tell(msg) {
  for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg);
}
async function complete() {
  const cache = await caches.open(VERSION);
  const keys = (await cache.keys()).length;
  return keys >= FILES.length;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    let done = 0;
    try {
      for (const f of FILES) {
        if (!(await cache.match(f))) {
          const r = await fetch(f, { cache: 'reload' });
          if (!r.ok) throw new Error(f + ' ' + r.status);
          await cache.put(f, r);
        }
        await tell({ type: 'progress', done: ++done, total: FILES.length });
      }
    } catch (err) { await tell({ type: 'failed' }); throw err; }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
    if (await complete()) await tell({ type: 'ready' });
  })());
});

self.addEventListener('message', async (e) => {
  if (e.data && e.data.type === 'status' && (await complete())) e.source.postMessage({ type: 'ready' });
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    return hit || fetch(e.request);
  })());
});
