#!/usr/bin/env python3
"""Encrypted off-VM preview backup plus a disposable local restore check.

Run with the existing OCI Python environment, which provides cryptography.
Requires the local reeknee-postgres Docker container. Never restores to the VM.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import uuid
from datetime import datetime, timezone
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

CONFIG = Path.home() / '.config' / 'reeknee'
KEY = CONFIG / 'backup-encryption-key'
AAD = b'ReeKnee preview backup v1'
MAGIC = b'RK01'


def run(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, **kwargs)


def write_private(path, data):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'wb') as output:
        output.write(data)


def restore_check(dump):
    # A unique database prevents touching any development/preview records.
    database = 'reeknee_restore_check_' + uuid.uuid4().hex
    docker = ['docker', 'exec', 'reeknee-postgres']
    run(docker + ['createdb', '-U', 'reeknee', database])
    try:
        run(['docker', 'exec', '-i', 'reeknee-postgres', 'pg_restore',
             '-U', 'reeknee', '-d', database, '--no-owner', '--no-privileges'], input=dump)
        result = run(docker + ['psql', '-U', 'reeknee', '-d', database, '-tAc',
                              "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"])
        count = int(result.stdout.strip())
        if count < 6:
            raise RuntimeError('Restored database is missing application tables')
        return count
    finally:
        run(docker + ['dropdb', '-U', 'reeknee', database])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--restore-check', type=Path, help='Verify an existing encrypted backup instead of creating one')
    args = parser.parse_args()
    CONFIG.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not KEY.exists():
        if args.restore_check:
            raise SystemExit('The private backup encryption key is required.')
        write_private(KEY, os.urandom(32))
    if KEY.stat().st_mode & 0o077:
        raise SystemExit('The backup encryption key must have owner-only permissions.')
    cipher = AESGCM(KEY.read_bytes())
    if args.restore_check:
        path = args.restore_check
        encrypted = path.read_bytes()
    else:
        # Preserve pinned host-key verification. Access must already be allowed.
        ssh = ['ssh', '-o', 'StrictHostKeyChecking=yes', '-o',
               f'UserKnownHostsFile={Path.home()}/.config/codeg-oracle/known_hosts',
               '-o', 'ConnectTimeout=12', '-o', 'BatchMode=yes', '-i',
               str(Path.home() / '.config/oci-free-claimer/instance_ed25519'),
               'ubuntu@129.154.239.50']
        dump = run(ssh + ['sudo -u postgres pg_dump -Fc --no-owner --no-privileges reeknee']).stdout
        nonce = os.urandom(12)
        encrypted = MAGIC + nonce + cipher.encrypt(nonce, dump, AAD)
        directory = CONFIG / 'backups'
        directory.mkdir(mode=0o700, exist_ok=True)
        path = directory / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S') + '-' + uuid.uuid4().hex[:8] + '.pgdump.aesgcm')
        write_private(path, encrypted)
    if len(encrypted) < 32 or encrypted[:4] != MAGIC:
        raise SystemExit('Unrecognized backup format.')
    dump = cipher.decrypt(encrypted[4:16], encrypted[16:], AAD)
    count = restore_check(dump)
    print(json.dumps({'backup': str(path), 'encrypted_bytes': len(encrypted),
                      'restore_verified': True, 'public_tables': count}))


if __name__ == '__main__':
    main()
