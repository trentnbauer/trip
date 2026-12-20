# Export API

The export endpoints download the stops already stored in a trip. They do not geocode locations, calculate routes or imply that map pins form a turn-by-turn route.

**Authentication is not implemented yet.** Keep the service on localhost or a trusted network. See [API](API) for general request and security notes.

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


## iCalendar export

`GET /api/trips/{tripId}/exports/itinerary.ics`

Returns an RFC 5545 calendar attachment with one event per stop. Saved day dates take precedence; otherwise dates are derived from the trip start date and day number. A selected day without a valid date cannot be exported.

Stops with planned arrival/departure times become timed events using floating local times (no timezone conversion is applied). Stops without planned times become all-day events. Optional `days` selection works the same way as the other export endpoints.
