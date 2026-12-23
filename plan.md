# Trip App --- Product & Development Plan

> Working plan for a standalone road-trip planning application, kept
> separate from the vehicle-management product.
>
> **Status:** Backend implementation in progress; the planning MVP and several post-trip integration foundations are merged\
> **Project name:** Trip

## Implementation progress

This file is the one to-do list for Trip: GitHub issues are folded in here (§ *Where the open issues went*). An item is ticked only once it is merged into `main`. Items marked *(suggested)* are new ideas from the December 2026 review, not yet agreed.

## Phases

Work goes roughly in this order. Each phase is useful on its own; a later phase never blocks an earlier one. Phases 1, 3, 4 and 5 end with a security review of what they added; a phase isn't finished until its review is done and its findings are fixed or recorded.

### Phase 1 — Finish the platform

What TEMPLATE.md and AGENTS.md ask of every app, and what is missing or half-done. Small, and it unblocks releasing to other people.

- [x] **Env file export** (TEMPLATE.md §3): Admin › Env file, admins only, lists every variable the running config produces with its status (secret values never shown) and downloads `trip.env` with the secrets. Off until an admin turns it on within 5 minutes of signing in; refused while `AUTH_DISABLE` is on; `ALLOW_ENV_EXPORT=false` locks it off and the file contains that line.
- [x] **Pages demo**: the real web app on GitHub Pages, its API answered in the browser from sample trips (`scripts/build-demo.ts` seeds the real server and records its answers; `web/demo/api.js` serves them). Stops, visits, routes, the checklist and starting or finishing a trip change in memory until a reload; sign-in, new trips, settings, exports and AI say they are switched off. `web/demo/api.test.ts` fails when the app calls a route the demo doesn't know. Published by `demo-pages.yml` on changes to main and daily.
- [x] **README screenshots** in `docs/screenshots/`, captured from the published demo: dashboard, planner, stop details, finished trip, both themes, phone width, export and checklist drawers (PR #188).
- [x] **Cloudflare Tunnel real-service test** in CI. The code is merged (PR #126); AGENTS.md counts a security integration as done only once the real loop is tested.
- [x] **Admin › Backups** section: latest/recent backups, next run, retention, off-host copy status and "Back up now" (PR #181).
- [x] **Admin › Activity log**: latest 100 sign-ins, account changes, setting changes, IP bans and backup events (PR #181).
- [x] **Close issue #111** (restyle and settings). Planner restyle and personal Settings (PR #112), Maps & places / AI ideas (PR #113), Security / Tunnel / People / Env file (PR #113 and follow-ups), Backups and Activity log (PR #181), and published-demo screenshots for both themes, phone width, export and checklist drawers (PR #188).
- [x] **Text that skips `tl()`** in `web/app.js`: the catalogue now reads `web/` too (it only read `web/src`, so most of the app's words were missing), including texts passed to `toast`, `askConfirm`, `showDrawer` and detail rows; the empty states, button states and errors that skipped `tl()` now go through it.
- [x] **The rest of translation** *(suggested)*: the fixed words in `web/index.html` (toolbar, dialogs, Settings labels) and the label tables in `web/app.js` (categories, trip groups) still reach no catalogue; give them `data-tl` or list them so a language file can cover them.
- [x] **Per-address request limit.** More than `RATE_LIMIT_PER_MINUTE` requests (default 600, `0` off) from one address in a minute get "Too many requests. Try again shortly." (HTTP 429, `Retry-After: 60`). Signed-in admins, the server itself and `/healthz` are never limited, and it works with or without CrowdSec or Fail2Ban. Floods are already reported to CrowdSec as `trip_http_flood`. The old `feat/crowdsec-flood-probe` branch is superseded and can be deleted.
- [x] **API for other apps.** `/api/v1/...` is the same API as `/api/...`, limited to trips, signed in with `Authorization: Bearer <key>`. Keys are made in Settings › API keys, named, read-only or read-and-write, shown once and stored as a hash; 20 per person, 120 requests a minute each, last use shown, changes made with a key in the activity log. A wrong key counts as a failed sign-in. Documented on the wiki's *API* page. Not done: a Cloudflare Access bypass for `/api/v1` (apps behind Access need a service token), and a dedicated "next stop" route (an app can read a day's stops and which are visited).
- [x] **Wiki catch-up**: new pages for signing in, planning a trip (stop details included), on the road (the trip lifecycle), photos, Turnstile and the Cloudflare tunnel; the rest corrected against the app, and pages that repeated each other merged. Pages to check again after the whole-UI review: *Planning a trip*, *On the road*, *Trip journal*, *Photos*, *Settings* and *Garage*.

- [x] **Security review: the whole app as it stands.** Before Trip is offered to anyone else. Findings get fixed or written down here with a reason.
  - Run `/security-review` and the repo audit over the whole codebase; `npm audit` and the image's OS packages (Trivy or Grype) with no high or critical findings left.
  - Sign-in: rate limits per address and per name, session lifetime and logout everywhere, cookie flags (`HttpOnly`, `SameSite`, `Secure` behind HTTPS), password and setup-code storage, timing-safe comparisons, no user enumeration in error messages.
  - Every `/api` route checked for sign-in and for admin-only where it should be, by a test that walks the route list; the public route list is exactly what TEMPLATE.md allows.
  - Input from the network: every body a plain JSON object with size limits; no route can be made to throw a 500 with crafted input; SQL only through prepared statements.
  - Outbound requests (Nominatim, Overpass, OSRM, AI, Garage, Cloudflare): admin-set URLs can't be pointed at the app itself or the cloud metadata address; timeouts on every call.
  - Secrets: encrypted with `APP_SECRET_KEY`, never returned, logged, exported or put in backups; a test that scans API responses, logs and a backup for a planted value.
  - Browser: Content-Security-Policy, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors; no `innerHTML` with unescaped user text (stop names, notes, journal).
  - Container: runs as a non-root user, read-only root filesystem, dropped capabilities, `/healthz` reveals nothing.
  - Every security feature's way back in (`AUTH_DISABLE`, `CROWDSEC_DISABLE`, `FAIL2BAN_DISABLE`, `TURNSTILE_DISABLE`) tested, and an admin can't ban their own address.
  - **Results (December 2026), as tests in `server/security-review.test.ts` unless noted:**
    - Fixed: the app sent no security headers. Every answer now has a Content-Security-Policy (scripts only from Trip, Leaflet's CDN and Turnstile; the one inline theme script allowed by its hash), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` (OpenStreetMap tiles need the origin) and `frame-ancestors 'none'` / `X-Frame-Options: DENY`. Checked in a browser: no blocked resources.
    - Fixed: an admin could save an address pointing at the cloud metadata service or at Trip itself. Both are now refused when saved (`server/settings.test.ts`). Not covered: a name that resolves to such an address (DNS rebinding); that needs an egress firewall.
    - Fixed: the image is now scanned in CI (Trivy, fixable high and critical findings fail the build). `npm audit` of the runtime dependencies: 0 vulnerabilities.
    - Checked: every `/api` path the web app calls answers 401 without sign-in and every `/api/admin` path 403 to a member; only `/healthz`, the page and its files, `/api/auth/*` and `/shared/<token>` answer without sign-in.
    - Checked: crafted bodies (empty, arrays, `__proto__`, huge numbers, deep nesting, not JSON) sent to every path never cause a 500. SQL is only through prepared statements.
    - Checked: sign-in limits per address and name, `HttpOnly; SameSite=Lax` cookies (`Secure` behind HTTPS), scrypt password hashes, timing-safe comparisons, and the same answer for an unknown name or a wrong password.
    - Checked: `CROWDSEC_DISABLE`, `FAIL2BAN_DISABLE`, `TURNSTILE_DISABLE` and `AUTH_DISABLE` each win over their settings; signed-in admins are never blocked or rate-limited.
    - Checked earlier and still true: secrets are encrypted, never returned, exported or backed up (planted-value tests in `env-export.test.ts` and the settings tests); the container runs as `node`, read-only, with all capabilities dropped; `/healthz` answers only `ok`.
    - Not done: the `/security-review` and repo-audit skills over the whole codebase (the checks above were done by hand and as tests instead).

### Phase 2 — On the road

Make a saved trip useful in the car, on a phone.

- [x] **Driving mode.** Follows the phone's GPS to the next stop. Navigation: a tilted, heading-up map with the next turn and time left. Compass: points along the road route, so it says west when the stop is north across water. Unsealed roads nearby are marked. Untested on a real phone's GPS and compass.
- [x] **Driving mode: day and night.** Driving mode switches between the light and dark map by itself: dark from sunset to sunrise at the car's position (worked out locally, as for *Light*), and earlier in a tunnel or under heavy cloud where the phone can tell. The browser's ambient light sensor is only in a few browsers behind a flag, so the time of day is the main signal; the light sensor is used only where it exists. A setting chooses Auto, Light or Dark, and the change fades rather than flashes.
- [x] **Record the drive in driving mode.** While driving mode is open, record the phone's GPS path (every few seconds, thinned on straight roads) and save it as the trip's track, so the journal map shows the road actually driven without uploading a GPX file. Recording is shown on screen and can be paused; points are kept on the phone and sent in batches, so a lost signal loses nothing; a phone that sleeps or leaves the page stops recording (browsers don't allow background GPS), and the gap is joined with the planned route. The track counts toward distance and photo placement like an uploaded one. Done, except joining a gap with the planned route: a gap is left out of the distance and drawn as a break. Tested with a simulated GPS, not yet on a real phone.
- [x] **Send to Google Maps.** Each day opens in Google Maps, split into parts when it has more stops than Google allows.
- [x] **Recorded track — upload and map.** Upload a GPX file on a trip (⤳ Track) and draw the driven line next to the planned one; download or remove it. Backend PRs #150, #151.
- [x] **Today view on phones** *(suggested)*: the current day only, the next stop, "leave by" time, one tap to navigate, Mark visited. If you are running late, later stops show their new times.
- [x] **Offline trip** *(suggested)*: the current trip's itinerary and the map tiles along its route kept on the phone, for places with no signal. Only for the signed-in person, and cleared on sign-out.
- [x] **Changes without signal**: visits, journal notes and costs entered with no reception are kept on the phone and saved once back in range. Tested in a browser with its connection cut, not yet on a real phone.
- [x] **Fires, floods and closed roads**: today's and tomorrow's days, Start trip and Today's plan warn of what the State of Victoria lists on or near the route, and say when something wasn't checked. Victoria only; closed roads need a free key. Tested against stand-ins, not the live services. New South Wales has free feeds too.
- [x] **Weather per day** *(suggested)*: forecast at each day's stops from a free provider (Open-Meteo, no key), with a warning for rain at outdoor or photography stops. Off when no provider is set.
- [x] **Sunrise, sunset and golden hour**: worked out locally from a stop's position and its day's date, shown as *Light* in a photography stop's details. No provider needed.
- [x] **AI ideas use the light** *(suggested)*: time photography stops for golden hour when AI ideas plans a day.
- [x] **Photos in AI drafts**: up to three photos of each stop from Wikimedia Commons, with credit, and a link that opens the stop in Google Maps. Google's own photos were left out: they need a paid key, and can't be saved or shown beside a map that isn't Google's.
- [x] **Fuel range check**: each vehicle in Settings can have its fuel tank or battery size, or take it from Garage; its range is worked out from that and its economy, and the planner flags legs longer than the trip's vehicle can go.
- [x] **No fuel nearby** *(suggested)*: warn about long stretches with no fuel station near the route (Overpass), and take range from Garage in Phase 4.
- [x] **What's ahead**: a button in driving mode for the next fuel, toilets, food and rest area on the road, with how far away each one is.

### Phase 3 — After the trip: journal, photos and looking back

- [x] **Mark a trip done — backend.** Persist start, complete and reopen transitions; retain completion history and a plan revision; record visited/skipped stops and distance from a GPX track, odometer readings or planned route (PRs #136, #142, #150, #151).
- [x] **Mark a trip done — UI.** Offer completion after the end date and add start, early-complete and reopen controls to the planner (PR #159).
- [x] **Photos — backend upload and storage.** Validate JPEG/PNG/WebP uploads, extract bounded JPEG EXIF metadata (verified against a real Nikon COOLPIX P6000 sample), store originals and metadata in SQLite, and include them in normal backups (PRs #135, #138, #143, #186).
- [x] **Photos — GPS placement foundation.** Match geotagged photos conservatively to nearby visited stops; allow explicit day/stop association (PRs #139, #143).
- [x] **Recorded track — backend.** Parse and validate GPX, persist the original file and measurements in SQLite/backups, and use the latest track's distance and timestamps when completing a trip (PRs #150, #151).
- [x] **Trip journal — text backend.** Persist day-associated journal entries with create/list/update/delete/search APIs and backup coverage (PRs #137, #141).
- [x] **Photos — upload screen and map.** 📷 Photos: upload JPEG/PNG/WebP, see each photo's place (camera GPS, pinned by hand, or not yet), pin or move it with a click on the map, remove it. Placed photos show as round thumbnails on the map; a day lists thumbnails of the photos added to it or taken on its date.
- [x] **Photos — framed pins on the map.** Show each geotagged photo on the map at the spot it was taken, in a framed pin whose point marks the spot, instead of today's small round thumbnail. Several photos close together show the newest with a count; zoomed out the pins shrink; the selected one is larger in the accent colour and opens the photo. GPS is read today from JPEG EXIF only, so also read it from WebP and PNG (and HEIC if uploads ever accept it). Built with the white frame (option B on the UI canvas).
- [x] **Photos — thumbnails** (issue #129, PR #172): new uploads are re-encoded as bounded WebP thumbnails (640 px maximum edge, 512 KiB maximum), stored in SQLite/backups and served by a dedicated authenticated endpoint. Existing photos need re-uploading to gain thumbnails.
- [x] **Photos — placement on the road.** Place photos without GPS by their time against the recorded track, once the trip has a time zone. EXIF local times stay unplaced until then.
- [x] **Trip journal — timeline and screens.** A day-by-day story of visited stops and times, photos, notes, weather, distance and driving time. Notes can be written during the trip or afterwards. Text backend done (PRs #137, #141).
- [x] **Looking back.** Past trips on the dashboard with a cover photo, totals (distance, days, stops, fuel) and a map of everywhere you've been. An "on this day" reminder. Search across journals. Money spent, fuel included, is totalled from Trip costs.
- [x] **Sharing a journal.** A read-only link or a downloaded copy (HTML or PDF), with an option to hide exact photo locations and home addresses first. Done as a downloaded page (print it for a PDF); photo positions are never in it, and home is left out unless asked. The read-only link still leaves the journal out.
- [x] **Trip costs** *(suggested; §4 "Later")*: fuel, food, accommodation and entry fees per day, totalled on the finished trip.

- [x] **Security review: uploads, location data and sharing.** Before photos and journal sharing ship.
  - Uploads: size and count limits per trip and in total, file type checked by its contents, images re-encoded or stripped so no hidden payload is served back, opaque file names, no path traversal, downloads sent with `Content-Disposition` and `nosniff`.
  - Image parsing (EXIF, thumbnails) fuzzed with broken and hostile files; a bad file is rejected, never crashes the server or hangs it.
  - Location privacy: GPS stays private by default; a shared journal can hide exact photo positions and anything near the home address, and a test proves the shared copy has none.
  - Share links: long random tokens, can be revoked, optionally expire, read-only, and expose only that trip (no other IDs that lead elsewhere); public routes added to the fixed list with tests.
  - Backups and restore include the files, keep them private, and a restored copy serves nothing that was deleted.
  - **Outcome (Dec 2026):**
    - Fixed: there were no count limits. Now 2,000 photos and 50 tracks per trip, and 20 GiB of photos on the server; past that an upload gets a 413.
    - Fixed: photo downloads now also send `Content-Security-Policy: default-src 'none'; sandbox` and a same-origin resource policy, on top of `nosniff`.
    - Fixed: a removed photo's or track's bytes could stay in free pages of the live database. Photo and track stores now use SQLite `secure_delete`, and a test checks the file and a backup for the removed bytes.
    - Fixed: read-only links can now expire after 1 to 365 days. An expired link stops opening and shows as off.
    - Added: fuzz tests that feed mutated JPEGs, a PNG claiming 60,000 px square, and mutated or hostile GPX through the parsers. Each one is rejected with a normal error, in bounded time.
    - Already in place, and tested:
      - Uploads: file type is read from the file's bytes; storage names are opaque; files are kept in the database, so there are no paths.
      - Journal download: it has no coordinates and its thumbnails carry no EXIF. Home can be left out.
      - Share links: 256-bit tokens, looked up by hash; a copy encrypted with `APP_SECRET_KEY` lets the owner and admins see the link again. They are read-only, open only their page (no IDs), and can be replaced or turned off. `/shared/` is on the fixed public list.
      - Backups use `VACUUM INTO`, are mode 600, and contain no secrets.
    - Accepted, with the reason:
      - Originals are served as uploaded, camera GPS included, to people who can open the trip, including those it's shared with view-only. That is the point of keeping originals. The public link and the journal download never include them.
      - Originals aren't re-encoded. The headers above stop a browser treating one as anything but an image.

### Phase 4 — Garage integration

Trip works on its own, and Garage stays optional (§10). When an admin connects Garage, Trip reads a car's details from it and links back to it, instead of copying Garage's records. The connection is Garage's address plus an API key that a Garage member makes in **Settings › Security › API keys**. It uses Garage's `/api/v1` API, and is tested against a real Garage container in CI.

- [x] **Connect Garage — backend foundation.** Optional base URL, encrypted write-only API key, connection test and read-only car-list/detail endpoints (PR #134).
- [x] **Choose a car — read API.** Garage car-list and detail data are available through the admin API (PR #134).
- [x] **Choose a car — backend link.** Verify and persist a selected Garage car ID and explicit `km`/`mi` unit per trip; fetch current car details on demand (PR #154).
- [x] **Fuel cost — backend summary.** Calculate weighted consumption from consecutive full-tank fills, return the exact fill-up IDs used, and expose the latest price per grade and latest grade (PRs #140, #145).
- [x] **Fuel cost — trip lookup.** Expose the selected car's summary using its stored distance unit (PR #154).
- [x] **Connect Garage — Admin screen and CI.** Admin settings has a Garage section: address, write-only key, connection test, when Garage last answered and the last problem, and a plain "not connected" state. Off until both are saved. `docker/garage/test.sh` runs the real Garage image in CI; it found that Garage's API leaves out `fuelMode`, which had stopped Trip working out any car's economy (fixed). Garage's API can't yet say whose key it is (added below).
- [x] **Choose a car — screen.** Pick the car on a trip and show it in the planner. Garage's API does not expose its unit setting, so the unit is chosen explicitly.
- [x] **Fuel cost from the car.** The fuel estimate starts from the car's full-tank economy and the last price paid for its usual grade. A figure typed over is kept for the trip; the other still follows Garage.
- [x] **Garage jobs in the pre-trip checklist.** The car's open jobs appear with a link to each in Garage. Closing one in Garage ticks it in Trip the next time the checklist loads. A job with a driving limit ("not road-safe" or "short trips only") shows as a warning on the trip. A default vehicle imported from Garage is linked to the trip by itself; before, its jobs never reached the checklist.
- [x] **What falls due during the trip.** Reminders due by distance within the trip's distance plus a margin, or by date before the trip ends, are added to the checklist as "due during this trip". For example, an oil change due in 25 km before a 250 km trip. The margin is a setting (100 by default, in Settings › Your vehicles, per browser). Dates count up to 14 days after the trip. A reminder Garage has already turned into a job is listed once, as that job. A distance reminder with no due reading saved needs a Garage version whose API works it out (see *Changes on Garage's side*).
- [x] **After the trip, back to Garage.** When a trip is marked done, offer to send the odometer reading to Garage, and fill-ups logged during the trip. Each is shown before it is sent. A fill-up is a fuel cost with litres and an odometer reading. Trip looks in Garage first, so a lost answer or a second press never makes a duplicate, and each send is in the activity log.
- [x] **Start reading to Garage.** The odometer entered at Start trip was never offered to Garage. The Start trip dialog now has a ticked box that sends it.
- [x] **Trip journal tab in Garage.** `/journal?car=<Garage car id>` opens Trip's journal with only the finished trips made with that car. In Garage, a car's Logbook gets a Trip journal tab that opens it, once Trip's address is saved in Garage's Admin settings (Garage PR 348).
- [x] **Changes on Garage's side**, so Trip doesn't have to work things out from raw records (Garage PR 348). Trip uses each when Garage sends it, and still works with older versions:
  - each reminder's due date and distance, and the car's fuel economy, as Garage itself works them out;
  - `GET /api/v1/me`: Admin's connection test says whose key it is and what it can do, and Trip only offers the units Garage uses;
  - an API key that can only read, plus add odometer readings and fill-ups;
  - links for each job and reminder. Trip already makes the same ones.
  - Not built: a "changed since" query or a webhook. Trip reads Garage live each time the checklist opens, so nothing would use it.
- [x] **Single sign-on between the two.** Trip signs people in with an OpenID Connect provider, as Garage already does, so one provider covers both. Only people an admin has added get in, matched by verified email, and passwords keep working. A journal link from Garage goes straight to the provider.
  - Not built: Garage as the provider itself, and skipping Garage's own sign-in button on links from Trip.

- [x] **Security review: the link to Garage.** Before the Garage connection is on by default anywhere.
  - Garage API key: encrypted, write-only, never in responses, logs, backups or the env export; Trip asks Garage for the narrowest key that works (read plus odometer and fill-ups).
  - The Garage address: admin-only, can't be pointed at internal addresses, TLS certificate checked, timeouts and size limits on every response.
  - Everything Garage returns is treated as untrusted input: validated, escaped in the page, and never used to build a URL or a query without checking.
  - Writes back to Garage (odometer, fill-ups) only after the person confirms, only for the linked car, and never repeated by a retry.
  - Webhooks or "changed since" from Garage, if built: signed, checked, and limited so they can't be used to flood Trip.
  - Garage being down or returning nonsense leaves Trip fully usable.
  - **Outcome (Dec 2026), as tests in `server/garage-security.test.ts` unless noted:**
    - Fixed: everyone a trip was shared with could read the car's whole Garage record through the trip's API (VIN, plate, insurance, prices). They now get only its name, year, make, model and odometer.
    - Fixed: an endless answer from Garage was read into memory before its size was checked, and could stop Trip. It is now cut off at 2 MB.
    - Fixed: a car ID of `..` reached a different Garage route. It is refused.
    - Fixed: a metadata or own address written as IPv6 (`::ffff:169.254.169.254`) or with a trailing dot got past the check on saved addresses, for every service and not only Garage (`server/settings.test.ts`).
    - Checked: empty, wrong, junk, failing and redirecting answers never cause a 500, never show the key, and leave the rest of the trip working.
    - Checked earlier and still true: the key is encrypted, write-only and cleared when the address changes; redirects aren't followed; certificates are checked; calls stop after 8 seconds. As for every secret, the env file an admin downloads does contain the key.
    - Checked: nothing is sent to Garage without a press of Send, only to the car that was shown, and never twice (`server/trips/garage-return-api.test.ts`).
    - Accepted, with the reason:
      - A Garage key can do everything its owner can unless it was made as an *Add readings* key (see *Changes on Garage's side*). Trip itself only ever adds a fill-up or an odometer reading.
      - Anyone signed in can choose any Garage car for a trip they can edit, and send to it. People are added by an admin, and each send is in the activity log.
      - Private network addresses are allowed, because Garage usually runs beside Trip. An `http://` address sends the key unencrypted, so use it only on a network you trust.
    - Not built: webhooks from Garage, so there is nothing to check yet.

### Phase 5 — Better plans

Planning quality and the acceptance scenarios (§13) that are not met yet.

- [x] **Route alternatives — screen.** *Other routes* on a leg draws up to three routes from the routing service on the map; *Use this route* saves it as the leg. A later route refresh (stops added, moved or removed) recalculates the leg (API PR #93).
- [x] **Change one part, keep the rest** (§13 scenario 7): ask AI ideas to redo one day, or fill a gap, without touching locked or hand-made stops.
- [x] **Unsealed roads** (§13 scenario 3): each day says how much of its route runs along roads OpenStreetMap marks unsealed (through the places server), and warns when the trip prefers sealed roads, pointing to Other routes. With a Valhalla routing server, *Sealed roads only* and *Prefer sealed roads* now route around them (OSRM can't).
- [x] **Avoid tolls** (§4): the Avoid tolls setting reaches the router, which leaves toll roads out (`exclude=toll`; the bundled OSRM can, servers that can't fall back to an ordinary road route).
- [x] **Show toll roads on the route** *(suggested)*: mark legs that use toll roads (the `toll` class in OSRM's route steps) when tolls are allowed or the router can't leave them out.
- [x] **Overnight planning**: each day but the last offers "Where to stay tonight": real places to stay within 20 km of where the day ends, nearest first. Picking one makes it the day's last stop, so the next day starts there; "Change" swaps it.
- [x] **Import places** *(suggested)*: add stops from a GPX, KML or CSV file, or a saved list exported from Google Maps. Google's export only carries coordinates in some links; places without one are listed as left out.
- [x] **Packing list templates** *(suggested)*: start a checklist from a saved list (camping, photography, a weekend away). Settings › Checklist templates adds, changes and deletes them, the built-in ones included.
- [x] **Trip visibility per person**: a new trip belongs to whoever made it, who shares it with named people (view or edit) from 👥 Share. Admins see every trip; trips made before this stay open to everyone until someone saves their sharing. One server-side check guards every /api/trips/:id route: a trip you can't see answers 404, a view-only one refuses changes.
- [x] **Shareable read-only trip link**: 👥 Share → "Make a link" gives a secret `/shared/<token>` page (days, stops, distances, Google Maps links; no notes, journal or photos) that opens without an account. It opens in the planner itself, view-only, and is shown again under Share while it is on. Cloudflare Access lets `/shared` through; untested against real Cloudflare.
- [x] **Electric vehicles**: a vehicle with a kWh economy unit (kWh/100 km or mi/kWh) is electric. Its days warn about stretches with no charging station near the road (OpenStreetMap `amenity=charging_station`), range warnings say "charging stop", and the fuel estimate prices kWh. Charger speed, plug type and charging time are not modelled.

- [x] **Whole-UI review and standards.** Go over every screen on a phone and a desktop, in both themes, and set standards in DESIGN.md that every screen then follows: a small set of font sizes, button heights (touch targets at least 44 px), spacing, corner radii and icon style. Fix what doesn't match, and polish what looks unfinished.
  - [x] **Move the buttons.** The current map screen is laid out as a canvas, every button movable, with "More" and "Remove" trays: [Trip UI review canvas](https://claude.ai/artifact/PFS4P61UXLfdzzLG56QqT1). Rearrange it there, then build the new layout. Found so far: the top bar holds 13 buttons plus theme and settings and runs off the right edge at about 1300 px (Checklist, Track, Fuel, theme and settings are cut off); planning, on-the-road and memory tools are mixed together; Start trip and Mark trip done sit far from Today and Drive.
  - [x] **Left panel for planning and driving, right toolbar for the journal, sharing and settings**, built from the [left-panel canvas](https://claude.ai/artifact/2iyY3eVuP4ynRpgbcfWesx): Get ready (car, checklist, fuel, settings) before the trip starts, then Drive; driving mode always records.
  - [x] **Rebuild the mobile UI.** On a phone the trip is a sheet over the map, dragged or tapped between low, half and full; tool drawers are sheets too, and dragging one down closes it. The top bar is one row. Once a trip is under way the sheet has a Drive view (Drive, the next stop with its leave-by time, Navigate and Mark visited) and a Plan view. Planner controls are at least 44 px. A phone on its side keeps the panel beside the map. Checked in an emulated phone, not yet on a real one.

- [x] **Security review: people, sharing and imports.** Once trips have owners and can be shared.
  - Access control tested for every trip route: someone who isn't the owner or a named person gets 404, not the trip, for every trip ID they try (no IDOR); read-only sharing can't write.
  - Admin powers over other people's trips are explicit and logged.
  - Imported files (GPX, KML, CSV): size limits, XML parsed with external entities off, CSV cells that start with `=`, `+`, `-` or `@` made safe in exports so they don't run as spreadsheet formulas.
  - Read-only trip links: same rules as journal links in Phase 3.
  - A final pass of the Phase 1 checklist over everything added since, and the results kept in this file.
  - **Outcome (Dec 2026), as tests in `server/trips/sharing-security.test.ts` unless noted:**
    - Fixed: a read-only link showed where the trip starts and ends, by name and in its Google Maps links. It now leaves them out, and any stop within 300 m of them, unless the link is made with *Show where the trip starts and ends* ticked. Links made before this leave them out too.
    - Fixed: someone who could only view a trip could open its old versions through the API, with notes and stops removed since. Only people who can change the trip can.
    - Fixed: a trip someone can't see and a trip that doesn't exist gave slightly different 404 answers on some routes. They are now the same.
    - Fixed: sharing changes, read-only links, deleted trips and an admin's changes to someone else's trip weren't in the activity log. An admin's edits are logged once an hour per trip.
    - Fixed: the sharing list showed everyone's sign-in email. It now shows display names, and falls back to the sign-in name when someone has none or it matches someone else's.
    - Fixed: imported files had no size limit. The limit is 10 MB, and a GPX or KML file with its own document type or entities is refused before it is parsed (`web/app.test.ts`).
    - Checked: every trip route, with every method, answers 404 to someone who can't see the trip and refuses changes from someone who can only view it. A test fails if a new route isn't in its list. Another trip's days, stops, notes, costs, tracks and versions can't be reached through a trip of your own.
    - Checked: CSV cells starting with `=`, `+`, `-` or `@` are made safe (`server/exports/google-my-maps.test.ts`). Imported places go through the same checks as a stop typed by hand.
    - Checked: read-only links follow the Phase 3 rules (random, hashed, can expire or be turned off, no IDs, no notes, journal or photos). `npm audit` of the runtime dependencies: 0 vulnerabilities.
    - Accepted, with the reason:
      - Admins can open every trip, and opening one isn't logged. The sharing screen tells people so.
      - A trip from before sharing has no owner, so anyone signed in can change, claim or delete it until someone saves its sharing.
      - A read-only link keeps working if the trip's owner is removed. An admin can turn it off.

## Where the open issues went

- **#111** Restyle and settings: done in PRs #112 and #113; what is left is in Phase 1.
- **#127** Record completed trips: backend done (PRs #136, #142, #150, #151), screens done (PR #159). Can be closed.
- **#128** Trip journal storage and API: done (PRs #137, #141). The journal screens are in Phase 3. Can be closed.
- **#129** Photo upload and EXIF: implementation complete (PRs #135, #138, #139, #143, #172, #186), including bounded thumbnails, backup coverage, privacy documentation and a real camera EXIF fixture. Close after #186 merges.

## Done so far

### The basics

Planner gaps against the MVP screens (§7):

- [x] Create a trip by searching for the starting place and destination, instead of typing latitude and longitude (PRs #116, #119).
- [x] Work out driving time, distance and the route line whenever stops are added, moved or removed by hand (straight-line estimates, clearly labelled, when no routing service is set up) (PR #117).
- [x] Trips dashboard: upcoming, planned and completed trips with compact summaries and a create-trip entry point, in place of the trip dropdown (PR #120).
- [x] Stop details: address, map position, category, notes, visit duration and where each detail came from (PR #156).

### Security integrations

From Garage and Frames (TEMPLATE.md §5). Each one is finished only when a test against the real service runs in CI.

- [x] Real visitor address helper shared by security integrations (`TRUST_PROXY`; `CF-Connecting-IP` is trusted only from Trip's own loopback `cloudflared`) (PRs #122, #126).
- [x] Cloudflare Turnstile on the sign-in page when CrowdSec or Fail2Ban can't be reached (PR #125). Lets people through when Cloudflare can't be reached unless `TURNSTILE_FAILURE_ACTION=block`; `TURNSTILE_DISABLE`; checked against Cloudflare's real siteverify in CI (PR #162).
- [x] CrowdSec core: failed sign-ins sent as signals, live ban decisions enforced, stack-created machine login, `CROWDSEC_DISABLE`, sidecar and real-engine CI (PR #122).
- [x] Unified CrowdSec/Fail2Ban activity feed and provider health API (PRs #132, #133).
- [x] CrowdSec HTTP flood and probe-scan detection, tested against the real engine in CI, with bounded per-address samples (PRs #157, #158).
- [x] Fail2Ban alternative: failures written to a shared auth log, bans read from a shared volume, isolated sidecar and real-container CI (PR #122).
- [x] Unified Fail2Ban activity and health API through the shared security endpoints (PRs #132, #133).
- [x] Admin › Security UI showing whether data is flowing (last event, engine answering, last ban), blocklists and manual ban/unban, with a light/dark browser test in CI (PRs #123, #124, #132, #133).

### Completed foundations

- [x] Define canonical trip, day, place, stop, route-leg and export domain types (PR #2).
- [x] Validate trip creation input and planning preferences (PR #2).
- [x] Validate manually created trip-day input (PR #11).
- [x] Validate manually created stop input (PR #10).
- [x] Reorder stops within a trip day while preserving association metadata (PR #14).
- [x] Persist trips in a versioned SQLite database (PR #7).
- [x] Define geocoding, places, routing and AI provider contracts (PR #8).
- [x] Assess daily driving time against itinerary preferences (PR #9).
- [x] Serialize ordered itinerary stops as KML (PR #13).

### Completed implementation

- [x] Serialize ordered itinerary stops as Google My Maps CSV (PR #12).
- [x] Implement HTTP API for trip create/list/read/update/delete (PR #15).
- [x] Persist trip days, stops and day-stop associations (PR #16).
- [x] Add HTTP API for trip-day management (PR #18).
- [x] Add HTTP API for stop creation, updates, associations and ordering (PR #19).
- [x] Calculate day schedules and meal-window warnings from supplied route estimates (PR #17).
- [x] Persist ordered route legs and endpoint location snapshots (PR #20).
- [x] Add bounded provider response caching and stable request keys (PR #21).
- [x] Add CSV and KML itinerary download endpoints (PR #23).
- [x] Persist immutable trip revision snapshots (PR #24).
- [x] Restore trip state from a selected revision and snapshot the pre-restore state (PR #26).
- [x] Add HTTP endpoints to create and inspect revision snapshots (PR #27).
- [x] Add clock-time schedule previews to AI itinerary suggestions using route estimates and explicit visit-duration assumptions (PR #50).
- [x] Capture revisions automatically before normal trip, day, stop and route edits (PR #28).
- [x] Validate AI suggestions against real candidate IDs, required places and locked stop positions (PR #29).
- [x] Add provider HTTP retries and timeouts (PR #30).
- [x] Add KMZ packaging and itinerary download endpoint (PR #32).
- [x] Add a configurable OpenAI-compatible itinerary suggestion adapter (PR #33).
- [x] Connect AI suggestions to shared retries, timeouts and validated-response caching (PR #35).
- [x] Add HTTP endpoints to persist and retrieve route legs (PR #34).
- [x] Add verified SQLite backup and restore utilities and CLI (PR #36).
- [x] Implement a Nominatim-compatible geocoding provider adapter (PR #42).
- [x] Implement a places provider adapter (PR #43).
- [x] Implement an OSRM-compatible routing provider adapter (PR #41).
- [x] Wire provider caching and request execution into geocoding, places and routing adapters with source freshness, attribution and failure handling (PR #44).
- [x] Expose configured provider adapters through validated HTTP API endpoints (PR #45).
- [x] Expose calculated day schedules from persisted route estimates through the HTTP API (PR #46).
- [x] Generate non-persistent AI itinerary suggestions from provider-backed place candidates (PR #47).
- [x] Verify suggested routes and daily driving totals with a configured routing provider (PR #48).
- [x] Check scheduled AI suggestion visits against source-published opening hours, returning unknown for missing or unsupported data (PR #52).
- [x] Apply verified AI itinerary drafts atomically with revision history and warning confirmation (PR #54).
- [x] Estimate trip fuel consumption and cost from route distance, vehicle consumption and fuel price (PR #37).
- [x] Add a map-first web interface for trip, day and stop management, history and exports (PR #39).
- [x] Configure optional geocoding, places, routing and AI providers from environment variables at server startup (PR #57).
- [x] Connect the map-first interface to AI suggestion preview, warning review and explicit application (PR #60).
- [x] Render persisted driving-route geometry on the map and align route-leg summaries with their stop endpoints (PR #63).
- [x] Add a trip settings editor for dates, destination, driving limits, road surface, interests, exclusions, required stops and meal windows (PR #66).
- [x] Add nearby provider-backed place search to the stop editor, saving provider place references (PR #68).
- [x] Add Nominatim-backed location search for trip start and destination fields (PR #70).
- [x] Improve AI geographic day grouping prompts and meal-window schedule warnings (PR #72).
- [x] Provide default attraction and meal candidate categories for AI suggestions when no trip interests are selected (PR #73).
- [x] Generate and validate day-by-day AI itineraries with provider-backed places, route estimates, opening-hours checks, meal windows and explicit constraint warnings (PRs #47, #48, #50, #52, #54, #72, #73, #75, #77).
- [x] Require dated AI suggestions to include every calendar day, including days with no suitable candidate stops (PR #80).
- [x] Schedule verified SQLite backups and prune expired local snapshots with an isolated Docker Compose sidecar (PR #76; Docker packaging fix in PR #78).
- [x] Add optional off-host backup replication to configured rclone remotes without deleting remote backups (PR #81).
- [x] Add an API to duplicate complete trips while preserving itinerary, route and schedule metadata (PR #82).
- [x] Add a duplicate trip action to the map-first interface (PR #83).
- [x] Expose route-based fuel estimates through the API using user-supplied vehicle consumption and fuel price (PR #84).
- [x] Add fuel estimate controls to the map-first interface, remembering user-entered consumption and price per trip (PR #85).
- [x] Add Google Maps links for individual stops and day routes, splitting longer routes within mobile waypoint limits (PR #87).
- [x] Allow a configurable longer visit duration for photography stops during itinerary scheduling (PR #99).
- [x] Warn when a multi-day AI suggestion omits an overnight accommodation stop, even when accommodation candidates were found (PR #101).
- [x] Recognise opening-hours ranges that continue past midnight when checking early-morning visits (PR #102).
- [x] Include stored provider route geometry as GPX track segments (PR #103).
- [x] Export scheduled stops to iCalendar, using timed or all-day events as appropriate (PR #104).
- [x] Expose trip-wide and per-day visit progress through a read-only API (PR #106).
- [x] Add a persistent trip preparation checklist API with completion state and item ordering (PR #105).
- [x] Include the final return journey in persisted day schedule finish times (PR #107).
- [x] Add a versioned portable JSON itinerary export with route and visit metadata (PR #108).
- [x] Expand photography-interest discovery with photo-relevant OpenStreetMap place categories (PR #97).
- [x] Add GPX export for ordered trip-day route points (PR #95).
- [x] Add provider-backed route alternatives and a comparison API for route choices (PR #93).
- [x] Add GPX, iCalendar and JSON downloads, per-day export and a trip checklist to the planner; restore the missing stop-removal confirmation and replace the CARTO basemap that now requires an API key.
- [x] Restyle the planner to match Garage and add a personal Settings page (units, vehicle, planning defaults, meal windows, tolls, theme, accent).
- [x] Add Admin settings for maps, places, routing and AI providers: saved in the database, environment wins, encrypted write-only API key left out of backups, live provider reload and connection tests.
- [x] Add sign-in: first admin from a setup code in the log, people and roles in Admin settings, one-time setup codes, password change, sessions, rate-limited sign-in and `AUTH_DISABLE`.
- [x] Include provider-backed overnight accommodation candidates in multi-day AI suggestions and warn when none are found (PR #96).
- [x] Add per-day stop visit tracking with timestamps and revision history (PR #89).
- [x] Add visited/unvisited controls and trip progress summary to the map-first interface (PR #90).
- [x] Fix the stop Edit button, broken since PR #68 (PR #156).


## 1. Product direction

Build a standalone application for planning road trips, from short local
drives to multi-day journeys. The app should help people create
practical, enjoyable itineraries that balance driving, places to visit,
food, photography and personal interests.

Trip planning is a distinct product domain from vehicle maintenance
and should have its own identity, data model, roadmap and release cycle.
The trip app is responsible for deciding where to go and planning the
journey.

### Product principles

-   **Practical itineraries:** account for realistic driving time, stop
    duration, opening hours and meal windows.
-   **Flexible planning:** support both AI-assisted itinerary generation
    and manual editing.
-   **Interest-led discovery:** include places based on the traveller's
    interests, not just conventional tourist attractions.
-   **Map-first usability:** make it easy to understand the journey
    geographically and export useful stops to external map services.
-   **Useful without AI:** users must be able to create and edit trips
    manually if AI features are unavailable or unwanted.
-   **Keep the scope focused:** this is a trip planner, not a
    vehicle-maintenance system or a general-purpose social travel
    network.

## 2. Initial use case

The initial use case is planning regional and long-distance driving
trips. The planner should support different starting locations and
regions without being tied to a particular city or geographic area.

The planner should support single-day driving loops, multi-day road
trips, configurable road-surface preferences, varied landscapes and
destinations, photography stops, and configurable daily driving and
meal-time preferences.

These are example planning preferences, not universal limits. Each trip
should be configurable.

### Example trip areas

Use fictional or generic sample regions during development and testing.
The app must not hard-code example routes or assume a particular home
location; sample trips should demonstrate different landscapes,
distances and journey types.

## 3. Target users and jobs to be done

A traveller should be able to:

-   Describe a destination, region, theme or general idea for a trip.
-   Set a starting point, dates, duration and daily driving tolerance.
-   Specify road preferences, interests and must-visit places.
-   Generate a suggested route and itinerary.
-   Review the route on a map and understand the order of stops.
-   Move, add, remove or replace stops.
-   See estimated driving time and time allocated to each stop.
-   Export the itinerary or its locations for use in Google Maps and
    other supported mapping tools.
-   Save a trip and return to edit it later.

## 4. Scope

### MVP --- essential

#### Trip creation and preferences

-   Create, name, edit, duplicate and delete trips.
-   Support single-day and multi-day trips.
-   Set start location, destination or region, dates and trip duration.
-   Configure daily driving-time targets or maximums.
-   Set road preferences, including sealed-road preference and
    willingness to use unsealed roads.
-   Add interests and exclusions.
-   Add fixed destinations or stops that the itinerary must include.

#### Route and itinerary planning

-   Generate a suggested itinerary from trip details and preferences.
-   Organise stops into days and in visit order.
-   Show route distance and estimated driving time between stops and per
    day.
-   Account for stop duration when presenting the day's schedule.
-   Allow manual reordering and editing of stops.
-   Support loops and return-to-start journeys.
-   Clearly identify estimates and information that has not been
    verified.
-   Skip tolls

#### Places and stop types

Support at least: - Attractions and points of interest. - Scenic
lookouts and landscapes. - Beaches and coastal locations. - Photography
locations. - Cafes, lunch and dinner venues. - Accommodation or
overnight locations. - Fuel and practical rest stops.

Each stop should have a name, location, category, description and
optional visit duration. Where available, show useful details such as
opening hours, website and address.

#### Map and exports

-   Display the trip and ordered stops on an interactive map.
-   Make the selected day and full trip easy to inspect.
-   Export stops in a format that can be imported into Google My Maps.
-   Provide a Google Maps-friendly way to open a route or individual
    stop.
-   Preserve stop names and visit order in exports.
-   Explain export limitations, including waypoint or stop-count limits
    imposed by external services.

The first export target is a **Google My Maps CSV** (and, where useful,
a packaged export such as KML/KMZ). Treat exported locations as map
pins unless route geometry is explicitly included. Do not imply that a
pin export is a navigable route.

#### Saved trips

-   Persist trips and their itinerary revisions.
-   Allow users to reopen and continue planning.
-   Keep the original generated plan available as a recoverable starting
    point when practical.

### Next phase

-   Multiple route alternatives with clear trade-offs.
-   Better accommodation discovery and overnight planning.
-   Weather information and weather-aware suggestions.
-   Offline-friendly trip access.
-   Import existing places or map lists.
-   Shareable read-only trip links.
-   Trip notes, packing lists and checklists.
-   Calendar integration.
-   More export formats and navigation providers.
-   Photo management linked to trip stops.

### Later / optional

-   Geotagged photo import and matching photos to trip stops.
-   A trip photo timeline or album.
-   Expense tracking.
-   Collaborative planning with other travellers.
-   Optional integration with a separate vehicle-management product
    for vehicle selection and vehicle-related trip records.

## 5. AI-assisted planning

AI should help turn a traveller's brief into an editable itinerary. It
should not be treated as the source of truth for routing, business
details, opening hours or travel times.

### Suggested generation flow

1.  Collect the trip's start point, destination or region, dates,
    duration and preferences.
2.  Identify candidate destinations and stops using reliable place data.
3.  Obtain route distances and driving-time estimates from a routing
    provider.
4.  Build a feasible day-by-day itinerary using the routing and place
    information.
5.  Check the itinerary against the user's constraints.
6.  Present the proposed itinerary with map, stop order, drive estimates
    and reasons for suggested stops.
7.  Let the user edit and regenerate selected parts without losing
    unrelated manual changes.

### AI behaviour requirements

-   Distinguish verified place data from generated descriptions or
    suggestions.
-   Do not invent businesses, addresses, opening hours, prices or travel
    times.
-   Flag uncertain or unavailable information.
-   Avoid adding stops that make a day exceed the configured driving
    limit without clearly explaining the trade-off.
-   Respect explicit exclusions and required stops.
-   Avoid overloading the itinerary with recommendations. Keep food
    suggestions concise and relevant.
-   Allow the user to request a photography-focused, coastal, scenic,
    food-focused or general itinerary.
-   Explain meaningful trade-offs, such as a longer detour for a
    worthwhile stop.

## 6. Photography as a first-class interest

Photography should be a supported trip-planning interest rather than an
afterthought.

For photography stops, capture where available: - Location and map
coordinates. - Subject or photographic interest (coast, architecture,
landscape, street, wildlife, historic sites, etc.). - Suggested visit
duration. - Best time of day or lighting notes, where supported by
reliable information. - Access notes and any relevant restrictions. - A
reference image, where licensing and source information permit.

The itinerary should make photography stops easy to identify and should
allow extra time for them. Do not assume every scenic location is
suitable or accessible for photography; surface relevant access
restrictions when known.

A later photo feature could associate imported photographs with a trip
using image timestamps and GPS metadata. This is not required for the
MVP.

## 7. Core screens and user experience

### MVP screens

1.  **Trips dashboard**
    -   Upcoming, planned and completed trips.
    -   Create-trip entry point.
    -   Compact trip summaries.
2.  **Trip setup**
    -   Starting point and destination/region.
    -   Dates and duration.
    -   Daily driving preference.
    -   Road surface preference.
    -   Interests, exclusions and required stops.
3.  **Trip planner**
    -   Map and itinerary shown together.
    -   Day-by-day stop list.
    -   Driving time and distance.
    -   Stop details and visit duration.
    -   Add, remove, reorder and edit controls.
4.  **Stop details**
    -   Place information, address and map position.
    -   Category and notes.
    -   Estimated visit duration.
    -   Source/verification status for key details.
5.  **Export**
    -   Choose whole trip or selected days.
    -   Download supported map files.
    -   Explain how to import the export into the target mapping
        service.

### UX priorities

-   Keep the itinerary readable without excessive scrolling.
-   Avoid oversized recommendation imagery that pushes useful trip
    information down the page.
-   Make the map and stop list work together, especially on desktop.
-   On mobile, make it easy to inspect the current day and open a stop
    in a navigation app.
-   Clearly separate driving time from time spent at stops.

## 8. Data model --- initial concepts

The exact schema should be chosen during implementation, but the domain
should cover these entities:

-   **Trip:** name, dates, start/end locations, preferences, status and
    metadata.
-   **TripDay:** date or day index, start/end location, daily totals and
    notes.
-   **Stop:** place reference, coordinates, category, description,
    duration, schedule notes and source metadata.
-   **TripDayStop:** association between a day and a stop, including
    visit order and planned arrival/departure.
-   **Place:** reusable place information, external provider identifiers
    and verification timestamps.
-   **RouteLeg:** origin, destination, distance, duration, travel mode
    and routing-provider metadata.
-   **TripPreference:** road surface, daily driving target, interests,
    exclusions and other constraints.
-   **Export:** format, selected days, generation time and export
    metadata.

Keep external provider identifiers and source information so place and
route data can be refreshed. Avoid treating AI-generated text as
canonical place data.

## 9. Integrations and technical considerations

No technology stack is mandated by this plan. Choose providers and
architecture after comparing coverage, licensing, pricing, rate limits
and operational complexity.

Likely integration areas:

-   **Mapping and routing:** geocoding, route calculation, distance and
    duration estimates, map rendering.
-   **Places:** attractions, food venues, accommodation and points of
    interest.
-   **AI:** itinerary generation, preference interpretation and concise
    stop summaries.
-   **Exports:** CSV for Google My Maps, with KML/KMZ or
    provider-specific links as appropriate.
-   **Images:** optional reference imagery with source and licensing
    metadata.

Design integrations behind provider interfaces where practical. This
will make it possible to change providers without rebuilding the trip
domain.

### Reliability requirements

-   Cache suitable place and route responses, respecting provider terms.
-   Record when important external data was last checked.
-   Handle missing, stale or conflicting place information.
-   Make provider failures visible and allow manual planning to
    continue.
-   Do not silently substitute an unverified route or place.

## 10. Relationship with vehicle-management software

The trip app must remain independently usable. Integration with a
separate vehicle-management product is optional and should not be a
prerequisite for creating or planning a trip.

The planned integration is with Garage (see *Later: Garage integration*
in the implementation progress above). It covers:

-   choosing a car;
-   fuel costs from its fill-ups;
-   its open jobs and the reminders that fall due during the trip, in the
    pre-trip checklist;
-   sending the odometer reading back after the trip;
-   a Trip journal tab in Garage.

Keep these features out of the MVP. The trip app should not duplicate
maintenance schedules, service history, repair workflows or vehicle
records owned by that separate product.

## 11. Explicit non-goals

The initial product is not intended to become:

-   A vehicle maintenance or workshop management application.
-   A replacement for Google Maps or Apple Maps turn-by-turn navigation.
-   A full booking platform for accommodation, restaurants or
    attractions.
-   A social network or public travel-review platform.
-   A comprehensive fleet-management or vehicle telemetry system.
-   A photo-editing application.

The app can link to external services for navigation, bookings and other
specialised functions.

## 12. Delivery roadmap

The original roadmap (Phase 0 validation, Phase 1 planning MVP, Phase 2 planning quality, Phase 3 on-trip, Phase 4 integrations) is complete up to the planning MVP and most of the on-trip basics; the full record is in *Done so far*. The remaining work is now organised as the five phases at the top of this file.

## 13. MVP acceptance scenarios

Use these scenarios to validate the product:

1.  **Single-day loop:** create a day trip starting and ending at a
    configurable location, with a driving target and selected interests.
2.  **Multi-day trip:** create a trip across several days and organise
    stops and overnight locations by day.
3.  **Road preference:** prefer sealed roads and clearly disclose when a
    suggested route includes unsealed sections, where that information
    is available.
4.  **Coastal trip:** request coastal and beach locations and include
    them in a feasible itinerary.
5.  **Photography:** request photography stops and allow sufficient time
    at those locations.
6.  **Meal timing:** suggest lunch within 11:00--14:00 and dinner within
    17:00--20:00 when those preferences are selected.
7.  **Manual changes:** move or remove a stop and retain the user's
    changes when another part of the itinerary is regenerated.
8.  **Map export:** export ordered stop pins for a selected day and
    import them into Google My Maps.
9.  **Unverified information:** clearly label missing or uncertain
    opening hours, access details and other place information.
10. **Provider outage:** continue to view and manually edit a saved
    itinerary if an external AI, routing or places provider is
    unavailable.

## 14. Open decisions

Decided so far:

-   **Name:** Trip.
-   **Hosting:** self-hosted, one Docker container with optional sidecars.
-   **People:** several accounts with admin and member roles from the start (sign-in, PR #114). Every signed-in person currently sees every trip; per-person visibility is in Phase 5.
-   **Map:** OpenFreeMap's styles drawn with MapLibre, with optional 3D buildings.
-   **Places providers:** OpenStreetMap through Nominatim (search), Overpass (places) and OSRM (routing), each replaceable in Admin settings.
-   **AI:** any OpenAI-compatible service, optional; the planner works without it.
-   **Trip dates:** optional; undated trips have their own group on the dashboard.
-   **Overnight stops:** chosen by hand for now; AI ideas suggests real candidates (PR #96).
-   **Exports:** pins and route geometry (GPX tracks, PR #103).

Still open:

-   Which weather provider, if any (Phase 2).
-   Whether thumbnails need a size limit per trip, and what it is (Phase 2). Offline map tiles keep to OpenFreeMap's limits.

## 15. Definition of success

The first release is successful when a user can describe a trip, receive
a practical and geographically coherent itinerary, understand its
driving demands, adjust it manually, save it and take its stops into an
external map service.

The product should make trip planning easier without pretending to
replace dedicated navigation or booking services.
