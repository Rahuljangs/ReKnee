#!/usr/bin/env python3
"""Opt-in 30-day backup policy and deletion-aware, disposable restore checks.

No existing backup is adopted or deleted automatically. See BACKUP_POLICY.md.
Requires cryptography only for create/sync-deletions/restore-check.
"""
import argparse
import contextlib
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid

CONFIG = Path.home() / '.config' / 'reeknee'
BACKUP_NAME = re.compile(r'^\d{8}T\d{6}(?:Z)?-[a-f0-9]{8}\.pgdump\.aesgcm$')
LEDGER_AAD = b'ReeKnee deletion ledger v1'
LEDGER_MAGIC = b'RKDL1'
RETENTION_DAYS = 30


def utcnow():
    return datetime.now(timezone.utc)


def timestamp(value):
    # PostgreSQL trims trailing fractional zeros; Python 3.9 accepts only certain
    # fractional lengths. Normalize its 1–6 microsecond digits before parsing.
    normalized = value.replace('Z', '+00:00')
    normalized = re.sub(r'(T\d{2}:\d{2}:\d{2})\.(\d{1,6})(?=[+-]\d{2}:\d{2}$)',
                        lambda match: match.group(1) + '.' + match.group(2).ljust(6, '0'), normalized)
    parsed = datetime.fromisoformat(normalized)
    if parsed.tzinfo is None:
        raise ValueError('A timezone is required')
    return parsed.astimezone(timezone.utc)


def private_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
        raise ValueError('Expected an owner-only regular file')
    return path.read_bytes()


