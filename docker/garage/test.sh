#!/usr/bin/env bash
# Trip against a real Garage container: Garage is set up, gets a car with two fill-ups and an API key,
# then Trip (the real server) reads the car and its fuel economy through Admin's own routes.
set -euo pipefail
image="${GARAGE_IMAGE:-ghcr.io/trentnbauer/garage:0}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
name="trip-garage-test-$RANDOM"
trip_pid=""
cleanup() { [ -n "$trip_pid" ] && kill "$trip_pid" 2>/dev/null || true; docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name" 2>&1 | tail -30 >&2 || true; tail -30 "$dir/trip.log" >&2 2>/dev/null || true; exit 1; }
json='content-type: application/json'

docker run -d --name "$name" -p 127.0.0.1::3000 "$image" >/dev/null
garage="http://127.0.0.1:$(docker port "$name" 3000/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 60); do curl -fs "$garage/api/state" >/dev/null && break; sleep 1; done
curl -fs "$garage/api/state" >/dev/null || fail "Garage did not start"

jar="$dir/cookies"
curl -fs -c "$jar" "$garage/api/setup" -H "$json" -d '{"name":"Trip CI","pin":"482613","settings":{"units":"km"}}' >/dev/null || fail "Garage setup failed"
curl -fs -b "$jar" -X PUT "$garage/api/state" -H "$json" \
  -d '{"version":2,"garage":{"vehicles":[{"id":"cicar","year":"2019","make":"Toyota","model":"Corolla","odo":"10000","specs":{"fluids":[{"system":"Fuel tank","capacity":"50 L"}]}}],"reminders":[{"id":"ciodo","vid":"cicar","title":"Oil change","dueDate":"","dueOdo":10525,"done":false}],"boards":{"cicar":{"backlog":[{"id":"cijob","title":"Brake inspection","type":"Brakes","priority":"High","est":0,"note":"","drive":"Around the block"}],"next":[],"parts":[],"progress":[],"done":[]}}}}' >/dev/null || fail "could not add a car"
key="$(curl -fs -b "$jar" "$garage/api/apikeys" -H "$json" -d '{"name":"Trip CI"}' | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')"
[ -n "$key" ] || fail "Garage did not make an API key"
for fill in '{"odometer":10000,"date":"2026-11-01","volume":30}' '{"odometer":10500,"date":"2026-11-08","volume":40,"cost":80}'; do
  curl -fs "$garage/api/v1/cars/cicar/fuel" -H "authorization: Bearer $key" -H "$json" -d "$fill" >/dev/null || fail "could not log a fill-up"
done

port=$((20000 + RANDOM % 20000))
(cd "$repo" && GARAGE_BASE_URL="$garage" GARAGE_API_KEY="$key" AUTH_DISABLE=true PORT="$port" DATA_DIR="$dir/data" \
  PROVIDER_USER_AGENT=trip-ci node server/index.ts >"$dir/trip.log" 2>&1) & trip_pid=$!
trip="http://127.0.0.1:$port"
for _ in $(seq 30); do curl -fs "$trip/healthz" >/dev/null && break; sleep 1; done

curl -fs -X POST "$trip/api/admin/garage/test" | grep -q '"ok":true,"cars":1' || fail "Trip's connection test did not reach Garage"
curl -fs "$trip/api/admin/garage/status" | grep -q '"lastOkAt":"' || fail "Admin does not show when Garage last answered"
vehicles="$(curl -fs "$trip/api/garage/vehicles?units=km&volume=L")"
echo "$vehicles" | grep -q '"label":"2019 Toyota Corolla","consumptionLitresPer100Km":8,"tankLitres":50' || fail "Trip did not read the car's economy and tank size: $vehicles"

# A trip using the car: its estimate from the fill-ups, its open job with a driving limit, and the reminder due on the way.
id() { sed -n 's/.*"'"$1"'":{"id":"\([^"]*\)".*/\1/p'; }
trip_id="$(curl -fs "$trip/api/trips" -H "$json" -d '{"name":"CI","startLocation":{"label":"A","latitude":-37.8,"longitude":144.9},"preferences":{}}' | id trip)"
[ -n "$trip_id" ] || fail "could not make a trip"
day_id="$(curl -fs "$trip/api/trips/$trip_id/days" -H "$json" -d '{"dayNumber":1,"notes":""}' | id day)"
curl -fs "$trip/api/trips/$trip_id/days/$day_id/stops" -H "$json" -d '{"name":"B","category":"attraction","durationMinutes":15,"location":{"label":"B","latitude":-38.8,"longitude":144.9}}' >/dev/null || fail "could not add a stop"
curl -fs -X POST "$trip/api/trips/$trip_id/days/$day_id/route-legs/refresh" >/dev/null || fail "could not work out the route"
curl -fs -X PUT "$trip/api/trips/$trip_id/garage-vehicle" -H "$json" -d '{"carId":"cicar","distanceUnit":"km","volumeUnit":"L"}' >/dev/null || fail "could not choose the car"
estimate="$(curl -fs "$trip/api/trips/$trip_id/fuel-estimate" -H "$json" -d '{}')"
echo "$estimate" | grep -q '"consumptionLitresPer100Km":8,"fuelPricePerLitre":2,"consumptionSource":"garage","fuelPriceSource":"garage"' || fail "the estimate did not use Garage: $estimate"
list="$(curl -fs "$trip/api/trips/$trip_id/garage-checklist")"
echo "$list" | grep -q "\"url\":\"$garage/task/cijob\"" || fail "the open job is missing: $list"
echo "$list" | grep -q '"drivingRestriction":"Around the block"' || fail "the driving limit is missing: $list"
# Garage raises a job by itself for a reminder this close, so it is listed once, as that job, with why it's due.
echo "$list" | grep -q '"title":"Oil change"[^}]*"reasons":\["due_by_odometer"\]' || fail "the reminder due on the way is missing: $list"
echo "$list" | grep -q '"dueReminders":\[\]' || fail "the reminder is listed twice: $list"
curl -fs -X PATCH "$garage/api/v1/cars/cicar/tasks/cijob" -H "authorization: Bearer $key" -H "$json" -d '{"column":"done"}' >/dev/null || fail "could not close the job"
curl -fs "$trip/api/trips/$trip_id/garage-checklist" | grep -q '"closedTasks":\[{"id":"cijob"' || fail "a job closed in Garage was not ticked"

# Starting the trip: its odometer reading goes to Garage.
curl -fs "$trip/api/trips/$trip_id/start" -H "$json" -d '{"startOdometer":10510,"odometerUnit":"km"}' >/dev/null || fail "could not start the trip"
sent="$(curl -s "$trip/api/trips/$trip_id/garage-return" -H "$json" -d '{"carId":"cicar","fillUpIds":[],"odometer":10510}')"
[ "$sent" = '{"sentFillUps":0,"odometerSent":true}' ] || fail "Garage did not take the start reading: $sent"
curl -fs "$garage/api/v1/cars/cicar" -H "authorization: Bearer $key" | grep -q '"odometer":10510' || fail "Garage's odometer did not move at the start"

# After the trip: a fill-up and the odometer reading go to Garage, once.
cost="$(curl -fs "$trip/api/trips/$trip_id/costs" -H "$json" -d '{"category":"fuel","amount":50,"fillUp":{"date":"2026-11-10","odometer":10700,"volume":20.5,"units":"km:L","full":true}}' | sed -n 's/^{"id":"\([^"]*\)".*/\1/p')"
[ -n "$cost" ] || fail "could not log a fill-up on the trip"
curl -fs "$trip/api/trips/$trip_id/complete" -H "$json" -d '{"startOdometer":10500,"endOdometer":10722,"odometerUnit":"km"}' >/dev/null || fail "could not finish the trip"
curl -fs "$trip/api/trips/$trip_id/garage-return" | grep -q '"endOdometer":10722,"fillUps":\[{.*"sent":false}' || fail "the fill-up and reading were not offered"
back="{\"carId\":\"cicar\",\"fillUpIds\":[\"$cost\"],\"odometer\":10722}"
sent="$(curl -s "$trip/api/trips/$trip_id/garage-return" -H "$json" -d "$back")"
[ "$sent" = '{"sentFillUps":1,"odometerSent":true}' ] || fail "Garage did not take them: $sent"
sent="$(curl -s "$trip/api/trips/$trip_id/garage-return" -H "$json" -d "$back")"
[ "$sent" = '{"sentFillUps":0,"odometerSent":false}' ] || fail "they were sent twice: $sent"
car="$(curl -fs "$garage/api/v1/cars/cicar" -H "authorization: Bearer $key")"
echo "$car" | grep -q '"odometer":10722\|"odo":"10722"' || fail "Garage's odometer did not move: $car"
[ "$(echo "$car" | grep -o '"gallons":20.5' | wc -l)" = 1 ] || fail "Garage does not hold the fill-up exactly once: $car"
if grep -q "$key" "$dir/trip.log"; then fail "Trip logged the Garage API key"; fi

# A wrong key is refused, and Admin shows it as the last problem.
kill "$trip_pid"; wait "$trip_pid" 2>/dev/null || true
(cd "$repo" && GARAGE_BASE_URL="$garage" GARAGE_API_KEY="garage_$(printf '0%.0s' $(seq 64))" AUTH_DISABLE=true PORT="$((port + 1))" DATA_DIR="$dir/data2" \
  PROVIDER_USER_AGENT=trip-ci node server/index.ts >"$dir/trip.log" 2>&1) & trip_pid=$!
trip="http://127.0.0.1:$((port + 1))"
for _ in $(seq 30); do curl -fs "$trip/healthz" >/dev/null && break; sleep 1; done
curl -fs -X POST "$trip/api/admin/garage/test" | grep -q 'rejected the API key' || fail "a wrong key was not reported"
curl -fs "$trip/api/admin/garage/status" | grep -q '"lastError":{' || fail "Admin does not show the last problem"
echo "Garage: Trip read a real Garage's car, fuel economy, tank size, jobs and reminders, sent a fill-up and odometer reading back once, and reported a wrong key."
