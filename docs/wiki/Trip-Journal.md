# Trip journal

Trip journal entries are user-authored notes stored in Trip's SQLite database. Entries can belong to a trip as a whole or to one of its existing days.

## Entry fields

- `id`, `tripId`, `createdAt` and `updatedAt` are assigned by the server.
- `dayId` is optional and must identify a day belonging to the same trip.
- `title` is optional and limited to 120 characters.
- `body` is required, trimmed and limited to 20,000 characters.
- `occurredAt` is an ISO 8601 timestamp with an explicit timezone. If omitted on create, the server time is used.

The entry body remains the canonical user-authored text. Search results are derived at read time; generated summaries are not stored as journal content.

## API

All routes run after normal sign-in middleware.

| Method | Route | Behaviour |
|---|---|---|
| GET | `/api/trips/:id/journal` | Lists entries for the trip. |
| GET | `/api/trips/:id/journal?q=...` | Searches title and body; all terms must match. |
| POST | `/api/trips/:id/journal` | Creates an entry. |
| PATCH | `/api/trips/:id/journal/:entryId` | Updates an existing entry. |
| DELETE | `/api/trips/:id/journal/:entryId` | Deletes an entry. |

The API verifies that the trip exists and that any supplied day belongs to it. Entry reads, updates and deletes are scoped by both trip ID and entry ID. A missing trip or entry returns HTTP 404; invalid input or a day from another trip returns HTTP 400.

List results are chronological (oldest first), suitable for a journal timeline. Search results are newest first and bounded to 100 entries.

## Persistence and tests

The journal store creates its table and index in the existing Trip database, so the database backup contains journal entries. Tests cover validation, persistence, API behaviour, day association and search ordering.

There is no journal UI in this backend-only scope.


## Day-by-day timeline API

`GET /api/trips/:id/journal/timeline` returns a read-only day-by-day projection combining journal entries, visited/planned stops, photo metadata and route distance/driving-time totals. Entries and photos without a day association are returned separately. EXIF capture times remain in their original timezone-unspecified form; this endpoint does not invent an ordering between local camera times and timezone-aware events. Weather aggregation and the user interface remain follow-up work.
