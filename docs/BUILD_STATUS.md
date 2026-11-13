# Build verification

This file separates completed checks from pending work. ReeKnee remains a private preview; checks use synthetic recovery data. A real authentication provider does not establish clinical or store readiness.

## v0.5 Firebase and native preparation — current

Firebase project `reeknee` uses Spark and the provided Firebase domains. Google and email/password are enabled. Web/Android Google and verified-email flows, password reset, blank onboarding and explicit legacy-preview import are implemented. iOS exposes email/password until Apple sign-in and related configuration are ready. The earlier Clerk integration below is historical and inactive in the mobile app.

Current mobile verification:

- TypeScript and **48 mobile tests pass**. Coverage includes per-account caches; token acquisition and 401 refresh bound to the original session; deletion confirmation bound to UID/session; cleanup of the originally deleted account after revocation; serialized encrypted credential persistence; interrupted chat recovery; source/action navigation; and local-notification reconciliation/cancellation races.
- Firebase-configured web export: `index-19c84555f7a6c1edf119cafea2a78c07.js` in `apps/mobile/dist`. Android Hermes export: `index-f0f0b2797bbe0a273d452b6e00b720ab.hbc`; iOS: `index-4534a79f551fefa8fa9877d18321f8ad.hbc`, both under ignored `artifacts/qa/firebase-native-export`.
- Desktop and 390px sign-in/signup layout checks on an isolated browser passed without JavaScript errors or horizontal overflow. No account was submitted by that layout check. Screenshots `artifacts/qa/firebase-auth-*.jpg` precede the final Google-branding/session patches; they are layout evidence, not final signed-app screenshots.
- Independent read-only reviews found two auth-boundary defects: stale unverified-account deletion confirmation and a generic 401 retry crossing into a replacement same-UID login. Both were fixed, received regression coverage, and passed a narrow reread. Notification ownership/persistence also received independent review without a remaining concrete blocker.

Implemented release safeguards include server-backed AI-processing consent and withdrawal; per-response AI reporting; a captured-account deletion path even before email verification; persistent AI usage budgets; and generic-text local reminder notifications derived exclusively from the canonical server schedule. Local notifications require a separate device opt-in, respect the returned time-zone/quiet-hour rules, and stop at the bounded schedule horizon. Permission denial, account changes, pending schedule edits and asynchronous cancellation are handled. These code and unit checks do not prove actual OS delivery.

The live Firebase Admin/password-token harness passed verified/unverified access, revocation, disabled/deleted users, bootstrap isolation, reporting, schedules and deletion with disposable users. Its scope does not prove browser Google OAuth or native login. The full workspace run passed 202 tests before the seven final mobile regressions; the resulting package total is **209**, with the complete 44-test mobile suite rerun after those fixes. Four subsequent native-privacy plugin regressions also pass, making the latest mobile suite 48 and resulting package inventory 218. This distinguishes the integrated run from the later targeted verification.

Release artifacts/status:

- Version `0.5.0`, initial Android `versionCode:1` and iOS `buildNumber:1`; EAS remote version management is configured.
- EAS profiles: development client, internal Android APK, iOS simulator, and production Android App Bundle/iOS. Required public Firebase/API configuration fails closed on EAS if missing.
- Free Expo account `reeknee`, workspace `reeknee-app`, and project `2617601f-0480-47e0-81ed-ba551eef40e9` exist. App config pins that owner/project and permits an explicit public project-ID environment override. CLI login/public profile environments are configured. The EAS Android signing SHA-1/SHA-256 are registered with Firebase and the Android OAuth client exists; signing credentials are backed up privately. TODO: replacement build IDs, resolved build images, artifact checksums and installed-device results. No signed binary or store submission is claimed here.
- Patched web bundle `19c84555…` is deployed in `/opt/reeknee/releases/20261113T130133Z`. API, worker, Codeg, Hive gateway and Caddy were all active at the parent deployment check. TODO: final live browser Google/email/deletion evidence; native artifacts remain separate.
- Managed encrypted backup and deletion-scrub verification passed with 33 tables. The nightly 03:20 local LaunchAgent is installed and its live runner passed. The Mac must be awake/available; this does not establish zero-loss recovery or continuous off-VM deletion replication. See the managed backup policy for failure handling.
- Native privacy prebuild passed in an isolated copy: SQLCipher is configured on both platforms; iOS SQLite cache backup exclusion runs before React; Android backup/transfer XML exclusions are present; device-only SecureStore options are set; unused Apple/APNs/FaceID declarations are absent. The generated Foundation block passes Swift type checking. First queued native builds were cancelled for this patch. Replacements Android `cc0b7331-59ee-4274-b5e8-0c1ceedf0ff9` and iOS simulator `69a5b8a9-a3fc-4ac6-b3e7-ae67587f8c2d` are synthetic-QA candidates; their archive predates the final read-only legacy-session retrieval fix, so final source-matched artifacts must replace them. Apple encryption export compliance remains an unanswered distribution requirement, not an assumed exemption.
- TODO: installed Android/iOS verification for SQLCipher, persisted authentication, dictation permissions, real OS voice behavior, closed-app reminders, offline edits, account switching and deletion. This Mac has not downloaded native toolchains for these checks.

