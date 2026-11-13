"""Zero-network policy tests. -- PostgreSQL scrub integration is opt-in via RK_TEST_POSTGRES=1."""
from datetime import datetime, timedelta, timezone
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import uuid

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.exceptions import InvalidTag
except ImportError:
    AESGCM = None

spec = importlib.util.spec_from_file_location('managed_backups', Path(__file__).with_name('managed-backups.py'))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.config = Path(self.temp.name)
        self.now = datetime(2026, 11, 13, 12, tzinfo=timezone.utc)
        self.path = self.config / 'backups' / '20261113T120000-deadbeef.pgdump.aesgcm'
        policy.private_write(self.path, b'RK01' + b'0' * 40)

    def register(self):
        policy.register_created_backup(self.config, self.path, self.now, self.now)

    def test_expiry_is_exactly_30_days_and_dry_run_does_not_delete(self):
        self.register()
        self.assertEqual(policy.prune(self.config, now=self.now + timedelta(days=30, seconds=-1))['expired'], [])
        self.assertEqual(policy.prune(self.config, now=self.now + timedelta(days=30))['expired'], [self.path.name])
        self.assertTrue(self.path.exists())

    def test_apply_only_deletes_registered_expired_files(self):
        self.register()
        old = self.path.with_name('20260101T000000-00000000.pgdump.aesgcm')
        policy.private_write(old, b'RK01' + b'1' * 40)
        policy.prune(self.config, apply=True, now=self.now + timedelta(days=30))
        self.assertFalse(self.path.exists())
        self.assertTrue(old.exists())
        self.assertEqual(policy.load_manifest(self.config)['backups'], [])

    def test_changed_backup_refuses_deletion(self):
        self.register()
        policy.private_write(self.path, b'RK01' + b'changed' * 10)
        with self.assertRaisesRegex(ValueError, 'changed'):
            policy.prune(self.config, apply=True, now=self.now + timedelta(days=31))
        self.assertTrue(self.path.exists())

    def test_registration_cannot_adopt_old_or_extend_expiry(self):
        with self.assertRaisesRegex(ValueError, 'newly'):
            policy.register_created_backup(self.config, self.path, self.now + timedelta(days=1), self.now + timedelta(days=1))
        self.register()
        with self.assertRaisesRegex(ValueError, 'already'):
            self.register()

    def test_symlinks_and_traversal_are_rejected(self):
        with self.assertRaises(ValueError):
            policy.backup_path(self.config, '../key')
        target = self.config / 'safe'
        policy.private_write(target, b'RK01' + b'x' * 40)
        self.path.unlink()
        self.path.symlink_to(target)
        with self.assertRaises(ValueError):
            self.register()
        self.assertTrue(target.exists())

    def test_manifest_expiry_tampering_is_rejected(self):
        self.register()
        manifest = policy.load_manifest(self.config)
        manifest['backups'][0]['expiresAt'] = self.now.isoformat()
        policy.save_manifest(self.config, manifest)
        with self.assertRaisesRegex(ValueError, 'expiry'):
            policy.prune(self.config, apply=True, now=self.now)

    def test_missing_expired_file_is_idempotent(self):
        self.register()
        self.path.unlink()
        policy.prune(self.config, apply=True, now=self.now + timedelta(days=31))
        self.assertEqual(policy.prune(self.config, apply=True, now=self.now + timedelta(days=31))['expired'], [])


def ledger():
    now = policy.utcnow()
    return {'version': 1, 'capturedAt': now.isoformat(), 'coverageStartedAt': (now - timedelta(days=1)).isoformat(),
            'users': [], 'identities': [], 'namespaces': [{'provider': 'firebase', 'issuer': 'https://securetoken.google.com/reeknee'}]}


