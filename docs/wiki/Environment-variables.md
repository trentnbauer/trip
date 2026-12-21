# Environment variables

Put these in `.env` next to `compose.yaml`. Every variable in `.env` reaches the app. On/off settings are written `true` or `false`.

| Variable | Default | What it does |
|---|---|---|
| `APP_IMAGE` | `ghcr.io/__owner__/__app__:latest` | The image to run. Pin a release (`…:1.2.3`) to choose when you upgrade. |
| `APP_BIND_ADDRESS` | `127.0.0.1` | Where the port is published. `0.0.0.0` reaches it from other devices; turn sign-in on first. |
| `APP_PORT` | `3000` | The port on this machine. |
| `TZ` | `Etc/UTC` | Time zone, for times in logs and schedules. |
| `APP_SECRET_KEY` | empty | Encrypts every API key, secret and token the app stores. Generate one with `openssl rand -hex 32` and keep it here, **outside the data volume**, so a copy of the data alone cannot read the secrets. Empty: a random key is made on first start and kept as `secret.key` in the data volume, with a warning in the log. Never in the env export, a backup or a log. |
| `TRUST_PROXY` | `false` | Trusts `X-Forwarded-Proto` for secure-cookie handling behind a proxy. For client IPs, use the exact `CROWDSEC_TRUSTED_PROXIES` list. |
| `PROVIDER_USER_AGENT` | empty | Descriptive application User-Agent required when Nominatim or Overpass is configured. |
| `NOMINATIM_BASE_URL` | empty | Explicit Nominatim-compatible geocoding endpoint; empty disables geocoding. |
| `OVERPASS_ENDPOINT` | empty | Explicit Overpass interpreter endpoint; empty disables place search. |
| `OSRM_BASE_URL` | empty | Explicit OSRM-compatible routing endpoint; empty disables routing. |
| `AI_BASE_URL` | empty | OpenAI-compatible API base URL. Configure together with `AI_MODEL`. |
| `AI_MODEL` | empty | Model identifier for the configured OpenAI-compatible API. |
| `AI_API_KEY` | empty | Optional bearer token for hosted AI providers. Keep it in `.env`; never commit or log it. |
| `AI_PROVIDER_NAME` | `openai-compatible` | Optional provider identifier used in response metadata. |

| `CROWDSEC_IMAGE` | `crowdsecurity/crowdsec:v1.8.2` | Optional CrowdSec engine image override; the default is version-pinned. |
| `CROWDSEC_DISABLE` | `false` | Turns off CrowdSec enforcement and event logging in the app. |
| `CROWDSEC_LAPI_URL` | empty | CrowdSec Local API URL. |
| `BOUNCER_KEY_trip` | empty | CrowdSec bouncer key; read-only decisions. |
| `CROWDSEC_TRUSTED_PROXIES` | empty | Exact proxy IP addresses (comma-separated) allowed to supply the client IP in X-Forwarded-For. |
| `CROWDSEC_FAILURE_ACTION` | `pass` | `pass` (fail open) or `ban` (fail closed) if CrowdSec cannot be reached. |
| `CROWDSEC_LOG_FILE` | empty | Shared JSONL auth-event file for the CrowdSec acquisition container. |
| `CROWDSEC_MACHINE_FILE` | empty | Stack-generated machine credentials file, readable by Trip only. |
| `CROWDSEC_MACHINE_ID` / `CROWDSEC_MACHINE_PASSWORD` | empty | Optional existing CrowdSec machine login. |
| `FAIL2BAN_DISABLE` | `false` | Turns off Fail2Ban enforcement and event logging in the app. |
| `FAIL2BAN_DIR` | empty | Shared volume path used for Fail2Ban auth.log and ban markers. CrowdSec takes precedence if both are configured. |
| `TURNSTILE_SITE_KEY` | empty | Cloudflare Turnstile public site key. Required with the secret to enable challenge fail-over. |
| `TURNSTILE_SECRET_KEY` | empty | Cloudflare Turnstile secret key. Keep it in `.env`; never commit or expose it to the browser. |


## External providers

The provider variables can also be set in [Admin settings](Admin-settings) instead. A variable set here wins and shows as locked there.


All provider integrations are disabled by default. Set only the endpoints you operate or have permission to use; the app does not select public Nominatim, Overpass or OSRM services automatically.

Nominatim and Overpass both require `PROVIDER_USER_AGENT`. Use a descriptive value that identifies the app and provides a contact route. Read the relevant provider's usage policy before configuring a public service. OSRM and the AI provider are independently optional.

To enable AI suggestions, set both `AI_BASE_URL` and `AI_MODEL`. Set `AI_API_KEY` only when the service requires bearer authentication. Local OpenAI-compatible servers can omit the key.


CrowdSec and Fail2Ban are alternatives. Use the matching Compose overlay, not both. The base `compose.yaml` does not enable either integration. If the selected engine is unreachable, or neither engine is configured, Trip can fall back to Turnstile when both Turnstile keys are set. Fail2Ban's sidecar updates a shared health marker so Trip can detect when the sidecar stops responding.