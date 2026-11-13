#!/usr/bin/env python3
"""Package source and the complete Expo web export without local credentials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parent.parent
TOP_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json',
             '.env.example', '.gitignore', 'README.md', 'STATUS.md']
DIRECTORIES = ['apps', 'packages', 'infrastructure', 'scripts', 'docs']
SKIP = {'node_modules', '.expo', '.git', '.data', 'artifacts', '__pycache__', 'ios', 'android'}
PRIVATE_NAMES = {'api-key', 'hive-key', 'preview-access-code', 'backup-encryption-key', 'secret-key', 'clerk-secret-key', 'webhook-secret', 'service-account.json', 'firebase-service-account.json', 'credentials.json'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    export = ROOT / 'apps/mobile/dist'
    if not (export / 'index.html').is_file():
        raise SystemExit('Run pnpm build:web first.')
    files = [ROOT / name for name in TOP_FILES]
    for directory in DIRECTORIES:
        for base, directories, names in os.walk(ROOT / directory):
            current = Path(base)
            # Expo asset paths can legitimately contain .pnpm and node_modules.
            # Never apply source dependency exclusions inside the static export.
            in_export = current == export or export in current.parents
            directories[:] = [name for name in directories if
                              (in_export or (name not in SKIP and (name != 'dist' or current / name == export)))]
            for name in names:
                files.append(current / name)
    secret_files = [Path.home() / '.config/codeg-hive/api-key',
                    Path.home() / '.config/reeknee/preview-access-code',
                    Path.home() / '.config/reeknee/clerk/secret-key',
                    Path.home() / '.config/reeknee/clerk/webhook-secret']
    secrets = [path.read_bytes().strip() for path in secret_files if path.exists()]
    for path in (Path.home() / '.config/reeknee/firebase').glob('*.json'):
        value = json.loads(path.read_text())
        if isinstance(value, dict) and value.get('private_key'):
            secrets.extend([value['private_key'].encode(), json.dumps(value['private_key'])[1:-1].encode()])
    for path in files:
        if path.is_symlink() or not path.is_file():
            raise SystemExit('Package contains a symlink or missing file.')
        if path.name in PRIVATE_NAMES or path.suffix in {'.pem', '.key', '.jks', '.keystore'} or (path.name.startswith('.env') and path.name != '.env.example'):
            raise SystemExit('Credential-like file detected; packaging stopped.')
        data = path.read_bytes()
        if path.suffix == '.json':
            try:
                value = json.loads(data)
                if isinstance(value, dict) and value.get('type') == 'service_account' and value.get('private_key'):
                    raise SystemExit('Service-account credential detected; packaging stopped.')
            except (ValueError, UnicodeDecodeError):
                pass
        if any(secret and secret in data for secret in secrets):
            raise SystemExit('Private credential detected; packaging stopped.')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(args.output, 'w:gz') as archive:
        for path in sorted(files):
            archive.add(path, arcname=path.relative_to(ROOT), recursive=False)
    with tarfile.open(args.output) as archive:
        entries = archive.getnames()
        for path in export.rglob('*'):
            if path.is_file() and str(path.relative_to(ROOT)) not in entries:
                raise SystemExit('An exported asset is missing from the archive.')
    print(json.dumps({'archive': str(args.output.resolve()), 'files': len(files),
                      'bytes': args.output.stat().st_size,
                      'sha256': hashlib.sha256(args.output.read_bytes()).hexdigest(),
                      'complete_web_export': True, 'credential_scan_passed': True}))


if __name__ == '__main__':
    main()
