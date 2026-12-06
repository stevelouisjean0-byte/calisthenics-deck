# Calisthenics Deck: paid-access gate

This folder builds a members-only copy of the app. Nobody can open the app
without signing in, and nobody who signs in can use it without an active
membership, except the owner accounts listed in `OWNER_EMAILS` / `OWNER_UIDS`.
The check runs on the server (a Cloudflare Pages Function) before any app file
is sent, so it can't be skipped by editing the page.

The public app at the GitHub Pages address is not changed by anything here.
Retire it only after the gated copy is live and the owner has signed in to it.

## How it works

| Piece | What it does |
| --- | --- |
| Firebase Authentication | Sign in with Apple, Google, or an emailed one-time link. One user ID per person on web, iPhone and Android. |
| `functions/_middleware.js` | Runs before every request. Signed out → `/signin`. Signed in without membership → `/paywall`. Owner or member → the app, marked `private, no-store`. |
| `lib/auth.js` | Verifies Firebase ID tokens against Google's public keys (signature, project, issuer, expiry), then issues its own signed 7-day cookie (`HttpOnly; Secure; SameSite=Lax`). |
| `lib/entitlement.js` | Owner allowlist, then RevenueCat entitlement `pro`. RevenueCat merges App Store, Google Play and web (Stripe) purchases into one entitlement on the Firebase user ID. Any error means no access. |
| `/api/delete-account` | Deletes the Firebase login and the RevenueCat customer record. Store subscriptions are cancelled by the user in Apple or Google settings, and the account page says so. |
| `sw.gated.js` | Replaces the app's cache-first worker in this build. Pages load from the network, so the check runs every visit; an offline copy lasts at most 7 days and is cleared on sign-out. |

## Store rules this design follows

Checked against the official pages on Dec 6, 2026.

- **Apple 3.1.1 / 3.1.3(b):** a membership unlocked inside the iPhone app must be sold with in-app purchase. People who joined on the web or Android can sign in and use it, as long as the same membership is also sold in the app. RevenueCat's single `pro` entitlement covers this.
- **Apple 3.1.1(a):** outside the United States storefront, the iPhone app must not link to the web checkout. Hide `checkoutUrl` inside the iOS app unless that rule allows it.
- **Apple 3.1.2:** auto-renewing periods of at least 7 days, with clear wording of what the member gets.
- **Apple 4.8:** Google sign-in is offered, so Sign in with Apple is offered too.
- **Apple 5.1.1(v):** accounts can be deleted inside the app (Account page).
- **Apple 5.1.1(i) and Google User Data:** privacy policy linked inside the app and in the store listings.
- **Apple 4.2:** a plain website wrapper can be rejected. The store builds should use native features (in-app purchase, offline use, notifications if added) and not only show the site.
- **Google Payments policy:** the Android app sells the membership through Google Play Billing. Fitness apps are named in that policy.

## Owner steps, in order

None of these were done for you. Each opens an account or uses a plan in your name.

1. **Firebase.** Create a project. In Authentication, turn on Email link, Google, and Apple. Add your app domain (for example `app.calisthenicsdeck.com`) to Authorized domains. Copy the Web API key and project ID.
2. **Apple Developer Program** (paid yearly). Create the App ID, a Services ID for Sign in with Apple on the web, and the key Firebase asks for in its Apple provider.
3. **RevenueCat.** Create a project and an entitlement named `pro`. Copy the secret API key (it starts with `sk_`). Connect App Store Connect and Google Play when those exist.
4. **Web payments.** Either RevenueCat Web Billing or Stripe linked to RevenueCat. The checkout must pass the Firebase user ID as the RevenueCat app user ID. Put that checkout address in `WEB_CHECKOUT_URL`, with `{uid}` where the ID goes.
5. **Cloudflare Pages.** Create a second project (not the marketing site) from this folder: build command `npm run build`, output `dist`, root directory `gate`. Add a custom domain such as `app.calisthenicsdeck.com`.
6. **Environment variables** in that project's settings, set as encrypted secrets:

   | Name | Value |
   | --- | --- |
   | `FIREBASE_PROJECT_ID` | from step 1 |
   | `FIREBASE_API_KEY` | from step 1 |
   | `FIREBASE_AUTH_DOMAIN` | optional; see the note below |
   | `SESSION_SECRET` | 32+ random characters (`openssl rand -base64 48`) |
   | `OWNER_EMAILS` | the email you will sign in with |
   | `OWNER_UIDS` | optional; your Firebase user ID after first sign-in |
   | `REVENUECAT_SECRET_KEY` | from step 3 |
   | `ENTITLEMENT_ID` | optional; defaults to `pro` |
   | `WEB_CHECKOUT_URL` | optional; from step 4 |

7. **Test your own access.** Open the app address signed out (you should land on Sign in), sign in with the owner email (you should get the app), then sign in with a second, unpaid email (you should get the paywall).
8. **Only then** point the site's "Open the app" buttons at the new address and retire or redirect the GitHub Pages app.
9. **Update the privacy policy and terms** on calisthenicsdeck.com for accounts, sign-in providers, payments, RevenueCat and Firebase, before the gate goes live. The current pages say the app has no accounts.
10. **Store builds.** Wrap the app with Capacitor, add the RevenueCat Capacitor plugin, and create the subscription products in App Store Connect and Google Play Console under the same `pro` entitlement.
11. **Store forms.** App Privacy (Apple) and Data safety (Google) now include email, user ID and purchase history; answer the account deletion questions with the in-app Account page and calisthenicsdeck.com/delete-data. Complete Google's Health apps declaration.

Note on sign-in redirects: browsers block third-party storage, which can break
redirect sign-in when the auth domain differs from the app domain. Popups work
as is. If redirect sign-in is needed (some in-app browsers), follow Firebase's
"Best practices for using signInWithRedirect" and set `FIREBASE_AUTH_DOMAIN` to
the app's own domain.

## Develop and test

```
cd gate
npm test          # 23 server tests, no network needed
npm run build     # writes dist/
```
