/* مُدارسة service worker.
 *
 * - One document entry ('./'), so a visit stores the app once, not twice.
 * - Precache is per file and fails loudly: a missing file fails the install instead of
 *   leaving an empty cache behind.
 * - Navigations are network-first with a timeout, so a slow network falls back to the
 *   cached app instead of a blank screen.
 * - Everything else is cache-first with a background revalidate.
 * - VERSION is stamped from the build contents, so every deploy gets a fresh cache.
 */
const VERSION = 'd8bb616f2b21';
const CACHE = 'a17-' + VERSION;
const SHELL = ["./","manifest.webmanifest","boot.js","icon-192.png","icon-512.png","camera.js","local.js","ocr.js"];
// Warmed after activation (best effort): the PDF export fonts. Never part of install,
// so a first visit does not pay for them.
const DEFERRED = ["vendor-NotoSansArabic-Regular.ttf","vendor-bidi.min.js","vendor-fontkit.umd.min.js"];
const DOCUMENT_KEY = SHELL[0];
const NETWORK_TIMEOUT = 3500;

const OFFLINE_HTML = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>مُدارسة</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#F6F2EA;color:#27211B;font-family:system-ui,Tahoma,sans-serif;text-align:center;padding:24px">
<div><p style="font-size:1.1rem;margin:0 0 8px">لا يوجد اتصال الآن.</p>
<p style="color:#70665C;font-size:.9rem;margin:0">افتح التطبيق مرة واحدة وأنت متصل، وسيعمل بعدها دون اتصال.</p></div>
</body></html>`;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
  ]);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const failures = [];
    for (const url of SHELL) {
      try {
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        failures.push(url + ' (' + ((err && err.message) || 'failed') + ')');
      }
    }
    if (failures.length) {
      // Loud on purpose: a half-cached shell is worse than no service worker at all.
      console.error('[a17/sw] precache failed:', failures.join(' | '));
      await caches.delete(CACHE);
      throw new Error('precache failed: ' + failures.join(' | '));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('a17-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
  event.waitUntil(warmDeferred());
});

async function warmDeferred() {
  if (!DEFERRED.length) return;
  const cache = await caches.open(CACHE);
  for (const url of DEFERRED) {
    try {
      if (await cache.match(url)) continue;
      const res = await fetch(url);
      if (res && res.ok) await cache.put(url, res);
    } catch (err) { /* offline now: the next online visit warms it */ }
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // provider calls never touch the cache

  if (req.mode === 'navigate') {
    event.respondWith(navigate(req));
    return;
  }
  event.respondWith(asset(event, req));
});

async function navigate(req) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await withTimeout(fetch(req), NETWORK_TIMEOUT);
    if (fresh && fresh.ok) {
      cache.put(DOCUMENT_KEY, fresh.clone());
      return fresh;
    }
    throw new Error('HTTP ' + (fresh ? fresh.status : 'no response'));
  } catch (err) {
    const hit = (await cache.match(DOCUMENT_KEY)) || (await cache.match('./index.html'));
    if (hit) return hit;
    return new Response(OFFLINE_HTML, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

async function asset(event, req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) {
    event.waitUntil(revalidate(cache, req));
    return hit;
  }
  try {
    const fresh = await withTimeout(fetch(req), NETWORK_TIMEOUT);
    if (fresh && fresh.status === 200 && fresh.type === 'basic') cache.put(req, fresh.clone());
    return fresh;
  } catch (err) {
    return Response.error();
  }
}

async function revalidate(cache, req) {
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.status === 200 && fresh.type === 'basic') await cache.put(req, fresh);
  } catch (err) { /* offline: the cached copy stands */ }
}
