# Current build

ReeKnee v0.4 authentication foundation is deployed and preview-verified on branch `codex/recovery-foundation`. The working [private preview](https://reeknee.129-154-239-50.sslip.io) remains in preview mode. **Production Clerk sign-in is not activated.**

- Created a separate ReeKnee Clerk application and production instance, saved live credentials outside the repository, and verified them against the official Backend API. Enabled the Native API and registered the iOS/Android hosted-auth callbacks. Required verified email-code signup/sign-in is configured.
- Clerk still reports Frontend API, Account Portal and email DNS as unverified. The current `sslip.io` host does not provide control of the required DNS records. A suitable domain with DNS control is the remaining external prerequisite; a FAPI proxy alone does not establish email delivery.
- Implemented web sign-in/signup, native hosted sign-in, fresh Bearer tokens, exact issuer/origin verification, online session/revocation checks, blank account onboarding, per-account caches and screen-state isolation. Both client and server reject development Clerk keys in account mode.
- Explicit preview import preserves records and safely replays after a lost response. Reviewing/syncing/exporting an old preview requires both a signed-in Clerk identity and its legacy token. New preview creation and legacy chat are disabled in Clerk mode.
- Account deletion erases local records, blocks stale-token reprovisioning and durably retries Clerk cleanup. Signed instance-pinned deletion webhooks are implemented; the live webhook endpoint is not yet configured.
- Full workspace typecheck passed. Current package suites total 156 passing tests: agent 42, domain 45, knowledge 14, API 27, mobile 28. Security/migration tests cover expired and wrong-origin tokens, cross-account access, retries, deletion failures, webhook signatures and CORS. Manual preview checks found and fixed cross-origin account deletion.
- Cloud migrations 1–7 are installed. All 25 pre-upgrade messages/plans/reminders retain identical fingerprints. Preview create/save/reload/export/delete and exact HTML/JavaScript/font checks pass; existing services remain active. The current encrypted backup restores successfully with 27 public tables. Production email-code login, two live Clerk accounts, webhook delivery, signed native binaries and physical devices still require verification before activation.

The v0.3 chat, task/reminder, source-backed research, streaming and recovery fixes remain intact. Push notifications, subscriptions and clinical release readiness remain separate unfinished work. No subscriptions were added.

See `docs/AUTHENTICATION.md`, `docs/BUILD_STATUS.md` and `docs/OPERATIONS.md` for exact configuration and verification boundaries. No private credentials belong in this project.
