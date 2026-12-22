# Route legs API

Route legs store the provider-supplied distance and duration estimates between consecutive itinerary locations. These endpoints persist estimates; they do not call a routing provider or calculate a route.

## List route legs

`GET /api/trips/{tripId}/days/{dayId}/route-legs`

Returns the day's route legs in order.

## Replace route legs

`PUT /api/trips/{tripId}/days/{dayId}/route-legs`

Send the complete ordered set of route legs:

```json
{
  "legs": [
    {
      "order": 1,
      "toStopId": "stop-id",
      "fromLocation": { "label": "Trip start", "latitude": -37.8, "longitude": 144.9 },
      "toLocation": { "label": "Example stop", "latitude": -37.7, "longitude": 144.8 },
      "distanceMetres": 1200,
      "durationSeconds": 240,
      "provider": "routing-provider",
      "calculatedAt": "2027-01-01T00:00:00.000Z"
    }
  ]
}
```

Orders must be contiguous starting at one. Each leg must reference at least one stop, unless the day has no stops (then it is one leg from the day's start to its end), and any referenced stop must belong to the requested day. Locations, measurements and provider metadata are validated at the API boundary.

The request replaces the complete route-leg set. Send an empty `legs` array to clear it. Each replacement automatically snapshots the previous itinerary state.

Route estimates are provider data, not guaranteed travel times. The `provider` and `calculatedAt` fields preserve provenance and calculation time.
