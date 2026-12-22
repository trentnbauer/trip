# Garage integration

Trip can connect to an existing Garage instance using a Garage API key created in **Garage → Settings → Security → API keys**.

## Configuration

Set these in the environment or in **Admin → Settings**:

- `GARAGE_BASE_URL`: the Garage origin (or trusted reverse-proxy base path), for example `https://garage.example.com`.
- `GARAGE_API_KEY`: a Garage bearer API key.

The API key is write-only in Admin settings and is encrypted at rest using Trip's application secret. Changing the Garage address clears a saved key so it is not accidentally sent to a different server. Environment values take precedence and are locked in the settings editor.

## Read-only API

The initial integration exposes admin-only proxy endpoints:

- `GET /api/admin/garage/status`: configuration state and address, never the key.
- `POST /api/admin/garage/test`: tests the key against Garage's car-list endpoint.
- `GET /api/admin/garage/cars`: reads Garage's car list.
- `GET /api/admin/garage/cars/:id`: reads one car and its associated records.
- `GET /api/admin/garage/cars/:id/fuel-summary?units=km|mi`: calculates weighted fuel economy from consecutive full-tank fills and the last price paid per grade. Pass the Garage distance unit explicitly; the response includes the exact fill-up record IDs used.

Trip sends the key only as `Authorization: Bearer` to the configured Garage address. Redirects are not followed. The client has an eight-second timeout and bounded response size. This first slice is read-only; it does not send odometer readings, fill-ups, or other changes back to Garage.


## Trip-specific car links

In the planner, **Get ready → 🚗 Car** in the left panel (shown until the trip starts) chooses the Garage car a trip uses, and the units Garage records in (Garage doesn't say). The chosen car shows with the trip's distance and stops; click it to change it or choose **No car for this trip**.

A trip can store a reference to one Garage car with an explicit distance unit through `GET`, `PUT` and `DELETE /api/trips/:id/garage-vehicle`. The API verifies the car against the connected Garage instance, stores only its ID, a display-label snapshot and explicit distance/volume units (`km` + litres, or `mi` + US/Imperial gallons), and reads current car details from Garage on demand. `GET /api/trips/:id/garage-vehicle/fuel-summary` uses that selected car and unit and returns metric estimate inputs. The trip fuel-estimate endpoint can fill missing manual values from the selected car's full-tank economy and latest price for its usual grade; callers can override either value individually. Mile-based links must explicitly select US or Imperial gallons because Garage's API labels the volume only as `gal`. If Garage is unavailable, the stored link remains available and the trip itself continues to work.


## Pre-trip checklist data

`GET /api/trips/:id/garage-checklist` reads the linked Garage car's current open tasks, driving restrictions and active reminders. It marks date-based reminders that are overdue, due during the trip or due shortly afterwards, and odometer reminders that fall before the projected trip-end odometer. Completed tasks and completed/manual reminders are omitted. This is a read-only snapshot; Garage remains the source of truth, so a subsequent request reflects tasks closed in Garage.
