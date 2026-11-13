# Private preview operations

Updated 13 November 2026. ReeKnee v0.5 uses Firebase accounts at the existing [application URL](https://reeknee.129-154-239-50.sslip.io). [Public information, privacy, support and deletion pages](https://reeknee.web.app) use free Firebase Hosting. This is still a private preview; authentication activation does not establish clinical readiness or store approval.

The patched release is `/opt/reeknee/releases/20261113T130133Z`, serving web bundle `index-19c84555f7a6c1edf119cafea2a78c07.js`. API, worker, Codeg, Hive gateway and Caddy were all active at the deployment check. Final browser OAuth/account-flow evidence belongs in `BUILD_STATUS.md`; do not infer it from a healthy process.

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

The native app implements opt-in local OS scheduling, generic lock-screen text, cancellation before schedule edits/logout/deletion, and account-bound reconciliation. Device permission is requested only after a user chooses it. Browser delivery remains in-app only. This is not APNs/FCM remote push: no server can instantly change an offline phone's existing schedule. Open/sync refreshes the bounded schedule; actual closed-app delivery, time-zone travel and OS battery behavior still require native-device verification. See [mobile checks](../apps/mobile/README.md).

## Packaging and rollback

Export the web app with explicit Firebase public configuration, then run:

```sh
pnpm build:web
python3 infrastructure/package-preview.py /private/tmp/reeknee-preview-release.tar.gz
```

The complete Expo export must be preserved, including nested font paths and the Google button asset. The packager excludes external dependencies and checks configured private credentials. Credentials are staged separately. A web export does not update an existing native binary; Firebase public-config or native-plugin changes need the appropriate fresh build.

Before replacing the active release, capture a verified encrypted backup and deletion journal, record the current release/config, apply migrations and confirm health, authentication mode, static assets, existing records and worker behavior. Rollback must preserve the latest deletion journal and provider tombstones. Do not reopen an old restored database without deletion-aware reconciliation.

The integrated workspace run passed 202 tests before seven final mobile auth regressions; four additional native-privacy regressions bring suite inventory to 218, and all 48 mobile tests were rerun successfully. Web and separate Android/iOS Hermes exports passed. Native signed artifacts and physical-device results are tracked separately; none are implied by those exports.

## Managed backups and recovery

The managed runner is installed at `~/.local/share/reeknee-backup` with its three reviewed scripts. `~/Library/LaunchAgents/com.reeknee.managed-backup.plist` is loaded for 03:20 local time. It uses `/Users/jangs/.local/share/oci-free-claimer/venv/bin/python` and an explicit `/opt/homebrew/bin` Docker PATH. A real launchd kickstart exited successfully in 7.1 seconds: 33 tables restored and deletion-scrubbed, zero expired managed backups pruned, and no pending ingress cleanup. The next unattended 03:20 run has not yet been observed.

Latest verified managed backup: `~/.config/reeknee/backups/20261113T130044-c47351e5.pgdump.aesgcm`, with immutable expiry `2026-12-13T13:00:44Z`. Private status is in `backup-last-status.json`; the manifest is `managed-backups.json`; the encrypted deletion journal is `deletion-ledger.aesgcm`, all under `~/.config/reeknee`. The AES key remains separate and private. Do not print these files' contents.

The runner borrows an existing exact owned-target `/32` ingress rule without removing it, or creates and later removes only its own journaled matching rule. In the verified run, network rules before/after were identical. Check `cleanupPending` after failures. Sleep, loss of connectivity, Docker failures or power loss can delay backup/prune/cleanup; installed scheduling is not a continuous-availability guarantee.

Only backups registered by the managed helper receive its 30-day expiry/pruning policy. Historical backups remain untouched. The last historical v0.4 backup is `20261113T095608-d270ec79.pgdump.aesgcm` (27 tables); earlier v0.3 recovery points remain preserved. Do not present the managed expiry as automatically applying to those files.

Follow [the managed backup policy](../infrastructure/BACKUP_POLICY.md) for exact commands and retention rules. Its tests include 12 policy/database checks and 15 runner checks. Restore tests run only in disposable local databases, never over the VM. Migration-13 deletion coverage and provider namespaces are verified; old dumps outside that coverage fail closed. The latest off-VM deletion journal can still lag newly accepted deletions. Keep restored traffic closed until that gap is reconciled; this is not zero-loss disaster recovery.

## Native and public release scope

The free Expo account/workspace/project exists and the mobile config is linked by stable public IDs. CLI/public environment configuration and Android signing-certificate registration are complete; replacement build completion and installed-device evidence remain TODOs. No legal entity, paid membership, store submission or subscription was created. Use [mobile build notes](../apps/mobile/README.md) for EAS prerequisites, and [launch readiness](LAUNCH_READINESS.md) for outstanding clinical, legal, support, identity and store requirements.
