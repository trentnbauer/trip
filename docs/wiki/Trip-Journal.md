# Journal

**Journal** holds your finished trips, each on a page of its own with its photos, notes, costs and the road you drove. A trip appears there once it is [marked done](On-the-road#mark-it-done).

## All your finished drives

**Journal** opens on the right of the screen, or as a sheet on a phone. It has:

- totals for drives, distance, days, places and money spent;
- a search across the names and notes of every finished trip;
- *On this day*, for days of trips from an earlier year;
- the trips, newest first.

Every finished trip is on the map while the Journal is open. The plan on the left folds away; **Show plan** brings it back. Press a trip in the list or on the map to open its page. The trip menu at the top left only says how many finished trips there are.

## A finished trip's page

At the top are the distance, days, stops visited, photos and money spent. Below are two tabs, **Timeline** and **Map**. The timeline opens first. Each day has:

- how far you drove and between which times, if Trip recorded it, or the planned route if not;
- its photos, notes, and stops with when you visited them and what you spent there.

Every stop and every road between two stops has its own colour, in both tabs. A photo's border has the colour of the stop or road where it was taken. There are twelve colours, so a long trip uses them again. A photo has no coloured border when Trip can't tell where it belongs.

**Map** shows the stops, the roads and your photos where they were taken. Photos close together share one pin with a count: press it to zoom in, or to see them all if they were taken in one place. The roads are the ones Trip recorded, with the plan as a thin dashed grey line. A road that wasn't recorded is dashed in its own colour. With nothing recorded, the map shows the plan. Under it Trip says where the distance came from.

You can add to a finished trip at any time, without reopening it:

- **Add photos** at the top, or **＋ Photos** on a day. Trip then shows where each photo went, and asks about any it can't place. See [Photos](Photos).
- **Note**, up to 20,000 characters.
- **Cost**: fuel, food, accommodation, entry fees or anything else, and the stop it was at if you like. Amounts show your currency symbol from [Settings](Settings); nothing is converted. Editing a fill-up that is already in Garage doesn't change it there.

**⋯** has the rest: **Drive it again** copies the plan into a new trip with no dates, **Reopen trip** lets you [carry on driving](On-the-road#reopen-it), and there are links to all its photos, its [recorded tracks](GPX), the plan on the map, Trip settings and Delete trip.

People who can only view a trip can read its page but not add to it.

## A trip that isn't finished

While a trip is open that isn't finished, the Journal has a line for its notes, photos and costs. With no finished trips yet, they open straight away. Each day shows its driving, its stops and when you visited them, your photos, notes and costs. **Photos** and **Tracks** open the trip's [photos](Photos) and [recorded tracks](GPX). Old versions are in [Trip settings](Planning-a-trip#old-versions). With a [Garage](Garage) car on the trip, a fuel cost can also log a fill-up to send to Garage later.

Photos go under the day they were taken. Photos with no date, or from a date that isn't one of the trip's days, are under *Other photos*.

## Keep or send a copy

**Download a copy** saves the journal as one web page with small versions of the photos. Print it to make a PDF. It leaves out where the trip starts and ends, any stop or photo within 300 m of them, and the distances driven to and from them, as those are often home; **Download with them** includes them. Photo locations and costs are never in the file, but your notes are included as you wrote them.

To show a finished drive to someone without an account, [share it with a link](Sharing-trips#link-to-a-finished-drive). It hides where you live, and shows costs only if you tick them. A read-only link to a plan never shows the journal.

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
| GET, POST | `/api/trips/:id/costs` | Lists or adds costs: `category` (`fuel`, `food`, `accommodation`, `entry` or `other`), `amount`, and optional `dayId`, `stopId` (a stop of that day), `note` and `fillUp`. |
| PUT, DELETE | `/api/trips/:id/costs/:costId` | Replaces a cost (send every field, as when adding one) or removes it. |

A new note or cost can name its own `id`, a UUID in lower case. Sending the same `id` again replaces that note or cost and answers 200 instead of adding another, so a request whose answer was lost is safe to repeat.

`occurredAt` is an ISO 8601 time with a time zone, and defaults to the server's time. A trip or note that doesn't exist answers 404; invalid input, or a day from another trip, answers 400.

Notes, costs, photos and tracks are kept in Trip's database, so backups include them.
