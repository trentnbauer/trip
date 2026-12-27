# Trip API

Everything the app does goes through this HTTP API. This page covers API keys, trips, days, map services, schedules and AI drafts. Other pages cover [stops](Stop-API), [route legs](Route-Legs-API), [checklists](Checklist-API), [progress](Progress-API), [starting and finishing a trip](Trip-Completion), [the journal and costs](Trip-Journal), [photos](Photos), [tracks](GPX), [revisions](Revision-API), [exports](Export-API) and [Garage](Garage).

## Using it from another app (API keys)

Scripts and other apps use `/api/v1/...` with an API key. It is the same API as `/api/...` below, limited to trips (`/api/v1/trips...`), and acts as the person who made the key: it sees and changes only what they can.

1. In **Settings › API keys**, choose **Make a key**, name it and choose whether it can only read or can also make changes. The key (`trip_` and 64 characters) is shown once; Trip keeps only a hash of it.
2. Send it as `Authorization: Bearer <key>`, for example `GET /api/v1/trips` or `GET /api/v1/trips/<id>/days`.

- A read-only key gets `403` for anything but `GET`. A missing or wrong key gets `401`, and counts as a failed sign-in for CrowdSec or Fail2Ban.
- Each key can make 120 requests a minute (`429` past that). Each person can have 20 keys.
- Changes made with a key are in Admin › Activity log, and each key shows when it was last used. Removing a key stops it at once. When an admin makes a new setup code for someone, their keys are removed too.
- A session cookie does not work on `/api/v1`, and a key does not work anywhere else.
- Behind Cloudflare Access, an app also needs an Access service token to reach Trip at all.

The browser app uses `/api` with its sign-in cookie. All endpoints below are under `/api`. A browser can only make changes from Trip's own pages: a request another website makes gets `403`. Requests with a body must use `Content-Type: application/json`; request bodies are limited to 1 MiB. Responses are JSON unless the status is `204 No Content`. API responses are sent with `Cache-Control: no-store`.

## Trips

### List trips

`GET /api/trips`

Returns trips ordered by most recently updated:

```json
{
  "trips": []
}
```

### Create a trip

`POST /api/trips`

Example request:

```json
{
  "name": "Example weekend",
  "startDate": "2027-03-12",
  "endDate": "2027-03-14",
  "startLocation": {
    "label": "Example town",
    "latitude": -37.8,
    "longitude": 144.9
  },
  "preferences": {
    "interests": ["scenic", "photography"],
    "roadSurface": "sealed_preferred"
  }
}
```

The create validator supplies default planning preferences when omitted. A successful request returns `201 Created`, a `Location` header for the new trip, and:

```json
{
  "trip": {
    "id": "server-generated-id",
    "shortId": "k7m2x9qd",
    "name": "Example weekend",
    "status": "draft"
  }
}
```

The response above is abbreviated; the API returns the complete trip record. `shortId` names the trip in the app's own addresses (`/trips/k7m2x9qd`); the API's routes use `id`.

### Retrieve a trip

`GET /api/trips/{id}`

Returns `200 OK` with `{ "trip": ... }`, or `404 Not Found` when the ID does not exist.

### Update a trip

`PATCH /api/trips/{id}`

Only supplied fields are changed. Supported fields are `name`, `status`, `startDate`, `endDate`, `startLocation`, `endLocation` and `preferences`.

- Set `startDate`, `endDate` or `endLocation` to `null` to clear that optional field.
- `preferences.maxLegMinutes` is the longest drive between two stops, 1 to 1440; `null` removes the limit.
- A supplied `preferences` object is merged with the current preferences. Meal-window objects are merged individually; supplied lists replace their existing lists.
- The server controls the trip's IDs and creation/update timestamps.

A successful update returns `200 OK` with the updated trip.

### Duplicate a trip

`POST /api/trips/{id}/duplicate`

Creates an independent copy of the trip, including its days, stop records, stop ordering, lock state, planned arrival/departure times and route-leg snapshots. The copy receives new trip/day/stop/association/route-leg IDs, starts in `draft` status and is named `Copy of {source name}`. A new initial revision is created for the copy. The source trip is not modified. Returns `201 Created` with a `Location` header and `{ "trip": ... }`, or `404 Not Found` when the source does not exist.

### Delete a trip

`DELETE /api/trips/{id}`

Returns `204 No Content` when deleted, or `404 Not Found` when the ID does not exist.

