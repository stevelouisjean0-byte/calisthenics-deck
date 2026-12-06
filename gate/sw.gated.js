/* Calisthenics Deck (gated build). Pages come from the network first, so the
   server's membership check runs on every visit. A saved copy is used only
   when the device is offline, and only for up to 7 days, the length of a
   sign-in session. Sign-in, paywall and account pages are never saved. */
const V = 'cd-gated-v1';
const OFFLINE_DAYS = 7;
const NEVER = /^\/(signin|paywall|account)(\.html)?\/?$|^\/api\//;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== V).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function saveIfApp(req, res) {
  // Only a real app page: not a redirect to sign-in or the paywall, not an error.
  if (!res || !res.ok || res.redirected || res.type !== 'basic') return;
  const url = new URL(res.url);
  if (NEVER.test(url.pathname)) return;
  const copy = new Response(await res.clone().blob(), {
    status: res.status, headers: { ...Object.fromEntries(res.headers), 'x-saved-at': String(Date.now()) },
  });
  await (await caches.open(V)).put(req, copy);
}

async function offlineCopy(req) {
  const hit = await (await caches.open(V)).match(req, { ignoreSearch: true });
  const at = Number(hit?.headers.get('x-saved-at') || 0);
  return hit && Date.now() - at < OFFLINE_DAYS * 86400000 ? hit : null;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || NEVER.test(url.pathname)) return;
  e.respondWith(fetch(req).then(async res => {
    await saveIfApp(req, res);
    return res;
  }, async () => (await offlineCopy(req)) || Response.error()));
});

// The app can call this on sign-out so nothing stays on the device.
self.addEventListener('message', e => {
  if (e.data === 'clear') e.waitUntil(caches.delete(V));
});
