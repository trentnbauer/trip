# Revision API

Revision endpoints let a client save and inspect a snapshot of a trip's current state, including its days, ordered stops and route estimates.

Trip also makes one by itself before each change to a trip, its days, stops or routes, before an AI draft is applied, and when a trip is completed.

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

No body. Puts the trip's name, dates, start and end, preferences, days, stops (with their visited marks) and route legs back to how they were in that revision. The trip as it was just before is saved as a new revision first, so a restore can be undone the same way. Returns `200 OK` with the restored `trip`.

- Whether the trip is planned, under way or done does not change.
- The checklist, journal, photos, costs and tracks are kept. Those on a day that the revision doesn't have are no longer tied to a day.
- Someone who can only view the trip gets `403`.

See [API](API) for general request and security notes.
