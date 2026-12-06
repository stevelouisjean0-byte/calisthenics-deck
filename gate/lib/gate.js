// Request handling for the paid-access gate. Cloudflare Pages Functions call
// these from functions/; tests call them directly with a fake fetch.
import { verifyIdToken, makeSession, readSession, sessionCookie, clearCookie } from './auth.js';
import { access, deleteSubscriber } from './entitlement.js';

// Reachable without a paid account. Everything else is the app itself.
const OPEN = [
  /^\/signin(\.html)?\/?$/, /^\/paywall(\.html)?\/?$/, /^\/account(\.html)?\/?$/,
  /^\/gate\//, /^\/icons\//, /^\/manifest\.webmanifest$/, /^\/robots\.txt$/, /^\/api\//,
  /^\/sw\.js$/, // the worker must always update, or an old cache could outlive a membership
];
export const isOpen = path => OPEN.some(r => r.test(path));

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
const redirect = to => new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store' } });
const wantsHtml = req => req.method === 'GET' && (req.headers.get('accept') || '').includes('text/html');

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  return !origin || origin === new URL(request.url).origin;
}

// Pages middleware: runs before every static file is served.
export async function gate({ request, env, next }, fetcher = fetch) {
  const url = new URL(request.url);
  if (isOpen(url.pathname)) return next();
  const session = await readSession(request, env.SESSION_SECRET).catch(() => null);
  const a = await access(session, env, fetcher);
  if (!a.signedIn) {
    if (wantsHtml(request)) return redirect('/signin?next=' + encodeURIComponent(url.pathname + url.search));
    return json({ error: 'sign_in_required' }, 401);
  }
  if (!a.entitled) {
    if (wantsHtml(request)) return redirect('/paywall');
    return json({ error: 'subscription_required' }, 403);
  }
  const res = await next();
  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'private, no-store'); // never share a paid page through a cache
  return out;
}

export async function config({ env }) {
  if (!env.FIREBASE_API_KEY || !env.FIREBASE_PROJECT_ID) return json({ error: 'not_configured' }, 503);
  return json({
    apiKey: env.FIREBASE_API_KEY,
    authDomain: env.FIREBASE_AUTH_DOMAIN || env.FIREBASE_PROJECT_ID + '.firebaseapp.com',
    projectId: env.FIREBASE_PROJECT_ID,
  });
}

// POST {idToken} signs in; DELETE signs out.
export async function session({ request, env }, fetcher = fetch) {
  if (request.method === 'DELETE') return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!sameOrigin(request)) return json({ error: 'origin' }, 403);
  let claims;
  try {
    const { idToken } = await request.json();
    claims = await verifyIdToken(idToken, env.FIREBASE_PROJECT_ID, fetcher);
  } catch (e) {
    return json({ error: 'invalid_token' }, 401);
  }
  let value;
  try { value = await makeSession(claims, env.SESSION_SECRET); }
  catch { return json({ error: 'not_configured' }, 503); }
  const a = await access({ uid: claims.sub, email: claims.email, ev: claims.email_verified === true }, env, fetcher);
  return json(a, 200, { 'set-cookie': sessionCookie(value) });
}

export async function me({ request, env }, fetcher = fetch) {
  const s = await readSession(request, env.SESSION_SECRET).catch(() => null);
  const a = await access(s, env, fetcher);
  const checkout = s && env.WEB_CHECKOUT_URL
    ? env.WEB_CHECKOUT_URL.replace('{uid}', encodeURIComponent(s.uid)) : null;
  return json({ ...a, email: s?.email || null, checkoutUrl: a.entitled ? null : checkout });
}

// POST {idToken}: deletes the Firebase account and the subscriber record.
// Store subscriptions are cancelled by the user in Apple or Google settings.
export async function deleteAccount({ request, env }, fetcher = fetch) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!sameOrigin(request)) return json({ error: 'origin' }, 403);
  let claims, idToken;
  try {
    ({ idToken } = await request.json());
    claims = await verifyIdToken(idToken, env.FIREBASE_PROJECT_ID, fetcher);
  } catch {
    return json({ error: 'invalid_token' }, 401);
  }
  const res = await fetcher(
    'https://identitytoolkit.googleapis.com/v1/accounts:delete?key=' + encodeURIComponent(env.FIREBASE_API_KEY),
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken }) });
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({})))?.error?.message || '';
    if (msg.includes('CREDENTIAL_TOO_OLD')) return json({ error: 'reauthenticate' }, 401);
    return json({ error: 'delete_failed' }, 502);
  }
  await deleteSubscriber(claims.sub, env, fetcher).catch(() => false);
  return json({ deleted: true }, 200, { 'set-cookie': clearCookie() });
}
