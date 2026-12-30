/* PantryTicker service worker — caches ONLY the heavy OCR engine assets
   (PaddleOCR / ONNX Runtime / Tesseract.js from CDNs, model & wasm files)
   so repeat captures start instantly from local storage instead of
   re-downloading tens of MB. App HTML/CSS/JS is never served stale from
   here: same-origin requests pass straight to the network.
   Bump CACHE when the engine version changes. */
const CACHE = "pantryticker-engine-v6";

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  let url;
  try { url = new URL(request.url); } catch (_) { return; }
  const isEngineAsset =
    /\.(wasm|mjs|onnx|tar)$/.test(url.pathname) ||
    (url.hostname === "cdn.jsdelivr.net" &&
      /paddleocr|onnxruntime|tesseract/i.test(url.pathname));
  if (!isEngineAsset) return; // app shell: always network (fresh updates)
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetch(request);
    if (response && (response.ok || response.type === "opaque")) {
      cache.put(request, response.clone());
    }
    return response;
  })());
});
