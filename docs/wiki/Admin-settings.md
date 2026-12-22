# Admin settings

Open **⚙ Settings**, then **Admin settings ›**. These settings apply to everyone using this server and are saved in its database as you change them.

Admin settings requires an administrator session. Keep sign-in enabled when exposing Trip beyond this machine.

## Sections

- **People & roles:** view accounts, create member/admin accounts with one-time setup codes, change roles, regenerate a setup code (this signs the person out, ends their password and removes their API keys), and remove another account. The last administrator and your own account cannot be removed accidentally.
- **Sign-in:** [single sign-on](Single-sign-on) with your identity provider, and its last sign-in and last problem.
- **Maps & places:** the location search (Nominatim), places (Overpass) and routing (OSRM) servers, and the User-Agent that Nominatim and Overpass require.
- **AI ideas:** the OpenAI-compatible server address, model, display name and API key.
- **Security:** CrowdSec or Fail2Ban status, blocklists and the Turnstile fail-over.
- **Cloudflare Tunnel:** token-only connector or API-managed tunnel, Access allowlist, DNS and ingress configuration. Secrets are write-only and encrypted in the database.
- **Backups:** inspect recent local backups, next scheduled run, retention and off-host copy status, create a backup immediately, and set the schedule.
- **Activity log:** review the latest 100 sign-ins, account changes, settings changes, IP bans, backup events, changes to who can see a trip, deleted trips and admins' changes to other people's trips. Secret values are not recorded.
- **Env file:** enable and download a generated `trip.env` containing the current configuration. The switch requires a recent sign-in, is unavailable while `AUTH_DISABLE` is on, and can be locked off with `ALLOW_ENV_EXPORT=false`. Treat the downloaded file as a secret.
## Filling in Maps & places

Each card lists servers that are tried in order: if one doesn't answer, the next is used. Press **+ Add server**, paste an address, then **Test**: it asks the server a real question, so a working one shows *Answering* with HTTP 200. For routing it also says whether the server can avoid toll roads (the public OSRM servers can't). A card shows **On** once it has a working server. Set **Identify this app** first, because location search and places stay off without it.

| Card | What to enter | Example |
|---|---|---|
| **Identify this app** | A name for this app and a way to contact you. Nominatim and Overpass refuse requests that don't say who is asking. | `trip (you@example.com)` |
| **Location search** | A Nominatim server. It finds start points, destinations and stops by name, and is needed for Home, New trip and *Plan a whole trip*. | `https://nominatim.openstreetmap.org` |
| **Places** | An Overpass server, for lookouts, beaches, cafés and places to stay along the route. AI ideas needs it. | `https://overpass-api.de/api/interpreter` |
| **Routing** | An OSRM server, for driving times, distances and route lines. Without one, legs are straight-line estimates. | `http://osrm:5000`, the routing container in `compose.yaml`, or a public server such as `https://router.project-osrm.org` |
| **Routing (Valhalla)** | A Valhalla server, asked before the OSRM ones. Unlike OSRM it can leave out unpaved roads, so *Sealed roads only* and *Prefer sealed roads* are followed. | `https://valhalla1.openstreetmap.de` (public, light use) |
| **Weather** | An Open-Meteo server, for a forecast on each dated day. No key is needed. | `https://api.open-meteo.com` |

