# Private preview operations

The existing preview is at [ReeKnee](https://reeknee.129-154-239-50.sslip.io). v0.3 is deployed; local tests, exports, exact conversational regressions and live cloud checks passed. Preserve the URL and private access code. The local code file is `/Users/jangs/.config/reeknee/preview-access-code`; do not copy its contents into source, logs, screenshots or documentation.

## Services and paths

- `reeknee-api.service` serves the API and exported web app on loopback port 3100. `reeknee-worker.service` runs durable concern/personal reminder processing through pg-boss. Both run as the unprivileged `reeknee` user and use private PostgreSQL. v0.3 serves SSE chat with committed action receipts and interrupted-turn recovery, plus community routes; remote verification passed.
- Source staging: `/srv/codeg/projects/reeknee`. Runtime releases: `/opt/reeknee/releases`. Active release link: `/opt/reeknee/current`. Service-writable directory: `/var/lib/reeknee`.
- Runtime configuration: `/etc/reeknee/preview.env`. Hive key file: `/etc/reeknee/hive-key`. These remain outside source and release trees.
- Caddy fragment: `/etc/caddy/reeknee.caddy`, imported by the existing configuration and proxying to `127.0.0.1:3100`.
- Templates/bootstrap are in `infrastructure/`. The existing Node runtime is `/opt/codeg-hive/node-v22.23.4-linux-arm64/bin`. Preserve the unrelated `codeg`, `hive-gateway` and Caddy services.

Restart only ReeKnee's API/worker when required. The previous release passed restart-persistence checks for sessions, concerns and follow-ups. Migrations 1–5 are installed; local migration tests and remote record-preservation checks passed. Repeat preservation checks for future upgrades.

The previous release used about 107 MB API and 79 MB worker, approximately 178 MiB combined, with 6,157 MiB available RAM and 34 GiB remaining disk. These historical observations are not v0.2 capacity guarantees.

## Credential and data boundary

Only the server uses the Hive key. Provider keys, database credentials and preview codes must not enter `EXPO_PUBLIC_*` variables, mobile bundles, source control or ordinary logs. Brave has no configured key; Europe PMC and bounded public-reference discovery can still run. Send general research topics, not personal records or transcripts. Real patient data remains out of scope pending applicable agreements and clinical readiness.

Community aliases are separate from recovery profiles. The agent can read community content only on explicit request and cannot publish it. Only user-submitted posts/comments are shared; private chats, plans and concerns are not automatically added.

## Historical v0.2 pre-migration backup

The historical v0.2 pre-upgrade off-VM backup is `/Users/jangs/.config/reeknee/backups/20261112T182058-b23a2d5f.pgdump.aesgcm`, encrypted with AES-256-GCM. Its separate local key file is `/Users/jangs/.config/reeknee/backup-encryption-key`. Keep the key private and available for recovery; the encrypted backup cannot be recovered without it.

A disposable local restore verified 14 public tables from the old schema before v0.2 migration. This is a pre-upgrade recovery point, not a restore test of the new conversations/reminders/community schema. Automated scheduling, retention, monitored failures and recurring restore drills are not configured or claimed.

`infrastructure/backup-preview.py` creates an encrypted backup and disposable restore check by default. `--restore-check <encrypted-backup-file>` checks an existing backup. Never restore over the live preview database as a verification step. Consult the helper's arguments and credential setup before running it.

## Community moderation

Reports immediately hide the target post/comment pending review. Users can change only their own content and can block other members. The operator CLI is `apps/api/scripts/moderate-community.ts`; it requires `DATABASE_URL` explicitly set for the intended environment and does not choose a default database.

Run with `pnpm exec tsx` and one of these argument forms:

```text
apps/api/scripts/moderate-community.ts list
apps/api/scripts/moderate-community.ts approve post <id> <reason>
apps/api/scripts/moderate-community.ts remove comment <id> <reason>
```

Both decisions accept `post` or `comment` and record a private audit. There is no HTTP administrator route or agent moderation tool. Pending items/report reasons are sensitive operator output and must not be published. A working CLI does not imply a staffed moderation service.

## Packaging and current verification

Run `pnpm build:web`, then `python3 infrastructure/package-preview.py /private/tmp/reeknee-preview-release.tar.gz`. The packager preserves the complete Expo export, including nested font assets, excludes external dependency directories and scans for configured private credentials. Stage credentials separately from the archive.

The final full workspace typecheck and all 120 automated tests passed. Web and Android/iOS JavaScript exports passed; the web bundle is `index-35e40f74dece7b996417758e86d5c62a.js`. Local and deployed 390px flows passed. The exact apple timer/task/reuse sequence, partial-save recovery, source-backed research, scheduled delivery, progress and export were verified. All 25 pre-upgrade message/plan/reminder records retained identical fingerprints. Migrations 1–5 are installed; already-current startup skips DDL to avoid blocking live requests.

Delivery remains in-app only. The calendar displays contributions in the account timezone; streaks count logged completion days, not adherence or automatic rest-day credit. Reminder check-ins retain their original local date and configured timezone; cross-zone display projection does not rewrite those records. Voice playback uses available OS voices/rate settings, with no guaranteed neural voice. Native binaries, physical-device behavior, clinical readiness and provider data agreements remain outstanding. See `BUILD_STATUS.md` for the full record.

## Current recovery point

The current post-release backup is `/Users/jangs/.config/reeknee/backups/20261113T095608-d270ec79.pgdump.aesgcm`, created after v0.4 cloud QA cleanup. It restored successfully with 27 public tables. The v0.3 post-release backup remains preserved at `/Users/jangs/.config/reeknee/backups/20261112T213332-32e1ec6b.pgdump.aesgcm`. The v0.3 pre-upgrade backup is `/Users/jangs/.config/reeknee/backups/20261112T194212-6a6c6d4a.pgdump.aesgcm`, also restore-verified. These recovery points and the separate encryption key remain private on this Mac. Backups are manual; automatic scheduling and retention are not configured.

`infrastructure/smoke-preview.py` creates and deletes one isolated synthetic account, makes one live AI research call, checks streaming/replay and schedules one private in-app reminder. It publishes no community content. Run it deliberately because it consumes the configured AI provider quota. The deployed v0.3 API and worker together used about 187 MiB at the final check; this is not a concurrency guarantee.

## Clerk authentication staging (2026-11-13)

Production Clerk resources and integration code are prepared, but account sign-in remains disabled because FAPI/Account Portal/email DNS is unverified. Keep `AUTH_MODE=preview` and `EXPO_PUBLIC_AUTH_MODE=preview` until activation verification succeeds. The server has a private `/etc/reeknee/clerk-secret-key` and dormant `/etc/reeknee/clerk-pending.env` (root:reeknee, 0640). The latter is not loaded by any service. Local credential files are owner-only under `~/.config/reeknee/clerk/`; no secret belongs in a release archive.

The pre-authentication-upgrade encrypted backup is `/Users/jangs/.config/reeknee/backups/20261113T095016-ddf14401.pgdump.aesgcm`; restoration verified 26 public tables. Follow `AUTHENTICATION.md` for issuer/origin configuration, explicit preview import, webhook verification, provider deletion retries and native prerequisites.

The v0.4 preview release is `/opt/reeknee/releases/20261113T095501Z`. Migrations 1–7 are installed; the existing 25 message/plan/reminder records were fingerprint-verified unchanged. Cloud auth/create/save/reload/export/delete and HTML/JavaScript/font byte matching passed. API and worker together used about 209 MiB at verification; no concurrency capacity claim is made.
