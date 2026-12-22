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

Unknown trips or revisions return `404 Not Found`. Only `GET` and `POST` are supported on the collection; individual revisions are read-only through this API.

**Restore is not exposed through HTTP yet.** See [API](API) for general request and security notes.
