# Provider integration

Trip planning uses provider contracts for geocoding, places, routing and AI suggestions. The contracts live in `server/providers/contracts.ts`; implementations can be added without coupling the itinerary domain to a specific vendor.

## Response metadata

Provider results use a `ProviderResponse<T>` envelope containing:

- `provider`: the provider identifier.
- `retrievedAt`: when the app retrieved the response.
- `expiresAt`: optional cache expiry.
- `verifiedAt`: optional source verification time.
- `attribution`: optional attribution text required by the provider.

Provider metadata describes retrieval and source provenance. It does not by itself prove that a place is open or that a route is currently accurate.

## Response cache

`MemoryProviderCache<T>` in `server/providers/cache.ts` provides a bounded in-memory cache.

- Each entry receives its own TTL, chosen by the provider adapter according to that provider's terms.
- Expired entries are removed lazily when accessed or when the cache size is read.
- The cache uses least-recently-used eviction when it reaches its configured capacity.
- Values are cloned on write and read so callers cannot mutate the cached value.
- Cache entries are lost when the server process restarts; this is not persistent storage.
- `ProviderResponseCache<T>` adds a configurable five-minute default TTL, cache expiry metadata and in-flight request de-duplication. Successful responses only are cached.
- No background timer is created.

Use `createProviderCacheKey(provider, operation, input)` to create a stable opaque key. Object property order does not affect the key, while array order does. Only include JSON request parameters that affect the result. Never include API credentials or user secrets.

Adapters remain responsible for respecting provider-specific cache restrictions, attribution and freshness requirements. Do not cache errors as successful provider responses.

## Provider HTTP requests

`requestProvider()` in `server/providers/request.ts` wraps provider HTTP calls with a per-attempt timeout and bounded retries.

- Retries transient responses such as `408`, `425`, `429` and `5xx`.
- Respects `Retry-After` when supplied, capped by the adapter's configured maximum delay.
- Uses exponential backoff for other retryable failures.
- Retries `GET`, `HEAD` and `OPTIONS` by default. An adapter must explicitly opt in before retrying a non-idempotent method.
- Returns the final HTTP response to the adapter; non-retryable client errors are not retried.
- Propagates caller cancellation and aborts requests that exceed the configured timeout.

Adapters should choose retry and timeout settings appropriate to each provider's rate limits and service terms. Do not retry non-idempotent requests unless the provider supports idempotency.

## OSRM routing adapter

`OsrmRoutingProvider` in `server/providers/osrm-routing.ts` implements the routing contract against an OSRM-compatible HTTP endpoint.

- Configure the endpoint explicitly with `baseUrl`; the adapter does not select or call a public demo server by default.
- Returns route distance in metres, duration in seconds, encoded polyline geometry, provider ID and calculation timestamp.
- Uses the shared bounded-timeout/retry request helper.
- Includes OpenStreetMap contributor attribution in response metadata.
- Leaves out toll roads with `exclude=toll`; a server whose profile can't (the public ones) answers 400, which the adapter reports as unsupported.
- Rejects every road-surface preference other than `any`: OSRM's car profile can't leave out unpaved roads.
- Route responses use a configurable in-memory cache (five-minute default) keyed by provider endpoint, origin, destination and route preferences. Cache hits do not make an upstream request.

Deployments should use an OSRM-compatible endpoint whose capacity and data/licensing terms are appropriate for their use. Route results are estimates and should be shown with their provider and retrieval time.

## Valhalla routing adapter

`ValhallaRoutingProvider` in `server/providers/valhalla-routing.ts` asks a Valhalla server for routes in OSRM's response format (`format: "osrm"`, `shape_format: "polyline5"`), so it shares the OSRM adapter's parsing.

- *Sealed roads only* sends `exclude_unpaved` (Valhalla 3.1.4+): a route either avoids unpaved roads, apart from where it starts and ends, or fails. *Prefer sealed roads* tries that first and then any road.
- Avoiding tolls sends `exclude_tolls` and `use_tolls: 0`. Servers that don't allow strict exclusions answer with warning 208; the route then only counts as toll-free if none of its steps carry the `toll` class, and otherwise the adapter reports tolls as unsupported.

## Drive times between many places

`durations()` is an optional part of the routing contract: the driving seconds between every two of a list of points, in one request. OSRM answers it from `table/v1/driving`, Valhalla from `sources_to_targets`. **Best order** uses it through `POST /api/providers/route-matrix`. If any two points have no road between them, or no server answers, the whole answer falls back to straight lines at 60 km/h. OSRM's is tested against the bundled server in CI; Valhalla's has only been tested against a stand-in.

