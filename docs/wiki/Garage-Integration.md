# Optional Garage integration

Trip can connect to Garage to read vehicle information. Garage is optional: an unset or unavailable Garage connection does not disable trip planning.

## Configuration

Set `GARAGE_BASE_URL` and `GARAGE_API_KEY` in the environment or Admin settings. The environment takes precedence over saved settings. The API key is write-only in Admin settings and is encrypted at rest using Trip's application secret key. Changing the saved Garage URL clears the saved key unless a replacement key is supplied in the same update.

The base URL must use HTTP or HTTPS and must not contain embedded credentials, a query string or a fragment. The API key is sent as a bearer token only to the configured Garage origin. Redirects are not followed.

## Admin API

These routes are admin-only through the normal app authentication and role checks.

| Method | Route | Behaviour |
|---|---|---|
| GET | `/api/admin/garage/status` | Reports whether the URL and key are configured; never returns the key. |
| POST | `/api/admin/garage/test` | Tests the connection by reading the car list. |
| GET | `/api/admin/garage/cars` | Reads the Garage car list. |
| GET | `/api/admin/garage/cars/:id` | Reads one Garage car. |

The client uses bounded request timeouts, rejects redirects, validates JSON responses and limits response size. Garage errors are returned as gateway errors without exposing the bearer key.

## What Trip shares and protects

- People on a trip see the car's name, year, make, model and odometer, and its open jobs and due reminders. Its VIN, plate, insurance and prices stay in Garage.
- An `http://` address sends the key unencrypted. Use `https://` unless Garage is on the same private network.
- A Garage key can do everything its owner can. Remove it in Garage to cut Trip off.

## Scope and verification status

Trip writes two things to Garage: a fill-up and an odometer reading, both only when someone sends them from a finished trip (see [Garage](Garage)). It never changes maintenance jobs, reminders or existing records.

Unit tests use a local HTTP stand-in for bearer authentication, requests, redirect handling, malformed responses and credential redaction. CI also runs `docker/garage/test.sh` against the real `ghcr.io/trentnbauer/garage:0` image: it sets Garage up with a car, two fill-ups and an API key, then checks that Trip reads the car and its fuel economy, estimates a trip's fuel from it, lists its open job, driving limit and the reminder due on the way, ticks the job once it's closed in Garage, sends a fill-up and an odometer reading back exactly once, never logs the key, and reports a wrong key.

Admin settings › Garage holds the address and the write-only key, tests the connection, and shows when Garage last answered and the last problem.
