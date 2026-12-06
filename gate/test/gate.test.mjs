import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gate, session, me, config, deleteAccount, isOpen } from '../lib/gate.js';
import { makeSession, verifyIdToken, _resetJwksCache } from '../lib/auth.js';
import { isOwner, _resetEntitlementCache } from '../lib/entitlement.js';

const PROJECT = 'cd-test';
const SECRET = 'x'.repeat(40);
const ORIGIN = 'https://app.example.test';
const env = {
  FIREBASE_PROJECT_ID: PROJECT, FIREBASE_API_KEY: 'k', SESSION_SECRET: SECRET,
  OWNER_EMAILS: 'owner@example.test', REVENUECAT_SECRET_KEY: 'rc', WEB_CHECKOUT_URL: 'https://pay.example.test/?u={uid}',
};

// A signing key that plays the part of Google's token service.
const { privateKey, publicKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
const b64 = buf => Buffer.from(buf).toString('base64url');
async function idToken(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { aud: PROJECT, iss: 'https://securetoken.google.com/' + PROJECT, sub: 'u1',
    iat: now, exp: now + 3600, auth_time: now, email: 'user@example.test', email_verified: true, ...over };
  const head = b64(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })) + '.' + b64(JSON.stringify(claims));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(head));
  return head + '.' + b64(sig);
}

