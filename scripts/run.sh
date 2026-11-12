#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v node >/dev/null 2>&1; then
  runtime="${REEKNEE_NODE_BIN:-/Users/jangs/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin}"
  export PATH="$runtime:$PATH"
fi
exec pnpm "$@"
