# Trip lifecycle API

Starts, completes and reopens a trip, and records what happened without rewriting the plan. For the buttons in the app, see [On the road](On-the-road).

## Routes

All routes need a sign-in session, or an [API key](API) under `/api/v1`.

| Method | Route | Behaviour |
|---|---|---|
| GET | `/api/trips/:id/lifecycle` | Returns the current phase, lifecycle timestamps and completion history. Until the trip is completed, `drivenMetres` is the distance on its recorded tracks. |
| POST | `/api/trips/:id/start` | Marks a non-archived, non-completed trip underway. Accepts optional `actualStartedAt` (default: the server's time), and `startOdometer` with `odometerUnit` (`km` or `mi`). |
| POST | `/api/trips/:id/complete` | Records the actual outcome and a revision of the planned itinerary. |
| POST | `/api/trips/:id/reopen` | Returns a completed trip to underway, with its start time and starting odometer reading, or to planned if it was never started. Its completion history is kept. |

Timestamps must be ISO 8601 values with an explicit timezone. Invalid transitions return HTTP 409; invalid payloads return HTTP 400. Unknown trips return HTTP 404.

## Completion outcome

The completion payload can include actual start/end timestamps, a recorded track distance, or start/end odometer readings with an explicit `km` or `mi` unit. If the trip was started with a reading, `endOdometer` alone is enough. If no track distance is given, the trip's recorded tracks are added up, without counting the same time twice (see [Recorded tracks](GPX)). Distance source precedence is recorded track, odometer, then planned route estimate. The outcome labels the source; it reports `unknown` when no distance is available.

Each stop is recorded as visited or skipped. A visited stop retains its visit timestamp. These outcomes are stored separately from the itinerary, so completing or reopening a trip does not rewrite the planned stop list.

Completion history is retained when a trip is reopened. The completion record references the itinerary revision captured at completion. That revision is deleted once 25 newer ones are saved, which takes changing the trip again after it was completed.
