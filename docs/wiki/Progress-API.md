# Progress API

`GET /api/trips/{tripId}/progress`

Returns a read-only summary of stop visits and stored route estimates for a trip.

The response includes:

- `totalStops`, `visitedStops` and `remainingStops`, counting each day-stop association as a planned visit.
- `completionPercent`, rounded to the nearest whole percent (zero when there are no stops).
- Aggregate `distanceMetres` and `drivingSeconds` from persisted route legs.
- A `days` array with the same stop counts, completion percentage and route totals for each day.

A day with no stops is not marked complete. Route totals include only stored provider estimates; the endpoint does not calculate or infer missing route legs. A missing trip returns `404 Not Found`. Only `GET` is supported.
