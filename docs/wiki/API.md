# Trip API

The HTTP API currently supports trip and trip-day records. Stop management, routing, places, AI planning and export-download endpoints are not available yet.

**Authentication is not implemented yet.** Keep the service bound to localhost or an otherwise trusted network. Do not expose this API to the public internet.

All endpoints are under `/api`. Requests with a body must use `Content-Type: application/json`; request bodies are limited to 1 MiB. Responses are JSON unless the status is `204 No Content`. API responses are sent with `Cache-Control: no-store`.

## Trips

### List trips

`GET /api/trips`

Returns trips ordered by most recently updated:

```json
{
  "trips": []
}
```

### Create a trip

`POST /api/trips`

Example request:

```json
{
  "name": "Example weekend",
  "startDate": "2027-03-12",
  "endDate": "2027-03-14",
  "startLocation": {
    "label": "Example town",
    "latitude": -37.8,
    "longitude": 144.9
  },
  "preferences": {
    "interests": ["scenic", "photography"],
    "roadSurface": "sealed_preferred"
  }
}
```

The create validator supplies default planning preferences when omitted. A successful request returns `201 Created`, a `Location` header for the new trip, and:

```json
{
  "trip": {
    "id": "server-generated-id",
    "name": "Example weekend",
    "status": "draft"
  }
}
```

The response above is abbreviated; the API returns the complete trip record.

### Retrieve a trip

`GET /api/trips/{id}`

Returns `200 OK` with `{ "trip": ... }`, or `404 Not Found` when the ID does not exist.

### Update a trip

`PATCH /api/trips/{id}`

Only supplied fields are changed. Supported fields are `name`, `status`, `startDate`, `endDate`, `startLocation`, `endLocation` and `preferences`.

- Set `startDate`, `endDate` or `endLocation` to `null` to clear that optional field.
- A supplied `preferences` object is merged with the current preferences. Meal-window objects are merged individually; supplied lists replace their existing lists.
- The server controls the trip ID and creation/update timestamps.

A successful update returns `200 OK` with the updated trip.

### Delete a trip

`DELETE /api/trips/{id}`

Returns `204 No Content` when deleted, or `404 Not Found` when the ID does not exist.

## Trip days

Trip days belong to a trip and have a unique `dayNumber` within that trip.

### List and create trip days

- `GET /api/trips/{tripId}/days` returns `{ "days": [...] }`.
- `POST /api/trips/{tripId}/days` creates a day and returns `201 Created`, a `Location` header and `{ "day": ... }`.

A day can include `dayNumber`, an optional `date`, optional `startLocation` and `endLocation`, and `notes`. The owning `tripId` is taken from the URL, not the request body.

### Retrieve, update and delete a trip day

- `GET /api/trips/{tripId}/days/{dayId}` returns `{ "day": ... }`.
- `PATCH /api/trips/{tripId}/days/{dayId}` updates only supplied fields.
- `DELETE /api/trips/{tripId}/days/{dayId}` returns `204 No Content`.

Set `date`, `startLocation` or `endLocation` to `null` in a PATCH request to clear that optional field. The server controls the trip and day IDs.

A day number already used by another day in the same trip returns `409 Conflict`.

## Error responses

| Status | Meaning |
|---|---|
| `400` | Invalid JSON, trip ID or validation failure. Validation failures include an `issues` array. |
| `404` | Trip, trip day or API path not found. |
| `409` | A trip day number is already in use within the trip. |
| `405` | Method not supported; the response includes an `Allow` header. |
| `413` | Request body exceeds 1 MiB. |
| `415` | Request body is not sent as JSON. |
| `503` | Trip storage is unavailable in the current server configuration. |
| `500` | Unexpected server error. |

Trip records are persisted in the SQLite database under the configured data directory.