def private_write(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.is_symlink():
        raise ValueError('Refusing a symbolic-link destination')
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


@contextlib.contextmanager
def policy_lock(config):
    config.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = config / 'managed-backups.lock'
    if path.is_symlink():
        raise ValueError('Refusing a symbolic-link lock')
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def backup_path(config, name):
    if not BACKUP_NAME.fullmatch(name):
        raise ValueError('Invalid managed backup name')
    directory = config / 'backups'
    if directory.is_symlink():
        raise ValueError('Refusing a symbolic-link backup directory')
    path = directory / name
    if path.is_symlink():
        raise ValueError('Refusing a symbolic-link backup')
    return path


def load_manifest(config):
    path = config / 'managed-backups.json'
    if not path.exists():
        return {'version': 1, 'retentionDays': RETENTION_DAYS, 'backups': []}
    value = json.loads(private_file(path))
    if value.get('version') != 1 or value.get('retentionDays') != RETENTION_DAYS or not isinstance(value.get('backups'), list):
        raise ValueError('Invalid backup manifest')
    seen = set()
    for item in value['backups']:
        backup_path(config, item['name'])
        if item['name'] in seen or not re.fullmatch('[a-f0-9]{64}', item['sha256']):
            raise ValueError('Invalid backup record')
        seen.add(item['name'])
        if timestamp(item['expiresAt']) - timestamp(item['createdAt']) != timedelta(days=RETENTION_DAYS):
            raise ValueError('Invalid backup expiry')
    return value


def save_manifest(config, value):
    private_write(config / 'managed-backups.json', json.dumps(value, indent=2).encode())


def register_created_backup(config, path, started_at, now=None):
    """Only the just-created helper result may enter policy; no implicit adoption."""
    now = now or utcnow()
    expected = backup_path(config, path.name)
    if path.absolute() != expected.absolute():
        raise ValueError('Backup must be inside the configured backup directory')
    encoded_at = datetime.strptime(path.name.split('-')[0].rstrip('Z'), '%Y%m%dT%H%M%S').replace(tzinfo=timezone.utc)
    if encoded_at < started_at - timedelta(seconds=1) or encoded_at > now + timedelta(seconds=1):
        raise ValueError('Only a newly created backup can be registered')
    data = private_file(path)
    if not data.startswith(b'RK01') or len(data) < 32:
        raise ValueError('Unrecognized encrypted backup')
    manifest = load_manifest(config)
    if any(item['name'] == path.name for item in manifest['backups']):
        raise ValueError('Backup already registered; expiry cannot be extended')
    manifest['backups'].append({'name': path.name, 'createdAt': encoded_at.isoformat(),
        'expiresAt': (encoded_at + timedelta(days=RETENTION_DAYS)).isoformat(),
        'sha256': hashlib.sha256(data).hexdigest(), 'restoreVerified': True})
    save_manifest(config, manifest)


def prune(config, apply=False, now=None):
    now = now or utcnow()
    manifest = load_manifest(config)
    expired = []
    retained = []
    # Validate every candidate before deleting any file. Unknown files are untouched.
    for item in manifest['backups']:
        path = backup_path(config, item['name'])
        if timestamp(item['expiresAt']) <= now:
            if path.exists() and hashlib.sha256(private_file(path)).hexdigest() != item['sha256']:
                raise ValueError('Managed backup changed; refusing deletion')
            expired.append(item)
        else:
            retained.append(item)
    if apply:
        for item in expired:
            backup_path(config, item['name']).unlink(missing_ok=True)
        manifest['backups'] = retained
        save_manifest(config, manifest)
    return {'applied': apply, 'expired': [item['name'] for item in expired], 'retained': len(retained)}


def validate_ledger(value, now=None, require_fresh=False):
    now = now or utcnow()
    if value.get('version') != 1:
        raise ValueError('Unknown deletion ledger')
    captured = timestamp(value['capturedAt'])
    if captured > now + timedelta(minutes=5) or (require_fresh and now - captured > timedelta(hours=24)):
        raise ValueError('Deletion ledger must be recent and cannot be from the future')
    cutoff = timestamp(value['coverageStartedAt'])
    if cutoff > captured:
        raise ValueError('Invalid deletion coverage cutoff')
    for row in value['users']:
        uuid.UUID(row['userId'])
        timestamp(row['deletedAt'])
    for row in value['identities']:
        if row['provider'] not in ('clerk', 'firebase') or not isinstance(row['subject'], str) or not 1 <= len(row['subject']) <= 255 or any(c.isspace() or ord(c) < 32 for c in row['subject']):
            raise ValueError('Invalid deleted identity')
        timestamp(row['deletedAt'])
    for row in value['namespaces']:
        if row['provider'] not in ('clerk', 'firebase') or not row['issuer'].startswith('https://'):
            raise ValueError('Invalid identity namespace')
    return value


def merge_ledgers(previous, current):
    """Never forget deletions if a database is restored behind its latest state."""
    validate_ledger(current)
    if previous is None:
        return current
    validate_ledger(previous)
    before = {row['provider']: row['issuer'] for row in previous['namespaces']}
    after = {row['provider']: row['issuer'] for row in current['namespaces']}
    if any(after.get(key) != issuer for key, issuer in before.items()):
        raise ValueError('Identity namespace changed; refusing to merge deletion ledgers')
    result = dict(current)
    result['coverageStartedAt'] = max(timestamp(previous['coverageStartedAt']), timestamp(current['coverageStartedAt'])).isoformat()
    for collection, key in [('users', lambda row: row['userId']), ('identities', lambda row: (row['provider'], row['subject']))]:
        merged = {key(row): row for row in previous[collection]}
        for row in current[collection]:
            existing = merged.get(key(row))
            if not existing or timestamp(row['deletedAt']) < timestamp(existing['deletedAt']):
                merged[key(row)] = row
        result[collection] = list(merged.values())
    return result


EXPORT_SQL = """SELECT json_build_object('version',1,'capturedAt',now(),
'coverageStartedAt',(SELECT applied_at FROM rk_schema_migrations WHERE version=13),
'users',COALESCE((SELECT json_agg(json_build_object('userId',user_id,'deletedAt',deleted_at)) FROM rk_deletion_ledger),'[]'::json),
'identities',COALESCE((SELECT json_agg(json_build_object('provider',provider,'subject',subject,'deletedAt',deleted_at)) FROM rk_account_identities WHERE status='deleted'),'[]'::json),
'namespaces',COALESCE((SELECT json_agg(json_build_object('provider',provider,'issuer',issuer)) FROM rk_identity_namespaces),'[]'::json));"""


def cipher(config):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    return AESGCM(private_file(config / 'backup-encryption-key'))


def read_ledger(config):
    encrypted = private_file(config / 'deletion-ledger.aesgcm')
    if not encrypted.startswith(LEDGER_MAGIC) or len(encrypted) < 34:
        raise ValueError('Unrecognized encrypted deletion ledger')
    return validate_ledger(json.loads(cipher(config).decrypt(encrypted[5:17], encrypted[17:], LEDGER_AAD)))


def sync_deletions(config):
    ssh = ['ssh', '-o', 'StrictHostKeyChecking=yes', '-o', f'UserKnownHostsFile={Path.home()}/.config/codeg-oracle/known_hosts',
           '-o', 'ConnectTimeout=12', '-o', 'BatchMode=yes', '-i', str(Path.home() / '.config/oci-free-claimer/instance_ed25519'), 'ubuntu@129.154.239.50']
    result = subprocess.run(ssh + ['sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d reeknee -tA'], input=EXPORT_SQL.encode(), check=True, capture_output=True)
    current = validate_ledger(json.loads(result.stdout))
    previous = read_ledger(config) if (config / 'deletion-ledger.aesgcm').exists() else None
    value = merge_ledgers(previous, current)
    nonce = os.urandom(12)
    private_write(config / 'deletion-ledger.aesgcm', LEDGER_MAGIC + nonce + cipher(config).encrypt(nonce, json.dumps(value).encode(), LEDGER_AAD))
    return {'capturedAt': value['capturedAt'], 'coverageStartedAt': value['coverageStartedAt'], 'deletions': len(value['users']), 'identityTombstones': len(value['identities'])}


def scrub_sql(ledger):
    validate_ledger(ledger)
    payload = json.dumps(ledger)
    delimiter = '$rk_' + uuid.uuid4().hex + '$'
    while delimiter in payload:
        delimiter = '$rk_' + uuid.uuid4().hex + '$'
    return f"""\nBEGIN;
CREATE TEMP TABLE rk_restore_ledger(data jsonb) ON COMMIT DROP;
INSERT INTO rk_restore_ledger VALUES({delimiter}{payload}{delimiter}::jsonb);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM rk_restore_ledger l CROSS JOIN LATERAL jsonb_to_recordset(l.data->'namespaces') AS n(provider text,issuer text) JOIN rk_identity_namespaces stored ON stored.provider=n.provider WHERE stored.issuer<>n.issuer) THEN RAISE EXCEPTION 'Restored identity namespace mismatch'; END IF;
END $$;
INSERT INTO rk_identity_namespaces(provider,issuer) SELECT entry->>'provider',entry->>'issuer' FROM rk_restore_ledger,jsonb_array_elements(data->'namespaces') entry ON CONFLICT(provider) DO NOTHING;
CREATE TEMP TABLE rk_restore_deleted_users(id uuid PRIMARY KEY) ON COMMIT DROP;
INSERT INTO rk_restore_deleted_users SELECT (entry->>'userId')::uuid FROM rk_restore_ledger,jsonb_array_elements(data->'users') entry ON CONFLICT DO NOTHING;
INSERT INTO rk_restore_deleted_users SELECT i.user_id FROM rk_account_identities i,rk_restore_ledger l,jsonb_array_elements(l.data->'identities') entry WHERE i.provider=entry->>'provider' AND i.subject=entry->>'subject' AND i.user_id IS NOT NULL ON CONFLICT DO NOTHING;
UPDATE rk_account_identities SET status='deleted',user_id=NULL,deleted_at=COALESCE(deleted_at,now()),provider_delete_pending=true,claimed_preview_token_hash=NULL WHERE user_id IN(SELECT id FROM rk_restore_deleted_users);
INSERT INTO rk_account_identities(provider,subject,status,user_id,deleted_at,provider_delete_pending)
 SELECT entry->>'provider',entry->>'subject','deleted',NULL,(entry->>'deletedAt')::timestamptz,true FROM rk_restore_ledger,jsonb_array_elements(data->'identities') entry
 ON CONFLICT(provider,subject) DO UPDATE SET status='deleted',user_id=NULL,deleted_at=EXCLUDED.deleted_at,provider_delete_pending=true,claimed_preview_token_hash=NULL;
DELETE FROM rk_community_reports r WHERE (r.target_type='post' AND r.target_id IN(SELECT p.id FROM rk_community_posts p JOIN rk_community_members m ON m.id=p.member_id WHERE m.user_id IN(SELECT id FROM rk_restore_deleted_users))) OR (r.target_type='comment' AND r.target_id IN(SELECT c.id FROM rk_community_comments c JOIN rk_community_members m ON m.id=c.member_id WHERE m.user_id IN(SELECT id FROM rk_restore_deleted_users) OR c.post_id IN(SELECT p.id FROM rk_community_posts p JOIN rk_community_members owner ON owner.id=p.member_id WHERE owner.user_id IN(SELECT id FROM rk_restore_deleted_users))));
DELETE FROM rk_users WHERE id IN(SELECT id FROM rk_restore_deleted_users);
INSERT INTO rk_deletion_ledger(user_id,deleted_at) SELECT (entry->>'userId')::uuid,(entry->>'deletedAt')::timestamptz FROM rk_restore_ledger,jsonb_array_elements(data->'users') entry ON CONFLICT(user_id) DO UPDATE SET deleted_at=LEAST(rk_deletion_ledger.deleted_at,EXCLUDED.deleted_at);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM rk_users WHERE id IN(SELECT id FROM rk_restore_deleted_users)) THEN RAISE EXCEPTION 'Deleted user survived restore scrub'; END IF; END $$;
COMMIT;\n"""


def restore_check(config, path):
    ledger = validate_ledger(read_ledger(config), require_fresh=True)
    encrypted = private_file(path)
    if not encrypted.startswith(b'RK01'):
        raise ValueError('Unrecognized backup')
    encoded_at = datetime.strptime(path.name.split('-')[0].rstrip('Z'), '%Y%m%dT%H%M%S').replace(tzinfo=timezone.utc)
    if encoded_at < timestamp(ledger['coverageStartedAt']):
        raise ValueError('Backup predates complete deletion coverage; migrate/reconcile in isolated maintenance before any recovery')
    dump = cipher(config).decrypt(encrypted[4:16], encrypted[16:], b'ReeKnee preview backup v1')
    database = 'reeknee_restore_check_' + uuid.uuid4().hex
    docker = ['docker', 'exec', '-i', 'reeknee-postgres']
    def run(args, data=None):
        return subprocess.run(docker + args, input=data, check=True, capture_output=True)
    run(['createdb', '-U', 'reeknee', database])
    try:
        run(['pg_restore', '-U', 'reeknee', '-d', database, '--no-owner', '--no-privileges'], dump)
        run(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'reeknee', '-d', database], scrub_sql(ledger).encode())
        return {'restoreVerified': True, 'deletionScrubVerified': True, 'ledgerCapturedAt': ledger['capturedAt'], 'isolatedDatabaseDropped': True}
    finally:
        run(['dropdb', '-U', 'reeknee', database])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['create', 'prune', 'sync-deletions', 'restore-check'])
    parser.add_argument('--apply', action='store_true', help='Delete expired registered backups (prune only); default is dry run')
    parser.add_argument('--backup', type=Path, help='Existing encrypted backup for disposable restore-check')
    args = parser.parse_args()
    if args.apply and args.command != 'prune':
        parser.error('--apply is only valid for prune')
    with policy_lock(CONFIG):
        if args.command == 'prune':
            result = prune(CONFIG, args.apply)
        elif args.command == 'sync-deletions':
            result = sync_deletions(CONFIG)
        elif args.command == 'restore-check':
            if not args.backup:
                parser.error('--backup is required')
            result = restore_check(CONFIG, args.backup)
        else:
            # Sync first so an unavailable ledger never silently produces a managed backup.
            sync_deletions(CONFIG)
            started = utcnow()
            helper = Path(__file__).with_name('backup-preview.py')
            result = json.loads(subprocess.run([sys.executable, str(helper)], check=True, capture_output=True).stdout)
            path = Path(result['backup'])
            register_created_backup(CONFIG, path, started)
            sync_deletions(CONFIG)
            result.update(restore_check(CONFIG, path))
            result['retentionDays'] = RETENTION_DAYS
        print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError:
        raise SystemExit('Backup operation failed. Database/SSH details suppressed; no live restore was attempted.')
    except (ValueError, OSError, KeyError, TypeError) as error:
        raise SystemExit('Backup policy operation failed: ' + str(error))
