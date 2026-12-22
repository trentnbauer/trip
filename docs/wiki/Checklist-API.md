# Checklist API

A trip can have a simple preparation or packing checklist. Checklist items are independent of itinerary stops and are not included in trip revision snapshots.

In the planner, open **Checklist** under **Get ready** in the left panel to add, tick off and remove items. Reordering is available through the API only.

## List items

`GET /api/trips/{tripId}/checklist`

Returns items ordered by their current position. Each item includes its ID, text, order, creation/update timestamps and an optional `completedAt` timestamp.

## Add an item

`POST /api/trips/{tripId}/checklist`

Send:

```json
{ "text": "Check camera batteries" }
```

Text is trimmed and must contain between 1 and 240 characters. The server appends new items to the end of the list.

## Update an item

`PATCH /api/trips/{tripId}/checklist/{itemId}`

Send either or both fields:

```json
{ "text": "Pack camera batteries", "completed": true }
```

Setting `completed` to true records a server timestamp in `completedAt`. Setting it to false clears that timestamp. Omitting the field preserves the current completion state.

## Reorder items

`PUT /api/trips/{tripId}/checklist/reorder`

Send every current item ID exactly once in the desired order:

```json
{ "itemIds": ["item-id-2", "item-id-1"] }
```

The request replaces the complete order. Missing, duplicate or unknown IDs return `400 Bad Request`.

## Delete an item

`DELETE /api/trips/{tripId}/checklist/{itemId}`

Returns `204 No Content` when deleted. Checklist items are deleted automatically when their trip is deleted.

## Limits

Each trip can have up to 200 checklist items. Requests use JSON. A missing trip or item returns `404 Not Found`; invalid input returns `400 Bad Request`.
