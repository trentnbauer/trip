#!/usr/bin/env bash
# Trip against a real mail server (Mailpit) that insists on encryption and a login: an invite and a password reset arrive,
# and the link in each gets the person in. Both STARTTLS and SSL / TLS, a wrong password, and a certificate Trip doesn't trust.
set -euo pipefail
image="${MAILPIT_IMAGE:-axllent/mailpit:v1.35.1}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
name="trip-smtp-test-$RANDOM"
trip_pid=""
stop_trip() { [ -n "$trip_pid" ] && kill "$trip_pid" 2>/dev/null && wait "$trip_pid" 2>/dev/null || true; trip_pid=""; }
cleanup() { stop_trip; docker rm -f "$name-starttls" "$name-ssl" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$name-starttls" 2>&1 | tail -20 >&2 || true; tail -30 "$dir/trip.log" >&2 2>/dev/null || true; exit 1; }
made() { node -p 'crypto.randomBytes(18).toString("hex")'; }
json='content-type: application/json'
port=$((20000 + RANDOM % 12000)); smtp=$((port + 1)) smtps=$((port + 2)) web=$((port + 3)) webs=$((port + 4))
trip="http://127.0.0.1:$port"
admin="$(made)" mail="$(made)"

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
chmod 755 "$dir"; chmod 644 "$dir/key.pem" "$dir/cert.pem"
mailpit() { # name, its encryption flag, SMTP port, web port
  docker run -d --name "$1" -p "127.0.0.1:$3:1025" -p "127.0.0.1:$4:8025" -v "$dir:/tls:ro" -e MP_SMTP_TLS_CERT=/tls/cert.pem -e MP_SMTP_TLS_KEY=/tls/key.pem \
    -e "$2=true" -e "MP_SMTP_AUTH=trip:$mail" "$image" >/dev/null
}
mailpit "$name-starttls" MP_SMTP_REQUIRE_STARTTLS "$smtp" "$web"
mailpit "$name-ssl" MP_SMTP_REQUIRE_TLS "$smtps" "$webs"
for p in "$web" "$webs"; do
  for _ in $(seq 60); do curl -fs "http://127.0.0.1:$p/readyz" >/dev/null && break; sleep 0.5; done
  curl -fs "http://127.0.0.1:$p/readyz" >/dev/null || fail "Mailpit did not start"
done

start_trip() { # extra environment, as VAR=value
  stop_trip
  (cd "$repo" && exec env SMTP_HOST=localhost SMTP_PORT="$smtp" SMTP_USER=trip SMTP_PASSWORD="$mail" SMTP_FROM=trip@example.com APP_URL="$trip" NODE_EXTRA_CA_CERTS="$dir/cert.pem" \
    PORT="$port" DATA_DIR="$dir/data" PROVIDER_USER_AGENT=trip-ci "$@" node server/index.ts >"$dir/trip.log" 2>&1) & trip_pid=$!
  for _ in $(seq 60); do curl -fs "$trip/healthz" >/dev/null && return; sleep 0.5; done
  fail "Trip did not start"
}
# The code in the link of the newest email to someone: newest_code <address> <setup|reset>. A reset is sent in the background, so wait for it.
newest_code() {
  local id="" code=""
  for _ in $(seq 40); do
    id="$(curl -fsG "http://127.0.0.1:$web/api/v1/search" --data-urlencode "query=to:$1" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).messages[0]?.ID ?? ""')"
    [ -n "$id" ] && code="$(curl -fs "http://127.0.0.1:$web/api/v1/message/$id" | KIND="$2" BASE="$trip" node -e '
      const m = JSON.parse(require("fs").readFileSync(0, "utf8")), find = s => new RegExp(process.env.BASE + "/#" + process.env.KIND + "=([A-Z0-9-]+)&").exec(s)?.[1];
      const code = find(m.Text);
      if (code && find(m.HTML.replaceAll("&amp;", "&")) === code && m.From.Address === "trip@example.com" && m.Inline.some(a => a.ContentID === "trip-icon")) console.log(code);')"
    [ -n "$code" ] && { echo "$code"; return; }
    sleep 0.5
  done
  return 1
}
test_email() { curl -fs -b "$dir/admin" -X POST "$trip/api/admin/email/test"; }

start_trip
curl -fs -c "$dir/admin" "$trip/api/auth/setup" -H "$json" -d "{\"name\":\"admin@example.com\",\"newPassword\":\"$admin\"}" >/dev/null || fail "could not make the admin"
curl -fs -b "$dir/admin" "$trip/api/admin/users" -H "$json" -d '{"email":"bo@example.com"}' | grep -q '"email":{"ok":true' || fail "the invite was not sent"
code="$(newest_code bo@example.com setup)" || fail "the invite did not arrive with its link, both parts and the icon"
curl -fs "$trip/api/auth/claim" -H "$json" -d "{\"name\":\"bo@example.com\",\"setupCode\":\"$code\",\"newPassword\":\"$(made)\"}" >/dev/null || fail "the invite's code did not work"

curl -fs "$trip/api/auth/forgot" -H "$json" -d '{"name":"bo@example.com"}' >/dev/null || fail "could not ask for a reset"
code="$(newest_code bo@example.com reset)" || fail "the password reset did not arrive"
new="$(made)"
curl -fs "$trip/api/auth/claim" -H "$json" -d "{\"name\":\"bo@example.com\",\"setupCode\":\"$code\",\"newPassword\":\"$new\"}" >/dev/null || fail "the reset's code did not work"
curl -fs "$trip/api/auth/login" -H "$json" -d "{\"name\":\"bo@example.com\",\"password\":\"$new\"}" >/dev/null || fail "the new password does not work"
curl -fs -b "$dir/admin" "$trip/api/admin/email" | grep -q '"lastOkAt":"' || fail "Admin does not show the last email"
if grep -q "$mail" "$dir/trip.log"; then fail "Trip logged the mail password"; fi

start_trip SMTP_SECURITY=ssl SMTP_PORT="$smtps"
test_email | grep -q '"ok":true' || fail "SSL / TLS did not work"
start_trip SMTP_PASSWORD="$(made)"
test_email | grep -q 'refused the username or password' || fail "a wrong password was not reported as one"
start_trip NODE_EXTRA_CA_CERTS=
test_email | grep -q '"ok":false' || fail "Trip sent its password to a server whose certificate it can't check"
start_trip SMTP_SECURITY=none
test_email | grep -q '"ok":false' || fail "a server that insists on encryption took an unencrypted email"
echo "Email: a real mail server delivered an invite and a password reset whose links work, over STARTTLS and SSL / TLS, and a wrong password and an untrusted certificate were refused."
