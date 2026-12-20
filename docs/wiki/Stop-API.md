# Stop API

These endpoints manage the stops associated with a trip day. They use the trip and day IDs from the URL, and require the trip day to exist.

**Authentication is not implemented yet.** Keep the service on localhost or a trusted network. See [API](API) for the general API safety and request-size rules.

## List and create stops

- `GET /api/trips/{tripId}/days/{dayId}/stops` returns `{ "stops": [...] }` in visit order.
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
  "notes": "Bring a camera."
}
```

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

## Retrieve, update and remove a stop association

- `GET /api/trips/{tripId}/days/{dayId}/stops/{stopId}` returns the stop and its association.
- `PATCH /api/trips/{tripId}/days/{dayId}/stops/{stopId}` partially updates stop details.
- `DELETE /api/trips/{tripId}/days/{dayId}/stops/{stopId}` removes the stop from this day and returns `204 No Content`.

Stop IDs and origins are server-controlled. Optional `placeId`, `description` and `notes` can be cleared with `null`. Removing an association does not delete the stop record; a stop may be associated with another day.
