// Who may use the app: the owner allowlist, or an active paid entitlement.
// Paid status lives in RevenueCat, which merges App Store, Google Play and web
// (Stripe) purchases into one entitlement keyed by the Firebase user ID.

const RC = 'https://api.revenuecat.com/v1/subscribers/';
const TTL_MS = 60 * 1000;
const cache = new Map();
export function _resetEntitlementCache() { cache.clear(); }

const list = v => String(v || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// The owner is matched by Firebase user ID, or by an email address that the
// sign-in provider has verified. An unverified email never counts.
export function isOwner(session, env) {
  if (!session) return false;
  if (list(env.OWNER_UIDS).includes(String(session.uid).toLowerCase())) return true;
  return !!(session.ev && session.email && list(env.OWNER_EMAILS).includes(session.email.toLowerCase()));
}

// Fails closed: any error or missing configuration means "not entitled".
export async function hasPaidAccess(uid, env, fetcher = fetch) {
  const id = env.ENTITLEMENT_ID || 'pro';
  if (!env.REVENUECAT_SECRET_KEY || !uid) return false;
  const hit = cache.get(uid);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok = false;
  try {
    const res = await fetcher(RC + encodeURIComponent(uid), {
      headers: { Authorization: 'Bearer ' + env.REVENUECAT_SECRET_KEY, Accept: 'application/json' },
    });
    if (res.ok) {
      const ent = (await res.json())?.subscriber?.entitlements?.[id];
      if (ent) {
        const exp = ent.expires_date ? Date.parse(ent.expires_date) : Infinity; // null = lifetime
        const grace = ent.grace_period_expires_date ? Date.parse(ent.grace_period_expires_date) : 0;
        ok = Math.max(exp, grace) > Date.now();
      }
    }
  } catch { ok = false; }
  cache.set(uid, { ok, until: Date.now() + TTL_MS });
  return ok;
}

export async function access(session, env, fetcher) {
  if (!session) return { signedIn: false, owner: false, entitled: false };
  const owner = isOwner(session, env);
  const entitled = owner || (await hasPaidAccess(session.uid, env, fetcher));
  return { signedIn: true, owner, entitled };
}

export async function deleteSubscriber(uid, env, fetcher = fetch) {
  if (!env.REVENUECAT_SECRET_KEY) return true;
  const res = await fetcher(RC + encodeURIComponent(uid), {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + env.REVENUECAT_SECRET_KEY },
  });
  cache.delete(uid);
  return res.ok || res.status === 404;
}
