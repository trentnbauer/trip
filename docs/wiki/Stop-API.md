# Stop API

These endpoints manage the stops associated with a trip day. They use the trip and day IDs from the URL, and require the trip day to exist.

They need a sign-in session, or an API key under `/api/v1`. See [API](API) for keys and request-size rules.

## List and create stops

- `GET /api/trips/{tripId}/days/{dayId}/stops` returns `{ "stops": [...] }` in visit order. A stop at a place marked visited on another trip you can open also has `visitedBefore`: `{ "tripId", "tripName", "visitedAt" }` of the latest such visit.
- `POST /api/trips/{tripId}/days/{dayId}/stops` creates a manual stop and appends it to the day.

Example request:

```json
{
  "name": "Example lookout",
  "category": "scenic_lookout",
  "location": {
    "label": "Example ridge",
    "latitude": -37.8,
    "longitude": 144.9
  },
  "description": "A viewpoint.",
  "durationMinutes": 30,
  "notes": "Bring a camera.",
  "mustArriveBy": "14:30",
  "bookingReference": "QX7 2PL"
}
```

`mustArriveBy` (`HH:mm`, the latest time to arrive on the stop's day) and `bookingReference` (up to 100 characters) are optional.

The server assigns the stop ID, sets its origin to `manual` and assigns the next visit-order position. A successful create returns `201 Created`, a `Location` header, and the stop with its day association.

## Reorder stops

`PATCH /api/trips/{tripId}/days/{dayId}/stops`

Send the complete ordered list of stop IDs:

```json
{
  "orderedStopIds": ["stop-id-2", "stop-id-1"]
}
```

Every stop currently associated with the day must appear exactly once. The server rewrites order positions to a contiguous sequence starting at one. Invalid, incomplete or duplicate orders return `400 Bad Request`.

### Several days at once

`PATCH /api/trips/{tripId}/stops`

```json
{
  "days": [
    { "dayId": "day-1", "orderedStopIds": ["stop-id-3", "stop-id-1"] },
    { "dayId": "day-2", "orderedStopIds": ["stop-id-2"] }
  ]
}
```

Stops can move between the days listed; every stop on those days must appear exactly once. It is all or nothing and saves one revision. A stop that changes day keeps whether it was visited and loses its planned times. Refresh the [route legs](Route-Legs-API) of those days afterwards.

## Retrieve, update and remove a stop association

- `GET /api/trips/{tripId}/days/{dayId}/stops/{stopId}` returns the stop and its association.
- `PATCH /api/trips/{tripId}/days/{dayId}/stops/{stopId}` partially updates stop details. Add `dayId` to move the stop to the end of another day of the same trip: it keeps whether it was visited and loses its planned times. A day of another trip returns `400`, and a day that already has the stop `409`. Refresh the [route legs](Route-Legs-API) of both days afterwards.
- `DELETE /api/trips/{tripId}/days/{dayId}/stops/{stopId}` removes the stop from this day and returns `204 No Content`.

Stop IDs and origins are server-controlled. Optional `placeId`, `description`, `notes`, `mustArriveBy` and `bookingReference` can be cleared with `null`. Removing an association does not delete the stop record; a stop may be associated with another day.


## Mark a stop visited

`PATCH /api/trips/{tripId}/days/{dayId}/stops/{stopId}/visited`

Send:

```json
{ "visited": true }
```

The server records the visit timestamp in the stop's day association and creates a trip revision before changing the state. To send a visit later than it was made, add `visitedAt`, an ISO 8601 time with a time zone; a time in the future becomes now, and a stop already marked visited keeps its time. Send `{ "visited": false }` to clear it. The response is `200 OK` with the updated `association`; invalid values return `400 Bad Request`, and missing associations return `404 Not Found`.

Visited state is attached to the trip-day association, not the reusable stop record. This allows the same stop to be visited on one trip day without marking another association visited.
