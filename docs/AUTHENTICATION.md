# Firebase authentication

Updated 13 November 2026. ReeKnee uses Firebase Authentication to avoid buying a domain. Project `reeknee` is on Spark, with Google and email/password enabled, Analytics disabled and no paid billing. The web app is registered; live Admin/password-token integration tests pass. Deployment activation and native-device checks are recorded in STATUS.md.

## Credentials and configuration

The private Admin credential is stored outside the repository at `~/.config/reeknee/firebase/service-account.json` (0600) and `/etc/reeknee/firebase-service-account.json` on the existing VM (root:reeknee,0640). Never put it in a client bundle, source archive or Expo environment. Public Firebase config and Google OAuth client IDs are intentionally visible in client builds.

Server settings:

- `AUTH_MODE=firebase`
- `FIREBASE_PROJECT_ID=reeknee`
- `FIREBASE_SERVICE_ACCOUNT_FILE=/etc/reeknee/firebase-service-account.json`
- `FIREBASE_ALLOWED_PROVIDERS=password,google.com` (add Apple only after it is configured)
- `ALLOWED_ORIGINS=https://reeknee.129-154-239-50.sslip.io,https://reeknee.web.app,https://reeknee.firebaseapp.com`

The API and worker share the same settings. Database namespace binding rejects reuse of the same identity table with a different Firebase project. Emulator credentials, unsupported providers and non-HTTPS browser origins are rejected. A native request may omit Origin; it still needs a valid token.

Client builds use `EXPO_PUBLIC_AUTH_MODE=firebase`, `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID`, and `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`. These are public configuration, not privileged credentials. Changing them requires a fresh export/build.

## Sign-in and local records

Web Google sign-in uses Firebase popup authentication. Android uses the native Google SDK and exchanges the Google ID credential with Firebase. Its package is `app.reeknee.companion`; the EAS-generated signing certificate SHA-1 and SHA-256 are registered in Firebase, and the Android OAuth client is present. Register the separate Play App Signing certificate after store setup, then verify Google sign-in on the installed binary. Email signup requires verification before the backend provisions recovery records. Password reset is provided by Firebase.

iOS currently enables email/password without Google. Google and Sign in with Apple remain gated until a real Apple team, provider and callback configuration exist. Test account linking and access across platforms before a public iOS release. A JavaScript export alone does not verify native authentication.

The API verifies token signature, expiry, project, issuer, audience, revocation and current account state. Disabled/deleted users and unverified email are rejected. The client obtains a fresh token for requests and attempts one forced refresh on 401. Online checks create a Firebase availability dependency; provider outages return a retryable response rather than bypassing verification.

New accounts start with a blank profile. Their data is keyed by verified provider/subject, never email or a user-supplied account ID. Browser caches are tab-scoped; native caches and Firebase persistence use encrypted SQLite with the database key in secure storage. Screen state and pending work are fenced by account identity. Native encrypted persistence still requires installed-device validation.

## Existing preview import

Import is explicit: `POST /v1/account/bootstrap` accepts an old `legacyPreviewToken` only with `confirmLegacyImport:true`. A verified Firebase identity and possession of that old token are both required. The same identity/token can replay a successful import after a lost response; a different account cannot claim it again. Existing plans, reminders and messages stay attached to the imported record. Unedited synthetic profile defaults are cleared.

Legacy review/export/sync routes require both the Firebase Bearer token and `X-ReeKnee-Preview-Token`. No new preview session or legacy AI chat is created in account mode. The user can review pending local items before import rather than silently replaying them.

## Account deletion

`DELETE /v1/account` accepts `{"confirm":"DELETE"}` with a valid Firebase ID token. It also supports self-deletion of an unverified account before onboarding. It never accepts an arbitrary target email. Local recovery records and owned community contributions are removed, and a provider/subject tombstone prevents stale credentials from reprovisioning them. Provider deletion retries durably if Firebase is temporarily unavailable; the response can contain `pendingProviderDeletion:true`.

The hosted `https://reeknee.web.app/delete-account.html` page is enabled: it signs the user in, asks for confirmation and calls that endpoint without downloading health records. Signing out or uninstalling alone does not delete an account. Deletion cannot remotely erase the cache on an offline device; subsequent authenticated sync refuses a deleted identity.

External deletion directly in Firebase Console is detected by online token verification, but does not automatically erase PostgreSQL records. Use the app deletion route for normal requests, and the operator deletion procedure for externally removed identities. There is no unconfigured Firebase webhook being claimed.

## Verification

The bounded `apps/api/scripts/smoke-firebase.ts` requires `LIVE_FIREBASE_SMOKE=confirm`. It uses only named disposable synthetic users and an isolated local database schema; no AI requests or email are sent. The live run passed verified/unverified access, pre-bootstrap self-deletion, disabled/revoked tokens, scoped bootstrap/report/reminder access, provider deletion and tombstones. Owned test users and the schema were removed afterward. Tokens and passwords are never printed.

Firebase project setup does not establish clinical review, provider data terms, store approval or physical-device readiness. See `LAUNCH_READINESS.md` for those separately tracked requirements. The inactive Clerk setup is preserved in `AUTHENTICATION_CLERK_HISTORY.md`; it is not part of the current mobile login flow.
