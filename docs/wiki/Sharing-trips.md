# Sharing trips

A new trip belongs to whoever made it. Open the trip and press **Share** to choose who else can see it.

| | See the trip | Change it | Open old versions | Share or delete it |
|---|---|---|---|---|
| Owner | Yes | Yes | Yes | Yes |
| Can edit | Yes | Yes | Yes | No |
| Can view | Yes | No | No | No |
| Admin | Yes | Yes | Yes | Yes |

Everyone else is told the trip doesn't exist.

- **Names:** people are listed by their display name. Someone without one, or with the same one as somebody else, is listed by the name they sign in with.
- **Older trips:** a trip made before sharing has no owner, so everyone signed in can change it. Saving its sharing list makes it yours.
- **Activity log:** sharing changes, read-only links, deleted trips and an admin's changes to someone else's trip are in Admin › Activity log. An admin's edits are logged once an hour per trip. Opening a trip isn't logged.

## Read-only link

**Make a link** gives an address that shows the plan to anyone who has it, without an account: a map of the stops and the roads between them, then each day's stops, distances and Google Maps links. It never shows notes, the journal, costs or photos.

- **Start and end:** where the trip starts and ends is left out, along with any stop within 300 m of either, because they are often home. The drives to and from them are left out too, from the map and from each day's distance, because either could be used to work out the place. Tick **Show where the trip starts and ends** before making the link to include them.
- **How long it lasts:** until you turn it off, or for 1, 7, 30 or 90 days.
- **The map** comes from [OpenFreeMap](https://openfreemap.org) and its code from unpkg.com, the same as in Trip, so the reader's browser contacts both. They are not sent the link. If either can't be reached, the written plan still shows.
- **Lost the link?** It is shown once, because only a hash of it is kept. Make a new one, and the old one stops working.

Through the API, `POST /api/trips/:id/share-link` takes `{ "expiresInDays": 7, "showHome": true }`; both are optional.
