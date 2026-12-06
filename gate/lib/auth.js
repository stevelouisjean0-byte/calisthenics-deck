// Server-side identity for the Calisthenics Deck paid-access gate.
// Verifies Firebase Authentication ID tokens and issues a signed session cookie.

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
export const COOKIE = 'cd_session';
const SESSION_DAYS = 7;
const enc = new TextEncoder();

const b64url = {
  encode(bytes) {
    let s = '';
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  },
};
const json64 = obj => b64url.encode(enc.encode(JSON.stringify(obj)));
const parse64 = str => JSON.parse(new TextDecoder().decode(b64url.decode(str)));

let jwksCache = { keys: null, until: 0 };
export function _resetJwksCache() { jwksCache = { keys: null, until: 0 }; }

async function getKeys(fetcher) {
  if (jwksCache.keys && Date.now() < jwksCache.until) return jwksCache.keys;
  const res = await fetcher(JWKS_URL);
  if (!res.ok) throw new Error('jwks_unavailable');
  const maxAge = Number((res.headers.get('cache-control') || '').match(/max-age=(\d+)/)?.[1] || 3600);
  const { keys } = await res.json();
  jwksCache = { keys, until: Date.now() + Math.min(maxAge, 21600) * 1000 };
  return keys;
}

// Returns the verified token claims, or throws.
export async function verifyIdToken(token, projectId, fetcher = fetch) {
  if (!projectId) throw new Error('not_configured');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('malformed');
  const header = parse64(parts[0]);
  const claims = parse64(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('bad_header');
  const jwk = (await getKeys(fetcher)).find(k => k.kid === header.kid);
  if (!jwk) throw new Error('unknown_key');
  const key = await crypto.subtle.importKey(
    'jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key, b64url.decode(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('bad_signature');
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== projectId) throw new Error('bad_audience');
  if (claims.iss !== 'https://securetoken.google.com/' + projectId) throw new Error('bad_issuer');
  if (!claims.sub || typeof claims.sub !== 'string') throw new Error('no_subject');
  if (!(claims.exp > now - 30)) throw new Error('expired');
  if (!(claims.iat <= now + 30)) throw new Error('issued_in_future');
  if (claims.auth_time && claims.auth_time > now + 30) throw new Error('auth_time_in_future');
  return claims;
}

async function hmacKey(secret) {
  if (!secret || secret.length < 32) throw new Error('session_secret_missing');
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function makeSession(claims, secret) {
  const body = json64({
    uid: claims.sub,
    email: claims.email || null,
    ev: claims.email_verified === true,
    exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400,
  });
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body));
  return body + '.' + b64url.encode(sig);
}

export async function readSession(request, secret) {
  const raw = (request.headers.get('cookie') || '')
    .split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), b64url.decode(sig), enc.encode(body));
    if (!ok) return null;
    const s = parse64(body);
    if (!s.uid || !(s.exp > Date.now() / 1000)) return null;
    return s;
  } catch { return null; }
}

export function sessionCookie(value, maxAge = SESSION_DAYS * 86400) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
export const clearCookie = () => sessionCookie('', 0);
