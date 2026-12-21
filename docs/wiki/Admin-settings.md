# Admin settings

Open **⚙ Settings**, then **Admin settings ›**. These settings apply to everyone using this server and are saved in its database as you change them.

**Sign-in is not built yet, so anyone who can open trip can change these, just like everything else in the app.** Keep trip on this machine or a network you trust (the default `APP_BIND_ADDRESS=127.0.0.1` does this) until sign-in arrives.

## Sections

- **Maps & places:** the location search (Nominatim), places (Overpass) and routing (OSRM) servers, and the User-Agent that Nominatim and Overpass require.
- **AI ideas:** the OpenAI-compatible server address, model, display name and API key.

Each service shows **On** or **Off**. A service that is only half set up (for example an AI address without a model) stays off, the page says why, and the other services keep working. **Test connection** asks the saved address for any answer and shows how long it took and the HTTP status. Any answer counts, even an error page, so it proves the server is reachable, not that a search will work.

## The environment wins

A setting also given as an environment variable (see [Environment variables](Environment-variables)) is shown locked, with the variable's name. The environment's value is used on every start, whatever was saved.

## The API key

- It is **write-only**: encrypted with `APP_SECRET_KEY` (AES-256-GCM), never returned by the API, never logged, and **left out of backups**. After restoring a backup, enter it again.
- **Changing the AI server address removes the saved key**, so the key is only ever sent to the address it was saved for.
- If `APP_SECRET_KEY` changes, the saved key can't be read. Admin settings says so; enter it again. Rotating with `APP_SECRET_KEY_PREVIOUS` is not supported yet.

## API

| Request | What it does |
|---|---|
| `GET /api/admin/settings` | Every setting with `source` (`env`, `saved` or `unset`), `locked`, `set`, and `value` for non-secret settings; which providers are on; `problems` for services that are off. |
| `PATCH /api/admin/settings` | Body `{ "values": { "OSRM_BASE_URL": "https://…", "AI_MODEL": null } }`. A string saves, `null` clears. Locked, unknown or malformed settings return `400` and nothing is saved. |
| `POST /api/admin/settings/{KEY}/test` | For an address setting: `{ ok, status, ms }` or `{ ok: false, error }`. |
