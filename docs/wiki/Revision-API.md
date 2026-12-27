# Revision API

Revision endpoints let a client save and inspect a snapshot of a trip's current state, including its days, ordered stops and route estimates.

Trip also makes one by itself before each change to a trip, its days, stops or routes (not a visited mark), before an AI draft is applied, and when a trip is completed. The newest 25 of each trip are kept; saving another deletes the oldest. Revision numbers go on counting.

## List revisions

`GET /api/trips/{tripId}/revisions`

Returns revision summaries in newest-first order. Summaries include the revision ID, per-trip revision number, creation time and optional reason; they do not include the full snapshot.

## Create a revision

`POST /api/trips/{tripId}/revisions`

Send an optional reason:

```json
{
  "reason": "Before changing the route"
}
```

An empty JSON object is also valid. The reason, when supplied, must be between 1 and 200 characters. A successful request returns `201 Created`, a `Location` header and the complete revision snapshot.

## Retrieve a revision

`GET /api/trips/{tripId}/revisions/{revisionId}`

Someone who can only view a trip gets `403` here: old versions can hold notes and stops removed since.

Returns the revision metadata and its immutable trip snapshot, including the trip, days, day-stop associations and route legs.

Unknown trips or revisions return `404 Not Found`. Only `GET` and `POST` are supported on the collection; a saved revision never changes.

## Restore a revision

`POST /api/trips/{tripId}/revisions/{revisionId}/restore`

No body. Puts the trip's name, dates, start and end, preferences, days, stops and route legs back to how they were in that revision. The trip as it was just before is saved as a new revision first, so a restore can be undone the same way. Returns `200 OK` with the restored `trip`.

- Whether the trip is planned, under way or done does not change.
- Visited marks stay as they are now. Only a stop that comes back to the trip has the one from the revision.
- The checklist, journal, photos, costs and tracks are kept. Those on a day that the revision doesn't have are no longer tied to a day.
- Someone who can only view the trip gets `403`.

## Undo and redo

`POST /api/trips/{tripId}/revisions/undo` and `POST /api/trips/{tripId}/revisions/redo`

Undoes the last change that saved a revision, or redoes the last one undone, and returns `200 OK` with the `trip`. Changes less than a second apart count as one. Send `{ "withinSeconds": 600 }` to leave older changes alone, or `{}` for no limit.

- No revision is added. An undone change is not listed until it is redone, and is gone after the next change.
- Revisions you create yourself, and starting or finishing the trip, are not steps.
- `409` means there is nothing to undo or redo. Someone who can only view the trip gets `403`.

## Removed stops

`GET /api/trips/{tripId}/removed-stops`

Returns `{ "removedStops": [{ "stop", "dayNumber", "removedAt" }] }`, latest first: stops that were on the trip and aren't now, with the day they were on. They are kept apart from the revisions, without routes, up to 200 per trip.

`POST /api/trips/{tripId}/removed-stops/{stopId}`

No body. Puts the stop at the end of the day it was on, or of the last day when there is no such day now, and saves a revision first. Returns `201 Created` with the `stop` and its `association`. Refresh that day's [route legs](Route-Legs-API) afterwards. A stop that isn't on the list gets `404`, and a trip with no days `409`.

Someone who can only view the trip gets `403` for both.

See [API](API) for general request and security notes.
