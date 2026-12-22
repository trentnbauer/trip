#!/usr/bin/env bash
# Starts the app and CrowdSec from compose-crowdsec.yaml exactly as users run it (named volumes, the app as "node") and
# checks the app hands CrowdSec its start script and the engine comes up healthy with Trip's machine login.
# docker/crowdsec/test.sh tests the engine's detections; this tests the wiring between the two containers.
set -euo pipefail
: "${APP_IMAGE:?set APP_IMAGE to the image to test}"
project="cs-stack-$RANDOM"
docker tag "$APP_IMAGE" "ghcr.io/trentnbauer/trip:$project"
export TRIP_VER="$project" TRIP_PORT="${TRIP_PORT:-3998}" OSRM_REGION=off
dc() { docker compose -p "$project" -f compose-crowdsec.yaml "$@"; }
cleanup() { dc down -v >/dev/null 2>&1 || true; docker rmi "ghcr.io/trentnbauer/trip:$project" >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; dc logs app crowdsec 2>&1 | tail -60 >&2; exit 1; }
dc up -d app crowdsec
id="$(dc ps -q crowdsec)"
for _ in $(seq 90); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null)" = healthy ] && break
  sleep 2
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] || fail "CrowdSec not healthy within 3 minutes"
dc exec -T crowdsec test -f /var/log/trip/config/start.sh || fail "the app did not put start.sh in the shared volume"
# start.sh adds the login in the background once the engine answers, so it can lag the health check by a few seconds.
for _ in $(seq 30); do dc exec -T crowdsec cscli machines list 2>/dev/null | grep -q "trip " && break; sleep 2; done
dc exec -T crowdsec cscli machines list 2>/dev/null | grep -q "trip " || fail "the stack did not create Trip's machine login"
dc exec -T app test -s /crowdsec-logs/machine.json || fail "the app cannot read its machine login"
echo "CrowdSec stack: start script shared, engine healthy, machine login handed to the app"