// Fake network: Google's keys, RevenueCat, and Firebase account deletion.
let paid = {}; let rcDown = false; let calls = [];
const fetcher = async (url, init = {}) => {
  calls.push([String(url), init.method || 'GET']);
  if (String(url).includes('securetoken@system')) return Response.json({ keys: [jwk] }, { headers: { 'cache-control': 'max-age=60' } });
  if (String(url).startsWith('https://api.revenuecat.com/v1/subscribers/')) {
    if (rcDown) return new Response('down', { status: 500 });
    if (init.method === 'DELETE') return new Response('{}', { status: 200 });
    const uid = decodeURIComponent(String(url).split('/').pop());
    const exp = paid[uid];
    const entitlements = exp === undefined ? {} : { pro: { expires_date: exp } };
    return Response.json({ subscriber: { entitlements } });
  }
  if (String(url).startsWith('https://identitytoolkit.googleapis.com/v1/accounts:delete')) {
    const { idToken: t } = JSON.parse(init.body);
    if (t.includes('OLD')) return Response.json({ error: { message: 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN' } }, { status: 400 });
    return Response.json({});
  }
  throw new Error('unexpected fetch ' + url);
};

beforeEach(() => { paid = {}; rcDown = false; calls = []; _resetEntitlementCache(); _resetJwksCache(); });

const cookieFor = async (uid, email = 'user@example.test', ev = true) =>
  'cd_session=' + await makeSession({ sub: uid, email, email_verified: ev }, SECRET);
const req = (path, { cookie, html = true, method = 'GET', body, origin } = {}) => new Request(ORIGIN + path, {
  method, body: body && JSON.stringify(body),
  headers: { ...(html ? { accept: 'text/html' } : { accept: 'application/json' }),
    ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
});
const served = () => new Response('<h1>app</h1>', { headers: { 'content-type': 'text/html' } });
const run = r => gate({ request: r, env, next: async () => served() }, fetcher);

test('signed-out visitor is sent to sign-in, with the page to return to', async () => {
  const res = await run(req('/?tab=log'));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/signin?next=%2F%3Ftab%3Dlog');
});

test('signed-out request for data gets 401, not the app', async () => {
  const res = await run(req('/index.html', { html: false }));
  assert.equal(res.status, 401);
});

test('sign-in, paywall, account, icons, api and sw.js stay reachable', async () => {
  for (const p of ['/signin', '/paywall', '/account', '/gate/gate.css', '/icons/icon-192.png', '/api/me', '/sw.js', '/manifest.webmanifest'])
    assert.ok(isOpen(p), p);
  for (const p of ['/', '/index.html', '/privacy.html', '/screenshots/phone-1.png', '/signin/../index.html'])
    assert.ok(!isOpen(p), p);
});

test('owner gets in with no subscription', async () => {
  const res = await run(req('/', { cookie: await cookieFor('owner-uid', 'Owner@Example.test') }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.ok(!calls.some(([u]) => u.includes('revenuecat')), 'owner check needs no billing lookup');
});

test('owner email that the provider has not verified does not count', async () => {
  assert.equal(isOwner({ uid: 'x', email: 'owner@example.test', ev: false }, env), false);
  const res = await run(req('/', { cookie: await cookieFor('x', 'owner@example.test', false) }));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/paywall');
});

test('owner can also be listed by user ID', async () => {
  assert.equal(isOwner({ uid: 'ABC', email: null, ev: false }, { OWNER_UIDS: ' abc , def' }), true);
});

test('signed-in user without a membership is sent to the paywall', async () => {
  const res = await run(req('/', { cookie: await cookieFor('u1') }));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/paywall');
  const api = await run(req('/', { cookie: await cookieFor('u1'), html: false }));
  assert.equal(api.status, 403);
});

test('active member gets in; lifetime purchase counts', async () => {
  paid.u1 = new Date(Date.now() + 86400000).toISOString();
  assert.equal((await run(req('/', { cookie: await cookieFor('u1') }))).status, 200);
  paid.u2 = null;
  assert.equal((await run(req('/', { cookie: await cookieFor('u2') }))).status, 200);
});

test('expired membership is sent to the paywall', async () => {
  paid.u1 = new Date(Date.now() - 1000).toISOString();
  const res = await run(req('/', { cookie: await cookieFor('u1') }));
  assert.equal(res.headers.get('location'), '/paywall');
});

test('billing service error fails closed', async () => {
  rcDown = true;
  const res = await run(req('/', { cookie: await cookieFor('u1') }));
  assert.equal(res.headers.get('location'), '/paywall');
});

test('tampered or forged session cookie is treated as signed out', async () => {
  const good = await cookieFor('u1');
  const [body, sig] = good.slice('cd_session='.length).split('.');
  const forgedBody = Buffer.from(JSON.stringify({ uid: 'owner-uid', email: 'owner@example.test', ev: true, exp: 9e9 })).toString('base64url');
  for (const c of ['cd_session=' + forgedBody + '.' + sig, 'cd_session=' + body + '.AAAA', 'cd_session=garbage']) {
    const res = await run(req('/', { cookie: c }));
    assert.equal(res.status, 302, c);
    assert.match(res.headers.get('location'), /^\/signin/);
  }
  const other = 'cd_session=' + await makeSession({ sub: 'u1' }, 'y'.repeat(40));
  assert.match((await run(req('/', { cookie: other }))).headers.get('location'), /^\/signin/);
});

test('missing session secret keeps everyone out', async () => {
  const res = await gate({ request: req('/', { cookie: await cookieFor('owner-uid', 'owner@example.test') }),
    env: { ...env, SESSION_SECRET: '' }, next: async () => served() }, fetcher);
  assert.equal(res.status, 302);
});

test('session: valid token sets an HttpOnly cookie and reports access', async () => {
  const res = await session({ request: req('/api/session', { method: 'POST', html: false, origin: ORIGIN, body: { idToken: await idToken() } }), env }, fetcher);
  assert.equal(res.status, 200);
  const c = res.headers.get('set-cookie');
  assert.match(c, /^cd_session=.+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800$/);
  assert.deepEqual(await res.json(), { signedIn: true, owner: false, entitled: false });
});

test('session: owner token is entitled', async () => {
  const res = await session({ request: req('/api/session', { method: 'POST', html: false, body: { idToken: await idToken({ email: 'owner@example.test' }) } }), env }, fetcher);
  assert.equal((await res.json()).entitled, true);
});

test('session: rejects wrong project, wrong issuer, expired and unsigned tokens', async () => {
  const bad = [
    await idToken({ aud: 'other' }),
    await idToken({ iss: 'https://securetoken.google.com/other' }),
    await idToken({ exp: Math.floor(Date.now() / 1000) - 120 }),
    (await idToken()).replace(/\.[^.]+$/, '.AAAA'),
    'not-a-token',
  ];
  for (const t of bad) {
    const res = await session({ request: req('/api/session', { method: 'POST', html: false, body: { idToken: t } }), env }, fetcher);
    assert.equal(res.status, 401, t.slice(0, 20));
    assert.equal(res.headers.get('set-cookie'), null);
  }
});

test('session: rejects a post from another site', async () => {
  const res = await session({ request: req('/api/session', { method: 'POST', html: false, origin: 'https://evil.example', body: { idToken: await idToken() } }), env }, fetcher);
  assert.equal(res.status, 403);
});

test('session: DELETE signs out', async () => {
  const res = await session({ request: req('/api/session', { method: 'DELETE', html: false }), env }, fetcher);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0$/);
});

test('me: reports access and the web checkout link only to non-members', async () => {
  let res = await me({ request: req('/api/me', { html: false }), env }, fetcher);
  assert.equal((await res.json()).signedIn, false);
  res = await me({ request: req('/api/me', { html: false, cookie: await cookieFor('u 1') }), env }, fetcher);
  const body = await res.json();
  assert.equal(body.entitled, false);
  assert.equal(body.checkoutUrl, 'https://pay.example.test/?u=u%201');
  paid['u 1'] = null; _resetEntitlementCache();
  res = await me({ request: req('/api/me', { html: false, cookie: await cookieFor('u 1') }), env }, fetcher);
  assert.equal((await res.json()).checkoutUrl, null);
});

test('config: 503 until Firebase is set up', async () => {
  assert.equal((await config({ env: {} })).status, 503);
  const res = await config({ env });
  assert.deepEqual(await res.json(), { apiKey: 'k', authDomain: 'cd-test.firebaseapp.com', projectId: PROJECT });
});

test('delete account: removes the login and the billing record, then signs out', async () => {
  const res = await deleteAccount({ request: req('/api/delete-account', { method: 'POST', html: false, body: { idToken: await idToken() } }), env }, fetcher);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0$/);
  assert.ok(calls.some(([u, m]) => u.includes('accounts:delete') && m === 'POST'));
  assert.ok(calls.some(([u, m]) => u.endsWith('/subscribers/u1') && m === 'DELETE'));
});

test('delete account: asks for a fresh sign-in when Firebase requires it', async () => {
  // A token whose subject marks it as old, so the fake Firebase refuses it.
  const t = await idToken({ sub: 'OLD' });
  const tok = t.replace(/^/, '');
  const res = await deleteAccount({ request: req('/api/delete-account', { method: 'POST', html: false, body: { idToken: tok } }), env },
    async (url, init) => String(url).includes('accounts:delete')
      ? Response.json({ error: { message: 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN' } }, { status: 400 }) : fetcher(url, init));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'reauthenticate');
});

test('delete account: refuses a bad token without deleting anything', async () => {
  const res = await deleteAccount({ request: req('/api/delete-account', { method: 'POST', html: false, body: { idToken: 'x.y.z' } }), env }, fetcher);
  assert.equal(res.status, 401);
  assert.ok(!calls.some(([u]) => u.includes('accounts:delete')));
});

test('verifyIdToken rejects a token signed by an unknown key', async () => {
  const t = await idToken();
  const [h, p, s] = t.split('.');
  const h2 = b64(JSON.stringify({ alg: 'RS256', kid: 'nope' }));
  await assert.rejects(verifyIdToken([h2, p, s].join('.'), PROJECT, fetcher), /unknown_key/);
});
