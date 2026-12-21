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

## Scope and verification status

This is a read-only integration. It does not write odometer readings, fuel records or maintenance jobs back to Garage.

The current automated client tests use a local HTTP stand-in to verify bearer authentication, read-only requests, redirect handling, malformed responses and credential redaction. **A contract test against a real Garage container in CI is still required before this integration can be called complete.** The exact supported vehicle fields and required Garage API permission set must also be confirmed against the deployed Garage API version.
