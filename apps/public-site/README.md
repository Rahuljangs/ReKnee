# ReeKnee public pages

Plain HTML/CSS/JavaScript, without an analytics SDK, build framework or paid hosting requirement. The deployable directory is `public/`. Four pages: landing, draft privacy notice, support and authenticated account deletion. The generator `build-pages.py` maintains shared markup; regenerate after editing its page content. CSS and JavaScript are separate editable sources.

Run locally with `python3 -m http.server 4173 --bind 127.0.0.1 --directory apps/public-site/public` from the repository root. Package checks: `pnpm --filter @reeknee/public-site typecheck` and `pnpm --filter @reeknee/public-site test`.

## Public configuration

`public/config.js` is a tracked template with `firebase: null`, a fixed API origin and optional presentation/contact fields. Do not commit literal Firebase API keys. The deployment script reads the public browser configuration from `~/.config/reeknee/firebase/web-config.json` and replaces the single marked placeholder in memory before compression and hashing. It never writes those settings back to the tracked template. Local static previews therefore leave account sign-in/deletion unavailable until configured through deployment.

The renderer accepts exactly `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId` and `appId`; it pins project `reeknee`, its auth domain and storage bucket, and requires the app ID to match the sender ID. Extra fields, missing/duplicate placeholders, Admin service-account objects and invalid values stop deployment. The public configuration file is separate from `service-account.json`, which is used only to authorize Hosting operations. Neither configuration values nor private credentials are printed by the deploy script. Never add a service-account file, private key, preview token or AI key to the public directory.

- `firebase`: deployment-injected public web-app configuration; current project `reeknee`, auth domain `reeknee.firebaseapp.com`.
- `apiBaseUrl`: HTTPS API origin, currently the existing ReeKnee server.
- `accountDeletionEnabled`: true after live Firebase/backend account-deletion verification on 13 November 2026. Recheck the actual hosted login/deletion page after deploying this configuration; activation does not finalize the draft privacy policy.
- `googleSignInEnabled` / `emailSignInEnabled`: show only enabled providers.
- `operatorName` and `privacyEffectiveDate`: unset until verified. Root authorized `hellotemp83@gmail.com` as the initial project support contact; `supportEmail` is set accordingly. No legal operator identity is inferred from that email.
- `appUrl`: link to the existing private preview. No invented store-download badges.

Changing configuration does not finalize the draft policy. The text explicitly flags unresolved operator, vendor and retention details. Review and replace those notices only when the underlying work is complete. The site can be published as preview information, not as a completed store-policy submission.

## Deletion contract

The configured deletion page loads the pinned Firebase modular Web SDK 13.2.0 on demand, uses in-memory persistence, and supports Google popup or existing email/password sign-in. It does not create an application account or fetch health records. Google sign-in may itself create a Firebase identity if someone chooses a Google account never used before; no application profile is provisioned.

After explicit checkbox plus `DELETE` confirmation, it calls `DELETE {apiBaseUrl}/v1/account` with `{ "confirm": "DELETE" }` and a fresh Firebase ID token. It never sends a target email or user ID. Expected response is `{ "ok": true, "pendingProviderDeletion"?: true }`. Only that explicit confirmation produces success; network interruption is reported as an uncertain outcome. Sign-in errors and API response bodies do not expose raw provider messages.

The API must allow the actual public Hosting origins in CORS, verify ownership, permit own-account deletion without requiring prior bootstrap, and preserve local-first deletion/provider cleanup semantics. Configure authorized Firebase domains for `reeknee.web.app` and `reeknee.firebaseapp.com`. The supplied CSP allows only the configured Firebase/API endpoints; update it if project or API origin changes. Google popup sign-in needs `Cross-Origin-Opener-Policy: same-origin-allow-popups`.

## Deployment handoff

Current release: `sites/reeknee/releases/1794584994010000`, version `e284500238d83f4c`, deployed at `2026-11-13T15:49:54.010Z`. It updates landing reminder copy and support notification/AI-report FAQs only; authentication code is unchanged. Regeneration, JavaScript syntax and all 13 public-site tests passed. All 10 live HTTPS files match local bytes, including public configuration rendered in memory; all eight reminder/report copy checks passed. Four initial concurrent fetches had transport errors, resolved by sequential retry. Receipt: `artifacts/qa/firebase-hosting-copy-verification.json`. No browser/auth flow was rerun for this copy verification. The hosted authentication UI checks below predate this copy-only release.

Root owns external deployment. The prepared Firebase Hosting configuration targets `public/` without Cloud Functions or rewrites. Use `node infrastructure/deploy-public-site.mjs` from the repository root for a validation-only dry run, or add `--deploy` to publish. This entry point injects the validated browser configuration; uploading `public/` directly leaves the placeholder unconfigured. The deployment project is pinned to `reeknee`. No deployment or store submission was performed by this package's author.

On 13 November 2026, the root agent checked the hosted deletion page with one owned synthetic verified account: email/password sign-in worked; deletion stayed disabled initially and with only the exact `DELETE` text; selecting both confirmation controls enabled it; “Use another account” signed out without deleting. No destructive browser submission was attempted. The fixture was subsequently erased through the authenticated application API, with local erasure confirmed before Firebase cleanup; Firebase then reported the identity absent and the old bearer received HTTP 401. The private fixture file no longer contains its password or ID token. The metadata-only receipt is `artifacts/qa/public-deletion-ui.json`.

The destructive browser deletion path remains unverified. Before claiming full browser deletion coverage, test that path using isolated synthetic accounts and confirm the other account remains intact. Also verify Google popup behavior, password reset, keyboard focus and the narrow-screen layout on the deployed origin. Unit transport checks and API cleanup do not establish those browser outcomes.
