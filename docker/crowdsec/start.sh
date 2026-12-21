#!/bin/bash
set -euo pipefail
d=/var/log/trip/config
mkdir -p /etc/crowdsec/acquis.d /etc/crowdsec/parsers/s01-parse /etc/crowdsec/scenarios
cp "$d/acquis-trip.yaml" /etc/crowdsec/acquis.d/trip.yaml
cp "$d/trip-parser.yaml" /etc/crowdsec/parsers/s01-parse/trip-auth.yaml
cp "$d/trip-bf.yaml" /etc/crowdsec/scenarios/trip-bf.yaml
cp "$d/trip-http-flood.yaml" /etc/crowdsec/scenarios/trip-http-flood.yaml
cp "$d/trip-http-probe.yaml" /etc/crowdsec/scenarios/trip-http-probe.yaml
f=/var/log/trip/machine.json
if [ ! -s "$f" ]; then
  pw=$(head -c 24 /dev/urandom | base64 | tr -d '/+=\n')
  printf '{"id":"trip","password":"%s"}\n' "$pw" > "$f"
  chown 1000:1000 "$f"; chmod 600 "$f"
fi
pw=$(sed -n 's/.*"password":"\([^"]*\)".*/\1/p' "$f")
( until cscli lapi status >/dev/null 2>&1; do sleep 3; done
  cscli machines add trip --password "$pw" --force -f /dev/null >/dev/null 2>&1 || cscli machines add trip --password "$pw" -f /dev/null >/dev/null 2>&1 ) &
exec /bin/bash /docker_start.sh
