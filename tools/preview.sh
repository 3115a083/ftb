#!/bin/sh
# Run only db and both web services with isolated, local test data.
set -eu
cd "$(dirname "$0")/.."
if [ ! -f .env.preview ]; then sh tools/configure.sh .env.preview >/dev/null; fi
export TELEGRAM_BOT_TOKEN=unused TELEGRAM_ADMIN_IDS=1 TURBO_PRIVATE=0 BIND_IP=127.0.0.1 ALLOW_HTTP_TEST=1
export TURBO_PORT=3181 TOURNAMENT_PORT=3180 TURBO_URL=http://localhost:3181 TOURNAMENT_URL=http://localhost:3180
stack(){ docker compose -p ftb-preview --env-file .env.preview -f compose.deploy.yaml -f docker/ci-multi.yaml "$@"; }
case ${1:-up} in
  up) stack pull turnier turbo db
      stack up -d --wait turnier turbo
      curl -fsS http://127.0.0.1:3180/readyz
      curl -fsS http://127.0.0.1:3181/readyz
      printf '\nhttp://localhost:3180/  http://localhost:3181/\n' ;;
  down) stack down ;;
  *) echo 'sh tools/preview.sh [up|down]' >&2; exit 1 ;;
esac
