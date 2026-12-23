# Journal

**Journal** tells the story of a trip, during it or afterwards.

## The open trip

Each day shows its driving, its stops and when you visited them, your photos, notes and costs. Photos go under the day they were taken. Photos with no date, or from a date that isn't one of the trip's days, are under *Other photos*.

Once a trip is done, its journal shows the dates it was really driven and the distance from the track or odometer. Photos then go by those dates, not the planned ones. The route planned for each day stays, marked as planned.

- **＋ Write a note** adds a note to a day, or to the trip as a whole under *Other notes*. A note can be up to 20,000 characters.
- **＋ Add a cost** records fuel, food, accommodation, entry fees or anything else. Trip totals them by type. Amounts show your currency symbol from [Settings](Settings); nothing is converted. **Edit** changes one. Editing a fill-up that is already in Garage doesn't change it there.
- With a [Garage](Garage) car on the trip, a fuel cost can also log a fill-up to send to Garage later.
- **Photos**, **Tracks** and **History** open the trip's [photos](Photos), [recorded tracks](GPX) and old versions.

People who can only view a trip can read its journal but not add to it.

## Keep or send a copy

**Download a copy** saves the journal as one web page with small versions of the photos. Print it to make a PDF. It leaves out where the trip starts and ends, any stop or photo within 300 m of them, and the distances driven to and from them, as those are often home; **Download with them** includes them. Photo locations and costs are never in the file, but your notes are included as you wrote them.

A [read-only link](Sharing-trips) never shows the journal.

## Looking back

Below the open trip are your finished trips, newest first, with:

- totals for distance, days, places and money spent;
- **Show everywhere you've been on the map**;
- *On this day*, for days of dated trips from an earlier year;
- a search across the notes of all finished trips.

A trip appears here once it is [marked done](On-the-road).

## API

These need a sign-in session, or an [API key](API) under `/api/v1`.

| Method | Route | What it does |
|---|---|---|
| GET | `/api/trips/:id/journal` | Lists notes, oldest first. |
| GET | `/api/trips/:id/journal?q=...` | Searches title and body; every word must match. Newest first, at most 100. |
| POST | `/api/trips/:id/journal` | Creates a note: `body` (required), `title` (up to 120 characters), `dayId`, `occurredAt`. |
| PATCH, DELETE | `/api/trips/:id/journal/:entryId` | Changes or deletes a note. |
| GET | `/api/trips/:id/journal/timeline` | A day-by-day view of notes, stops, photos and route totals. Notes and photos with no day are listed separately. |
| GET | `/api/trips/:id/journal/export.html` | The downloaded copy. `?home=hide` leaves out the start and end. |
| GET, POST | `/api/trips/:id/costs` | Lists or adds costs: `category` (`fuel`, `food`, `accommodation`, `entry` or `other`), `amount`, and optional `dayId`, `note` and `fillUp`. |
| PUT, DELETE | `/api/trips/:id/costs/:costId` | Replaces a cost (send every field, as when adding one) or removes it. |

A new note or cost can name its own `id`, a UUID in lower case. Sending the same `id` again replaces that note or cost and answers 200 instead of adding another, so a request whose answer was lost is safe to repeat.

`occurredAt` is an ISO 8601 time with a time zone, and defaults to the server's time. A trip or note that doesn't exist answers 404; invalid input, or a day from another trip, answers 400.

Notes, costs, photos and tracks are kept in Trip's database, so backups include them.