See [mobile build and device checks](../apps/mobile/README.md), [authentication](AUTHENTICATION.md), [operations](OPERATIONS.md), and [launch requirements](LAUNCH_READINESS.md). Legal-entity setup, paid memberships, subscriptions and store submission have not been performed.

## Historical v0.4 authentication foundation

A dedicated production Clerk application/instance and live keys exist; the keys were accepted by the official Backend API. Native API and exact hosted-auth callback allowlists are enabled. Required verified email signup/sign-in is configured. Production FAPI, Account Portal and email DNS remain unverified for the current sslip.io address, so live sign-in is not activated or claimed.

The implementation includes production-key gating, issuer/origin/session checks, fresh client tokens, per-subject caches and per-session screen remounts, blank onboarding, explicit retry-safe preview import, a dual-proof legacy review bridge, local-first deletion with a durable provider cleanup queue, and signed raw-body instance-pinned user-deletion webhooks. Additive migrations 6 and 7 preserve existing data. Manual review found and fixed retained private overlays on account switches, import recovery after a lost response, blocked legacy sync/export, JWKS outage classification and cross-origin DELETE preflight.

At v0.4, full workspace typecheck passed and package suites totaled **156 tests** (42 agent, 45 domain, 14 knowledge, 27 API, 28 mobile). API tests verify real synthetic RSA-signed JWTs and use stubbed provider session responses; they do not claim a live Clerk end-user login. Webhook tests sign original payload bytes and check wrong-instance, forged/stale signatures, repeat deletion and ignored late updates. No paid model calls are required for these authentication tests.

Web export `index-218151ec856e7bb53a88d07255d25ef3.js` and separate Android/iOS Hermes exports passed with preview mode explicitly selected. Manual browser create/read/reload/delete at 390px passed with no horizontal overflow; only the disposable QA account was deleted. Cloud release `/opt/reeknee/releases/20261113T095501Z` serves matching HTML, JavaScript and font bytes. Migrations 1–7 are installed, all 25 existing message/plan/reminder fingerprints are unchanged, and API/worker/codeg/hive-gateway/Caddy remain active. Preview authentication and disabled Clerk activation were verified through real HTTPS requests. The post-release encrypted backup `20261113T095608-d270ec79.pgdump.aesgcm` restored with 27 public tables.

At that historical release, production Clerk email-code login, live browser isolation, actual webhook delivery and native callbacks remained unverified. The Clerk activation path was superseded by Firebase in v0.5; see `AUTHENTICATION_CLERK_HISTORY.md` for the archived setup.

## v0.3 reliability update

The reported Morning apple record was confirmed on the deployed database: one personal plan, version 1, with a committed `plan.create` audit entry. No reminder had been created by that conversation. The record was hidden by Today prioritizing the seeded learning plan and links opening Recovery's tracking tab.

Implemented changes:

- Chat includes server-authored saved-action receipts with links to the actual record. Today prioritizes personal tasks; plan/reminder links select and highlight the correct Recovery section. Failed/interrupted turns refresh canonical state. Idle foreground sessions refresh records without another model call.
- Intent follows bounded user requests within the same conversation. Tool planning is private; only the final grounded response streams after command outcomes are known. Existing committed targets are identified by server receipts.
- Atomic chat completion returns its canonical snapshot. Successful command results survive a later read failure. A partial turn's audit journal is recovered without rerunning mutations; exact retry does not silently resume unconfirmed remaining work. No old plan is recreated to fix visibility.
- Fault injection covers partial commits, retry with changed remaining-work order, disconnect after commit, failed attempts without writes, stale versions and cross-conversation message conflicts. The six integration faults and three additional API receipt/stream/recovery tests passed locally before deployment.

