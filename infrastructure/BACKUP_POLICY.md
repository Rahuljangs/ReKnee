# Managed backup policy and deletion-aware recovery

Implemented and installed 13 November 2026. The nightly LaunchAgent is loaded and its first real run passed; see the measured record below. Historical backup files have not been adopted, modified or deleted. `backup-preview.py` remains unchanged.

## Retention scope

`managed-backups.py create` calls the existing pinned-SSH backup helper, records **only its newly created encrypted backup**, and assigns an immutable expiry 30 days after creation. The private manifest is `~/.config/reeknee/managed-backups.json`. Duplicate registration cannot extend expiry. Only registered, expired files with the expected digest and owner-only permissions are eligible for pruning. Unknown old backups, changed files, links and traversal paths are not deleted.

Run with a Python environment providing `cryptography`, the existing Docker `reeknee-postgres` container, the pinned SSH key/host-key setup, and working VM ingress. Do not put credentials in CLI arguments or shell history.

```sh
# New backup, normal restore check, deletion-ledger synchronization and scrub check
python infrastructure/managed-backups.py create

# Review expiry candidates; this does not delete anything
python infrastructure/managed-backups.py prune

# Explicitly enforce expiry for registered backups only
python infrastructure/managed-backups.py prune --apply

# Refresh the small encrypted deletion ledger independently of a full backup
python infrastructure/managed-backups.py sync-deletions

# Test an existing post-migration-13 backup in a disposable local database
python infrastructure/managed-backups.py restore-check --backup /absolute/path/to/backup.pgdump.aesgcm
```

The 30-day deadline is enforced **when prune runs**. A nightly Mac job can expire files up to roughly one additional day later while the machine is available; a sleeping/offline Mac, unavailable Docker, ingress failure or broken scheduler can delay runs. The installed job has passed its initial run; continued scheduled operation still depends on the Mac being available. Do not promise deadline-guaranteed expiry or continuous monitoring. Monitor the last successful backup, ledger capture and pruning separately. The reviewed nightly flow prunes only after a new verified backup succeeds; repeated backup failures therefore require operator attention and separate explicit pruning to avoid extending retention indefinitely.

The `com.reeknee.managed-backup.plist.example` LaunchAgent is prepared for 03:20 local time on this Mac, using `/opt/homebrew/bin/docker` through an explicit PATH. The source template was reviewed and installed at `~/Library/LaunchAgents/com.reeknee.managed-backup.plist`; source changes do not automatically update that installed copy. Copy `run-managed-backup.py`, `managed-backups.py` and `backup-preview.py` together into `~/.local/share/reeknee-backup` so a launchd job does not need Documents-folder access. The runner uses the existing OCI Python environment, `~/.config/oci-free-claimer/oci-config`, and the operator's verified `~/.config/reeknee/backup-target.json` (all private credential/config files must be owner-only). Its default invocation checks local target configuration without networking; `--run` explicitly performs work.

The runner verifies the exact running `always-free-arm` instance, A1 shape, region, attached public IP, NSG and VCN; recovers pending owned-rule cleanup; checks the existing Docker/PostgreSQL container; then determines this Mac's public IPv4 using two HTTPS services that must agree. It borrows an existing exact `/32` TCP22 rule without ownership or removal, or persists a unique ownership marker before creating one exact rule. It creates/verifies a managed backup, prunes registered expired backups only after success, and removes only its own still-matching rule IDs in `finally`. A changed rule or ambiguous lost creation response stays journaled and fails closed for operator inspection. It never creates an instance, alters other rules, or restores to the VM.

`backup-owned-ingress.json` preserves pending cleanup and `backup-last-status.json` records sanitized outcome/counts, both mode 0600. No IDs, health content or child error bodies are logged. An exclusive nonblocking lock prevents overlapping runs, subprocess timeouts kill the child process group, and a 600-second overall deadline leaves durable cleanup state if it cannot safely finish. Inspect `cleanupPending` immediately after any failure; sleeping/offline Macs cannot promise immediate ingress cleanup after a hard power loss. No paid storage or new server is required, but this Mac remains the only configured off-VM destination.

## Deletion journal

Domain migration 13 records the user UUID and deletion timestamp transactionally whenever an account is erased. The ledger has no foreign key to the erased user. Provider identity tombstones also survive. The managed helper exports both plus exact provider issuers into `~/.config/reeknee/deletion-ledger.aesgcm`, using AES-256-GCM and the existing owner-only `backup-encryption-key`, with a distinct authenticated format/context. It never writes plaintext identities to disk or stdout. Its output contains counts and timestamps only.

The encrypted journal is merged monotonically: missing deletions in a later source cannot undo a recorded deletion. Changing an established provider issuer rejects the merge. Keep the journal separate from historical dumps and preserve its latest copy through any rollback. It is not pruned with account-data backups because its purpose is preventing resurrection. It contains identifiers and deletion times, not chats or health details; its own retention still needs a documented operator lifecycle before public launch.

