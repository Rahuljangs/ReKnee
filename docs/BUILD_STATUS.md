# Build verification

This file separates completed checks from pending work. ReeKnee v0.2 remains a private synthetic-data preview.

## Implemented in v0.2

- Authenticated PostgreSQL records, hashed sessions, scoped export/deletion, operation deduplication, version checks and source-linked memory. Additive migrations create default conversations for legacy messages and preserve existing recovery records.
- LangGraph/Hive orchestration with bounded tools, SSE status/text events, source citations and suggestions. Chat leases fence stale writes and concurrent turns. Separate conversations share recovery memory; history, automatic titles and bookmarks are available.
- Learning plans and flexible user-defined exercise, nutrition, supplement and general plans. Explicit clinician-routine records retain their review restriction. Immutable revisions and task identities preserve history.
- Independent or plan/task-linked reminders with local times, weekdays, timezone, enable/disable controls and occurrence deduplication. Personal-reminder consent is separate from concern follow-up consent. Quiet hours apply; delivery is in-app only.
- Daily check-ins, contribution calendar and calendar-day streaks. Counts represent logged entries, not all scheduled work or measured adherence. Rest days receive no automatic credit. Silence never resolves concerns or logs completion.
- Live Europe PMC discovery, bounded public-reference fetching and optional Brave search. Sources retain provenance and untrusted/reference status. Scholarly background is not automatically evidence for a specific treatment or food claim; unavailable sources and missing anecdotes are disclosed.
- Community channels, separate alias/rules opt-in, posts, comments, reactions, owner controls, reporting and blocking. Only explicit submissions are shared. Reports hide content pending operator review. The agent can read peer content on explicit request but cannot post. Moderation has an operator CLI/private audit and no HTTP administration route.
- Mobile/browser flows, durable retry queue, session-scoped caches, editable dictation and selectable OS voice/rate settings. Native encryption/speech integrations exist but are not device-validated. No neural voice is guaranteed.

## Completed local verification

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

## Release gates before real patient use

- Native Android/iOS builds and physical-device testing, including encryption, offline corrections, permissions and dictation. This Mac has neither Xcode nor the Android SDK installed; JavaScript export is not native runtime validation.
- Clinical review of content, urgent routing and rehabilitation authority. Reference sources and user-defined records are not clinician-approved prescriptions.
- Applicable provider data agreements, personal-data permissions, retention and training/human-review terms. Synthetic testing does not establish these permissions.
- Real identity/onboarding, clinical review workflows and an operational community moderation process beyond the preview.
- Device push, credentials and monitoring; licensed broad-search configuration where required; governed knowledge ingestion, reuse rights and evidence versioning.
- Automated backup scheduling/retention, recurring restore drills and production load targets. Verified manual backups are not an automated recovery programme.
