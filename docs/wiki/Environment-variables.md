# Environment variables

Put these in `.env` next to `compose.yaml`. Every variable in `.env` reaches the app. On/off settings are written `true` or `false`.

| Variable | Default | What it does |
|---|---|---|
| `TRIP_VER` | `latest` | The version to run. Pin a release (`1.2.3`) to choose when you upgrade. |
| `TRIP_PORT` | `3000` | The port on this machine. Other devices on your network can reach it. |
| `OSRM_VER` | `v26.11.0-debian` | The routing service's version: a `-debian` tag from v26.7 on. |
| `TZ` | `Etc/UTC` | Time zone, for times in logs and schedules. |
| `APP_SECRET_KEY` | empty | Encrypts every API key, secret and token the app stores. Generate one with `openssl rand -hex 32` and keep it here, **outside the data volume**, so a copy of the data alone cannot read the secrets. Empty: a random key is made on first start and kept as `secret.key` in the data volume, with a warning in the log. Never in the env export, a backup or a log. |
| `TRUST_PROXY` | `false` | Trusts `X-Forwarded-Proto` for secure-cookie handling behind a proxy. For client IPs, use the exact `CROWDSEC_TRUSTED_PROXIES` list. |
| `PROVIDER_USER_AGENT` | empty | Descriptive application User-Agent required when Nominatim or Overpass is configured. |
| `NOMINATIM_BASE_URL` | empty | Explicit Nominatim-compatible geocoding endpoint; empty disables geocoding. |
| `OVERPASS_ENDPOINT` | empty | Explicit Overpass interpreter endpoint; empty disables place search. |
| `OSRM_BASE_URL` | empty | Explicit OSRM-compatible routing endpoint; empty disables routing. |
| `VALHALLA_BASE_URL` | empty | Valhalla routing servers, such as `https://valhalla1.openstreetmap.de`, asked before `OSRM_BASE_URL`. Needed to follow *Sealed roads only* and *Prefer sealed roads*. |
| `WEATHER_BASE_URL` | empty | Open-Meteo-compatible forecast endpoint, such as `https://api.open-meteo.com`; empty turns the forecast off. |
| `AI_BASE_URL` | empty | OpenAI-compatible API base URL. Configure together with `AI_MODEL`. |
| `AI_MODEL` | empty | Model identifier for the configured OpenAI-compatible API. |
| `AI_API_KEY` | empty | Optional bearer token for hosted AI providers. Keep it in `.env`; never commit or log it. |
| `AI_PROVIDER_NAME` | `openai-compatible` | Optional provider identifier used in response metadata. |
| `TUNNEL_ENABLED` | `false` | Enables the built-in Cloudflare Tunnel connector. |
| `TUNNEL_NAME` | `Trip` | Name of the managed Cloudflare tunnel in API mode. |
| `CLOUDFLARE_ACCOUNT_ID` | empty | Cloudflare account ID for API-managed tunnel provisioning. |
| `CLOUDFLARE_API_TOKEN` | empty | Secret API token (Custom token) with Account › Cloudflare Tunnel › Edit, Account › Access: Apps and Policies › Edit and Zone › DNS › Edit, for your account and the hostname’s domain. Stored encrypted if saved in Admin settings. |
| `APP_HOSTNAME` | empty | Public hostname to route to Trip, e.g. `trip.example.com`; its zone must be on the same Cloudflare account. |
| `ACCESS_ALLOW` | `public` | Who Cloudflare Access lets through in API mode: `users` (everyone with a Trip account and an email) or `public` (bypass). Trip's own sign-in always applies. |
| `TUNNEL_TOKEN` | empty | Secret token for token-only mode. Create the tunnel, route and DNS record yourself in Cloudflare. API mode takes precedence when its API token and account ID are configured. |

