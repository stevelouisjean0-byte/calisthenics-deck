// Browser side of the gate: Firebase sign-in, then the server sets the session.
// The server decides access; nothing here unlocks the app by itself.
const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const $ = s => document.querySelector(s);

export function say(text, err = false) {
  const m = $('#msg'); if (!m) return;
  m.textContent = text; m.classList.toggle('err', err);
}

export function safeNext() {
  const n = new URLSearchParams(location.search).get('next') || '/';
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/';
}

let fb = null;
export async function firebase() {
  if (fb) return fb;
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error('Sign-in isn’t set up yet.');
  const cfg = await res.json();
  const [{ initializeApp }, auth] = await Promise.all([
    import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js')]);
  const app = initializeApp(cfg);
  const a = auth.getAuth(app);
  fb = { auth: a, mod: auth };
  return fb;
}

export async function api(path, body, method = 'POST') {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// Exchange a Firebase user for the server session, then go where access allows.
export async function finish(user) {
  const idToken = await user.getIdToken(true);
  const r = await api('/api/session', { idToken });
  if (!r.ok) throw new Error('We couldn’t sign you in. Try again.');
  location.replace(r.data.entitled ? safeNext() : '/paywall');
}

export async function signInWith(providerId) {
  const { auth, mod } = await firebase();
  const provider = providerId === 'apple.com'
    ? Object.assign(new mod.OAuthProvider('apple.com'), {}) : new mod.GoogleAuthProvider();
  if (providerId === 'apple.com') { provider.addScope('email'); provider.addScope('name'); }
  try {
    const cred = await mod.signInWithPopup(auth, provider);
    await finish(cred.user);
  } catch (e) {
    if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) {
      await mod.signInWithRedirect(auth, provider);
    } else if (e && e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      throw e;
    }
  }
}

export async function sendEmailLink(email) {
  const { auth, mod } = await firebase();
  await mod.sendSignInLinkToEmail(auth, email, {
    url: location.origin + '/signin?next=' + encodeURIComponent(safeNext()), handleCodeInApp: true });
  try { localStorage.setItem('cd-email', email); } catch {}
}

// Completes an email-link or redirect sign-in when the page loads.
export async function resume() {
  const { auth, mod } = await firebase();
  if (mod.isSignInWithEmailLink(auth, location.href)) {
    let email = null;
    try { email = localStorage.getItem('cd-email'); } catch {}
    if (!email) email = prompt('Confirm your email address to finish signing in');
    if (!email) return false;
    const cred = await mod.signInWithEmailLink(auth, email, location.href);
    try { localStorage.removeItem('cd-email'); } catch {}
    await finish(cred.user);
    return true;
  }
  const r = await mod.getRedirectResult(auth).catch(() => null);
  if (r && r.user) { await finish(r.user); return true; }
  return false;
}

export async function signOut() {
  await api('/api/session', null, 'DELETE');
  try { const { auth, mod } = await firebase(); await mod.signOut(auth); } catch {}
  try { await caches.delete('cd-gated-v1'); } catch {} // no saved app copy after sign-out
  location.replace('/signin');
}