- The public Nominatim and Overpass servers are free for light use: about one request a second, with a real contact in *Identify this app*. Read their usage policies, or run your own for heavy use.
- `compose.yaml` already sets Routing to its own OSRM container, so that card shows locked. That container downloads the roads for `OSRM_REGION` (Australia by default) on first start, which can take a while. A separate `osrm-fetch` container downloads them first, retrying if Geofabrik doesn't answer.
- **Public routing instead of the container:** `https://router.project-osrm.org` and `https://routing.openstreetmap.de/routed-car` answer like the bundled one, with no download and no disk space. They are shared demo services: fine for planning a few trips, not for heavy use, and they can be slow or down. They can't avoid toll roads, so routes may use them. To switch, delete the `OSRM_BASE_URL` line and the `osrm-fetch` and `osrm` services from your compose file (or set `OSRM_REGION=off`), restart, then add the server here.
- **Gravel and tolls:** OSRM can't leave out unpaved roads, so with only OSRM servers a trip set to *Sealed roads only* keeps straight-line legs, and *Prefer sealed roads* is ignored. Add a Valhalla server for both. **Test** says what each server can do: *can avoid unpaved roads*, and *can avoid toll roads*, *can't*, or *avoids toll roads where it can*. The public Valhalla server is the last kind: it won't strictly exclude tolls, so Trip asks it to avoid them and only counts a route as toll-free when none of it is tolled. Checked on real roads: Lorne to Forrest is 44.7 km with 3.7 km unsealed, or 51.1 km and fully sealed with *Sealed roads only*.
- Saving *Identify this app* fills in the public servers above for any card that is empty and not set by the environment. To run your own instead, see [Self-hosting maps](Self-hosting-maps), which also lists the disk space each needs.
- When everything works, export the env file (**Env file** section) so these settings can be restored. See [Environment variables](Environment-variables).

## Filling in AI ideas

1. Pick a **Provider**. *OpenAI-compatible* fills in `https://api.openai.com/v1` and model `gpt-4o-mini`; change the address for OpenRouter, Groq, LM Studio and similar. *Ollama (local)* fills in `http://localhost:11434/v1` and `llama3.1`. In Docker, use the address of the machine running Ollama instead of `localhost`.
2. Check the **Model** is one your service offers. **Shown as** is only the name Trip shows.
3. Paste the **API key** (not needed for Ollama). If you paste the key first, the provider's address and model are filled in for you.
4. Press **Test**. The card shows **On** once the address and model are set. AI ideas also needs **Places** in Maps & places, and *Plan a whole trip* needs **Location search**.

## Filling in Security

| Card | What to enter |
|---|---|
| **Cloudflare Turnstile** | In the Cloudflare dashboard, go to **Turnstile**, add a widget for Trip's hostname, and paste its **site key** here and its **secret key** in the card below. Sign-in then asks for the challenge when CrowdSec or Fail2Ban can't be reached, or always when neither is set up. *When Cloudflare can't be reached* chooses between letting sign-in through (the default) and blocking it. |
| **Limits** | Requests one address may make a minute. Admins are never limited. `0` turns it off. |
| **CrowdSec settings** | Shown when CrowdSec is on. *Trusted proxies* lists the exact addresses of proxies in front of Trip, such as your reverse proxy, separated by commas. *When CrowdSec can't be reached* chooses between letting visitors through (the default) and blocking them. See [CrowdSec](CrowdSec). |

## Filling in Sign-in

Optional: let people sign in with your identity provider. See [Single sign-on](Single-sign-on).

## Filling in Garage

Optional. Enter **Garage address** (such as `https://garage.example.com`). Then, in Garage, make an API key under **Settings › Security › API keys** and paste it into **API key**. The key acts as the person who made it. Press **Test connection**: it shows how many cars Trip can see.

## Filling in Backups

The **Schedule** card sets **Hours between backups** (default 24), **Days to keep backups** (default 30) and **Back up when Trip starts**. A new schedule applies from the next start of Trip. See [Database backup](Database-Backup).

## The environment wins

A setting also given as an environment variable (see [Environment variables](Environment-variables)) is shown locked, with the variable's name. The environment's value is used on every start, whatever was saved.

## The API key

- It is **write-only**: encrypted with `APP_SECRET_KEY` (AES-256-GCM), never returned by the API, never logged, and **left out of backups**. After restoring a backup, enter it again.
- **Changing the AI server address removes the saved key** (setting it the first time doesn't), so the key is only ever sent to the address it was saved for.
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
