# Private preview operations

The synthetic-data preview is available at [ReeKnee](https://reeknee.129-154-239-50.sslip.io). The local access-code file is `/Users/jangs/.config/reeknee/preview-access-code`. Do not copy its contents into source, logs, screenshots or documentation.

## Services and paths

- `reeknee-api.service` serves the API and exported web app on loopback port 3100. `reeknee-worker.service` runs durable follow-ups through pg-boss. Both run as the unprivileged `reeknee` user and use private PostgreSQL.
- Source staging: `/srv/codeg/projects/reeknee`. Runtime releases: `/opt/reeknee/releases`. Active release link: `/opt/reeknee/current`. Service-writable application directory: `/var/lib/reeknee`.
- Runtime configuration: `/etc/reeknee/preview.env`. Hive credential file: `/etc/reeknee/hive-key`. These files are outside the coding workspace and runtime release trees; service templates load the environment file without exposing it to the browser.
- Caddy fragment: `/etc/caddy/reeknee.caddy`, imported by the existing Caddy configuration. It proxies the preview hostname to `127.0.0.1:3100`.
- Service templates and deployment bootstrap are in `infrastructure/`. The existing Node runtime is `/opt/codeg-hive/node-v22.23.4-linux-arm64/bin`; deployment must preserve the unrelated `codeg`, `hive-gateway` and Caddy services.

Operational changes should target ReeKnee's API and worker explicitly. Restart persistence was verified by restarting only those two services; sessions, corrected concerns and scheduled follow-ups survived. The existing services remained active.

At verification, the API used about 107 MB and the worker 79 MB, approximately 178 MiB combined. The VM had 6,157 MiB available RAM and 34 GiB remaining disk space. These figures are a point-in-time observation, not a capacity or load guarantee.

## Credential boundary

Only the server uses the Hive credential. Provider keys, database credentials and preview codes must not enter `EXPO_PUBLIC_*` variables, mobile bundles, source control or ordinary logs. The Brave adapter has no configured search key and reports that state explicitly. Real patient data remains out of scope pending applicable provider agreements and clinical readiness review.

## Verified backup and restore

One off-VM backup is stored at `/Users/jangs/.config/reeknee/backups/20261112T172836Z.pgdump.aesgcm`. It uses AES-256-GCM encryption. Its separate local encryption-key file is `/Users/jangs/.config/reeknee/backup-encryption-key`; keep that key private and available for recovery. An encrypted backup cannot be recovered without its key.

The backup was decrypted and restored into a disposable local PostgreSQL database. Verification found 14 public-schema tables, after which the temporary database was removed. This proves one successful backup/restore exercise. Automated backup scheduling, retention, monitored failures and recurring restore drills are not configured or claimed.

The reusable helper is `infrastructure/backup-preview.py`. Its default operation creates an encrypted backup and runs a disposable restore check. `--restore-check <encrypted-backup-file>` checks an existing backup. It must not restore over the live preview database. Consult the helper's arguments and local credential setup before running it.

## Packaging and current verification

Run `pnpm build:web`, then `python3 infrastructure/package-preview.py /private/tmp/reeknee-preview-release.tar.gz`. The packager preserves the entire Expo export, including nested font assets, excludes dependency directories outside the export, and scans for the configured private credentials. The bootstrap must receive only this source archive, with credentials staged separately.

The session-boundary correction, final web deployment and final browser QA passed. Public HTML, JavaScript and fonts matched the export. Logout/new-session isolation, masked code entry, icons and desktop/phone layouts were verified. Native binaries and physical-device testing remain outstanding. Device push delivery is not implemented; the verified follow-up channel is an in-app notification. See `BUILD_STATUS.md` for the complete release gates.
