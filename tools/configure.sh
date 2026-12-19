#!/bin/sh
# Generate a NEW local configuration without overwriting existing credentials.
set -euC
umask 077
file=${1:-.env}
[ ! -e "$file" ] || { echo "Existiert schon: $file" >&2; exit 1; }
command -v openssl >/dev/null
secret(){ openssl rand -hex 24; }
cat >"$file" <<EOF
DB_PASSWORD=$(secret)
TOURNAMENT_DB_PASSWORD=$(secret)
TURBO_DB_PASSWORD=$(secret)
GATEWAY_DB_PASSWORD=$(secret)
TOURNAMENT_SECRET=$(secret)
TURBO_SECRET=$(secret)
TELEGRAM_ADMIN_IDS=
TELEGRAM_BOT_TOKEN=
BIND_IP=127.0.0.1
TOURNAMENT_PORT=3080
TURBO_PORT=3081
TOURNAMENT_URL=http://localhost:3080
TURBO_URL=http://localhost:3081
ALLOW_HTTP_TEST=1
TRUST_PROXY=0
FTB_IMAGE=ghcr.io/3115a083/ftb:test
EOF
echo "Vor dem Start TELEGRAM_ADMIN_IDS und TELEGRAM_BOT_TOKEN in $file setzen."