class LedgerTests(unittest.TestCase):
    def test_postgres_fractional_seconds_one_through_six_digits_with_z_and_offsets(self):
        for digits in range(1, 7):
            fraction = '531347'[:digits]
            micros = int(fraction.ljust(6, '0'))
            for suffix, offset in [('Z', 0), ('+00:00', 0), ('+05:30', 330), ('-04:00', -240)]:
                with self.subTest(digits=digits, suffix=suffix):
                    expected = datetime(2026, 11, 13, 12, 2, 20, micros,
                                        tzinfo=timezone(timedelta(minutes=offset))).astimezone(timezone.utc)
                    self.assertEqual(policy.timestamp('2026-11-13T12:02:20.' + fraction + suffix), expected)
        self.assertEqual(policy.timestamp('2026-11-13T12:02:20Z'), datetime(2026, 11, 13, 12, 2, 20, tzinfo=timezone.utc))
        with self.assertRaises(ValueError):
            policy.timestamp('2026-11-13T12:02:20.53134')

    @unittest.skipUnless(AESGCM, 'requires the configured cryptography Python environment')
    def test_encrypted_journal_roundtrip_tamper_detection_and_owner_only_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory)
            key = os.urandom(32)
            policy.private_write(config / 'backup-encryption-key', key)
            data = ledger()
            data['identities'] = [{'provider': 'firebase', 'subject': 'synthetic-only', 'deletedAt': policy.utcnow().isoformat()}]
            nonce = os.urandom(12)
            encrypted = policy.LEDGER_MAGIC + nonce + AESGCM(key).encrypt(nonce, json.dumps(data).encode(), policy.LEDGER_AAD)
            destination = config / 'deletion-ledger.aesgcm'
            policy.private_write(destination, encrypted)
            self.assertNotIn(b'synthetic-only', destination.read_bytes())
            self.assertEqual(policy.read_ledger(config), data)
            self.assertEqual(destination.stat().st_mode & 0o777, 0o600)
            policy.private_write(destination, encrypted[:-1] + bytes([encrypted[-1] ^ 1]))
            with self.assertRaises(InvalidTag):
                policy.read_ledger(config)
            destination.chmod(0o644)
            with self.assertRaisesRegex(ValueError, 'owner-only'):
                policy.read_ledger(config)

    def test_merge_never_loses_deleted_users_and_uses_earliest_deletion(self):
        before = ledger()
        identifier = str(uuid.uuid4())
        before['users'] = [{'userId': identifier, 'deletedAt': (policy.utcnow() - timedelta(hours=1)).isoformat()}]
        after = ledger()
        self.assertEqual(policy.merge_ledgers(before, after)['users'], before['users'])
        after['users'] = [{'userId': identifier, 'deletedAt': policy.utcnow().isoformat()}]
        self.assertEqual(policy.merge_ledgers(before, after)['users'], before['users'])

    def test_cross_project_merge_and_stale_or_future_journals_are_rejected(self):
        before, after = ledger(), ledger()
        after['namespaces'][0]['issuer'] = 'https://securetoken.google.com/other-project'
        with self.assertRaisesRegex(ValueError, 'namespace'):
            policy.merge_ledgers(before, after)
        before['capturedAt'] = (policy.utcnow() - timedelta(days=2)).isoformat()
        with self.assertRaisesRegex(ValueError, 'recent'):
            policy.validate_ledger(before, require_fresh=True)
        before['capturedAt'] = (policy.utcnow() + timedelta(hours=1)).isoformat()
        with self.assertRaisesRegex(ValueError, 'future'):
            policy.validate_ledger(before)

    @unittest.skipUnless(os.getenv('RK_TEST_POSTGRES') == '1', 'requires existing local reeknee-postgres container')
    def test_real_postgres_scrub_removes_deleted_data_preserves_other_users_and_replays_tombstones(self):
        database = 'reeknee_restore_check_' + uuid.uuid4().hex
        docker = ['docker', 'exec', '-i', 'reeknee-postgres']
        def run(args, sql=None):
            return subprocess.run(docker + args, input=sql.encode() if sql else None, capture_output=True, check=True).stdout
        run(['createdb', '-U', 'reeknee', database])
        self.addCleanup(lambda: run(['dropdb', '-U', 'reeknee', database]))
        def query(sql):
            return run(['psql', '-X', '-tA', '-v', 'ON_ERROR_STOP=1', '-U', 'reeknee', '-d', database], sql)
        deleted, identity_only, survivor = [str(uuid.uuid4()) for _ in range(3)]
        query(f"""CREATE TABLE rk_users(id uuid PRIMARY KEY);
CREATE TABLE rk_identity_namespaces(provider text PRIMARY KEY,issuer text);
CREATE TABLE rk_account_identities(provider text,subject text,user_id uuid REFERENCES rk_users,status text,deleted_at timestamptz,provider_delete_pending boolean,claimed_preview_token_hash text,PRIMARY KEY(provider,subject));
CREATE TABLE rk_deletion_ledger(user_id uuid PRIMARY KEY,deleted_at timestamptz);
CREATE TABLE rk_community_members(id uuid PRIMARY KEY,user_id uuid REFERENCES rk_users ON DELETE CASCADE);
CREATE TABLE rk_community_posts(id uuid PRIMARY KEY,member_id uuid REFERENCES rk_community_members ON DELETE CASCADE);
CREATE TABLE rk_community_comments(id uuid PRIMARY KEY,member_id uuid REFERENCES rk_community_members ON DELETE CASCADE,post_id uuid REFERENCES rk_community_posts ON DELETE CASCADE);
CREATE TABLE rk_community_reports(id uuid PRIMARY KEY,member_id uuid REFERENCES rk_community_members ON DELETE CASCADE,target_type text,target_id uuid);
CREATE TABLE rk_test_records(user_id uuid REFERENCES rk_users ON DELETE CASCADE,data text);
INSERT INTO rk_users VALUES('{deleted}'),('{identity_only}'),('{survivor}');
INSERT INTO rk_test_records VALUES('{deleted}','private'),('{identity_only}','private2'),('{survivor}','keep');
INSERT INTO rk_community_members VALUES('{deleted}','{deleted}'),('{survivor}','{survivor}');
INSERT INTO rk_community_posts VALUES('{deleted}','{deleted}');
INSERT INTO rk_community_reports VALUES('{survivor}','{survivor}','post','{deleted}');
INSERT INTO rk_account_identities VALUES('firebase','delete-me','{identity_only}','active',NULL,false,NULL);""")
        data = ledger()
        data['users'] = [{'userId': deleted, 'deletedAt': policy.utcnow().isoformat()}]
        data['identities'] = [{'provider': 'firebase', 'subject': 'delete-me', 'deletedAt': policy.utcnow().isoformat()}]
        if AESGCM:
            # Exercise the full encrypted-dump -> isolated restore -> scrub -> drop path.
            dump = run(['pg_dump', '-Fc', '-U', 'reeknee', '--no-owner', '--no-privileges', database])
            with tempfile.TemporaryDirectory() as directory:
                config = Path(directory)
                key = os.urandom(32)
                policy.private_write(config / 'backup-encryption-key', key)
                nonce = os.urandom(12)
                policy.private_write(config / 'deletion-ledger.aesgcm', policy.LEDGER_MAGIC + nonce + AESGCM(key).encrypt(nonce, json.dumps(data).encode(), policy.LEDGER_AAD))
                nonce = os.urandom(12)
                backup = config / (policy.utcnow().strftime('%Y%m%dT%H%M%S') + '-deadbeef.pgdump.aesgcm')
                encrypted_dump = b'RK01' + nonce + AESGCM(key).encrypt(nonce, dump, b'ReeKnee preview backup v1')
                policy.private_write(backup, encrypted_dump)
                result = policy.restore_check(config, backup)
                self.assertTrue(result['deletionScrubVerified'])
                self.assertTrue(result['isolatedDatabaseDropped'])
                old = config / '20200101T000000-deadbeef.pgdump.aesgcm'
                policy.private_write(old, encrypted_dump)
                with self.assertRaisesRegex(ValueError, 'predates'):
                    policy.restore_check(config, old)
        query(policy.scrub_sql(data))
        query(policy.scrub_sql(data))
        self.assertEqual(query('SELECT data FROM rk_test_records').strip(), b'keep')
        self.assertEqual(query('SELECT count(*) FROM rk_community_reports').strip(), b'0')
        self.assertEqual(query("SELECT status||':'||provider_delete_pending::text FROM rk_account_identities WHERE subject='delete-me'").strip(), b'deleted:true')
        self.assertEqual(query('SELECT count(*) FROM rk_deletion_ledger').strip(), b'1')
        bad = ledger()
        bad['namespaces'][0]['issuer'] = 'https://securetoken.google.com/wrong'
        with self.assertRaises(subprocess.CalledProcessError):
            query(policy.scrub_sql(bad))
        self.assertEqual(query('SELECT count(*) FROM rk_users').strip(), b'1')


if __name__ == '__main__':
    unittest.main()
