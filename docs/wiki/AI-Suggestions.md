# AI suggestions

## Using it

**✦ Ask AI for ideas** needs an AI service and a places server, set by an admin in [Admin settings](Admin-settings). The button is hidden until both are on. Open it again to change your last request, which it still has. It can:

- **Add to the open trip.** Say what you want, such as "A day trip to Bendigo with places to photograph, and a different way back" or "Plan my lunch and dinner for each day", or leave it empty to fill the trip with good stops. Towns and landmarks you name (up to 3) are looked up on the map and suggested too; one that can't be found is named in the notes. This needs location search. Stops you already have stay on their day and in their order; new ones can go between them. Ask for stops "on the way there" or "on the way back" and they go only on that part of the drive.
- **Find stops for one drive.** Press **＋ Stop** on any drive in the trip, then **✦ Find with AI** in the form. It looks along the road you picked for that drive, or a short way off it, for what you typed or the category you chose, or for its own picks when the form is empty. Up to 10 stops appear as ✦ pins on the map (20 when your admin has [two AI services asked at once](Admin-settings#filling-in-ai-ideas)); **More ideas** looks for others. Select a pin to see its photos and a Google Maps link, then **Add to trip**, **Dismiss** it or **Save for another trip**. The ones you add go into that drive in the order you reach them. **Clear all** clears the pins that are left. From **＋ Add stop** it looks along the day's last drive. The example **Find a stop on the longest stretch of driving** in **Ask AI for ideas** does the same for the trip's longest drive; add what you want after it, such as ", a café".
- **Find places around a spot.** Click the map anywhere that isn't a road or a pin, say what you are looking for or leave it empty, and press **Find places**. It looks inside the circle it draws: 5 to 20 km around the spot, wider when the map is zoomed out. The ideas appear as ✦ pins, as for one drive, and each can go on any day. Clicking the map with something open on it only closes that.
- **Plan a new trip** from a sentence: press **New trip**, then **✦ Plan it with AI instead**. It starts from your home unless you say where. With a destination and **Return to starting point** ticked you can leave the sentence empty. This also needs location search. It creates the trip first, so an empty trip can be left behind if finding ideas then fails.

The first ideas for a round trip go out one way and come back another, with stops on both, when the place it goes to is 40 km away or more. Say "back the same way" if you don't want that. The two ways follow the stops: with none along the second way, the notes say that the drive back may use the same roads.

You can give a direction instead of a place, such as "head north for a day, with places to photograph". On a round trip the ideas then lie that way from the start, spread out along the way and none within 10 km of it. How far they go follows the trip's daily driving target and its number of days: about 80 km out for one day at the usual 3 hours, so raise the target in the trip's settings to go further. Or say how long you want to drive: "3 hours north" looks about 3 hours' drive out, measured on real roads when a routing server is set up, and up to 400 km in a straight line. "4 hours of driving there and back" and "3 hours of driving a day" work too. At least one far stop is always planned when a suitable one is found, even if that is more driving than the trip's daily maximum; the notes then say so. A place you name wins over the direction, and so does a trip that ends somewhere else or already goes more than 40 km that way.

Places you marked visited on another trip are suggested less often. They can still come up when you ask for them, when they are a required stop, or when little else fits, and are then marked **Visited before**.

The AI suggests places it knows itself, from the start, the end and the road between them, as well as places the map lists nearby. Its own come first and don't need the places server to answer: when that is down, you still get them, and the notes say so. Each one it names is looked up on the map first, so this needs location search too. One the map doesn't list by name is pinned near its town instead, and its card says the position is a guess: check it in Google Maps before you add it. When the town can't be found either, it is named in the notes and not used.

Trip then turns the choice into a day you could do: a sensible driving order, one lunch and one dinner at mealtimes, and an end by the end of your dinner time where it can. Stops that don't fit are left out and named in the notes. Meals are planned in a town with at least three places to eat, such as **Lunch in Daylesford**, so you can choose where to eat when you get there. A single restaurant is used only when the day passes no such town at mealtime.

The AI also says how long to stay at each place, except that a new lunch is always 1 hour and a new dinner 1.5 hours. Stops already on your trip keep their length. The visit lengths in [Settings](Settings) are used where the AI gives none.

Each day begins at the start time shown beside it in the trip, or at the time in your request, such as "leaving at 7". A day set to **Arrive at** is planned from the time it leaves now, and once you add ideas it leaves earlier to make room for them.

New stops are spread along the drive, with no more than a couple in the town you are going to. Ask for "things to do in Bendigo" to have them there instead.

## Adding or dismissing ideas

The form closes as soon as you ask, and the **✦** in the bar at the top of the map pulses while the AI looks. Ideas appear as **✦ pins on the map** as they are found, over your trip, and you can open, add or dismiss each one straight away. Nothing is added until you say so. **Stop looking** keeps what was found so far. If something goes wrong, the bar says what, the pins stay, and **Try again** carries on.

For a whole trip the times come last, once the AI has planned the days. Ideas that don't fit in that plan stay on the map as extras. With several days, each pin has its day's number. The icon on a pin, also on its card, is the kind of place: a building with columns for an attraction, mountains for a lookout, a beach umbrella, a camera, a cup for a cafe, a knife and fork for lunch or dinner, a bed, a fuel pump, or a picnic table for a rest stop. Select a pin to see:

- about when you would arrive and leave, which stop it comes after, and how much driving it adds;
- the day it goes to, which you can change;
- its photos and a Google Maps link;
- **Add to trip**, **Dismiss** and **Save for another trip**.

The times assume you add the ideas before it too, and move earlier when you dismiss one. They need a routing server. A trip set to *Sealed roads only* needs a Valhalla one.

Ideas for one drive or around a spot, extras, and ones from an earlier search get a rougher time: from when you leave the stop before, at the pace of the drive the idea goes into, as if you added only that one. It can be well off where the road to the place is slow or winding. A day without times, or one that isn't in the trip yet, gives none.

Ideas you haven't added, dismissed or cleared are saved with the trip, so they are still there after a reload and on your other devices, up to 200 a trip. What you do with one on one device happens on the others too, within about half a minute or when you open the trip. People who can change the trip see them; people who can only view it, and read-only links, don't. They go where they add the least driving.

Asking again, for another drive or for the whole trip, keeps the ideas you haven't added, dismissed or saved. They stay on the map, and you choose which day each goes to.

**Add all** adds every idea left; when there are extras, it adds only the ones planned together. **More ideas** asks for others and leaves out every place already shown, dismissed ones too. **Clear all** clears the pins, on every device, and closes the bar. Anything worth knowing, such as a place that couldn't be found, is under **notes** in the same bar. The pins are gone after a reload, so ask again to get new ones.

An added stop is like any other. Move, edit or remove it in the trip list, where you also set when each day starts. If your request says when you leave, the day's start time is set when you add its first idea, unless the day is set to **Arrive at**.

**Save for another trip** takes the idea off this map and keeps the place for you. On any trip, press **＋ Add stop** or **＋ Stop** and open **Saved for another trip**: your places are listed there, nearest to the middle of the map first. Select one to fill in the form, then add it like any other stop. It leaves the list once it is added; the **×** beside it removes it without adding it. Up to 200 places are kept, with your [Settings](Settings), so they are on every device you sign in on and nobody else sees them. You can also fill the list from Google Maps, with [Import places](Planning-a-trip#trip-settings).

Select a road on the map, then **✦ Find stops on this drive**, for stops along that drive or a short way off it. Say what you want, such as "a café" or a place by name, or leave it empty for the AI's pick.

Each idea shows up to three photos of it where [Wikimedia Commons](https://commons.wikimedia.org) has some, with the photographer and licence. Select a photo to open its page. With [Google Maps details](Google-Maps-Details) set up, Google's card for the place is shown instead, and Commons is the backup. Commons covers lookouts, waterfalls and towns better than cafés and small spots, and a photo can show something near the stop. **Google Maps** on a stop opens the place there, where Google has its own photos. The photos aren't saved with the trip. An admin can turn them off with the *Place photos* switch in [Admin settings](Admin-settings); while they are on, your server sends each stop's name and position to Wikimedia, and your browser loads the photos from it.

Your request, the trip's places, dates and settings, the names and details of nearby places and which of those you have visited before (not when, or on which trip) are sent to the AI service your admin chose, and to the second one if there is one and it is asked. Use a local one, such as Ollama, to keep them on your network.

## The AI log

To see why the AI suggested what it did, an admin can turn on **AI log** in [Admin settings](Admin-settings) under **AI ideas**. **View AI log** then lists the latest searches: every place the AI named, whether it was shown, and if not, why (such as not found on the map, or too far from the road). Under each search are the AI's own answers and what it was asked. **Copy all** copies the lot.

The log is off until you turn it on. It holds what everyone on this server asked for and where their trips go, never the AI key, and only admins can read it. It keeps up to about 20 MB and drops the oldest first; the page shows the latest 100 entries. Turning the switch off keeps what is already there. To clear it, delete `ai-log.jsonl` and `ai-log.jsonl.1` from the data folder.

The rest of this page is for developers.

## How suggestions are limited

Every place in a draft exists on the map. Candidates come from the places provider, and from the model itself: it names up to 12 places it knows (each service does, with `AI_BACKUP_MODE=always`), with the nearest town, and the server looks each up with the geocoder. The position always comes from the geocoder, never from the model. A name that isn't found, or is found more than 100 km from every search area, is put near its town with `approximate: true`, or dropped with a warning when the town isn't found. The model then plans from the combined list and can't invent place IDs.

## Request contract

An AI suggestion request includes:

- Trip dates, locations and planning preferences.
- Real place candidates returned by the places provider or found by the geocoder. `yourIdea: true` marks ones the model named itself, and the prompt asks it to prefer them.
- `visitedBefore: true` on candidates marked visited on another trip the person can open. They are listed last, and the prompt asks for somewhere new where possible. Saved and required stops are not marked.
- `requiredPlaceIds` that must appear in the suggestion.
- `lockedStops` with each user-edited stop's `placeId`, `dayNumber`, `order` and visit length in `minutes`.

Every existing saved stop is included as a locked stop and must remain on the same day and in the same order as the other saved stops. New stops may go between them. If the model leaves one out or swaps two, the server puts them back.

## Response validation

`validateAiItinerarySuggestion()` checks untrusted model output before it is used:

- Every suggested place ID must match a supplied candidate.
- A place can appear only once across the itinerary.
- Day numbers must be unique and within the trip's date range.
- Every required place must be included.
- Locked stops must remain on their day, in their order.
- `stayMinutes`, the visit length by place ID, keeps only values from 10 to 720 minutes; others are dropped.
- Rationale and warning fields are bounded and unknown fields are rejected.

Before that, `restoreKeptStops()` drops what can't be used, so one slip doesn't lose the rest: unknown or repeated places, days the trip doesn't have and unknown fields. An answer in which no place is real is still refused.

This validation does not prove route feasibility, opening hours or provider freshness. Those checks remain the responsibility of the routing and places layers. AI output is a suggestion, not a source of factual place or route data.

## OpenAI-compatible adapter

`OpenAICompatibleItineraryProvider` accepts a configured base URL, model name and optional API key. It can target hosted services or a local OpenAI-compatible endpoint; the application does not hard-code a provider URL or model.

The adapter requests JSON output, parses the completion and runs `validateAiItinerarySuggestion()` before returning it. HTTP errors, malformed response envelopes, invalid JSON and constraint violations are surfaced as errors rather than accepted as itinerary data. An answer inside other text or a code block is read, and one cut off halfway keeps what it finished.

The adapter uses the shared provider request executor with a 60-second default timeout. AI chat-completion requests use POST and are not retried unless the configured provider explicitly supports idempotent retries.

An optional bounded in-memory provider cache can retain validated suggestions for a caller-selected TTL (five minutes when a cache is supplied and no TTL is specified). Only successfully validated suggestions are cached. Cache keys include the model and request parameters, not API credentials.

## Suggestion API workflow

`POST /api/trips/:tripId/suggest-itinerary` is the server-side entry point for generating a draft from a saved trip.

The server first reads the request with the AI (`visit`: up to 3 named places, `kinds`: the kinds of stop asked for, `where`: the part of the drive they are for, `differentWayBack`, `sameWayBack`, `stayMinutes`, `startTime`, `heading` and `driving`) and finds those places with the geocoder. Each becomes a required candidate, listed in `destinations`. If the request can't be read or a place isn't found, the draft carries a warning.

The server then gathers candidates from the configured places provider around the trip's start, the named places, a point on each side of the straight line to the first of them (when it is 40 km away or more), and the day and trip ends: six areas at most. For a trip that has stops, it searches along the trip's own roads instead, or only along the part before or after the place when `where` says so. For a round trip with a `heading` (one of eight compass directions) and no place named, it searches up to five points in that direction instead, out to half the daily driving target times the days (40 to 400 km), or as far as `driving` says (20 to 400 km, corrected once by routing to the furthest point), and uses only places within 45 degrees of it and at least 10 km from the start. At the same time it asks the model for places it knows; that call has a minute, and the draft goes ahead without it if it fails. Candidates carry an `area` (`start`, `destination`, `way 1`, `way 2`) so the AI can go one way and come back the other. The two ways are a guess from the straight line, not from real roads. It filters configured exclusions, adds saved stops as required candidates, resolves named required stops where possible, and passes only provider-backed candidate IDs to the AI adapter. The response is validated again at the HTTP boundary.

The endpoint returns the suggestion, candidate place records, `visitedBefore` (by place ID: the trip and date of the latest visit on another trip), source metadata and unresolved required stops. It does not persist changes. Existing stops are included as required candidates with saved-stop provenance; they are not represented as newly provider-verified places. Explicitly locked associations are also passed with their day and order position.

If a routing provider is injected, the endpoint calculates route estimates between the suggested places and checks each day's estimated driving time against the trip's configured maximum. The estimates are returned in `routeVerification` with provider metadata and are not persisted. If the provider is missing or fails, the response reports `not_configured` or `partial` rather than fabricating results. A router that can't honour *Prefer sealed roads* plans on any road, as route legs do; *Sealed roads only* reports `unsupported`. When route estimates are complete, the API also returns clock-time day schedules. The caller can set `startTime` (default `09:00`) and `visitDurationMinutes` (default `45`). A `startTime` in the request, then the day's own `startTime`, win over the parameter. Visit lengths come from the model's `stayMinutes`, else the stop's stored length, else the configured default. Driving legs include the last drive to the trip's destination, or back to the start when it has none. Schedules are omitted when route estimates are incomplete. Scheduled visits are also checked against the published `openingHours` data when available. The checker supports a limited weekly OSM syntax subset and returns `open`, `closed` or `unknown` for each scheduled place. Unsupported syntax, missing dates and missing hours remain unknown rather than being treated as open. This is a comparison with source-published hours, not live business-status verification.

The body is optional: `{ "prompt": "plan my lunch and dinner for each day", "near": [{ "latitude": …, "longitude": … }] }`. `prompt` (at most 500 characters) is passed to the AI as the traveller's request; it can't change the rules above. `near` adds up to 3 extra places to search for candidates around.

`POST /api/ai/trip-brief` with `{ "prompt": "2 day road trip from home to Geelong and back" }` returns `{ brief: { name, destination, days, returnToStart, start, roads, visit, kinds, differentWayBack, where, stayMinutes, startTime } }`, with `sameWayBack: true` when it asks for that and `heading`, such as `north`, when it gives a direction and no place. With that comes `driving` when it says how long to drive: `{ minutes, per }`, where `per` is `out` (to the furthest point), `trip` (there and back) or `day`. `start` is where the prompt says the trip starts (empty for home); `roads` is `unsealed` when it asks for dirt, gravel, four-wheel driving or bush bashing, `sealed` when it asks to stay on sealed roads, otherwise `any`. The app uses it for **Plan a whole trip**: it creates the trip from that start (or the user's home), with *Prefer unsealed roads* or *Prefer sealed roads* when asked (never looser than the first vehicle's road needs), ends the middle day at the destination of an out-and-back trip, and asks `suggest-itinerary` for the stops, passing the whole prompt on (for example "camping along the way").

## Making the days fit

Models choose good places but are poor at order, clock and distance, so `fitDays()` settles those after the model answers:

- Stops go in a short driving order. The model's own order stands when it is no more than about 10% longer.
- A day has at most one lunch and one dinner, each reached within its window and at most 25 minutes out of the way. Towns come before single restaurants, even one the model chose. A town is a candidate with `eateries`: how many restaurants, cafés, pubs and fast food places OpenStreetMap has within 1.5 km of its centre, three or more. If the places service can't count them, restaurants are used.
- A different way back uses stops found along one way before the destination and along the other way after it. It is the default for a round trip's first plan (a trip that ends where it starts, with one stop, or one night away and no stops, or a place named in the request). With a night away, the way there and the way back are on different days.
- If the model gives none of the kinds asked for, the nearest suitable candidates are added, the model's own ideas first.
- When the place the trip goes to is over 40 km away, at least two stops go along the drive if there are suitable ones. New stops within 15 km of that place are kept to two a day, or none when the request says "on the way". `where: "at"` in the brief turns this off.
- When the trip has a `maxLegMinutes` (max drive in 1 go), drives longer than it get a stop near their middle, from the places found along the way, as long as the day still ends in time. Only kinds of stop that were asked for are used. A drive with nothing suitable along it stays long, and the trip says so once it is there. Not yet tried with a live AI service.
- Stops are left out until driving is within the daily maximum and the day ends by the end of the dinner window. When the saved and named stops alone are already longer, new stops may add up to an hour of driving and two hours in all.

## Ideas and drafts

The app asks for `suggest-itinerary?as=ideas`, described in [API](API). It gets each new stop by itself and adds the ones picked like any other stop. Without `as=ideas` the endpoint answers with a whole draft, which the endpoints below change and apply. The app no longer uses drafts; they are for scripts.

`POST /api/trips/:tripId/suggest-itinerary/remove-stop` with `{ "draftId", "placeId" }` takes a new stop out and answers with a new draft, routed and timed again. For a saved stop whose length the draft changes (listed in `changedFrom` with the length it has now), it leaves that length alone instead.

`POST …/suggest-itinerary/move-stop` with `{ "draftId", "placeId", "dayNumber", "position" }` moves a stop, and `POST …/suggest-itinerary/add-stop` with `{ "draftId", "dayNumber", "beforePlaceId", "prompt" }` finds one more along the drive to `beforePlaceId`, or to the end of the day without it. For a saved trip, the first endpoint takes `"between": { "dayNumber", "beforeStopId" }` in its body and answers with up to 10 `stops` in driving order instead of a draft. Nothing is saved; the app adds the ones picked like any other stop.

With `"around": { "latitude", "longitude" }` instead of `between`, it looks within `radiusMetres` of that spot.

A place counts as along a drive when it is within a quarter of the drive's length of the road, at least 2 km and at most 10 km, and not in the town at either end. Meals and places to stay are left out unless asked for. The model picks from them. The model's own places may be further off, up to 25 km on a long drive. It is given the name of the town at each point of the road, from the geocoder's reverse lookup. When none of its places suit, it is told why and asked once more; after that, places in the towns at either end are used, with a note. A place named in the request is used as it is, and a kind of stop with a town is looked for within 5 km of that town.

## Applying a suggestion

The apply endpoint requires the draft ID returned by generation. Drafts are held in memory for 15 minutes and are invalidated by a server restart or any intervening trip revision. Every existing stop is held on its current day, in its current order unless the user moved it in the draft, so applying a draft does not silently move a user's saved stops. New places become generated stops. When the draft has complete route estimates and day schedules, applying stores those route legs and planned arrival/departure times in the same transaction as the stop changes, with a revision snapshot taken first.

An unresolved required stop, incomplete routing or unavailable day schedule blocks application. A daily-driving maximum breach or a planned visit outside published opening hours requires an explicit `confirmWarnings: true` on the apply request.


## Day and meal-window constraints

The AI prompt asks the model to keep each day geographically coherent, use only day numbers within the trip dates, respect the configured daily driving target and maximum, and place available lunch/dinner candidates within their configured windows. Coordinates are only a rough proximity signal to the model; server-calculated route estimates and schedules remain authoritative.

The schedule preview reports when a day overlaps a lunch or dinner window but has no stop of the corresponding category and no café visit during the window, when a meal stop arrives outside its configured window, and when driving exceeds the daily target. A meal place is always one of the real candidates. If no suitable one was found, the warning is shown for the user to resolve.


## Applying schedule warnings

Applying an AI draft requires explicit confirmation when its calculated day schedule misses a configured lunch or dinner window, omits a meal stop during an overlapping meal window, or exceeds the daily driving target. The preview response includes the relevant warning text. A caller must resubmit the apply request with `confirmWarnings: true` to proceed. This is separate from the configured daily driving maximum and opening-hours checks, which already have their own confirmation requirements.


## Multi-day accommodation candidates

For a trip spanning multiple dates, the suggestion endpoint requests accommodation places in addition to the usual interest and meal categories. The AI prompt asks for a provider-backed accommodation candidate at the end of a day when suitable, so the next day can begin from that location. No accommodation is invented. If the places provider returns no accommodation candidate, the draft includes a warning so the user can add an overnight stop manually or widen the search area.


## Overnight opening hours

The opening-hours checker recognises basic ranges that continue past midnight, such as `Fr 22:00-02:00`. For an early-morning visit, it checks the previous weekday's overnight range as well as the current weekday's hours. Unsupported opening-hours syntax remains `unknown`; this is a deliberately limited parser, not a full implementation of the OSM opening-hours specification.
