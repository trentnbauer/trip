# Export API

The export endpoints download the stops already stored in a trip. They do not geocode locations, calculate routes or imply that map pins form a turn-by-turn route.

**Authentication is not implemented yet.** Keep the service on localhost or a trusted network. See [API](API) for general request and security notes.

In the planner, **Share ▾ → Export files** lists every format; **↗ Google Maps** in the left panel opens each day's route in Google Maps. With a single day selected in the day filter, each link exports only that day (`?days=N`).

## Google My Maps CSV

`GET /api/trips/{tripId}/exports/google-maps.csv`

Returns a CSV attachment with stop names, descriptions, latitude/longitude, day number, visit order, category, visit duration and planned arrival/departure fields.

## KML itinerary

`GET /api/trips/{tripId}/exports/itinerary.kml`

Returns a KML attachment with ordered stop placemarks grouped into folders by trip day. Each placemark includes its coordinates and stop metadata.

## KMZ itinerary

`GET /api/trips/{tripId}/exports/itinerary.kmz`

Returns a compressed KMZ attachment containing a `doc.kml` entry with the same day folders and stop placemarks.

## Selecting days

Both endpoints accept an optional comma-separated `days` query parameter:

`?days=1,3`

Only those day numbers are included. Duplicate, invalid or unknown day numbers return `400 Bad Request`. Omitting the parameter exports all trip days.

A missing trip returns `404 Not Found`. Only `GET` is supported.


## GPX itinerary

`GET /api/trips/{tripId}/exports/itinerary.gpx`

Returns a GPX 1.1 attachment with ordered stop routes grouped by day. When stored provider route geometry is available, the export also includes track segments using that geometry. Days without stored geometry still export their route points; the exporter does not invent road paths.


## Portable JSON export

`GET /api/trips/{tripId}/exports/itinerary.json`

Returns a versioned `trip-itinerary` JSON document containing trip preferences and locations, dated days, ordered stops, visit state, planned times, route estimates and stored route geometry. The format includes `formatVersion: 1` so a future importer can distinguish schema revisions. A stop's notes, booking reference and the time to be there by are in it too, so take care who you send it to; the other formats have the notes but not the booking. The internal database trip ID and revision history are not exported. The optional `days` parameter selects which days to include.


## iCalendar export

`GET /api/trips/{tripId}/exports/itinerary.ics`

Returns an RFC 5545 calendar attachment with one event per stop. Saved day dates take precedence; otherwise dates are derived from the trip start date and day number. A selected day without a valid date cannot be exported.

Stops with planned arrival/departure times become timed events using floating local times (no timezone conversion is applied). Stops without planned times become all-day events. Optional `days` selection works the same way as the other export endpoints.
