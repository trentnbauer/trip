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
- **Activity log:** sharing changes, read-only and co-driver links, deleted trips and an admin's changes to someone else's trip are in Admin › Activity log. An admin's edits are logged once an hour per trip. Opening a trip isn't logged.

## Read-only link

**Make a link** gives an address that shows the plan to anyone who has it, without an account. It opens in Trip itself, to look at only: the map, each day's stops, times and drives, and Google Maps directions, in a light or dark theme, on a computer or a phone. It never shows notes, booking references, the times you must be somewhere by, the journal, costs, photos, websites or which stops you have visited, and it leaves out checks that need the server, such as weather and unsealed roads.

While a link is on, **Share** shows it with a **Copy** button, to the trip's owner and admins.

- **Start and end:** where the trip starts and ends is often home, so the link shows the middle of that town or suburb instead. The first and last drives, their distances and the arrival times are worked out from there, so they don't lead to the real place. Any stop within 300 m of the real start or end is left out, and a day with such a stop before its last one shows how long each stop is but not the time you get there. Tick **Show exactly where the trip starts and ends** before making the link to show the real places.
  - Trip finds the town with its [address search](Provider-Integration). When that is off or doesn't answer, the start and end are left out, with the drives to and from them. In a very small place, the middle of town can still be close to home.
- **How long it lasts:** until you turn it off, or for 1, 7, 30 or 90 days.
- **The map** comes from [OpenFreeMap](https://openfreemap.org), its code from unpkg.com and the lettering from Google Fonts, the same as in Trip, so the reader's browser contacts all three. They are not sent the link. If one can't be reached, the written plan still shows.
- **Link on, but not shown?** It was made in a version of Trip that couldn't show it again, or before a backup was restored: backups leave the address out. It still works. Make a new one to see it, and the old one stops working.
- **How it is kept:** encrypted with `APP_SECRET_KEY`.

## Co-driver link

For someone in the car. **Share › Co-driver link › Make a link** gives a second address, separate from the read-only one. Without an account, whoever has it sees what a read-only link shows, and can also:

- press **Drive** for driving mode, with turn-by-turn directions or the compass, from where their own phone is to the trip's next stop;
- mark stops visited, and undo it. Driving mode also marks a stop [by itself](On-the-road#driving-mode) when their phone has stopped there. You see it the next time you open the trip.

They can't change anything else. Notes, booking references, the journal, costs and photos stay hidden, nothing they drive is recorded, and What's ahead, speed limits and the unsealed road check aren't there.

- **No signal:** a visit marked out of range waits on their phone and is saved once it is back in range, while the page is open. The page itself needs a signal to open.
- **Both of you marking stops:** what the other one marked shows after a reload.
- **When it ends:** when you turn it off, when its time runs out, or when the trip is marked done. After that last one it only shows the plan.
- **Location** needs HTTPS, as in Trip itself. Their position is sent to your server to work out the route, and isn't saved.
- **Limits:** 100 visit changes an hour and 30 routes a minute for each link. Routes only go to stops of this trip.

## API

Through the API, `POST /api/trips/:id/share-link` takes `{ "expiresInDays": 7, "showHome": true }`; both are optional. While a link is on, `GET /api/trips/:id/sharing` has its address in `linkPath`, for the owner and admins. `/codriver-link` works the same way, and `/sharing` has that link under `coDriver`.
