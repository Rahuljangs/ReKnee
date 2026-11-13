#!/usr/bin/env bash
# Run as root on the already-verified ARM VM after source, assets and secrets are staged.
# Installs only the new preview stack; never edits /etc/codeg or /opt/codeg-hive.
set -euo pipefail
NODE_BIN=/opt/codeg-hive/node-v22.23.4-linux-arm64/bin
export PATH="$NODE_BIN:/opt/reeknee/tools/bin:/usr/sbin:/usr/bin:/sbin:/bin"
previous_release=$(readlink -f /opt/reeknee/current 2>/dev/null || true)
activated=false
candidate=''
fragment=''
backup=''
had_fragment=false
caddy_installed=false
finish() {
  status=$?
  trap - EXIT
  if test "$status" -ne 0; then
    if "$caddy_installed" && test -n "$backup"; then
      cp -p "$backup" /etc/caddy/Caddyfile
      if "$had_fragment"; then cp -p "$backup.fragment" /etc/caddy/reeknee.caddy; else rm -f /etc/caddy/reeknee.caddy; fi
      systemctl reload caddy || true
    fi
    if "$activated"; then
      if test -n "$previous_release" && test -d "$previous_release"; then
        ln -sfn "$previous_release" /opt/reeknee/current
        systemctl restart reeknee-api reeknee-worker || true
      else
        systemctl stop reeknee-api reeknee-worker || true
      fi
    fi
  fi
  if test -n "$candidate"; then rm -f "$candidate"; fi
  if test -n "$fragment"; then rm -f "$fragment"; fi
  exit "$status"
}
trap finish EXIT
test "$(uname -m)" = aarch64
test -x "$NODE_BIN/node"
test -f /srv/codeg/projects/reeknee/pnpm-lock.yaml
test -f /etc/reeknee/preview.env
test -f /etc/reeknee/hive-key
test -f /srv/codeg/projects/reeknee/apps/mobile/dist/index.html
python3 - <<'PY'
from pathlib import Path
root=Path('/srv/codeg/projects/reeknee')
for p in root.rglob('*'):
    if p.is_symlink(): raise SystemExit('Deployment staging must not contain symlinks.')
    if p.name=='.env' or (p.name.startswith('.env.') and p.name!='.env.example') or p.suffix in ['.pem','.key','.jks','.keystore'] or p.name in ['hive-key','preview-access-code','api-key','secret-key','clerk-secret-key','webhook-secret','service-account.json','firebase-service-account.json','credentials.json']:
        raise SystemExit('Credential-like file detected in deployment staging.')
PY
if ! id reeknee >/dev/null 2>&1; then useradd --system --home /var/lib/reeknee --create-home --shell /usr/sbin/nologin reeknee; fi
install -d -m 0750 -o reeknee -g reeknee /var/lib/reeknee
chown root:reeknee /etc/reeknee /etc/reeknee/preview.env /etc/reeknee/hive-key
chmod 0750 /etc/reeknee
chmod 0640 /etc/reeknee/preview.env /etc/reeknee/hive-key
if ! command -v psql >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  NEEDRESTART_MODE=l apt-get install -y --no-upgrade postgresql
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='reeknee'" | grep -q 1; then
  sudo -u postgres createuser --no-superuser --no-createdb --no-createrole reeknee
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='reeknee'" | grep -q 1; then
  sudo -u postgres createdb --owner=reeknee reeknee
fi
install -d -m 0755 /opt/reeknee/tools /opt/reeknee/releases
if ! test -x /opt/reeknee/tools/bin/pnpm; then npm install --global --prefix /opt/reeknee/tools pnpm@11.25.0 --no-audit --no-fund; fi
release="/opt/reeknee/releases/$(date -u +%Y%m%dT%H%M%SZ)"
install -d "$release"
cp -a /srv/codeg/projects/reeknee/. "$release/"
cd "$release"
pnpm install --filter '@reeknee/api...' --prod --frozen-lockfile
chown -R root:root "$release"
chmod -R a+rX "$release"
ln -sfn "$release" /opt/reeknee/current
activated=true
install -m 0644 infrastructure/reeknee-api.service /etc/systemd/system/reeknee-api.service
install -m 0644 infrastructure/reeknee-worker.service /etc/systemd/system/reeknee-worker.service
systemctl daemon-reload
systemctl enable reeknee-api reeknee-worker
systemctl restart reeknee-api reeknee-worker
for attempt in $(seq 1 20); do
  if curl --fail --silent http://127.0.0.1:3100/health >/dev/null; then break; fi
  sleep 1
done
curl --fail --silent http://127.0.0.1:3100/health
fragment=$(mktemp /etc/caddy/reeknee.fragment.XXXXXX)
install -m 0644 infrastructure/reeknee.caddy "$fragment"
candidate=$(mktemp /etc/caddy/Caddyfile.reeknee.XXXXXX)
cp /etc/caddy/Caddyfile "$candidate"
sed -i '\|^import /etc/caddy/reeknee.caddy$|d' "$candidate"
printf '\nimport %s\n' "$fragment" >> "$candidate"
caddy validate --config "$candidate" --adapter caddyfile
backup="/etc/caddy/Caddyfile.before-reeknee-$(date -u +%Y%m%dT%H%M%SZ)"
cp -p /etc/caddy/Caddyfile "$backup"
if test -f /etc/caddy/reeknee.caddy; then cp -p /etc/caddy/reeknee.caddy "$backup.fragment"; had_fragment=true; fi
install -m 0644 "$fragment" /etc/caddy/reeknee.caddy
sed -i "s|^import $fragment$|import /etc/caddy/reeknee.caddy|" "$candidate"
install -m 0644 "$candidate" /etc/caddy/Caddyfile
caddy_installed=true
if ! systemctl reload caddy; then
  cp -p "$backup" /etc/caddy/Caddyfile
  if "$had_fragment"; then cp -p "$backup.fragment" /etc/caddy/reeknee.caddy; else rm -f /etc/caddy/reeknee.caddy; fi
  exit 1
fi
systemctl is-active reeknee-api reeknee-worker codeg hive-gateway caddy
