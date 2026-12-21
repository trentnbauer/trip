#!/usr/bin/env bash
# Starts the image in $APP_IMAGE with compose.yaml (hardened as users run it) and waits for Docker to report it healthy,
# so the container's own health check is tested too. Prints the container log and fails if not healthy within 90 seconds.
set -euo pipefail
: "${APP_IMAGE:?set APP_IMAGE to the image to test}"
project="smoke-$RANDOM"
# compose.yaml names the image by tag (TRIP_VER), so give the image under test a tag of its own.
docker tag "$APP_IMAGE" "ghcr.io/trentnbauer/trip:smoke-$project"
export TRIP_VER="smoke-$project" TRIP_PORT="${TRIP_PORT:-3999}"
# The bundled routing service would download a whole country; scripts/osrm-test.sh tests it on a small one.
export OSRM_REGION="${OSRM_REGION:-off}"
cleanup() { docker compose -p "$project" down -v >/dev/null 2>&1 || true; docker rmi "ghcr.io/trentnbauer/trip:$TRIP_VER" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker compose -p "$project" up -d --no-build
id="$(docker compose -p "$project" ps -q app)"
for _ in $(seq 90); do
  health="$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo none)"
  if [ "$health" = healthy ]; then
    curl -fsS "http://127.0.0.1:$TRIP_PORT/healthz" >/dev/null && { echo "healthy, and /healthz answers on the published port"; exit 0; }
  fi
  [ "$health" = none ] && { echo "the container has no health check" >&2; break; }
  sleep 1
done
docker compose -p "$project" logs
docker inspect -f '{{json .State.Health}}' "$id" || true
echo "not healthy within 90 seconds" >&2
exit 1
