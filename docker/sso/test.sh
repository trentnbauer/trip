#!/usr/bin/env bash
# Trip against a real OpenID Connect provider (Dex): a person signs in on the provider's own page and lands in Trip as
# themselves, someone without a Trip account doesn't, and Admin shows both.
set -euo pipefail
image="${DEX_IMAGE:-ghcr.io/dexidp/dex:v2.45.1}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
name="trip-sso-test-$RANDOM"
trip_pid=""
cleanup() { [ -n "$trip_pid" ] && kill "$trip_pid" 2>/dev/null || true; docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name" 2>&1 | tail -30 >&2 || true; tail -30 "$dir/trip.log" >&2 2>/dev/null || true; exit 1; }
made() { node -p 'crypto.randomBytes(18).toString("hex")'; }
json='content-type: application/json'
port=$((20000 + RANDOM % 12000)); dex_port=$((port + 1))
trip="http://127.0.0.1:$port" issuer="http://127.0.0.1:$dex_port/dex"
client="$(made)" person="$(made)" admin="$(made)"

# Dex's own test connector: a login form for one person, kilgore@kilgore.trout, whose email it vouches for.
cat >"$dir/dex.yaml" <<YAML
issuer: $issuer
storage: { type: memory }
web: { http: 0.0.0.0:$dex_port }
oauth2: { skipApprovalScreen: true }
staticClients: [{ id: trip, name: Trip, secret: "$client", redirectURIs: ["$trip/api/auth/sso/callback"] }]
connectors: [{ type: mockPassword, id: mock, name: Test, config: { username: kilgore, password: "$person" } }]
YAML
chmod 755 "$dir"; chmod 644 "$dir/dex.yaml"
docker run -d --name "$name" -p "127.0.0.1:$dex_port:$dex_port" -v "$dir/dex.yaml:/etc/dex/test.yaml:ro" "$image" dex serve /etc/dex/test.yaml >/dev/null
for _ in $(seq 60); do curl -fs "$issuer/.well-known/openid-configuration" >/dev/null && break; sleep 1; done
curl -fs "$issuer/.well-known/openid-configuration" >/dev/null || fail "Dex did not start"

(cd "$repo" && OAUTH_ISSUER="$issuer" OAUTH_CLIENT_ID=trip OAUTH_CLIENT_SECRET="$client" OAUTH_NAME=Dex PORT="$port" DATA_DIR="$dir/data" \
  PROVIDER_USER_AGENT=trip-ci exec node server/index.ts >"$dir/trip.log" 2>&1) & trip_pid=$!
for _ in $(seq 30); do curl -fs "$trip/healthz" >/dev/null && break; sleep 1; done
curl -fs -c "$dir/admin" "$trip/api/auth/setup" -H "$json" -d "{\"name\":\"admin@example.com\",\"newPassword\":\"$admin\"}" >/dev/null || fail "could not make the admin"
curl -fs "$trip/api/auth/me" | grep -q '"sso":"Dex"' || fail "the sign-in screen does not offer the provider"
curl -fs -b "$dir/admin" -X POST "$trip/api/admin/settings/OAUTH_ISSUER/test" | grep -q '"ok":true' || fail "Admin's test did not reach the provider"

# What a browser does, with one cookie jar: ask Trip, fill in the provider's form, follow it back. Prints where it ends up.
sign_in() {
  local jar="$1" url form page
  url="$(curl -fs -c "$jar" -b "$jar" "$trip/api/auth/sso" -H "$json" -H "origin: $trip" -d '{"to":"/journal?car=ci"}' | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).url')"
  page="$(curl -fsL -c "$jar" -b "$jar" -w '\n%{url_effective}' "$url")"
  form="$(echo "$page" | sed -n 's/.*<form method="post" action="\([^"]*\)".*/\1/p' | sed 's/&amp;/\&/g')"
  [ -n "$form" ] || return 1
  curl -fsL -o /dev/null -c "$jar" -b "$jar" -w '%{url_effective}' "http://127.0.0.1:$dex_port$form" --data-urlencode login=kilgore --data-urlencode "password=$person"
}

landed="$(sign_in "$dir/stranger")" || fail "the provider's sign-in page did not work"
[ "$landed" = "$trip/journal?car=ci&sso=unknown" ] || fail "someone without a Trip account landed on: $landed"
curl -fs -b "$dir/stranger" "$trip/api/auth/me" | grep -q '"user":null' || fail "someone without a Trip account got in"

curl -fs -b "$dir/admin" "$trip/api/admin/users" -H "$json" -d '{"name":"kilgore@kilgore.trout"}' >/dev/null || fail "could not add the person"
landed="$(sign_in "$dir/person")" || fail "the provider's sign-in page did not work"
[ "$landed" = "$trip/journal?car=ci" ] || fail "the person landed on: $landed"
curl -fs -b "$dir/person" "$trip/api/auth/me" | grep -q '"email":"kilgore@kilgore.trout"' || fail "the person is not signed in"

status="$(curl -fs -b "$dir/admin" "$trip/api/admin/sso")"
echo "$status" | grep -q '"enabled":true,"lastOkAt":"' || fail "Admin does not show the last sign-in: $status"
echo "$status" | grep -q '"lastError":{' || fail "Admin does not show the last problem: $status"
if grep -q "$client" "$dir/trip.log"; then fail "Trip logged the client secret"; fi

# A wrong client secret, which only a real provider can refuse. The admin's password still works.
kill "$trip_pid"; wait "$trip_pid" 2>/dev/null || true
(cd "$repo" && OAUTH_ISSUER="$issuer" OAUTH_CLIENT_ID=trip OAUTH_CLIENT_SECRET="$(made)" PORT="$port" DATA_DIR="$dir/data" \
  PROVIDER_USER_AGENT=trip-ci exec node server/index.ts >"$dir/trip.log" 2>&1) & trip_pid=$!
for _ in $(seq 30); do curl -fs "$trip/healthz" >/dev/null && break; sleep 1; done
landed="$(sign_in "$dir/wrong")" || fail "the provider's sign-in page did not work"
[ "$landed" = "$trip/journal?car=ci&sso=failed" ] || fail "a wrong client secret landed on: $landed"
curl -fs "$trip/api/auth/login" -H "$json" -d "{\"name\":\"admin@example.com\",\"password\":\"$admin\"}" >/dev/null || fail "the admin's password stopped working"
echo "Sign-in: a real provider signed a person in to Trip as themselves, strangers and a wrong secret were refused, and the admin's password kept working."
