# Trip lifecycle and completion outcomes

Trip completion is a backend-only workflow. It records what happened without rewriting the planned itinerary.

## Lifecycle API

All routes require the normal Trip sign-in session.

| Method | Route | Behaviour |
|---|---|---|
| GET | `/api/trips/:id/lifecycle` | Returns the current phase, lifecycle timestamps and completion history. |
| POST | `/api/trips/:id/start` | Marks a non-archived, non-completed trip underway. Accepts optional `actualStartedAt`; defaults to the server time. |
| POST | `/api/trips/:id/complete` | Records the actual outcome and a revision of the planned itinerary. |
| POST | `/api/trips/:id/reopen` | Returns a completed trip to the planned phase while retaining its completion history. |

Timestamps must be ISO 8601 values with an explicit timezone. Invalid transitions return HTTP 409; invalid payloads return HTTP 400. Unknown trips return HTTP 404.

## Completion outcome

The completion payload can include actual start/end timestamps, a recorded track distance, or start/end odometer readings with an explicit `km` or `mi` unit. Distance source precedence is recorded track, odometer, then planned route estimate. The outcome labels the source; it reports `unknown` when no distance is available.

Each stop is recorded as visited or skipped. A visited stop retains its visit timestamp. These outcomes are stored separately from the itinerary, so completing or reopening a trip does not rewrite the planned stop list.

Completion history is retained when a trip is reopened. The completion record references the itinerary revision captured at completion.

## Verification

The completion domain, store and API have dedicated tests under `server/trips/*completion*.test.ts`. The API is wired into the authenticated server handler and its stores are opened against the app database.

No browser UI is included in this backend issue.