Live evaluation is deliberately separate from unit coverage. The first 12-turn pass exposed semantic duplicate creation, missing authorization for “nudge”, incomplete multi-time continuations, contradictory final acknowledgement and trailing whitespace changes after streaming. The targeted rerun verified repeat-habit reuse, nudge scheduling, missing-time clarification and the 08:00/20:00 continuation. The final three-turn rerun verified the exact apple reminder → “can u create a task” → “task” sequence, with one task and one reminder, accurate acknowledgement and no duplicate. All streamed final text in the reruns matched persisted text exactly. The original failed cases remain documented rather than being counted as passes.

Final local verification for v0.3:

- Final review regressions also cover quantity-sensitive habit reuse, negated progress commands, truthful partial failures and distinguishing next-delivery dates from creation/edit/history dates. All four original probes now pass without provider calls.
- Full workspace typecheck passed; all 120 tests passed (42 agent, 30 domain, 14 knowledge, 15 API, 19 mobile). A new startup regression verifies that already-applied migrations do not take DDL locks against live reads; migration 5 adds a scoped chat-source audit index. This fixes a reproduced session-creation deadlock during concurrent service startup.
- The live integration runs used 22 synthetic user turns / 65 provider requests across discovery, targeted regression and final mini sequences. Two same-message replays made no provider calls. All owned schemas were removed. Six additional manual browser turns checked reminder creation, task creation, reschedule, pause and record navigation.
- Manual desktop/390px checks verified reload persistence, history/bookmarks, exact-record highlighting, Today visibility, task completion correction without duplicate check-ins, and current schedule labels. Browser animation warnings were fixed. Images are in the ignored `artifacts/qa/v03-*.jpg` directory.
- Web export is `index-35e40f74dece7b996417758e86d5c62a.js`. Android and iOS Hermes/JavaScript exports passed into a separate artifact directory. Native binaries and physical devices remain unverified.
- The pre-upgrade encrypted backup `20261112T194212-6a6c6d4a.pgdump.aesgcm` restored successfully with 26 public tables. Twenty-five deployed messages/plans/reminders were fingerprinted before upgrade; deployment preservation is checked separately.

Run the reproducible integration harness against loopback PostgreSQL only:

```sh
pnpm --filter @reeknee/api exec tsx scripts/regression-companion.ts --faults
HIVE_API_KEY_FILE=/path/to/private/key pnpm --filter @reeknee/api exec tsx scripts/regression-companion.ts --live --targeted --max-live-turns 7
```

Both modes own and remove a unique schema. No community content is published. Default invocation is a dry run. Live mode consumes the configured provider account; reports contain synthetic conversation data, not credentials.

## Implemented in v0.2

- Authenticated PostgreSQL records, hashed sessions, scoped export/deletion, operation deduplication, version checks and source-linked memory. Additive migrations create default conversations for legacy messages and preserve existing recovery records.
- LangGraph/Hive orchestration with bounded tools, SSE status/text events, source citations and suggestions. Chat leases fence stale writes and concurrent turns. Separate conversations share recovery memory; history, automatic titles and bookmarks are available.
- Learning plans and flexible user-defined exercise, nutrition, supplement and general plans. Explicit clinician-routine records retain their review restriction. Immutable revisions and task identities preserve history.
- Independent or plan/task-linked reminders with local times, weekdays, timezone, enable/disable controls and occurrence deduplication. Personal-reminder consent is separate from concern follow-up consent. Quiet hours apply; delivery is in-app only.
- Daily check-ins, contribution calendar and calendar-day streaks. Counts represent logged entries, not all scheduled work or measured adherence. Rest days receive no automatic credit. Silence never resolves concerns or logs completion.
- Live Europe PMC discovery, bounded public-reference fetching and optional Brave search. Sources retain provenance and untrusted/reference status. Scholarly background is not automatically evidence for a specific treatment or food claim; unavailable sources and missing anecdotes are disclosed.
- Community channels, separate alias/rules opt-in, posts, comments, reactions, owner controls, reporting and blocking. Only explicit submissions are shared. Reports hide content pending operator review. The agent can read peer content on explicit request but cannot post. Moderation has an operator CLI/private audit and no HTTP administration route.
- Mobile/browser flows, durable retry queue, session-scoped caches, editable dictation and selectable OS voice/rate settings. Native encryption/speech integrations exist but are not device-validated. No neural voice is guaranteed.

