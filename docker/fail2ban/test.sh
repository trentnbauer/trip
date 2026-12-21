#!/usr/bin/env bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
name="trip-fail2ban-test-$RANDOM"
cleanup() { docker exec "$name" chown -R "$(id -u):$(id -g)" /fail2ban >/dev/null 2>&1 || true; docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name" 2>&1 | tail -40 >&2 || true; exit 1; }
docker build -t "$name" "$repo/docker/fail2ban" >/dev/null
docker run -d --name "$name" --network none -v "$dir:/fail2ban" "$name" >/dev/null
for _ in $(seq 30); do docker exec "$name" fail2ban-client status trip >/dev/null 2>&1 && break; sleep 1; done
docker exec "$name" fail2ban-client status trip >/dev/null 2>&1 || fail "Fail2Ban jail did not start"
docker exec "$name" sh -c 'now=$(date +%s); for _ in $(seq 10); do echo "$now trip_auth_failed 203.0.113.77" >> /fail2ban/log/auth.log; done'
for _ in $(seq 30); do docker exec "$name" test -s /fail2ban/bans/203.0.113.77 && break; sleep 1; done
docker exec "$name" test -s /fail2ban/bans/203.0.113.77 || fail "Fail2Ban did not write an expiring ban marker"
REPO="$repo" DIR="$dir" node --input-type=module <<NODE
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { fail2ban } = await import(pathToFileURL(process.env.REPO + '/server/fail2ban.ts'));
assert.equal(await fail2ban(process.env.DIR).blocked('203.0.113.77'), true);
console.log('ok: Fail2Ban read Trip auth failures and Trip enforces the ban marker');
NODE
