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

**Make a link** gives an address that shows the plan to anyone who has it, without an account. It opens in Trip itself, to look at only: the map, each day's stops, times and drives, and Google Maps directions, in a light or dark theme, on a computer or a phone. It never shows notes, booking references, the times you must be somewhere by, the journal, costs, photos, websites or which stops you have visited, and it leaves out checks that need the server, such as weather and unsealed roads.

While a link is on, **Share** shows it with a **Copy** button, to the trip's owner and admins.

- **Start and end:** where the trip starts and ends is left out, along with any stop within 300 m of either, because they are often home. The drives to and from them are left out too, from the map and from each day's distance, because either could be used to work out the place. A day that has such a drive before its last stop shows how long each stop is but not the time you get there, for the same reason. Tick **Show where the trip starts and ends** before making the link to include them.
- **How long it lasts:** until you turn it off, or for 1, 7, 30 or 90 days.
- **The map** comes from [OpenFreeMap](https://openfreemap.org), its code from unpkg.com and the lettering from Google Fonts, the same as in Trip, so the reader's browser contacts all three. They are not sent the link. If one can't be reached, the written plan still shows.
- **Link on, but not shown?** It was made in a version of Trip that couldn't show it again, or before a backup was restored: backups leave the address out. It still works. Make a new one to see it, and the old one stops working.
- **How it is kept:** encrypted with `APP_SECRET_KEY`.

Through the API, `POST /api/trips/:id/share-link` takes `{ "expiresInDays": 7, "showHome": true }`; both are optional. While a link is on, `GET /api/trips/:id/sharing` has its address in `linkPath`, for the owner and admins.
