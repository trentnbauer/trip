# CrowdSec

Trip can use an existing CrowdSec Security Engine or the bundled optional stack. The engine's Local API is queried for each client address (one-second cache); active ban decisions return HTTP 403. Failed sign-ins are written as JSON events for CrowdSec to parse.

## Bundled engine

Copy `.env.example` to `.env`, then start the stack once so the engine can initialise:

```sh
docker compose -f compose-crowdsec.yaml up -d
docker compose -f compose-crowdsec.yaml exec crowdsec cscli bouncers add trip
```

Copy the generated key into `BOUNCER_KEY_trip` in `.env`, then apply it:

```sh
docker compose -f compose-crowdsec.yaml up -d
```

The CrowdSec sidecar installs Trip's acquisition, parser and scenario files, creates a machine login on first start, and stores its password in the shared `crowdsec-logs` volume for the app to read. The bouncer key is still supplied by you; the machine login is used for future manual add/remove actions.

Five failed sign-ins from one address within one minute raise the `trip/auth-bf` scenario. CrowdSec's profile decides the resulting remediation duration. Verify acquisition with `cscli metrics show acquisition`, parser with `cscli parsers list`, and decisions with `cscli decisions list`.

## Existing engine

Set `CROWDSEC_LAPI_URL`, `BOUNCER_KEY_trip`, and optionally `CROWDSEC_MACHINE_ID` / `CROWDSEC_MACHINE_PASSWORD`. To send events to your own engine, mount a writable shared log file and set `CROWDSEC_LOG_FILE`; install the three YAML files from `docker/crowdsec` into the matching CrowdSec acquisition, parser and scenario directories.

## Trusted proxies

Set `CROWDSEC_TRUSTED_PROXIES` to exact comma-separated IP addresses of reverse proxies that overwrite or safely append `X-Forwarded-For`. Untrusted headers are ignored. Do not list arbitrary clients or networks.

## Failure behaviour

`CROWDSEC_FAILURE_ACTION=pass` (default) fails open if the LAPI cannot be reached; `ban` fails closed. `CROWDSEC_DISABLE=true` disables the integration, as does the *Intrusion prevention* switch in Admin settings. CrowdSec takes precedence over Fail2Ban if both are configured, but use only one Compose variant.

Trip exposes a unified, read-only recent activity feed at `GET /api/admin/security/activity`. It reads the app's own auth-event log, validates each JSONL record, ignores partial or malformed lines, and returns up to 200 events newest first. The same endpoint returns Fail2Ban activity when Fail2Ban is the active provider. The endpoint is part of the admin API and requires an authenticated admin session.

A normalized provider health summary is available at `GET /api/admin/security/health`. It reports provider enablement, engine reachability, CrowdSec machine authentication, auth-log ingestion (`fresh`, `stale`, `no_events`, or `not_configured`), the latest event timestamp, active ban count, and machine-readable degradation reasons. Ingestion is marked stale when the latest recorded auth event is older than 24 hours; this is an activity signal, not proof that the log collector itself is stopped.

**Admin settings › Security** shows the connection, the machine login, the last event and the last ban. You can block an address there, or unblock one. If CrowdSec stops answering, [Turnstile](Turnstile) can take over at sign-in.


## HTTP flood and probe signals

Trip observes completed non-admin HTTP requests when CrowdSec is enabled. It emits a `trip_http_flood` event after 180 requests from one address within 60 seconds (requests from people who are signed in are not counted, as a page full of photos can pass that), and a `trip_http_probe` event after repeated failed requests to common secret-file, VCS, CMS, phpMyAdmin, CGI and actuator probe paths. Signals are rate-limited per address and contain only the event type and source IP; request paths, query strings and bodies are not written. CrowdSec's `trip/http-flood` and `trip/http-probe` trigger scenarios apply the configured remediation profile. These signals complement, rather than replace, failed-sign-in detection.