## Completed local verification for v0.2

- The final full-workspace typecheck and all 94 automated tests passed: 26 agent, 29 domain, 14 knowledge, 12 API and 13 mobile.
- PostgreSQL tests cover isolation, concurrent deduplication, stale versions, plan history, source validation, chat leases, restart persistence, deletion, conversation migration, bookmarks and titles. Tests use a disposable local schema.
- Recurrence tests cover twice-daily slots, rest-day scheduling, spring DST gaps, autumn folds, quiet hours and concurrent delivery. Check-in tests cover date/slot idempotence, corrections, future-date rejection, reminder-specific timezone validation and account-timezone calendar projection. Current-day cross-zone entries use their first logging instant; intentionally backdated entries use their source-local slot or noon. Corrections retain the original contribution day. Legacy activity backfill preserves local dates, latest corrections and existing newer check-ins; automatic titles preserve emoji codepoints.
- Community tests cover explicit membership, private-profile separation, ownership, reactions/comments, blocking, report hiding, deletion and operator approval/removal audit. Test posts were confined to isolated local data.
- Knowledge/API tests cover source handling, unavailable providers, redirects, bounded reads, invalid responses, secret-safe errors and true SSE behavior. No live Brave connectivity is claimed.
- The final interrupted-chat fix persists an attempted marker before transport, restores interrupted attempts as explicit retries, binds a concrete conversation ID and preserves retry controls after the user message appears in server history. SSE disconnect handling releases claims without starting a model run when the client leaves during claim acquisition.
- Local UI flows passed on desktop and at a 390-pixel viewport. Current web and Android/iOS JavaScript exports passed. The final local web bundle is `index-c75951373062ebd196488ac17cb84c3b.js`; cloud HTML, JavaScript and icon-font bytes matched this export.

## Live Hive checks for v0.2

- A synthetic conditional food/ligament research request produced 147 streamed deltas. First text arrived at about 5.95 seconds and completion at 9.6 seconds, with three Europe PMC citations. No plan/reminder was created when the specific claim remained unsupported.
- A second request explicitly choosing a personal 10 g food habit, independent of a healing claim, produced 45 deltas and saved a personal plan/reminder at 08:00 and 20:00.
- These checks demonstrate source-aware responses, streaming and requested writes. The papers were background references, not proof that the food improves ligament or graft healing. Broad Reddit anecdotes were not retrieved; no successful Reddit research is claimed.

## Previously verified cloud baseline

- The existing HTTPS preview is at [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). Before v0.2, checks verified Hive mode, preview-code rejection with 403, unauthenticated rejection with 401, account isolation, duplicate commands and stale-version rejection with 409.
- Restarting only `reeknee-api` and `reeknee-worker` preserved the session, corrected concern and follow-up. Deployed DeepSeek read the corrected side; repeat message IDs replayed without another model call. pg-boss delivered one in-app notification.
- The prior cloud web release passed masked-access, icons/fonts, logout/new-session isolation and desktop/390-pixel checks without new browser errors or warnings. Its HTML, JavaScript and fonts matched its local export. These results do not verify the new cloud release.
- Existing `codeg`, `hive-gateway` and Caddy services remained active. The previous resource observation was about 107 MB API plus 79 MB worker (approximately 178 MiB total), with 6,157 MiB available RAM and 34 GiB remaining disk. This is historical, not v0.2 load-test evidence.
- The fresh AES-256-GCM backup `/Users/jangs/.config/reeknee/backups/20261112T182058-b23a2d5f.pgdump.aesgcm` restored successfully into a disposable local database with 14 public tables from the old schema, before migration. This pre-upgrade recovery point covers the old schema; the post-upgrade recovery point is verified below. Details are in `OPERATIONS.md`.

## Completed v0.2 cloud verification

