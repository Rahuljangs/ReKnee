# Historical Clerk preparation — superseded by Firebase

# Authentication setup and operations

Updated 2026-11-13. Clerk account authentication is implemented and deployed behind preview mode and a separate production Clerk instance exists. **Production sign-in is not activated.** Frontend API, Account Portal and email DNS remain unverified; no successful production email-code login is claimed. The existing private preview remains available at [ReeKnee](https://reeknee.129-154-239-50.sslip.io).

## Configured Clerk resources

- Application: `app_3M2xye1qWMzne2lKEDQINMK5CDH`.
- Production instance: `ins_3M2yLMSgKWE1VPQXcrXbu4XM0os`.
- Domain: `reeknee.129-154-239-50.sslip.io`; domain ID `dmn_3M2yLH4xeHbqEmqVPTyn1XnjuvP`.
- Frontend API: `https://clerk.reeknee.129-154-239-50.sslip.io`.
- Required email address and email verification at signup are enabled. Signup and sign-in use email codes. No OAuth provider is configured.
- Native API is enabled. Allowed callbacks were verified as `app.reeknee.companion://callback` and `clerk://app.reeknee.companion.hosted-callback`.

Production keys were checked through the official Backend API. Local files are `/Users/jangs/.config/reeknee/clerk/publishable-key` and `/Users/jangs/.config/reeknee/clerk/secret-key`. The server also has `/etc/reeknee/clerk-secret-key` and dormant `/etc/reeknee/clerk-pending.env` (root:reeknee, 0640); the pending file is not loaded by any service. Never copy the secret key into source, screenshots, logs, release archives or `EXPO_PUBLIC_*` variables. The publishable key is intentionally client-visible.

The current host does not provide control of the DNS records required by Clerk. Clerk supports a same-origin Frontend API proxy, but that addresses FAPI routing only; it does not establish verified production email delivery. No automatic Clerk-owned production email fallback is assumed. Follow the [production deployment guide](https://clerk.com/docs/guides/development/deployment/production), [FAPI proxy instructions](https://clerk.com/docs/guides/dashboard/dns-domains/proxy-fapi), and [email authentication requirements](https://clerk.com/docs/guides/development/troubleshooting/email-deliverability).

## Runtime and build configuration

The API and worker read the same configuration in `apps/api/src/config.ts`. Keep their authentication settings consistent:

- `AUTH_MODE=preview` retains preview authentication; this is the default. Remotely accessible preview mode requires the existing private `DEMO_ACCESS_CODE`.
- `AUTH_MODE=clerk` requires production `sk_live_` and `pk_live_` keys. Development keys are rejected.
- `CLERK_SECRET_KEY_FILE` points to a server-only secret file. `CLERK_SECRET_KEY` is an alternative and takes precedence.
- `CLERK_PUBLISHABLE_KEY` contains the production publishable key; the server does not read the local publishable-key file automatically.
- `CLERK_ISSUER` is the exact production FAPI origin, currently `https://clerk.reeknee.129-154-239-50.sslip.io`. Configuration checks that its hostname matches the publishable key. A proxy URL is not a substitute issuer.
- `CLERK_AUTHORIZED_PARTIES` is a comma-separated list of exact HTTPS web origins, currently `https://reeknee.129-154-239-50.sslip.io`. No wildcard or trailing slash.
- `ALLOWED_ORIGINS` controls CORS separately; configure the same permitted web origin for this deployment.
- `CLERK_JWT_KEY_FILE` optionally supplies the PEM public verification key. Without it, the SDK retrieves and caches Clerk signing keys.
- `CLERK_WEBHOOK_SECRET_FILE` and `CLERK_INSTANCE_ID` enable the signed deletion webhook. The instance ID must match the production instance above.

Web/mobile build settings are `EXPO_PUBLIC_AUTH_MODE=clerk`, `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`, and the intended `EXPO_PUBLIC_API_URL` when an explicit API origin is needed. `EXPO_PUBLIC_CLERK_PROXY_URL` is optional and used on web only; set it only after a working proxy is configured in Clerk. Missing or nonproduction keys in a Clerk build show an unavailable-sign-in state. They do not silently select development authentication. Export a new client bundle when these build settings change.

The Expo configuration uses bundle/package ID `app.reeknee.companion`, the matching callback scheme, `@clerk/expo`, and SecureStore token caching. Apple Team ID, Android signing fingerprints and native binary/device verification remain outstanding. Follow Clerk's [Expo production guide](https://clerk.com/docs/guides/development/deployment/expo).

## Request authentication and local data

The API accepts Bearer tokens, verifies signature, expiry, issuer and authorized origin, rejects pending or impersonated sessions, then checks the session online with Clerk. The returned session must be active, unexpired and owned by the JWT subject. Native requests can omit Origin/`azp`; a present `azp` must still match an allowed origin. JWTs are obtained for each client request, with one forced refresh on 401. Clerk infrastructure failures are retryable 503 responses. Online verification adds a Clerk availability dependency; it does not cancel a previously authorized in-flight response. See [token verification](https://clerk.com/docs/reference/backend/verify-token) and [session lookup](https://clerk.com/docs/reference/backend/sessions/get-session).

Local account provisioning uses the verified Clerk subject, never a client-supplied profile name or email. New accounts start without synthetic recovery details and require onboarding. Private caches are separate per subject, while visible screens and asynchronous work are fenced by user/session identity. Account switches remount the screen subtree, clearing retained form and overlay state.

## Preserving an earlier preview

The code includes additive migration 6 for identity mappings/deletion tombstones and migration 7 for a hashed preview-claim receipt. Migrations 1–7 were verified on the live preview database after deployment, with existing records preserved.

Import is explicit: authenticated `POST /v1/account/bootstrap` receives `legacyPreviewToken` and `confirmLegacyImport: true`. Both the Clerk session and possession of the existing preview token are required. A successful claim keeps the preview's saved recovery records, clears unedited synthetic profile defaults, revokes its preview sessions and fences running preview chat turns. The same subject and same token can safely repeat a committed import after a lost response. Only the token hash is retained. A different token cannot merge into an already linked account.

Before import, a signed-in user can review, sync commands and export the old preview through `/v1/legacy/snapshot`, `/v1/legacy/commands`, `/v1/legacy/export` and `/v1/legacy/logout`. Every bridge request requires a verified Clerk Bearer token plus the existing preview token in `X-ReeKnee-Preview-Token`. These credentials are redacted from request logs. There is no legacy chat or community bridge and Clerk mode does not create new preview sessions. Review pending local items before importing; queued chats are not silently replayed through the bridge.

## Account deletion and webhooks

The production webhook endpoint is **not yet configured in Clerk**. Configure `POST https://reeknee.129-154-239-50.sslip.io/v1/webhooks/clerk` for `user.deleted` after activation prerequisites are met. Its signing secret is distinct from the API secret key. The route verifies original raw request bytes and `svix-id`, `svix-timestamp`, `svix-signature`, then pins `instance_id`. Do not parse and reserialize the payload before verification. See Clerk's [webhook verification reference](https://clerk.com/docs/reference/backend/verify-webhook).

Only `user.deleted` changes local state. Repeated deletion is idempotent; other event types do not provision or resurrect accounts. An invalid signature or wrong instance is rejected, and a database failure remains retryable.

User-requested deletion erases local recovery/community data and creates a durable tombstone before attempting Clerk deletion. If Clerk is unavailable, the API reports `pendingClerkDeletion: true`; the Clerk-mode worker's `reeknee-account-cleanup` job retries pending deletions each minute. Successful remote deletion clears the pending flag. Monitor both this queue and pending identity records. The tombstone prevents reprovisioning while remote cleanup is incomplete and remains after completion. Clearing a local cache alone is not account deletion.

## Activation sequence and remaining verification

1. Establish control of a suitable production domain and complete Clerk's FAPI/portal/email verification. If the application domain changes, update Clerk configuration, keys where required, issuer, allowed origins and client exports together. A proxy-only experiment is not evidence that email sign-in works.
2. Keep the existing preview running until a production email code can actually be delivered and verified. Configure the production deletion webhook and server-only credentials separately from release artifacts.
3. Take and restore-check an encrypted backup, deploy the additive migrations, and verify old preview records remain intact. Configure API and worker consistently; rebuild the client for Clerk mode.
4. Verify production signup/sign-in, sign-out/revocation, two-account isolation, legacy review/import including a repeated import after a lost response, account deletion and signed webhook delivery. These production checks remain incomplete.
5. Complete Apple/Android registration and signed native builds, then test callbacks, token refresh, account switching and deletion on physical devices. JavaScript export or local mocked-auth tests do not establish native production readiness.

Authentication does not remove the existing clinical, provider-agreement or real-patient-data readiness gates. Keep those preview limitations in force independently of account sign-in.
