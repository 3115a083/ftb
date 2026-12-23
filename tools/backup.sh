#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/.."
mkdir -p backups
dir=backups/$(date -u +%Y%m%dT%H%M%SZ)
mkdir "$dir.partial"
for db in ftb_tournament ftb_turbo ftb_gateway; do
  docker compose -f compose.deploy.yaml exec -T db pg_dump -U postgres -Fc "$db" > "$dir.partial/$db.dump"
  docker compose -f compose.deploy.yaml exec -T db pg_restore -l < "$dir.partial/$db.dump" >/dev/null
done
mv "$dir.partial" "$dir"
echo "$dir"
