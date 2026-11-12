#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if docker container inspect reeknee-postgres >/dev/null 2>&1; then
  docker start reeknee-postgres >/dev/null
elif docker compose version >/dev/null 2>&1; then
  docker compose -p reeknee up -d postgres
else
  docker-compose -p reeknee up -d postgres
fi
docker exec reeknee-postgres pg_isready -U reeknee
