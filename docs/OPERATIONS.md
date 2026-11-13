# Private preview operations

Updated 13 November 2026. ReeKnee v0.5 uses Firebase accounts at the existing [application URL](https://reeknee.129-154-239-50.sslip.io). [Public information, privacy, support and deletion pages](https://reeknee.web.app) use free Firebase Hosting. This is still a private preview; authentication activation does not establish clinical readiness or store approval.

The patched release is `/opt/reeknee/releases/20261113T145752Z`, serving web bundle `index-c1a8f13bb545811b427aa7f9c2e40ef8.js`. API, worker, Codeg, Hive gateway and Caddy were all active at the deployment check. All 202 frozen source files and six served static files matched; all 25 baseline record fingerprints were preserved. Live timezone provisioning/onboarding/replay and fixture deletion checks passed without AI calls. The receipt is `artifacts/deployments/timezone-release.json`. Browser/native OAuth evidence remains separate.

The public site is on Hosting release `sites/reeknee/releases/1794584994010000`, version `e284500238d83f4c`, deployed at `2026-11-13T15:49:54.010Z`. This update changes landing reminder copy and support notification/AI-report FAQs only; authentication code and native/runtime build inputs are unchanged. Public-site regeneration, JavaScript syntax and all 13 tests passed. All 10 live HTTPS files matched local bytes, including in-memory-rendered public configuration; eight reminder/report copy checks passed. Four transient transport failures on the initial concurrent fetch were resolved by sequential retries. Receipt: `artifacts/qa/firebase-hosting-copy-verification.json`. Deployment injects validated public Firebase configuration through `infrastructure/deploy-public-site.mjs`; uploading the source placeholder alone does not configure sign-in. Earlier hosted synthetic email sign-in, confirmation guards and cancellation passed; those checks predate this copy release. Fixture deletion was verified through the API, not a destructive browser submission.

## Services and paths

- `reeknee-api.service` serves the API and exported web app on loopback port 3100. `reeknee-worker.service` runs durable concern/personal reminder processing and queued provider deletion. Both run as the unprivileged `reeknee` user and use private PostgreSQL.
- Source staging: `/srv/codeg/projects/reeknee`. Runtime releases: `/opt/reeknee/releases`. Active release link: `/opt/reeknee/current`. Service-writable directory: `/var/lib/reeknee`.
- Runtime configuration: `/etc/reeknee/preview.env` (the historical filename remains). Hive key: `/etc/reeknee/hive-key`. Firebase Admin credential: `/etc/reeknee/firebase-service-account.json`. Credentials remain outside source/release trees with restricted ownership and permissions.
- Caddy fragment: `/etc/caddy/reeknee.caddy`, proxying to `127.0.0.1:3100`. The Node runtime is `/opt/codeg-hive/node-v22.23.4-linux-arm64/bin`.
- Restart only ReeKnee services when deploying this app. Preserve unrelated Codeg, Hive gateway and Caddy configuration.

Source migrations are additive. Check the applied migration set and record fingerprints before/after each upgrade; historical v0.3/v0.4 checks preserved all 25 previously recorded messages/plans/reminders. A successful migration is not permission to overwrite the live database for a restore test.

## Identity, credentials and account deletion

Use `AUTH_MODE=firebase`, project `reeknee`, the private Admin credential file, exact permitted HTTPS origins and the configured provider allowlist. Client `EXPO_PUBLIC_*` values contain only the public Firebase configuration, OAuth client IDs and API URL. Server Hive/Admin keys, database credentials, signing keys, legacy preview tokens and operator backups never belong in these variables or ordinary logs. See [authentication](AUTHENTICATION.md).

The old preview access code remains private at `~/.config/reeknee/preview-access-code`. In Firebase mode it is not a way to create a new anonymous account. Existing preview data can be explicitly imported; bounded legacy review/export/sync requires both a verified account and possession of that preview token. Historical Clerk credentials remain inactive, outside the release; do not activate them as a fallback for a Firebase outage.

`DELETE /v1/account` verifies the signed-in Firebase identity, including self-deletion before email verification/bootstrap. It removes local account records, writes deletion records/tombstones, and queues provider deletion when necessary. A provider outage must not allow stale credentials to recreate erased recovery records. Normal mobile sign-out is local Firebase sign-out plus scoped cache/notification cleanup; the server logout endpoint revokes Firebase refresh tokens across devices and is not used silently for a local sign-out.

Deleting directly in Firebase Console does not itself erase PostgreSQL recovery records. Use the supported account deletion route and the documented operator reconciliation process. A disconnected device may still contain cached data until it reconnects; no remote-wipe promise is made.

## AI processing and review

Real-account chat requires versioned AI-sharing consent. `POST /v1/consents/ai` persists acceptance/withdrawal for version `2026-11-13`. Withdrawal blocks further generation; journals and personal routines remain usable. The consent names Hive and relevant recovery context. It does not replace provider data agreements, clinical review or a finalized privacy notice.

Persistent usage budgets apply to new provider attempts: defaults are 30 turns/user/day, 300 turns globally/day and three attempts/message. Environment variables `AI_DAILY_USER_TURN_LIMIT`, `AI_DAILY_GLOBAL_TURN_LIMIT`, and `AI_MAX_ATTEMPTS_PER_MESSAGE` control them. UTC-day accounting and completed-turn replay are server-owned. These limits are not subscriptions or spending guarantees for every possible provider cost.

Assistant response reports use a dedicated operator CLI, with `DATABASE_URL` explicitly set for the intended environment:

```text
apps/api/scripts/review-ai-reports.ts list
apps/api/scripts/review-ai-reports.ts inspect <report-id>
apps/api/scripts/review-ai-reports.ts review <report-id> acknowledged|action_taken|dismissed <note>
```

Run with `pnpm exec tsx`. Listing avoids private response text; inspection includes sensitive user/report content and must stay in the operator environment. There is no public administration endpoint or agent reporting tool. A saved report does not notify a clinician or provide emergency support; staffing and response standards remain an operational responsibility.

Community reports immediately hide the target pending review. The separate CLI `apps/api/scripts/moderate-community.ts` supports `list`, `approve post|comment <id> <reason>` and `remove post|comment <id> <reason>`. Only explicitly submitted public content is shared; private recovery context is never automatically posted. Both review systems require an actual operator process before public rollout.

## Reminder delivery boundary

The server worker maintains the in-app inbox. `GET /v1/device-reminders/schedule` additionally projects canonical personal reminders into at most 60 UTC occurrences over 14 days, accounting for recurrence, quiet hours and completed slots. If capped, `validUntil` marks the exclusive coverage boundary of the first omitted occurrence.

The native app implements opt-in local OS scheduling, generic lock-screen text, cancellation before schedule edits/logout/deletion, and account-bound reconciliation. Device permission is requested only after a user chooses it. Browser delivery remains in-app only. This is not APNs/FCM remote push: no server can instantly change an offline phone's existing schedule. Open/sync refreshes the bounded schedule. On the final Android APK in the owned emulator, a daily 15:40 UTC Apple reminder saved as one backend record, 14 upcoming local notifications were reported, and background delivery was visually confirmed after the requested time. The exact dispatch timestamp was not captured. Tapping opened and highlighted the matching Recovery reminder. This is one best-effort delivery observation, not a minute-accurate guarantee; force-stop/reboot delivery, travel zones, battery restrictions and physical devices remain unverified. See [mobile checks](../apps/mobile/README.md).

## Packaging and rollback

Export the web app with explicit Firebase public configuration, then run:

```sh
pnpm build:web
python3 infrastructure/package-preview.py /private/tmp/reeknee-preview-release.tar.gz
```

The complete Expo export must be preserved, including nested font paths and the Google button asset. The packager excludes external dependencies and checks configured private credentials. Credentials are staged separately. A web export does not update an existing native binary; Firebase public-config or native-plugin changes need the appropriate fresh build.

Before replacing the active release, capture a verified encrypted backup and deletion journal, record the current release/config, apply migrations and confirm health, authentication mode, static assets, existing records and worker behavior. Rollback must preserve the latest deletion journal and provider tombstones. Do not reopen an old restored database without deletion-aware reconciliation.

The current component inventory is 230 from separate runs: 106 domain/API, 55 mobile, 56 agent/knowledge and 13 public-site. The 54-test mobile suite passed before the final hydration regression; the affected 12-test suite and mobile typecheck passed afterward. Workspace typechecking passed before that narrow change. This is not one integrated 230-test run. Web and separate Android/iOS Hermes exports passed. Native artifact inspection and installed-device results are tracked separately in `apps/mobile/README.md`; none are implied by those exports.

## Managed backups and recovery

The managed runner is installed at `~/.local/share/reeknee-backup` with its three reviewed scripts. `~/Library/LaunchAgents/com.reeknee.managed-backup.plist` is loaded for 03:20 local time. It uses `/Users/jangs/.local/share/oci-free-claimer/venv/bin/python` and an explicit `/opt/homebrew/bin` Docker PATH. A real launchd kickstart exited successfully in 7.1 seconds: 33 public relations (32 tables and one compatibility view) restored and deletion-scrubbed, zero expired managed backups pruned, and no pending ingress cleanup. The next unattended 03:20 run has not yet been observed.

Latest verified managed backup: `~/.config/reeknee/backups/20261113T171620-e01bacff.pgdump.aesgcm`, 364,099 bytes, SHA-256 `c30b17e7352a017b466fbcd0f527f97f6ddbf497acde773c5540aeb20da96bb4`, expiry `2026-12-13T17:16:20Z`. The installed runner completed in 7.7 seconds with restore/deletion scrub passed for 33 public relations (32 tables and one compatibility view). This followed the final native recheck fixture’s local-first deletion at `2026-11-13T17:15:42.636Z`; provider absence, old-token 401 and private credential removal were verified. The deletion journal was refreshed at `2026-11-13T17:16:21.314074Z`. Read-only OCI verification at 17:17:14 UTC found zero root-task/backup-owned rules and no ownership journal. Receipt: `artifacts/qa/final-backup-cleanup-20261113T171620Z.json`; earlier receipts are retained. Private status, manifest and encrypted journal remain under `~/.config/reeknee`; the AES key stays separate and private. Do not print their contents.

The runner borrows an existing exact owned-target `/32` ingress rule without removing it, or creates and later removes only its own journaled matching rule. The first verified run borrowed an existing exact rule and preserved it. The final run exercised owned rule acquisition/removal successfully. Check `cleanupPending` after failures. Sleep, loss of connectivity, Docker failures or power loss can delay backup/prune/cleanup; installed scheduling is not a continuous-availability guarantee.

Only backups registered by the managed helper receive its 30-day expiry/pruning policy. Historical backups remain untouched. The last historical v0.4 backup is `20261113T095608-d270ec79.pgdump.aesgcm` (27 tables); earlier v0.3 recovery points remain preserved. Do not present the managed expiry as automatically applying to those files.

Follow [the managed backup policy](../infrastructure/BACKUP_POLICY.md) for exact commands and retention rules. Its tests include 12 policy/database checks and 15 runner checks. Restore tests run only in disposable local databases, never over the VM. Migration-13 deletion coverage and provider namespaces are verified; old dumps outside that coverage fail closed. The latest off-VM deletion journal can still lag newly accepted deletions. Keep restored traffic closed until that gap is reconciled; this is not zero-loss disaster recovery.

## Native and public release scope

The free Expo account/workspace/project exists and the mobile config is linked by stable public IDs. CLI/public environment configuration and Android signing-certificate registration are complete. All three reviewed-source artifacts are compiled/downloaded and statically inspected; final-APK emulator session restoration and one delayed background reminder delivery/tap-through passed. Fresh final-APK onboarding automatically detected Asia/Kolkata and saved matching preference/progress zones. Ordinary UI logout returned to blank sign-in and active alarm counts went 14 → 0 → 0, with zero again after Home/reopen; the app remained signed out. Full A/B/concurrent-session testing, native Google sign-in, iOS runtime and physical-device acceptance remain pending. No legal entity, paid membership, store submission or subscription was created. Use [mobile build notes](../apps/mobile/README.md) for EAS prerequisites, and [launch readiness](LAUNCH_READINESS.md) for outstanding clinical, legal, support, identity and store requirements.

After the earlier synthetic native tests, both owned accounts were erased through the supported API, with provider absence and old-token 401 verified. Only the owned `ReeKneeQA` emulator app data was cleared; subsequent scoped alarm inspection found zero matching entries (`artifacts/qa/android-final-apk/test-device-cleanup.json`). This is test-environment cleanup, not proof of in-app sign-out/cancellation. The root task’s single temporary SSH ingress rule was removed and removal verified; unrelated access rules were preserved.