### Estimate trip fuel

`POST /api/trips/{id}/fuel-estimate`

Example request:

```json
{
  "consumptionLitresPer100Km": 8.5,
  "fuelPricePerLitre": 1.85
}
```

The server sums the saved route-leg distances for all trip days and calculates estimated litres and cost from the supplied vehicle consumption and fuel price. With a [Garage](Garage) car linked to the trip, either figure can be left out and is taken from its fill-ups. Without one, send both. It returns `422` when the trip has no saved route estimates, `400` for invalid inputs, and `200` with `fuelEstimate` including distance, estimated litres, estimated cost and the number of route legs.

### Fires, floods and closed roads

`GET /api/trips/{id}/road-alerts`

What the State of Victoria lists now on or near the days about to be driven: today's and tomorrow's, and once the trip is under way, earlier or undated days with stops left.

```json
{
  "days": [{
    "dayId": "…",
    "inVictoria": "all",
    "unmapped": false,
    "alerts": [{ "id": "…", "kind": "fire", "title": "Bushfire · Not Yet Under Control", "place": "Enfield", "metres": 500, "updated": "2026-12-23T09:04:57.000Z", "url": "https://emergency.vic.gov.au/…" }]
  }],
  "emergency": { "ok": true, "checkedAt": "2026-12-23T11:38:00.000Z" },
  "roads": { "ok": false, "checkedAt": "2026-12-23T11:38:00.000Z" }
}
```

**An empty `alerts` doesn't mean the way is clear.** Read it with the rest:

- `inVictoria` is `all`, `part` or `none`. Nothing outside Victoria is checked.
- `ok: false` means that list couldn't be fully read. `roads` is missing when no key is set, and both are when no day needed checking.
- `unmapped` is `true` when a drive has no road route, so only its ends were checked.
- `metres` is missing for a warning that covers the whole state.

It answers `503` with `notConfigured: true` when the feature is off.

## Trip days

Trip days belong to a trip and have a unique `dayNumber` within that trip.

### List and create trip days

- `GET /api/trips/{tripId}/days` returns `{ "days": [...] }`.
- `POST /api/trips/{tripId}/days` creates a day and returns `201 Created`, a `Location` header and `{ "day": ... }`.

