# Admin settings

Open **Settings** (the sliders icon in the top bar), then **Admin settings ›**. These settings apply to everyone using this server and are saved in its database as you change them.

Only admins can open them. Keep sign-in on when Trip can be reached from beyond this machine.

## Sections

- **People & roles:** add people with a one-time setup code, change their role, name or email address, give them a new code, or remove them. You can't remove yourself or the last admin. See [Signing in](Signing-in).
- **Sign-in:** [single sign-on](Single-sign-on) with your identity provider and [Cloudflare sign-in](Cloudflare-Tunnel#cloudflare-sign-in), each with its last sign-in and last problem.
- **Maps & places:** the location search (Nominatim), places (Overpass), routing (Valhalla and OSRM) and weather (Open-Meteo) servers, place photos (Wikimedia Commons), [Google Maps details](Google-Maps-Details), and the User-Agent that Nominatim, Overpass and Wikimedia require.
- **AI ideas:** one or more AIs, each with its provider, address, model and API key. Also the [AI log](AI-Suggestions#the-ai-log), to read what the AI answered.
- **Email:** your mail server, a test email, and the switch for update emails. See [Email](Email).
- **Security:** [CrowdSec](CrowdSec) or [Fail2Ban](Fail2Ban) status and blocklists, [Turnstile](Turnstile), and the request limit.
- **Cloudflare Tunnel:** reach Trip from outside your network with no open ports. See [Cloudflare Tunnel](Cloudflare-Tunnel).
- **Garage:** connect Trip to [Garage](Garage).
- **Backups:** inspect recent local backups, next scheduled run and retention, create a backup immediately, and set the schedule.
- **Activity log:** review the latest 100 sign-ins, account changes, settings changes, IP bans, backup events, changes to who can see a trip, deleted trips and admins' changes to other people's trips. Secret values are not recorded.
- **Env file:** enable and download a generated `trip.env` containing the current configuration. The switch requires a recent sign-in, is unavailable while `AUTH_DISABLE` is on, and can be locked off with `ALLOW_ENV_EXPORT=false`. Each download turns the switch off again. Treat the downloaded file as a secret.

## Turning features on and off

Every feature has a switch at the top of its card. It works at once, and turning a feature off keeps what you entered, so turning it on again needs nothing typed.

- A feature comes on by itself once its details are filled in. Until then its switch is greyed out.
- A greyed-out switch with a lock note is set by an environment variable (see [Environment variables](Environment-variables)).
- The CrowdSec or Fail2Ban switch works once one of their compose files is in use.
- Turning the tunnel off asks first, because you may be using it to reach Trip.
- Turning scheduled backups off asks first, because nothing is backed up by itself after that.

## Filling in Maps & places

Each card lists servers that are tried in order: if one doesn't answer, the next is used. Press **+ Add server**, paste an address, then **Test**: it asks the server a real question, so a working one shows *Answering* with HTTP 200. For routing it also says whether the server can avoid toll roads (the public OSRM servers can't). A card's switch comes on once it has a server. Set **Identify this app** first, because location search and places stay off without it.

| Card | What to enter | Example |
|---|---|---|
| **Identify this app** | A name for this app and a way to contact you. Nominatim, Overpass and Wikimedia refuse requests that don't say who is asking. | `trip (you@example.com)` |
| **Location search** | A Nominatim server. It finds start points, destinations and stops by name, and is needed for Home, New trip and *Plan a whole trip*. | `https://nominatim.openstreetmap.org` |
| **Places** | An Overpass server, for lookouts, beaches, cafés and places to stay along the route. AI ideas needs it. | `https://overpass-api.de/api/interpreter` |
| **Routing** | An OSRM server, for driving times, distances and route lines. Without one, legs are straight-line estimates. | `http://osrm:5000`, the routing container in `compose.yaml`, or a public server such as `https://router.project-osrm.org` |
| **Routing (Valhalla)** | A Valhalla server, asked before the OSRM ones. Unlike OSRM it can leave out unpaved roads, so *Sealed roads only* and *Prefer sealed roads* are followed. | `https://valhalla1.openstreetmap.de` (public, light use) |
| **Weather** | An Open-Meteo server, for a forecast on each dated day. No key is needed. | `https://api.open-meteo.com` |

- **Place photos** has nothing to fill in. It is on once *Identify this app* is saved, and shows Wikimedia Commons photos when a stop is selected on the map and with [AI ideas](AI-Suggestions). While it is on, your server sends the name and position of each stop someone selects to Wikimedia, and their browser loads the photos from it. What is found is saved for 30 days, so the same place isn't looked up again.
- **Google Maps** needs your own key from Google. The card lists the steps, with the address to restrict the key to. See [Google Maps details](Google-Maps-Details).
- The public Nominatim and Overpass servers are free for light use: about one request a second, with a real contact in *Identify this app*. Read their usage policies, or run your own for heavy use.
- **"Couldn't check for unsealed roads" or fuel stations, or What's ahead says the places service isn't answering:** the public Overpass server is refusing requests (HTTP 429 in the log), and it blocks an address for a while if it is asked too often (`ECONNREFUSED` in the log, and **Test** says the server refused the connection). Trip then waits before asking again, up to 10 minutes. The block ends by itself. If it keeps happening, list a second server after the first, or [run your own](Self-hosting-maps).
- `compose.yaml` already sets Routing to its own OSRM container, so that card shows locked. That container downloads the roads for `OSRM_REGION` (Australia by default) on first start, which can take a while. A separate `osrm-fetch` container downloads them first, retrying if Geofabrik doesn't answer.
- **Public routing instead of the container:** `https://router.project-osrm.org` and `https://routing.openstreetmap.de/routed-car` answer like the bundled one, with no download and no disk space. They are shared demo services: fine for planning a few trips, not for heavy use, and they can be slow or down. They can't avoid toll roads, so routes may use them. To switch, delete the `OSRM_BASE_URL` line and the `osrm-fetch` and `osrm` services from your compose file (or set `OSRM_REGION=off`), restart, then add the server here.
- **Gravel and tolls:** OSRM can't leave out unpaved roads, so with only OSRM servers a trip set to *Sealed roads only* keeps straight-line legs, and *Prefer sealed roads* is ignored. Add a Valhalla server for both. **Test** says what each server can do: *can avoid unpaved roads*, and *can avoid toll roads*, *can't*, or *avoids toll roads where it can*. The public Valhalla server is the last kind: it won't strictly exclude tolls, so Trip asks it to avoid them and only counts a route as toll-free when none of it is tolled. Checked on real roads: Lorne to Forrest is 44.7 km with 3.7 km unsealed, or 51.1 km and fully sealed with *Sealed roads only*.
- Saving *Identify this app* fills in the public servers above for any card that is empty and not set by the environment. To run your own instead, see [Self-hosting maps](Self-hosting-maps), which also lists the disk space each needs.
- When everything works, export the env file (**Env file** section) so these settings can be restored. See [Environment variables](Environment-variables).

## Fires, floods and closed roads

This card in Maps & places warns about [emergencies and closed roads](Planning-a-trip#fires-floods-and-closed-roads) on trips about to start, in Victoria only.

- **Fires and floods** need no key and are on from the start. Your server asks `emergency.vic.gov.au` when someone has a trip in Victoria open that starts today or tomorrow, or is under way, at most once every 5 minutes.
- **Closed roads** need a free key. Make an account on [Transport Victoria's open data site](https://opendata.transport.vic.gov.au/), copy the API key from your profile, paste it here and press **Test connection**. Without one, each day says that closed roads aren't checked.
- **"Couldn't fully check"** on a trip means a list couldn't be read, was out of date or held something Trip didn't understand. The reason is in the container's log, on a line starting `Trip provider (VicEmergency)` or `Trip provider (Victorian road closures)`.
- The switch turns all of it off and keeps the key.

This has been tested against copies of the two services, not yet the live ones from a running Trip. Check that a trip starting today shows a "Checked" time.

## Filling in AI ideas

Each AI has its own box, with its own provider, address, model and key. Select a box to open or close it. **＋ Add another AI** adds one, up to 5 in all, and **Remove this AI** in a box deletes it. The first one is always asked first and can't be removed.

1. Pick a **Provider**. It fills in the address, and a model for OpenAI, Google Gemini and Ollama. *Other* takes any other OpenAI-compatible service. For Ollama or LM Studio with Trip in Docker, use the address of the machine it runs on instead of `localhost`. Changing the provider or address removes the box's saved key.
2. Check the **Model** is one the provider offers. You can list several with commas between them, such as `gemini-3.8-flash, gemini-3.5-flash-lite`: the next one is asked when one is busy or doesn't answer within 30 seconds. Small models name fewer places that are really along your road. OpenAI switches `gpt-4o-mini`, an earlier default, off on 14 January 2027.
3. Paste the **API key** (not needed for a local AI).
4. Press **Test connection**. The switch comes on once the first AI has an address and a model. Another AI is left out until it has both. AI ideas also needs **Places** in Maps & places, and *Plan a whole trip*, and places the AI knows itself, need **Location search**.

**When to ask it**, for each AI after the first:

- *Backup* (the default): only when the first AI doesn't answer. Several backups are asked in turn, from the top.
- *Always*: for places in every search, at the same time as the first AI. Each one's places appear as soon as it answers, so a slow one doesn't hold up the others, but the search ends when all are done, so times for a whole trip can come later. **Stop looking** ends it sooner. A place that several name is shown once. A search along one drive or around a spot shows up to 10 places for each AI asked at once, at most 30. Every search uses the allowance of each. If one doesn't answer, you get the others' places.

Reading your request and planning the days need one answer, so those are asked of the first AI, and of the others in turn, from the top, only when it doesn't answer.

**When an AI is busy.** Trip moves on to the next model, or the next AI, when a model is overloaded, out of free allowance, gone, or silent for 30 seconds, and when a service refuses its key. A model that failed is asked last for the next 5 minutes. The last one asked gets a full minute. The last model of an AI after the first gets 2 minutes, since it may be a slow local one. The [AI log](AI-Suggestions#the-ai-log) shows which model gave each answer.

**A local AI, such as Ollama.** Use an address like `http://192.168.1.20:11434/v1` and leave the key empty. Ollama has to listen on your network, not only on its own machine (`OLLAMA_HOST=0.0.0.0`). Put the fastest AI first, since it also plans the days. A small model on an older graphics card can need most of the 2 minutes, and one that thinks before it answers can run past them, so pick one that doesn't or turn that off. This has been tested with stand-in services, not with a real Ollama.

## Filling in Security

| Card | What to enter |
|---|---|
| **Cloudflare Turnstile** | The **site key** and **secret key** of a Turnstile widget. See [Turnstile](Turnstile) for the steps and when people are asked. |
| **Limits** | Requests one address may make a minute. Admins are never limited. `0` turns it off. |
| **CrowdSec settings** | Shown when CrowdSec is on. *Trusted proxies* lists the exact addresses of proxies in front of Trip, such as your reverse proxy, separated by commas. *When CrowdSec can't be reached* chooses between letting visitors through (the default) and blocking them. See [CrowdSec](CrowdSec). |

## Filling in Garage

Optional. Enter **Garage address** (such as `https://garage.example.com`). Then, in Garage, make an API key under **Settings › Security › API keys** and paste it into **API key**. The key acts as the person who made it. Press **Test connection**: it shows how many cars Trip can see.

## Filling in Backups

The switch on the **Scheduled backups** card turns them on or off at once. With them off, Trip makes a backup only when you press **Create backup now**, and backups you already have are kept.

The same card sets **Hours between backups** (default 24), **Days to keep backups** (default 30) and **Back up when Trip starts**. A new schedule applies from the next start of Trip. See [Database backup](Database-Backup).

## The environment wins

A setting also given as an environment variable (see [Environment variables](Environment-variables)) is shown locked, with the variable's name. The environment's value is used on every start, whatever was saved.

## Saved keys and tokens

Every API key, token and secret works the same way:

- It is **write-only**: encrypted with `APP_SECRET_KEY` (AES-256-GCM), never returned by the API, never logged, and **left out of backups**. After restoring a backup, enter it again.
- **Changing the AI, Garage or mail server address removes its saved key or password** (setting it the first time doesn't), so the key is only ever sent to the address it was saved for.
- If `APP_SECRET_KEY` changes, the saved key can't be read. Admin settings says so; enter it again. To move from the key Trip made to your own variable without losing anything, set `APP_SECRET_KEY` to the contents of `secret.key` in the data volume (`docker compose exec app cat /data/secret.key`), restart, and check the saved keys still work. Keep a copy of the key somewhere safe, then delete `secret.key`. Rotating with `APP_SECRET_KEY_PREVIOUS` is not supported yet.

## API

| Request | What it does |
|---|---|
| `GET /api/admin/settings` | Every setting with `source` (`env`, `saved` or `unset`), `locked`, `set`, and `value` for non-secret settings; which providers are on; `problems` for services that are off. |
| `PATCH /api/admin/settings` | Body `{ "values": { "OSRM_BASE_URL": "https://…", "AI_MODEL": null } }`. A string saves, `null` clears. Locked, unknown or malformed settings return `400` and nothing is saved. |
| `POST /api/admin/settings/{KEY}/test` | For an address setting: `{ ok, status, ms }` or `{ ok: false, error }`. |