## Nominatim geocoding adapter

`NominatimGeocodingProvider` in `server/providers/nominatim-geocoding.ts` implements text-to-coordinate search against a configured Nominatim-compatible endpoint.

- The endpoint and descriptive application `User-Agent` are mandatory constructor settings; no public endpoint is selected automatically.
- Results are mapped to canonical `Location` records with OpenStreetMap object IDs where available.
- The adapter serializes requests and enforces at least one second between request starts per process.
- Response metadata includes OpenStreetMap attribution.
- Proximity bias is explicitly rejected because this adapter does not implement it.
- Search responses use a configurable in-memory cache (24-hour default). Cache hits do not consume the per-process request interval. A shared multi-instance rate limiter is still required when deploying multiple replicas.

### Public Nominatim service restrictions

The public `nominatim.openstreetmap.org` service has a strict usage policy: no more than one request per second across the whole application, a descriptive `User-Agent` or `Referer`, and visible OpenStreetMap attribution. Client-side autocomplete and systematic/bulk querying are not allowed. Periodic geocoding is discouraged; scheduled scripts running longer than a day are limited to four requests per minute. The process-local limiter here is not sufficient for a multi-instance deployment; use a shared proxy/limiter or a suitable hosted/self-hosted service in that case.

Read the [official Nominatim Usage Policy](https://operations.osmfoundation.org/policies/nominatim/) before deliberately configuring the public service. Its policy applies to that public server, not to self-hosted or other independently operated Nominatim services.

## Overpass places adapter

`OverpassPlacesProvider` in `server/providers/overpass-places.ts` searches a bounded radius around supplied coordinates using the app's supported stop categories and interests.

- Requires a nearby coordinate; it does not geocode a text-only region.
- Builds a constrained Overpass QL query with a 15-second server timeout, a 64 MiB requested memory ceiling and a maximum 20 km search radius.
- Maps supported OSM tags into the app's stop categories and returns names, coordinates, OSM object IDs and available address/website/opening-hours tags.
- Runs one query at a time per server and process, spacing their starts by at least one second. Searches go ahead of the checks on each day's route.
- After a 429, a 5xx, a timeout, a refused connection or a reply that isn't JSON, sends that server nothing for 30 seconds and then tries the query once more. If it fails again, the pause doubles each time, up to 10 minutes, and queries fail at once until it ends. The first answer clears it. With several servers listed, a paused one is passed over straight away.
- Saves each drive's unsealed roads, and each day's fuel or charging stations, for 30 days in `route-checks.sqlite` in the data folder, so a restart or update doesn't ask again. When a day changes, only its new or changed drives are asked for. If that fails, the other drives keep what is known. The file isn't in backups, holds at most 2,000 answers (the oldest go first), and can be deleted while Trip is stopped.
- Answers What's ahead in driving mode with one query for each stretch of about 150 km, covering fuel, charging, toilets, food and rest areas together. Those answers are kept for 30 days in the same file.
- Looks up speed limits for Navigation with one query for each stretch of about 40 km of the day's road, one after the other, kept for 30 days in the same file. Roads with no limit on the map are fetched too, so that the limit of a road beside them isn't shown as theirs.
- Detects Overpass `remark` errors even when the HTTP response is successful.
- Uses an explicit endpoint and descriptive application `User-Agent`; no public endpoint is selected automatically.

Results are candidate places, not a complete or authoritative directory. OSM tags and opening-hours data may be absent or stale. Search responses use a configurable in-memory cache (15-minute default). Cache hits do not consume the per-process request interval. The adapter is available through `POST /api/providers/places` when injected into `createHandler({ providers })`. The default server configuration does not select an endpoint, and its process-local request limiter is not shared across replicas.

Public Overpass instances have shared capacity and apply resource/load-shedding limits; policies and limits vary by instance. Configure an endpoint whose terms and capacity suit the deployment, keep queries geographically bounded, and consider a self-hosted or contracted service for sustained usage. See the [Overpass public-instance guidance](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html) and [Overpass QL settings](https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL).

## Wikimedia Commons photos adapter

`CommonsPhotosProvider` in `server/providers/commons-photos.ts` finds up to three photos of a named place, for `POST /api/providers/photos` with `{ "label", "latitude", "longitude" }`. It searches Commons for the name as a phrase among photos taken within 5 km. Photos titled after the place come first; ones that only mention it are used when there are none. A photo without a licence, or with an address outside `wikimedia.org`, is left out.

Commons can answer HTTP 200 with an error inside, such as "Search is currently too busy". That is tried three times and then reported as a failure. Asked to slow down (HTTP 429), the app waits as long as Wikimedia says, up to 20 seconds. Requests name Trip, its version and its GitHub address before your `PROVIDER_USER_AGENT`, because Wikimedia allows [far fewer requests](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) without a contact. Answers, including that there are no photos, are saved for 30 days in the same `route-checks.sqlite` as the route checks, so a restart doesn't ask again; failures aren't saved. With AI ideas the app asks for one stop at a time, as [Wikimedia's API etiquette](https://www.mediawiki.org/wiki/API:Etiquette) asks.

## Victorian fires, floods and closed roads

`VictoriaAlerts` in `server/providers/victoria-alerts.ts` reads two official lists, each for the whole state, so no trip data is sent. `GET /api/trips/:tripId/road-alerts` compares them with a trip's route; see [Trip API](API#fires-floods-and-closed-roads).

| | VicEmergency | Transport Victoria |
|---|---|---|
| What | Warnings, fires and floods | Unplanned road disruptions, on state and council roads |
| Address | `emergency.vic.gov.au/public/osom-geojson.json` | `api.opendata.transport.vic.gov.au/api/opendata/roads/disruptions/unplanned/v3` |
| Key | None | `VICTORIA_ROADS_API_KEY`, sent as `KeyId` |
| Licence | [CC BY 3.0 AU](https://www.emv.vic.gov.au/responsibilities/victorias-warning-system/emergency-data) | CC BY 4.0 |

- Each list is kept for 5 minutes, or 1 minute after a failure.
- This is safety information, so a doubtful list counts as not checked (`ok: false`): a failed page, an empty list, one last updated over 3 hours ago, or a warning or closure whose place or shape can't be read. What could be read still shows.
- Other states and planned roadworks aren't read.
- Tested against stand-ins only. The emergency sample was cut from the real list; the road one was made from Transport Victoria's published description.

## Runtime configuration

The production entry point (`server/index.ts`) calls `createProvidersFromEnv()` and injects the resulting adapters into the HTTP handler. Configuration is read from environment variables:

- `NOMINATIM_BASE_URL` enables geocoding.
- `OVERPASS_ENDPOINT` enables place search.
- `OSRM_BASE_URL` and `VALHALLA_BASE_URL` enable routing; Valhalla servers are asked first.
- `AI_BASE_URL` and `AI_MODEL` together enable OpenAI-compatible itinerary suggestions.
- `AI_API_KEY` is optional and is used only as a bearer token for the AI endpoint.
- `PROVIDER_USER_AGENT` is required if either Nominatim or Overpass is enabled.
- `PROVIDER_USER_AGENT` also turns on place photos from Wikimedia Commons, unless `COMMONS_DISABLE` is `true`.
- `VICTORIA_ROADS_API_KEY` adds closed roads to the Victorian warnings, which are on unless `ROAD_ALERTS_DISABLE` is `true`.
- `AI_BACKUP_BASE_URL`, `AI_BACKUP_MODEL` and `AI_BACKUP_API_KEY` optionally name a second AI service, asked when the first doesn't answer. With `AI_BACKUP_MODE=always` both are asked for places at the same time. `AI_3_…`, `AI_4_…` and `AI_5_…` add more in the same way.
- `AI_PROVIDER_NAME` optionally sets the AI provider identifier in response metadata.

Unset values disable the corresponding adapter. No public endpoint is selected automatically, except Wikimedia Commons for place photos and the State of Victoria's fires and floods. Incomplete AI configuration or missing required User-Agent settings cause startup to fail rather than silently disabling a partially configured provider.

See [Environment variables](Environment-variables) for the deployment settings. Provider configuration is process-local; caches and Nominatim/Overpass rate limiters are not shared across multiple replicas.


## Toll avoidance

The trip planner requests toll-free routes when verifying AI-generated itinerary drafts. A routing provider that cannot honour toll avoidance must report that capability as unsupported; the planner shows route verification as unsupported rather than presenting a route as toll-free. The current OSRM adapter does not claim toll avoidance, so it returns an unsupported-capability warning for this request. Use a routing provider/profile that can explicitly honour toll avoidance to receive verified route estimates.