- Deployed at the existing HTTPS URL with migrations 1–4. All ten pre-upgrade messages retained their content, roles and timestamps, verified using individual fingerprints. Existing Codeg, Hive gateway and Caddy services remained active; the codeg user cannot read ReeKnee’s private Hive key.
- A synthetic research turn delivered 109 text deltas through HTTPS, first visible text at 16.47 seconds and completion at 17.50 seconds, with four retrieved citations. Replaying the same ID returned the saved result without a second generation. These timings are one observed research request, not a latency guarantee.
- Remote conversation/bookmark persistence, context-specific suggestions, personal plan creation, recurring in-app reminder delivery, check-in progress, scoped community reading and account export passed. The smoke account was deleted and its token revoked. No test community content was published. Reusable check: `infrastructure/smoke-preview.py` (one live AI turn).
- Final cloud browser checks passed on desktop and 390 pixels with fonts, AI status, initial suggestions/history, device voice selection, reminders, calendar and Community. No new browser errors/warnings; the user’s existing browser session was not changed.
- Post-migration AES-256-GCM backup `/Users/jangs/.config/reeknee/backups/20261112T184119-01df5b47.pgdump.aesgcm` restored successfully with 26 public tables. The disposable restore database was removed.
- At the final resource check, API service memory (systemd MemoryCurrent) was 114,982,912 bytes and worker 74,301,440 bytes (about 181 MiB combined); VM available memory was 6,103 MiB and disk free 34 GiB. These are point-in-time observations, not capacity/load-test results.

## Completed v0.3 cloud verification

- Activated the verified ARM release at the same HTTPS URL with migrations 1–5. All 25 previous message/plan/reminder records retained identical fingerprints. The reported Morning apple plan remains intact; no replacement was created in the user's account.
- HTML (1,195 bytes), JavaScript (786,722 bytes) and the Ionicons font (389,724 bytes) matched the local export exactly. Every packaged source file matched the frozen tested workspace at activation.
- The live research smoke emitted 18 genuine final-text segments, first at 20.79 seconds and completed at 22.95 seconds, with four source cards. Exact message-ID replay returned saved output. These are observed single-request timings, not a latency promise.
- Conversation/bookmark persistence, suggestions, personal routines, private community reading, scheduled in-app reminder delivery, progress and export passed. No community content was published. The isolated smoke account was deleted.
- Final manual cloud QA used precisely the reported “can u add a timer to eat apple evry morning at 9 am” → “can u create a task” → “task” sequence. It saved one 09:00 Asia/Kolkata reminder and one task, then reused the task. Both receipt links opened/highlighted actual records; Today and reload preserved both. The next occurrence was correctly shown as 13 November 2026 at 09:00, without an incorrect relative-day label.
- At 390 pixels there was no horizontal overflow and no browser console warning/error. Only the disposable browser QA account was deleted; the user's existing browser session remained untouched. Cloud screenshots are in `artifacts/qa/v03-cloud-*.jpg` (ignored development artifacts).
- The post-cleanup backup `20261112T218332-32e1ec6b.pgdump.aesgcm` restored successfully with 26 public tables. Temporary deployment SSH access was removed after verification; owned local development servers were stopped.
- Existing Codeg, Hive gateway and Caddy services remained active. API memory was 118,358,016 bytes and worker memory 77,778,944 bytes (about 187 MiB together), with 6,098 MiB available RAM and 34 GiB free disk. These are observations, not load-test capacity guarantees.

## Release gates before real patient use

- Native Android/iOS builds and physical-device testing, including encryption, offline corrections, permissions and dictation. This Mac has neither Xcode nor the Android SDK installed; JavaScript export is not native runtime validation.
- Clinical review of content, urgent routing and rehabilitation authority. Reference sources and user-defined records are not clinician-approved prescriptions.
- Applicable provider data agreements, personal-data permissions, retention and training/human-review terms. Synthetic testing does not establish these permissions.
- End-to-end real-login and native account-flow verification, clinical review workflows and staffed AI/community report handling. Identity and onboarding code are implemented; operational readiness remains separate.
- Installed-device local-notification testing and monitoring; remote push if later required beyond the documented horizon; licensed broad-search configuration where required; governed knowledge ingestion, reuse rights and evidence versioning.
- Verified installation/monitoring of managed backup scheduling, deletion-aware restore drills and production load targets. Managed retention/restore tooling now exists; see the current operational policy for its exact activation and deletion-journal limits.
