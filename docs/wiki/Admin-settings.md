# Admin settings

Open **⚙ Settings**, then **Admin settings ›**. These settings apply to everyone using this server and are saved in its database as you change them.

Admin settings requires an administrator session. Keep sign-in enabled when exposing Trip beyond this machine.

## Sections

- **People & roles:** view accounts, create member/admin accounts with one-time setup codes, change roles, regenerate a setup code, and remove another account. The last administrator and your own account cannot be removed accidentally.
- **Maps & places:** the location search (Nominatim), places (Overpass) and routing (OSRM) servers, and the User-Agent that Nominatim and Overpass require.
- **AI ideas:** the OpenAI-compatible server address, model, display name and API key.
- **Security:** CrowdSec or Fail2Ban status, blocklists and the Turnstile fail-over.
- **Cloudflare Tunnel:** token-only connector or API-managed tunnel, Access allowlist, DNS and ingress configuration. Secrets are write-only and encrypted in the database.
- **Backups:** inspect recent local backups, next scheduled run, retention and off-host copy status, or create a backup immediately. The schedule and retention policy remain environment-configured.
- **Activity log:** review the latest 100 sign-ins, account changes, settings changes, IP bans and backup events. Secret values are not recorded.
- **Env file:** enable and download a generated `trip.env` containing the current configuration. The switch requires a recent sign-in, is unavailable while `AUTH_DISABLE` is on, and can be locked off with `ALLOW_ENV_EXPORT=false`. Treat the downloaded file as a secret.
## The environment wins

A setting also given as an environment variable (see [Environment variables](Environment-variables)) is shown locked, with the variable's name. The environment's value is used on every start, whatever was saved.

## The API key

- It is **write-only**: encrypted with `APP_SECRET_KEY` (AES-256-GCM), never returned by the API, never logged, and **left out of backups**. After restoring a backup, enter it again.
- **Changing the AI server address removes the saved key**, so the key is only ever sent to the address it was saved for.
- If `APP_SECRET_KEY` changes, the saved key can't be read. Admin settings says so; enter it again. Rotating with `APP_SECRET_KEY_PREVIOUS` is not supported yet.

## API

| Request | What it does |
|---|---|
| `GET /api/admin/settings` | Every setting with `source` (`env`, `saved` or `unset`), `locked`, `set`, and `value` for non-secret settings; which providers are on; `problems` for services that are off. |
| `PATCH /api/admin/settings` | Body `{ "values": { "OSRM_BASE_URL": "https://…", "AI_MODEL": null } }`. A string saves, `null` clears. Locked, unknown or malformed settings return `400` and nothing is saved. |
| `POST /api/admin/settings/{KEY}/test` | For an address setting: `{ ok, status, ms }` or `{ ok: false, error }`. |

## Cloudflare Tunnel

The **Cloudflare Tunnel** section can run `cloudflared` inside the Trip container. This means you do not need to publish Trip's application port to the internet.

- **API-managed mode** creates or reuses a tunnel, configures the Cloudflare Access application and allow policy, creates a proxied CNAME, and routes the hostname to Trip. The Access application is created before the DNS record is made live. Trip refuses to replace an unrelated DNS record and removes only old DNS records marked as managed by Trip when the hostname changes.
- **Token-only mode** runs a connector token for a tunnel and route you created yourself in Cloudflare.
- A blank Access allowlist means Cloudflare Access bypasses the email gate; Trip's own sign-in remains required. Trip does not currently convert Cloudflare Access identity into a Trip session.
- The connector restarts after an unexpected exit. The page shows connection state, provisioning errors and recent cloudflared output.

The API token and connector token are stored encrypted and are never shown again. Secret settings are omitted from database backups, so re-enter them after restoring a backup. Environment variables take precedence and lock their fields. See [Environment variables](Environment-variables) for the required Cloudflare permissions and Compose setup.
