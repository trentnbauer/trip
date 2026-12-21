#!/usr/bin/env bash
set -euo pipefail
image="${CROWDSEC_IMAGE:-crowdsecurity/crowdsec:v1.8.2}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
name="trip-crowdsec-test-$RANDOM"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm "$name-conf" "$name-data" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name" 2>&1 | tail -40 >&2 || true; exit 1; }
cs() { docker exec "$name" "$@"; }

mkdir -p "$dir/config"
cp "$repo"/docker/crowdsec/*.yaml "$repo"/docker/crowdsec/start.sh "$dir/config/"
: > "$dir/auth.log"
chmod -R a+rwX "$dir"
docker volume create "$name-conf" >/dev/null
docker volume create "$name-data" >/dev/null
docker run -d --name "$name" -p 127.0.0.1::8080 -e DISABLE_LOCAL_API=false -e DISABLE_ONLINE_API=true -e CUSTOM_HOSTNAME=Trip \
  -v "$name-conf:/etc/crowdsec" -v "$name-data:/var/lib/crowdsec/data" -v "$dir:/var/log/trip" \
  --entrypoint /bin/bash "$image" /var/log/trip/config/start.sh >/dev/null
for _ in $(seq 60); do cs cscli lapi status >/dev/null 2>&1 && break; sleep 2; done
cs cscli lapi status >/dev/null 2>&1 || fail "CrowdSec LAPI did not start"
for _ in $(seq 30); do cs cscli machines list 2>/dev/null | grep -q "trip " && break; sleep 2; done
cs cscli machines list 2>/dev/null | grep -q "trip " || fail "stack did not create Trip's machine login"
machine_id="$(cs cat /var/log/trip/machine.json | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
machine_pass="$(cs cat /var/log/trip/machine.json | sed -n 's/.*"password":"\([^"]*\)".*/\1/p')"
[ -n "$machine_id" ] && [ -n "$machine_pass" ] || fail "machine.json is missing credentials"
key="$(cs cscli bouncers add trip-test -o raw 2>/dev/null)" || fail "could not create a bouncer key"
port="$(docker port "$name" 8080/tcp | head -1 | sed 's/.*://')"
REPO="$repo" LAPI="http://127.0.0.1:$port" BOUNCER_KEY="$key" LOG_FILE="$dir/auth.log" MACHINE_ID="$machine_id" MACHINE_PASS="$machine_pass" node --input-type=module <<NODE
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { crowdsec } = await import(pathToFileURL(process.env.REPO + '/server/crowdsec.ts'));
const cs = crowdsec(() => ({
  enabled: true, lapiUrl: process.env.LAPI, key: process.env.BOUNCER_KEY,
  machineId: process.env.MACHINE_ID, machinePass: process.env.MACHINE_PASS, trustedProxies: '',
  logFile: process.env.LOG_FILE, failureAction: 'pass',
}));
await cs.add('198.51.100.8', '2m', 'Trip integration test');
assert.equal(await cs.decision('198.51.100.8'), true, 'Trip machine login must be able to add decisions');
const manual = (await cs.list()).find(item => item.value === '198.51.100.8');
assert.ok(manual, 'Trip must read its own decisions');
await cs.remove(manual.id);
assert.equal(await cs.decision('198.51.100.8'), false, 'Trip machine login must be able to remove decisions');
let banned = false;
for (let attempt = 0; attempt < 15 && !banned; attempt++) {
  for (let i = 0; i < 6; i++) cs.event('203.0.113.9', 'trip_auth_failed');
  await new Promise(resolve => setTimeout(resolve, 3000));
  banned = await cs.decision('203.0.113.9');
}
assert.equal(banned, true, 'real CrowdSec engine must parse repeated auth events and ban the IP');
const alert = await cs.lastAlert('trip/auth-bf');
assert.equal(alert?.ip, '203.0.113.9', 'Admin status must be able to read the last ban alert');
cs.event('198.51.100.4', 'trip_auth_failed');
await new Promise(resolve => setTimeout(resolve, 5000));
assert.equal(await cs.decision('198.51.100.4'), false, 'a single failed sign-in must not trigger a ban');
for (const [ip, type, scenario] of [
  ['198.51.100.10', 'trip_http_flood', 'trip/http-flood'],
  ['198.51.100.11', 'trip_http_probe', 'trip/http-probe'],
]) {
  cs.event(ip, type);
  let signalBanned = false;
  for (let attempt = 0; attempt < 15 && !signalBanned; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    signalBanned = await cs.decision(ip);
  }
  assert.equal(signalBanned, true, `real CrowdSec engine must enforce ${scenario} signals`);
  const signalAlert = await cs.lastAlert(scenario);
  assert.equal(signalAlert?.ip, ip, `Admin status must read the ${scenario} alert`);
}
console.log('ok: CrowdSec parsed Trip auth, flood and probe events and accepted machine add/remove');
NODE
cs cscli metrics show acquisition 2>/dev/null | grep -q "file:/var/log/trip/auth.log" || fail "CrowdSec is not acquiring Trip's auth log"