Pre-migration-13 preview deletions cannot be reconstructed from the current database. Existing authenticated tombstones help with linked accounts but do not reconstruct every anonymous preview deletion. The automated restore check therefore refuses backups older than the migration-13 coverage cutoff. Historical backups require isolated migration/reconciliation or explicit retirement before production recovery; do not bypass the cutoff and call the result safe.

## Restore gate

The command restores **only into a fresh `reeknee_restore_check_<random>` local database**, applies the journal in a transaction, checks that deleted users are absent, then drops the database. It never restores into the VM, reopens traffic or calls an identity provider. Provider deletion remains queued after replay so the normal worker can idempotently finish it.

For an actual disaster recovery, stop API/worker writes and traffic, obtain the latest journal from the authoritative pre-restore system, and preserve it off-VM. Restore and migrate into isolated maintenance infrastructure, verify issuer namespaces, replay the journal with the same scrub logic, verify account isolation/deletions and revoke/reconcile restored sessions before reopening. The CLI deliberately does not provide a live restore command.

The 24-hour freshness check is an additional guard, **not proof that no deletion happened after capture**. If the live database is lost and the latest off-VM journal predates possible accepted deletions, keep traffic closed until those deletions are reconciled. A nightly export alone has a data-loss window. A future continuously replicated deletion journal or synchronous off-VM receipt is needed to eliminate that window. Do not present this implementation as zero-loss disaster recovery.

## Verification

```sh
RK_TEST_POSTGRES=1 python3 -m unittest discover -s infrastructure -p test_managed_backups.py -v
python3 -m unittest discover -s infrastructure -p test_backup_runner.py -v
```

Tests use temporary files and a disposable local database. They verify exact expiry, dry run, explicit pruning, exclusion of historical files, hash/permission/path checks, unchanged expiry on retries, monotonic deletion merge, namespace pinning, journal age, idempotent database scrub, removal of orphaned community reports and preservation of another user's data. They never act on existing backups or live user records.

## Installed verification record

On 13 November 2026, a direct managed backup produced a 308,532-byte encrypted dump, restored 33 public relations (32 tables and one compatibility view) and passed the deletion scrub. A second independent restore-check of that file passed. Installed copies of all three scripts are under `~/.local/share/reeknee-backup`; the 03:20 local LaunchAgent uses the existing OCI Python and explicit Docker PATH.

An actual `launchctl kickstart` completed at 13:00:46 UTC in 7.1 seconds, exit code 0. Status reported `backupCreated: true`, `pruneApplied: true`, `expiredBackups: 0`, `cleanupPending: false`. That run registered `20261113T130044-c47351e5.pgdump.aesgcm`, expiry 13 December 2026 at 13:00:44 UTC. The current exact SSH ingress rule was borrowed; the complete NSG rule digest before/after was identical. No owned ingress journal remained. Journal/status permissions are 0600 and the runner stderr log was empty.

A later normal runner completed in 7.4 seconds after native fixture cleanup and registered `20261113T155246-afc8f53a.pgdump.aesgcm`: 346,116 encrypted bytes, SHA-256 `6e89c992bfd7962835568b1a1fdc3364175fb6cc9fce21cb28d895a762d09e25`, expiry `2026-12-13T15:52:46Z`. Restore and deletion scrub passed; archive metadata confirms 33 public relations (32 tables and one compatibility view). The deletion journal was refreshed at `2026-11-13T15:52:47.177154Z`. This run acquired and removed its own temporary ingress rule. Independent read-only OCI verification found zero root-task/backup-owned rules and no ownership journal remaining. Receipt: `artifacts/qa/final-backup-cleanup.json`.

These are manually triggered executions of the installed scheduled job, including both borrowed-rule and owned-rule success paths. The first unattended 03:20 occurrence has not yet been observed; failure cases remain covered by the mocked tests. Inspect `backup-last-status.json` after scheduled runs and investigate any stale status or pending cleanup.

Following the final native recheck account deletion, the latest normal runner completed in 7.7 seconds and registered `20261113T171620-e01bacff.pgdump.aesgcm`: 364,099 encrypted bytes, SHA-256 `c30b17e7352a017b466fbcd0f527f97f6ddbf497acde773c5540aeb20da96bb4`, expiry `2026-12-13T17:16:20Z`. Restore/deletion scrub passed for 32 tables and one compatibility view (33 public relations). The journal capture at `2026-11-13T17:16:21.314074Z` followed fixture deletion at 17:15:42.636 UTC. Independent read-only OCI verification at 17:17:14 UTC found no root-task/backup-owned ingress rule or ownership journal. Receipt: `artifacts/qa/final-backup-cleanup-20261113T171620Z.json`. Earlier backup/verification records remain preserved.
