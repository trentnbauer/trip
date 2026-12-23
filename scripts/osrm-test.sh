#!/usr/bin/env bash
# Starts the bundled osrm service (and osrm-fetch, which downloads the region) from compose.yaml on a small region (the Cook Islands, under 1 MB),
# waits for Docker to report it healthy, then asks for a road route by its name inside the stack, as the app does.
set -euo pipefail
project="osrm-$RANDOM"
export OSRM_REGION="${OSRM_REGION:-australia-oceania/cook-islands}"
cleanup() { docker compose -p "$project" down -v >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker compose -p "$project" up -d osrm
id="$(docker compose -p "$project" ps -q osrm)"
for _ in $(seq 300); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] && break
  sleep 2
done
if [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" != healthy ]; then docker compose -p "$project" logs osrm; echo "osrm not healthy within 10 minutes" >&2; exit 1; fi
# The OSRM image has no HTTP client; ask with the same curl image the stack downloads the region with.
image="$(docker compose -p "$project" config --images | grep curl)"
answer="$(docker run --rm --network "${project}_default" "$image" -fsS 'http://osrm:5000/route/v1/driving/-159.78,-21.2;-159.75,-21.25?overview=false')"
echo "$answer" | grep -q '"code":"Ok"' || { echo "no route from http://osrm:5000: $answer" >&2; exit 1; }
# Avoid tolls sends exclude=toll; the public demo server refuses it, the bundled car profile must not.
answer="$(docker run --rm --network "${project}_default" "$image" -fsS 'http://osrm:5000/route/v1/driving/-159.78,-21.2;-159.75,-21.25?overview=false&exclude=toll')"
echo "$answer" | grep -q '"code":"Ok"' || { echo "exclude=toll refused by http://osrm:5000: $answer" >&2; exit 1; }
# Best order asks for the drive times between a day's stops in one table request.
answer="$(docker run --rm --network "${project}_default" "$image" -fsS 'http://osrm:5000/table/v1/driving/-159.78,-21.2;-159.75,-21.25?annotations=duration&exclude=toll')"
echo "$answer" | grep -q '"durations":\[\[0,[0-9.]*\],\[[0-9.]*,0\]\]' || { echo "no drive times from http://osrm:5000: $answer" >&2; exit 1; }
echo "osrm is healthy, routes by road on http://osrm:5000 and can leave out toll roads"
