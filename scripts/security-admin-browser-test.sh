#!/usr/bin/env bash
set -euo pipefail
dir="$(mktemp -d)"
pid=''
cleanup() {
  if [ -n "$pid" ]; then kill "$pid" >/dev/null 2>&1 || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf "$dir"
}
trap cleanup EXIT
PORT=3184 DATA_DIR="$dir" AUTH_DISABLE=true CROWDSEC_DISABLE=true FAIL2BAN_DISABLE=true node server/index.ts >"$dir/server.log" 2>&1 &
pid=$!
for _ in $(seq 40); do
  if curl -fsS http://127.0.0.1:3184/healthz >/dev/null; then break; fi
  sleep 1
done
curl -fsS http://127.0.0.1:3184/healthz >/dev/null || { cat "$dir/server.log"; exit 1; }
node scripts/security-admin-browser-test.mjs