A day can include `dayNumber`, an optional `date` (without one, the day answers with the trip's `startDate` plus its place in the trip), optional `startLocation` and `endLocation`, an optional `startTime` (`HH:mm`, when the day sets off) or `arriveTime` (`HH:mm`, when to reach the end of the day: its last stop, or where the drive after that one goes), and `notes`. A day has one of the two: setting one takes the place of the other, and sending both is refused. A day with an `arriveTime` answers with the `startTime` worked out from it, the saved drives and the visit lengths, never before `00:00`. With `arriveTime: null` it keeps that start. Changing either moves the planned times of stops scheduled by AI ideas. The owning `tripId` is taken from the URL, not the request body.

### Retrieve, update and delete a trip day

- `GET /api/trips/{tripId}/days/{dayId}` returns `{ "day": ... }`.
- `PATCH /api/trips/{tripId}/days/{dayId}` updates only supplied fields.
- `DELETE /api/trips/{tripId}/days/{dayId}` removes the day and its stops, moves every later day's `dayNumber` down by one, and returns `204 No Content`.

Set `date`, `startLocation` or `endLocation` to `null` in a PATCH request to clear that optional field; a day whose `date` is cleared goes back to following the trip. The server controls the trip and day IDs.

A day number already used by another day in the same trip returns `409 Conflict`.

## Error responses

| Status | Meaning |
|---|---|
| `400` | Invalid JSON, trip ID or validation failure. Validation failures include an `issues` array. |
| `404` | Trip, trip day or API path not found. |
| `409` | A trip day number is already in use within the trip. |
| `422` | A configured provider cannot honour a requested optional capability. |
| `405` | Method not supported; the response includes an `Allow` header. |
| `413` | Request body exceeds 1 MiB. |
| `415` | Request body is not sent as JSON. |
| `503` | Trip storage or a requested provider is not configured (a provider's answer then has `notConfigured: true`), or an external service failed just now and is worth trying again. The reason it failed is in the server's log. |
| `500` | Unexpected server error. |

Trip records are persisted in the SQLite database under the configured data directory.

## Provider operations

These endpoints proxy requests to configured provider adapters and return their `ProviderResponse` envelope:

```
POST /api/providers/geocode
POST /api/providers/places
POST /api/providers/route
POST /api/providers/google-maps-link
```

All requests use `Content-Type: application/json`.

### Geocoding

`POST /api/providers/geocode`

```json
{ "query": "Melbourne, Victoria", "limit": 5 }
```

Optional `near` coordinates can be supplied by providers that support proximity bias. The bundled Nominatim adapter does not support that option and returns `422` when it is requested.

A result has a `label`, `latitude` and `longitude`, and `openingHours` when OpenStreetMap has them for that place.

### Places

`POST /api/providers/places`

```json
{
  "query": "",
  "near": { "latitude": -37.8, "longitude": 144.9 },
  "radiusMetres": 5000,
  "categories": ["scenic_lookout", "cafe"],
  "interests": ["photography"],
  "limit": 20
}
```

A nearby coordinate is required. Radius is limited to 100–20,000 metres and the result limit to 1–50.

### Route estimate

`POST /api/providers/route`

```json
{
  "from": { "label": "Origin", "latitude": -37.8, "longitude": 144.9 },
  "to": { "label": "Destination", "latitude": -37.9, "longitude": 145.0 },
  "options": { "avoidTolls": false, "roadSurface": "any" }
}
```

OSRM can only honour `roadSurface: "any"`, and `avoidTolls: true` only where the server supports it (the bundled one does, the public ones don't). Valhalla can also leave out unpaved roads. A preference no configured server can honour returns `422`. `POST /api/providers/route-alternatives` gives each route its own `tollMetres` (left out when the server doesn't say) and `tollAt`, the middle of each toll road as `[latitude, longitude]`. Add `"relax": true` beside `options` to get the nearest route instead: the road surface is dropped first, then tolls.

`POST /api/providers/route-matrix` with `{ "points": [{ "latitude", "longitude" }, …], "options": { "avoidTolls", "roadSurface" } }` gives the driving seconds between every two of 2 to 50 points: `data[i][j]` is from point `i` to point `j`. A preference the server can't honour is dropped, and without a routing server the answer comes from straight lines, with `metadata.provider` set to `straight-line`.

`POST /api/providers/places` also takes `"foodTowns": true`, which adds towns with several places to eat, each with `eateries` set to how many.

`POST /api/providers/roadside` with `{ "path": [[latitude, longitude], …] }`, 2 to 200 points about a kilometre apart, gives the places to pull over within 2 km of that road: `data` is a list of `{ "kinds", "name", "latitude", "longitude" }`. `kinds` holds any of `fuel`, `charging`, `toilets`, `food` and `rest`; `name` is left out when the map has none.

`POST /api/providers/speed-limits` with `{ "path": [[latitude, longitude], …] }`, 2 to 200 points about 200 metres apart, gives the roads for cars within 150 m of that path: `data` is a list of `{ "id", "points", "oneway", "limit", "back" }`. `limit` is the speed limit in km/h for driving in the order of `points` and `back` the one for the other way. Both are left out when OpenStreetMap has none, and `oneway` is `true` or left out.

### Google Maps link

`POST /api/providers/google-maps-link` with `{ "link": "https://maps.app.goo.gl/…" }` gives the places a share link points to: `{ "places": [{ "name", "latitude", "longitude" }, …], "skipped": 0 }`. `name` is empty for a bare pin, `approximate: true` marks a position that is only near the place, and `skipped` counts the places whose position wasn't in the link and couldn't be found by the address search. Anything that isn't a Google Maps link returns `400`; a saved list, or a link with no place in it, returns `422`.

### Provider configuration

The servers come from [Admin settings](Admin-settings) or the [environment](Environment-variables). An endpoint whose service isn't set up returns `503`.

A successful response has the shape:

```json
{
  "data": [],
  "metadata": {
    "provider": "provider-id",
    "retrievedAt": "2026-12-20T00:00:00.000Z",
    "expiresAt": "2026-12-20T00:05:00.000Z",
    "attribution": "Provider attribution"
  }
}
```

Provider responses may include different data types and optional metadata. Respect attribution and expiry information when displaying results.

A service that fails or doesn't answer returns `503 Service Unavailable` with a plain message, and the reason is written to the server's log; unsupported provider capabilities return `422 Unprocessable Content`; an unconfigured provider returns `503` with `notConfigured: true`. Trip never answers `502` here, because Cloudflare replaces the body of a `502` with its own page.

## Day schedule

`GET /api/trips/:tripId/days/:dayId/schedule?startTime=08:00`

Calculates a read-only day schedule from the saved day-stop order, stop visit durations, trip meal/driving preferences and persisted route-leg durations. The `startTime` query parameter is required and must use 24-hour `HH:mm` format.

The response includes:

- `schedule`: arrival/departure times, total driving and stop minutes, and warnings for meal windows or daily driving targets.
- `routeLegs`: the saved route estimates used for the calculation, including provider and calculation timestamps.

The endpoint does not recalculate routes, alter the itinerary or persist schedule times. It returns `422` when the day does not have exactly one usable incoming route estimate per stop, when preferences are invalid, or when the calculated day extends past midnight. Route estimates may be stale; inspect each leg's `calculatedAt` and provider metadata.

## AI itinerary suggestion

`POST /api/trips/:tripId/suggest-itinerary?radiusMetres=20000&candidateLimit=50`

This endpoint uses the trip's saved preferences and locations to gather place candidates, then asks the configured itinerary provider for an editable suggestion. It does not accept candidate places from the client.

- Searches around the trip start, places named in the request and two ways to the first of them, or along the trip's own roads when it has stops, then configured day start/end locations and trip end location (up to six search areas).
- Asks the AI for places it knows itself and looks each up with the geocoder; ones not found are returned as a warning.
- Includes places named in the request as required candidates; one that can't be found is returned as a warning.
- Applies the trip's exclusions to provider-sourced candidates.
- Includes saved stops as required candidates so a suggestion does not silently drop existing itinerary entries.
- Resolves required-stop names to real candidate IDs where possible; unresolved names are returned as warnings.
- Validates the AI response against the exact candidate IDs, required places and the day and order of saved stops, then puts the days in a driving order that fits the clock, meals and daily driving maximum.
- Returns the candidate data and provider metadata used to create the suggestion.

The response is a draft only. It is not saved to the trip and does not change day-stop order. It includes a short-lived `draftId` that can be passed to `POST /api/trips/{tripId}/apply-suggestion` to explicitly apply the result. Drafts expire after 15 minutes, are held in process memory, and are lost if the server restarts. Applying a draft is rejected if the trip has changed since generation. Existing saved stops are held on their current day, in their current order; new stops are added as generated stops, scheduled times and complete route estimates are persisted, and a pre-apply revision snapshot is created. Applying requires complete route estimates and day schedules. An itinerary exceeding the daily driving maximum or containing a visit outside published opening hours requires `confirmWarnings: true`. If a routing provider is configured, the response includes per-day route estimates, distance/driving totals and a check against the trip's daily driving maximum. When every route estimate is available, it also returns clock-time day schedules using the requested `startTime` (default `09:00`) and `visitDurationMinutes` (default `45`). The AI may give each stop a visit length. Without one, saved stops keep their stored duration and new stops use the default. `changedFrom` lists saved stops whose length the draft would change, with the length they have now. The schedule includes the last drive to the trip's destination, or back to the start when it has none. If routing is not configured or cannot honour the road-surface preference, day schedules are omitted rather than inventing times. The response also includes `openingHoursChecks` for scheduled stops when day schedules are available. The checker supports a deliberately limited weekly subset of OSM `opening_hours` syntax: day names/ranges, `off`, `open`, `24/7` and simple time ranges (including split shifts). It checks the full planned visit, not just arrival. Unsupported formats, missing dates or missing source hours are returned as `unknown`; they are never treated as confirmed open. These are source-published hours, not a live confirmation that a venue is operating.

Both a places server and an AI service must be set up; until then it returns `503`. Radius is limited to 100–20,000 metres; candidate limit is 1–50.


### New stops one by one

`POST /api/trips/:tripId/suggest-itinerary?as=ideas` takes the same parameters and body, except `redoDay`, and is what the app uses. Nothing is stored, and saved stops keep their length. It answers with:

- `ideas`: each new stop, with its `place`, `dayNumber` and `durationMinutes`. With complete routes it also has `arrivalTime`, and `extraDrivingMinutes` where that could be worked out. `closed: true` means the visit is outside its published hours, and `visitedBefore` names an earlier visit.
- `days`: each day's `dayNumber`, `startTime` and `stops` in order, as `{ "stopId" }` for a saved stop or `{ "idea" }` for a position in `ideas`.
- `warnings`.

It returns `422` when there is nothing new to suggest.

The body can also have `shown`, up to 200 places not to suggest again, as `{ "name", "latitude", "longitude" }`.

With `Accept: text/event-stream` (here and with `between` or `around`, below) the answer comes in pieces, each a `data:` line of JSON:

- `{ "idea": { "place", "durationMinutes", "visitedBefore" } }` for each place the AI knows itself, as soon as it is found on the map. It has no day or time yet, and may not be in the plan.
- `{ "done": true, … }` last, with the same fields as the usual answer, or `{ "error" }` when it failed. Problems with the request itself are still answered with a normal status code.

### Remove a stop from an AI draft

`POST /api/trips/{tripId}/suggest-itinerary/remove-stop`

```json
{ "draftId": "the-draft-id", "placeId": "osm:node:1" }
```

Answers like the suggestion endpoint, with a new `draftId` and new times. It returns `410` when the draft has expired, `409` when the trip has changed since, and `422` for a saved stop, or the last one. For a saved stop listed in `changedFrom`, it keeps that stop's present length instead. The response's `savedPlaceIds` lists the stops that were already on the trip.

### Move a stop in an AI draft

`POST /api/trips/{tripId}/suggest-itinerary/move-stop`

```json
{ "draftId": "the-draft-id", "placeId": "osm:node:1", "dayNumber": 1, "position": 2 }
```

`position` counts from 1. Answers like removing a stop, with `422` when the stop can't go there: a saved stop stays on its day.

### Add a stop along one drive

`POST /api/trips/{tripId}/suggest-itinerary/add-stop`

```json
{ "draftId": "the-draft-id", "dayNumber": 1, "beforePlaceId": "osm:node:1", "prompt": "a café" }
```

Finds one stop along the drive to `beforePlaceId`, or along the day's last drive without it. `prompt` is optional. It returns `422` when nothing suits. For the saved trip, send `{ "between": { "dayNumber": 1, "beforeStopId": "stop-id" }, "prompt": "a café" }` to the suggestion endpoint. Add `afterStopId` to look along several drives in a row, from that stop (`null` for the start of the day). It answers `{ "stops": [{ "place", "durationMinutes", "visitedBefore" }], "warnings": [] }` with up to 10 stops (10 for each AI asked at once, at most 30) in driving order, and saves nothing.

Send `{ "around": { "latitude": -37.35, "longitude": 144.53 }, "prompt": "a café" }` instead to find up to 10 places (10 for each AI asked at once, at most 30) near one spot, within `radiusMetres` (default 20,000). It answers the same way, best first. `around` can't be combined with `between`, `as=ideas` or `redoDay`.

### Apply an AI itinerary suggestion

`POST /api/trips/{tripId}/apply-suggestion`

Request body:

```json
{ "draftId": "the-draft-id", "confirmWarnings": false }
```

The draft ID is returned by the suggestion endpoint. The server checks that the draft belongs to the trip, has not expired, and was generated against the trip's current revision. It then applies the ordered stops, planned arrival/departure times and verified route legs in one SQLite transaction. Existing stops remain on their day, in their order; new ones may go between them. A revision snapshot is stored before the change.

If the draft exceeds the configured daily driving maximum or includes a visit outside published opening hours, the first request returns `409 Conflict` with `confirmationRequired: true`. Resubmit with `confirmWarnings: true` only after reviewing those warnings. Suggestions without complete route estimates or day schedules, or with unresolved required stops, cannot be applied.


AI suggestion schedule warnings include meal-window misses, missing lunch/dinner stops when the day overlaps a configured meal window, and daily driving target breaches. These are preview warnings; the API never makes up meal places.

## AI ideas waiting on a trip

`GET /api/trips/:tripId/ideas` lists the AI ideas nobody has added or dismissed yet, as `{ "ideas": [...] }`, oldest first. Each has the fields of a stop to create (`name`, `category`, `durationMinutes`, `location`, `details` and an optional `description`), its place's `id`, the `dayNumber` it is suggested for, and optionally `approximate` and `eateries`.

`PATCH /api/trips/:tripId/ideas` takes `{ "save": [idea, ...], "remove": ["place id", ...] }`, both optional and up to 100 each, and answers with the new list. Saving an idea with the same `id` replaces it. The newest 200 are kept. An idea that isn't valid refuses the whole request with `400`. It needs edit access. Ideas are not part of the itinerary, its revisions or exports.
