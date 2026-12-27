# Environment variables

Put these in `.env` next to `compose.yaml`. Every variable in `.env` reaches the app. On/off settings are written `true` or `false`.

| Variable | Default | What it does |
|---|---|---|
| `TRIP_VER` | `latest` | The version to run. Pin a release (`1.2.3`) to choose when you upgrade. |
| `TRIP_PORT` | `3000` | The port on this machine. Other devices on your network can reach it. |
| `OSRM_VER` | `v26.11.0-debian` | The routing service's version: a `-debian` tag from v26.7 on. |
| `OSRM_REGION` | `australia-oceania/australia` | The roads the bundled routing service uses: a [Geofabrik](https://download.geofabrik.de) path, or an `https://` link to a `.osm.pbf` file. `off` turns it off. See [Self-hosting maps](Self-hosting-maps). |
| `TZ` | `Etc/UTC` | Time zone, for times in logs and schedules, and for trips whose starting place has no time zone of its own. |
| `APP_SECRET_KEY` | empty | Encrypts every API key, secret and token the app stores. Generate one with `openssl rand -hex 32` and keep it here, **outside the data volume**, so a copy of the data alone cannot read the secrets. Empty: a random key is made on first start and kept as `secret.key` in the data volume, with a warning in the log. Never in the env export, a backup or a log. |
| `AUTH_DISABLE` | `false` | `true` turns sign-in off, so **everyone who can reach Trip is an admin**. Only for getting back in; see [Signing in](Signing-in). |
| `ALLOW_ENV_EXPORT` | `true` | `false` locks off the env file download in Admin settings. |
| `TRUST_PROXY` | `false` | Trusts `X-Forwarded-Proto` for secure-cookie handling behind a proxy. Browsers that open Trip over HTTPS get a secure cookie either way. For client IPs, use the exact `CROWDSEC_TRUSTED_PROXIES` list. |
| `PROVIDER_USER_AGENT` | empty | Descriptive application User-Agent required when Nominatim or Overpass is configured. Setting it also turns on place photos. |
| `NOMINATIM_BASE_URL` | empty | Explicit Nominatim-compatible geocoding endpoint; empty disables geocoding. |
| `OVERPASS_ENDPOINT` | empty | Explicit Overpass interpreter endpoint; empty disables place search. |
| `OSRM_BASE_URL` | empty | Explicit OSRM-compatible routing endpoint; empty disables routing. |
| `VALHALLA_BASE_URL` | empty | Valhalla routing servers, such as `https://valhalla1.openstreetmap.de`, asked before `OSRM_BASE_URL`. Needed to follow *Sealed roads only* and *Prefer sealed roads*. |
| `WEATHER_BASE_URL` | empty | Open-Meteo-compatible forecast endpoint, such as `https://api.open-meteo.com`; empty turns the forecast off. |
| `GOOGLE_MAPS_API_KEY` | empty | A Google Maps Platform key, for Google's photos, reviews and hours of each stop, up to Google's free monthly amount. See [Google Maps details](Google-Maps-Details). Everyone signed in can see it in their browser, so restrict it to Trip's address. |
| `AI_BASE_URL` | empty | OpenAI-compatible API base URL. Configure together with `AI_MODEL`. |
| `AI_MODEL` | empty | Model identifier for the configured OpenAI-compatible API. Several, with commas between them, are asked in turn when one is busy or doesn't answer, such as `gemini-3.8-flash, gemini-3.5-flash-lite`. |
| `AI_API_KEY` | empty | Optional bearer token for hosted AI providers. Keep it in `.env`; never commit or log it. |
| `AI_PROVIDER_NAME` | `openai-compatible` | Optional provider identifier used in response metadata. Only set here. |
| `AI_BACKUP_BASE_URL` | empty | A second OpenAI-compatible service, such as a local one. `AI_BACKUP_MODE` says when it is asked. Used once `AI_BACKUP_MODEL` is set too. |
| `AI_BACKUP_MODEL` | empty | Its model, or several with commas between them. |
| `AI_BACKUP_API_KEY` | empty | Its key, only ever sent to `AI_BACKUP_BASE_URL`. Keep it in `.env`; never commit or log it. |
| `AI_BACKUP_MODE` | `backup` | `backup` asks the second service only when no model in `AI_MODEL` answers. `always` asks it for places in every search too. See [Admin settings](Admin-settings#filling-in-ai-ideas). |
| `AI_3_BASE_URL`, `AI_3_MODEL`, `AI_3_API_KEY`, `AI_3_MODE` | empty | A third service, with the same four settings as `AI_BACKUP_…`. `AI_4_…` and `AI_5_…` add a fourth and fifth. |
| `GARAGE_BASE_URL` | empty | Your [Garage](Garage) address, such as `https://garage.example.com`. |
| `GARAGE_API_KEY` | empty | An API key made in Garage. Keep it in `.env`; never commit or log it. |
| `BACKUP_DISABLE` | `false` | `true` turns scheduled backups off, including the one made when Trip starts. Backups you have are kept, and an admin can still make one. |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between backups (1 to 8760). See [Database backup](Database-Backup). |
| `BACKUP_RETENTION_DAYS` | `30` | Days to keep backups (1 to 3650). |
| `BACKUP_RUN_ON_START` | `true` | Make a backup each time Trip starts. |
| `TUNNEL_ENABLED` | `false` | Enables the built-in Cloudflare Tunnel connector. |
| `TUNNEL_NAME` | `Trip` | Name of the managed Cloudflare tunnel in API mode. |
| `CLOUDFLARE_ACCOUNT_ID` | empty | Cloudflare account ID for API-managed tunnel provisioning. |
| `CLOUDFLARE_API_TOKEN` | empty | Secret API token (Custom token) with Account › Cloudflare Tunnel › Edit, Account › Access: Apps and Policies › Edit and Zone › DNS › Edit, for your account and the hostname’s domain. Stored encrypted if saved in Admin settings. |
| `APP_HOSTNAME` | empty | Public hostname to route to Trip, e.g. `trip.example.com`; its zone must be on the same Cloudflare account. |
| `ACCESS_ALLOW` | `public` | Who Cloudflare Access lets through in API mode: `users` (everyone with a Trip account and an email) or `public` (bypass). Trip's own sign-in applies too, unless [Cloudflare sign-in](Cloudflare-Tunnel#cloudflare-sign-in) is on. |
| `TUNNEL_TOKEN` | empty | Secret token for token-only mode. Create the tunnel, route and DNS record yourself in Cloudflare. API mode takes precedence when its API token and account ID are configured. |
| `CROWDSEC_VER` | `v1.8.2` | The CrowdSec engine's version. |
| `CROWDSEC_DISABLE` | `false` | `true` turns off CrowdSec enforcement and event logging in the app. |
| `CROWDSEC_LAPI_URL` | empty | CrowdSec Local API URL. |
| `BOUNCER_KEY_trip` | empty | CrowdSec bouncer key; read-only decisions. |
| `CROWDSEC_TRUSTED_PROXIES` | empty | Exact proxy IP addresses (comma-separated) allowed to supply the client IP in X-Forwarded-For. |
| `CROWDSEC_FAILURE_ACTION` | `pass` | `pass` (fail open) or `ban` (fail closed) if CrowdSec cannot be reached. |
| `CROWDSEC_LOG_FILE` | empty | Shared JSONL auth-event file for the CrowdSec acquisition container. |
| `CROWDSEC_MACHINE_FILE` | empty | Stack-generated machine credentials file, readable by Trip only. |
| `CROWDSEC_MACHINE_ID` / `CROWDSEC_MACHINE_PASSWORD` | empty | Optional existing CrowdSec machine login. |
| `RATE_LIMIT_PER_MINUTE` | `600` | Requests one address (for IPv6, one `/64` block) may make a minute before it gets HTTP 429 "Too many requests". Signed-in admins, the server itself and `/healthz` are never limited. `0` turns it off. Works with or without CrowdSec or Fail2Ban. |
| `FAIL2BAN_DISABLE` | `false` | `true` turns off Fail2Ban enforcement and event logging in the app. |
| `FAIL2BAN_DIR` | empty | Shared volume path used for Fail2Ban auth.log and ban markers. CrowdSec takes precedence if both are configured. |
| `OAUTH_ISSUER` | empty | Address of your OpenID Connect provider, for [single sign-on](Single-sign-on). It must be https. |
| `OAUTH_CLIENT_ID` | empty | The client ID the provider gave Trip. |
| `OAUTH_CLIENT_SECRET` | empty | The client secret the provider gave Trip. |
| `OAUTH_NAME` | `SSO` | The provider's name on the "Continue with" button. |
| `OAUTH_TRUST_EMAIL` | `false` | `true` accepts an email the provider doesn't say is verified. See [Single sign-on](Single-sign-on) first. |
| `ACCESS_TEAM_DOMAIN` | empty | Your Cloudflare team's address, such as `team.cloudflareaccess.com`, for [Cloudflare sign-in](Cloudflare-Tunnel#cloudflare-sign-in). |
| `ACCESS_AUD` | empty | The Application Audience (AUD) tag of an Access application you made yourself. Not used in API mode, where Trip makes the application and knows its tag. |
| `APP_URL` | empty | The address people open Trip at, such as `https://trip.example.com`, for links in [emails](Email). Empty: `APP_HOSTNAME` is used. |
| `SMTP_HOST` | empty | Your mail server, such as `smtp.gmail.com`. Email is on once this and `SMTP_FROM` are set. See [Email](Email). |
| `SMTP_PORT` | `587` | The mail server's port. `465` when `SMTP_SECURITY` is `ssl`. |
| `SMTP_SECURITY` | `starttls` | `starttls`, `ssl`, or `none` for a mail server on your own network. |
| `SMTP_USER` | empty | The username, if the mail server needs one. |
| `SMTP_PASSWORD` | empty | Its password, often an app password. Keep it in `.env`; never commit or log it. |
| `SMTP_FROM` | empty | The email address Trip sends from. |
| `SMTP_FROM_NAME` | `Trip` | The sender's name. |
| `SMTP_DISABLE` | `false` | `true` turns all email off and keeps its settings. |
| `UPDATE_EMAIL_DISABLE` | `false` | `true` stops the emails that tell admins a new version is out. |
| `TURNSTILE_SITE_KEY` | empty | Cloudflare Turnstile public site key. Required with the secret to enable challenge fail-over. |
| `TURNSTILE_SECRET_KEY` | empty | Cloudflare Turnstile secret key. Keep it in `.env`; never commit or expose it to the browser. |
| `TURNSTILE_FAILURE_ACTION` | `pass` | When Cloudflare can't be reached: `pass` lets sign-in through, `block` refuses it. |
| `TURNSTILE_DISABLE` | `false` | `true` turns [Turnstile](Turnstile) off, as if no keys were set. Use it to get back in. |
| `NOMINATIM_DISABLE`, `OVERPASS_DISABLE`, `VALHALLA_DISABLE`, `OSRM_DISABLE`, `WEATHER_DISABLE` | `false` | `true` turns off location search, places, Valhalla routing, OSRM routing or the weather, and keeps its servers saved. |
| `COMMONS_DISABLE` | `false` | `true` turns off the Wikimedia Commons photos of stops, on the map and with [AI ideas](AI-Suggestions). |
| `GOOGLE_MAPS_DISABLE` | `false` | `true` turns off [Google Maps details](Google-Maps-Details) and keeps the key. |
| `VICTORIA_ROADS_API_KEY` | empty | A free key from [Transport Victoria's open data site](https://opendata.transport.vic.gov.au/), to warn about [closed roads](Planning-a-trip#fires-floods-and-closed-roads) in Victoria. Fires and floods need no key. |
| `ROAD_ALERTS_DISABLE` | `false` | `true` turns off the warnings about fires, floods and closed roads in Victoria, and keeps the key. |
| `AI_DISABLE` | `false` | `true` turns AI ideas off and keeps its settings. |
| `AI_LOG` | `false` | `true` turns on the [AI log](AI-Suggestions#the-ai-log), which can also be switched on in Admin settings. It is `ai-log.jsonl` in the data folder and holds your trips' places. Above 10 MB it is moved to `ai-log.jsonl.1`, replacing the last one. Not in backups. |
| `GARAGE_DISABLE` | `false` | `true` disconnects [Garage](Garage) and keeps its address and key. |
| `OAUTH_DISABLE` | `false` | `true` turns [single sign-on](Single-sign-on) off and keeps its settings. Passwords keep working. |
| `ACCESS_SIGNIN_DISABLE` | `false` | `true` turns [Cloudflare sign-in](Cloudflare-Tunnel#cloudflare-sign-in) off and keeps its settings. Passwords keep working. |
| `RATE_LIMIT_DISABLE` | `false` | `true` turns the request limit off and keeps its number. |

## Setting them in the app instead

The map, weather, AI, Garage, email, tunnel, Turnstile and backup variables, `CROWDSEC_TRUSTED_PROXIES`, `CROWDSEC_FAILURE_ACTION` and `RATE_LIMIT_PER_MINUTE` can also be set in [Admin settings](Admin-settings). A variable set here wins, and shows as locked there.

Each `*_DISABLE` variable above, apart from `AUTH_DISABLE`, is also a feature's switch in Admin settings. `true` here turns the feature off and locks its switch. `false` or empty leaves the switch to the admin.

## Maps, weather and AI

- `NOMINATIM_BASE_URL`, `OVERPASS_ENDPOINT`, `VALHALLA_BASE_URL`, `OSRM_BASE_URL` and `WEATHER_BASE_URL` each take up to five servers, separated by commas. They are tried in order until one answers.
- `compose.yaml` sets `OSRM_BASE_URL` to its own routing service. The others are off until you set them, or until an admin saves *Identify this app*, which fills in public servers.
- Nominatim and Overpass both need `PROVIDER_USER_AGENT`: a name for your server and a way to contact you. Read a public service's usage policy before using it.
- AI ideas needs both `AI_BASE_URL` and `AI_MODEL`. Set `AI_API_KEY` only if the service asks for one; local servers usually don't.

## Security

- CrowdSec and Fail2Ban are alternatives. Use the matching compose file, not both: see [CrowdSec](CrowdSec) and [Fail2Ban](Fail2Ban). The base `compose.yaml` runs neither.
- [Turnstile](Turnstile) steps in when the one you use can't be reached, or always when neither is set up.
- [Cloudflare Tunnel](Cloudflare-Tunnel) explains the `TUNNEL_`, `CLOUDFLARE_`, `APP_HOSTNAME` and `ACCESS_` variables, and the token permissions.
