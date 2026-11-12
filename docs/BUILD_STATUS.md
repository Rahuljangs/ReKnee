# Build verification

This file records completed checks, not intended product claims. The initial release is a synthetic-data preview.

## Implemented

- Shared contracts and an authenticated API backed by PostgreSQL. Sessions store token hashes; records are scoped to the account. Account export, session revocation and scoped account deletion are available.
- Persistent concerns, source-linked observations, memory projections, immutable plan revisions and activity history. Commands use operation deduplication and version checks; replaying an old command returns current state. Chat leases fence stale tool writes and concurrent turns.
- LangGraph orchestration with deterministic demo mode and a live Hive adapter. Bounded tools read and update the same records used by the UI. Learning checklists can activate; clinician routines remain pending review.
- A four-screen Expo application with chat, concerns, plans, resources, memory and preferences. Offline corrections use a retry queue. Native encrypted-cache and editable-dictation integrations are implemented, with device validation still outstanding.
- Opt-in follow-ups with timezone and quiet-hour handling, revision checks and cancellation when the associated concern changes. Delivery currently creates in-app notifications. Device push is not implemented, and a missing reply never resolves a concern.
- A curated reference catalogue and optional Brave source-discovery adapter. The adapter restricts publisher hosts, checks redirects and bounds response size and time. External content remains untrusted and reference-only. No Brave key is configured, so live web search returns an explicit unconfigured result; it does not fabricate results.

## Completed verification

- All 53 automated tests passed: 18 agent, 14 domain, 10 knowledge, 6 API and 5 mobile session tests. Package typechecks passed.
- Domain integration tests exercised real PostgreSQL persistence, concurrent deduplication, version conflicts, account isolation, source validation, plan history, follow-up cancellation and quiet hours, chat lease fencing, restart persistence and account deletion. Tests use an isolated disposable schema.
- Knowledge tests use mocked network responses, covering missing configuration, invalid responses, host and redirect restrictions, oversized bodies, timeouts and secret-safe errors. These tests do not establish live Brave-provider connectivity.
- A live Hive test created a synthetic concern through application tools, then recognized a later side correction made through the UI.
- Browser interaction and layout checks passed on desktop and at a 390-pixel mobile viewport.
- Android and iOS JavaScript exports passed. Native binaries have not been built, and physical-device behavior has not been verified. This Mac has neither Xcode nor the Android SDK installed.
- The private HTTPS preview is deployed at [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). Its health endpoint reported the Hive provider. Missing or incorrect preview codes returned 403; unauthenticated protected requests returned 401. Remote checks passed for account isolation, duplicate commands and stale-version rejection with 409.
- Restarting only `reeknee-api` and `reeknee-worker` preserved the session, corrected concern and scheduled follow-up. Deployed DeepSeek read the corrected left side; a repeated message ID replayed its response without another model call. The pg-boss worker delivered one in-app notification.
- Existing `codeg`, `hive-gateway` and Caddy services remained active. At the measured point, the API used about 107 MB and the worker 79 MB, together approximately 178 MiB; available VM memory was 6,157 MiB with 34 GiB disk space remaining. These are observations, not load-test results.
- One AES-256-GCM encrypted backup was copied off the VM and successfully restored into a disposable local database, where 14 public-schema tables were verified. That test database was then removed. This verifies one backup/restore exercise, not automated retention or an ongoing recovery guarantee. File and key locations are in `OPERATIONS.md`.

## Final preview verification

- The session-boundary correction and complete web export were redeployed. Public HTML, JavaScript and the icon font matched the local export byte-for-byte.
- Final cloud browser checks verified masked access-code entry, icons, logout and new-session isolation, desktop layout and a 390-pixel phone layout. No new browser errors or warnings appeared. The final source also exported successfully for Android and iOS.
- Five regression tests cover stale session responses, serialized cache writes and cache ownership; the API test suite also covers Expo fonts under nested package asset paths.

## Release gates requiring additional evidence

- Native Android/iOS builds and physical-device testing, including encrypted cache, offline corrections, permissions and dictation. JavaScript export is not native runtime validation.
- Clinical review of educational content, urgent routing and rehabilitation authority. Seeded sources are reference material, not clinician-approved prescriptions.
- Applicable Hive/Deploy data-processing agreement before real patient data.
- Real identity/onboarding and clinician review workflow beyond isolated demo sessions.
- Device push implementation, delivery credentials and operational monitoring.
- Brave provider configuration and live-provider verification. Full knowledge ingestion, source rights assessment, clinical review and evidence versioning remain additional work beyond the reference catalogue and discovery adapter.
- Automated backup scheduling and retention, recurring restore verification, and production load targets before a patient pilot. One encrypted off-VM backup has been restored successfully.