| `CROWDSEC_VER` | `v1.8.2` | The CrowdSec engine's version. |
| `CROWDSEC_DISABLE` | `false` | Turns off CrowdSec enforcement and event logging in the app. |
| `CROWDSEC_LAPI_URL` | empty | CrowdSec Local API URL. |
| `BOUNCER_KEY_trip` | empty | CrowdSec bouncer key; read-only decisions. |
| `CROWDSEC_TRUSTED_PROXIES` | empty | Exact proxy IP addresses (comma-separated) allowed to supply the client IP in X-Forwarded-For. |
| `CROWDSEC_FAILURE_ACTION` | `pass` | `pass` (fail open) or `ban` (fail closed) if CrowdSec cannot be reached. |
| `CROWDSEC_LOG_FILE` | empty | Shared JSONL auth-event file for the CrowdSec acquisition container. |
| `CROWDSEC_MACHINE_FILE` | empty | Stack-generated machine credentials file, readable by Trip only. |
| `CROWDSEC_MACHINE_ID` / `CROWDSEC_MACHINE_PASSWORD` | empty | Optional existing CrowdSec machine login. |
| `RATE_LIMIT_PER_MINUTE` | `600` | Requests one address may make a minute before it gets HTTP 429 "Too many requests". Signed-in admins, the server itself and `/healthz` are never limited. `0` turns it off. Works with or without CrowdSec or Fail2Ban. |
| `FAIL2BAN_DISABLE` | `false` | Turns off Fail2Ban enforcement and event logging in the app. |
| `FAIL2BAN_DIR` | empty | Shared volume path used for Fail2Ban auth.log and ban markers. CrowdSec takes precedence if both are configured. |
| `OAUTH_ISSUER` | empty | Address of your OpenID Connect provider, for [single sign-on](Single-sign-on). It must be https. |
| `OAUTH_CLIENT_ID` | empty | The client ID the provider gave Trip. |
| `OAUTH_CLIENT_SECRET` | empty | The client secret the provider gave Trip. |
| `OAUTH_NAME` | `SSO` | The provider's name on the "Continue with" button. |
| `OAUTH_TRUST_EMAIL` | `false` | `true` accepts an email the provider doesn't say is verified. See [Single sign-on](Single-sign-on) first. |
| `TURNSTILE_SITE_KEY` | empty | Cloudflare Turnstile public site key. Required with the secret to enable challenge fail-over. |
| `TURNSTILE_SECRET_KEY` | empty | Cloudflare Turnstile secret key. Keep it in `.env`; never commit or expose it to the browser. |


## External providers

The provider, Turnstile, `CROWDSEC_TRUSTED_PROXIES`, `CROWDSEC_FAILURE_ACTION`, `RATE_LIMIT_PER_MINUTE` and backup variables can also be set in [Admin settings](Admin-settings) instead. A variable set here wins and shows as locked there.


All provider integrations are disabled by default. Set only the endpoints you operate or have permission to use; the app does not select public Nominatim, Overpass or OSRM services automatically.

Nominatim and Overpass both require `PROVIDER_USER_AGENT`. Use a descriptive value that identifies the app and provides a contact route. Read the relevant provider's usage policy before configuring a public service. OSRM and the AI provider are independently optional.

To enable AI suggestions, set both `AI_BASE_URL` and `AI_MODEL`. Set `AI_API_KEY` only when the service requires bearer authentication. Local OpenAI-compatible servers can omit the key.


CrowdSec and Fail2Ban are alternatives. Use the matching Compose overlay, not both. The base `compose.yaml` does not enable either integration. If the selected engine is unreachable, or neither engine is configured, Trip can fall back to Turnstile when both Turnstile keys are set. Fail2Ban's sidecar updates a shared health marker so Trip can detect when the sidecar stops responding.
## Cloudflare Tunnel

Trip can run `cloudflared` inside the app container, so no inbound port needs to be exposed to the internet.

There are two modes:

- **API mode:** set `TUNNEL_ENABLED=true`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `APP_HOSTNAME`. Trip creates or reuses the named tunnel, creates a Cloudflare Access application and policy first, adds a proxied CNAME, configures the ingress route to `http://127.0.0.1:3000`, then runs the connector. It will not overwrite an unrelated DNS record. The API token needs Account → Cloudflare Tunnel (Edit), Account → Access Apps and Policies (Edit), and Zone → DNS (Edit).
- **Token-only mode:** set `TUNNEL_ENABLED=true` and `TUNNEL_TOKEN`. Create the tunnel, hostname route, DNS and any Access application yourself in Cloudflare; Trip only runs and monitors the connector.

`ACCESS_ALLOW=users` makes Cloudflare Access let in only the emails of Trip's accounts; adding, removing or re-emailing someone updates it. `public` creates a bypass policy; Trip's own sign-in still applies. The Access application is created before DNS is made live.

Secrets saved in **Admin settings → Cloudflare Tunnel** are encrypted using `APP_SECRET_KEY` and never returned to the browser. Environment variables take precedence and lock the corresponding fields. The connector restarts automatically after an unexpected exit. Admin settings shows connection status, setup errors and recent logs.

For CrowdSec and Fail2Ban, Trip reads `CF-Connecting-IP` only when the request comes from the local `cloudflared` process while the built-in tunnel is active; clients cannot supply that header directly.
