#!/usr/bin/env bash
set -euo pipefail
image="${CROWDSEC_IMAGE:-crowdsecurity/crowdsec:v1.8.2}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
name="trip-crowdsec-test-$RANDOM"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name" 2>&1 | tail -40 >&2 || true; exit 1; }
cs() { docker exec "$name" "$@"; }

mkdir -p "$dir/config" "$dir/crowdsec-data" "$dir/crowdsec-config"
cp "$repo"/docker/crowdsec/*.yaml "$repo"/docker/crowdsec/start.sh "$dir/config/"
: > "$dir/auth.log"
chmod -R a+rwX "$dir"
docker run -d --name "$name" -p 127.0.0.1::8080 -e DISABLE_LOCAL_API=false -e CUSTOM_HOSTNAME=Trip \
  -v "$dir:/var/log/trip" -v "$dir/crowdsec-data:/var/lib/crowdsec/data" -v "$dir/crowdsec-config:/etc/crowdsec" --entrypoint /bin/bash "$image" /var/log/trip/config/start.sh >/dev/null
for _ in $(seq 60); do cs cscli lapi status >/dev/null 2>&1 && break; sleep 2; done
cs cscli lapi status >/dev/null 2>&1 || fail "CrowdSec LAPI did not start"
for _ in $(seq 30); do cs cscli machines list 2>/dev/null | grep -q "trip " && break; sleep 2; done
cs cscli machines list 2>/dev/null | grep -q "trip " || fail "stack did not create Trip's machine login"
key="$(cs cscli bouncers add trip-test -o raw 2>/dev/null)" || fail "could not create a bouncer key"
port="$(docker port "$name" 8080/tcp | head -1 | sed 's/.*://')"
machine_id="$(cs cat /var/log/trip/machine.json | jq -r .id)"
machine_pass="$(cs cat /var/log/trip/machine.json | jq -r .password)"
REPO="$repo" LAPI="http://127.0.0.1:$port" BOUNCER_KEY="$key" LOG_FILE="$dir/auth.log" MACHINE_ID="$machine_id" MACHINE_PASS="$machine_pass" node --input-type=module <<NODE
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { crowdsec } = await import(pathToFileURL(process.env.REPO + '/server/crowdsec.ts'));
const cs = crowdsec(() => ({
  enabled: true, lapiUrl: process.env.LAPI, key: process.env.BOUNCER_KEY,
  machineId: process.env.MACHINE_ID, machinePass: process.env.MACHINE_PASS, trustedProxies: '',
  logFile: process.env.LOG_FILE, failureAction: 'pass',
}));
for (let i = 0; i < 6; i++) cs.event('203.0.113.9', 'trip_auth_failed');
let banned = false;
for (let i = 0; i < 45; i++) {
  if (await cs.decision('203.0.113.9')) { banned = true; break; }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
assert.equal(banned, true, 'real CrowdSec engine must parse repeated auth events and ban the IP');
await cs.add('198.51.100.8', '2m', 'Trip integration test');
assert.equal(await cs.decision('198.51.100.8'), true, 'Trip machine login must be able to add decisions');
const decisions = await cs.list();
assert.ok(decisions.some(item => item.value === '198.51.100.8'));
await cs.remove(decisions.find(item => item.value === '198.51.100.8').id);
assert.equal(await cs.decision('198.51.100.8'), false);
console.log('ok: CrowdSec parsed Trip auth events, banned a client, and accepted machine add/remove');
NODE
cs cscli metrics show acquisition 2>/dev/null | grep -q "file:/var/log/trip/auth.log" || fail "CrowdSec is not acquiring Trip's auth log"
