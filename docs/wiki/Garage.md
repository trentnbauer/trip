# Garage

Trip can use your cars from [Garage](https://github.com/trentnbauer/Garage): their fuel economy, open jobs and reminders. It is optional. Without Garage, or when Garage can't be reached, trips work as usual.

It connects with a Garage API key, made in **Garage › Settings › Security › API keys**.

## What Trip shares and protects

- People on a trip see the car's name, year, make, model and odometer, and its open jobs and due reminders. Its VIN, plate, insurance and prices stay in Garage.
- Trip writes only two things to Garage, a fill-up and an odometer reading, and only when someone presses **Send** on a finished trip. It never changes jobs, reminders or existing records.
- An `http://` address sends the key unencrypted. Use `https://` unless Garage is on the same private network.
- Unless it was made as an *Add readings* key, a Garage key can do everything its owner can. Remove it in Garage to cut Trip off.

If Garage offers a choice when you make the key, pick **Add readings**: it reads everything and adds only odometer readings and fill-ups, which is all Trip needs. Older Garage versions make only full keys.

## Configuration

Set these in the environment or in **Admin settings › Garage**, which also tests the connection and shows when Garage last answered:

- `GARAGE_BASE_URL`: the Garage origin (or trusted reverse-proxy base path), for example `https://garage.example.com`.
- `GARAGE_API_KEY`: a Garage bearer API key.

The API key is write-only in Admin settings and is encrypted at rest using Trip's application secret. Changing the Garage address clears a saved key so it is not accidentally sent to a different server. Environment values take precedence and are locked in the settings editor.

## Newer and older Garage versions

Trip works with both. Where Garage's API sends a figure it worked out itself, Trip uses it: when each reminder is due (including a repeating one with no due reading saved), the car's newest odometer reading and its fuel economy. With an older version Trip works these out from Garage's records, and leaves out a distance reminder with no due reading saved.

## One sign-in for both

Set up the same identity provider in both apps, and the links between them don't ask people to sign in twice. See [Single sign-on](Single-sign-on).

## Admin API

These admin-only routes read from Garage:

- `GET /api/admin/garage/status`: configuration state and address, never the key.
- `POST /api/admin/garage/test`: tests the key against Garage's car-list endpoint. With newer Garage versions it also says whose key it is and what it can do.
- `GET /api/admin/garage/cars`: reads Garage's car list.
- `GET /api/admin/garage/cars/:id`: reads one car and its associated records.
- `GET /api/admin/garage/cars/:id/fuel-summary?units=km|mi`: calculates weighted fuel economy from consecutive full-tank fills and the last price paid per grade. Pass the Garage distance unit explicitly; the response includes the exact fill-up record IDs used.

Trip sends the key only as `Authorization: Bearer` to the configured Garage address. Redirects are not followed. The client has an eight-second timeout and bounded response size.


## Trip-specific car links

**Get ready › 🚗 Car** (there until the trip starts) lists your own vehicles and Garage's cars. For a Garage car you also choose the units Garage records in. Newer Garage versions say whether that is kilometres or miles, so Trip only offers the matching choices; for miles you still choose US or UK gallons. The chosen car shows with the trip's distance and stops; click it to change it or choose **No car for this trip**.

A trip can store a reference to one Garage car with an explicit distance unit through `GET`, `PUT` and `DELETE /api/trips/:id/garage-vehicle`. The API verifies the car against the connected Garage instance, stores only its ID, a display-label snapshot and explicit distance/volume units (`km` + litres, or `mi` + US/Imperial gallons), and reads current car details from Garage on demand. `GET /api/trips/:id/garage-vehicle/fuel-summary` uses that selected car and unit and returns metric estimate inputs. The trip fuel-estimate endpoint can fill missing manual values from the selected car's full-tank economy and latest price for its usual grade; callers can override either value individually. Mile-based links must explicitly select US or Imperial gallons because Garage's API labels the volume only as `gal`. If Garage is unavailable, the stored link remains available and the trip itself continues to work.


## Fuel estimate

**⛽ Fuel** starts from the trip's Garage car: its economy between full tanks, and the last price paid for the grade it usually takes. Type over either figure to use your own; that figure is remembered for this trip in this browser, and the other keeps following Garage. Choosing a different car clears figures typed for the last one. If Garage can't be reached, enter both yourself.

## Economy and tank size

**Settings › Your vehicles › Import from Garage** adds each Garage car with the economy from its fill-ups and its tank size, from the **Fuel tank** row under **Specs › Fluids** in Garage. Trip works out the car's range from the two. Import again after changing either in Garage. A tank size Trip can't read for certain, such as `50-55 L`, is left out; type it in Trip instead.

## Jobs and reminders in the checklist

**Checklist** starts with a section for the trip's Garage car. A trip uses the first vehicle in your settings until you choose another; when that one came from Garage, it is linked to your trip by itself, so its jobs show without choosing it again. **No car for this trip** keeps it off.

- **What stops the trip**: open jobs marked **Around town** or **Not road-safe** in Garage, listed first.
- **Jobs due**: open jobs with a target date before the trip ends or within 14 days after it.
- **Other open jobs**, folded away and not counted in the trip's checklist.

Each has a link to it in Garage. Close a job in Garage and it's ticked the next time you open the checklist. Only jobs finished since the car was chosen for the trip are shown.
- **What falls due on the trip**: reminders due by date before the trip ends or within 14 days after it, and reminders due by distance within the trip's route plus a margin. Set the margin in **Settings › Your vehicles** (100 km or miles by default). Whatever Garage itself calls due soon is listed too. A trip with no dates counts from today.

A reminder that Garage has already turned into a job is listed once, as that job. A job marked **Around town** or **Not road-safe** in Garage also shows as a warning on the trip until the trip is done. Trip only reads these; it never changes a job or reminder.

The links use the **Garage address** from Admin settings, so if that is an address only the server can reach (such as `http://garage:3000`), they won't open in your browser.

## Sending the trip back to Garage

While a trip has a Garage car, **＋ Add a cost** in the journal has extra fields for **Fuel**: fuel added, the odometer at the pump, the day and whether the tank was filled to the top. Fill them in to log a fill-up.

When you start the trip with an odometer reading, **Also update … in Garage** sends that reading to the car. It is ticked; untick it to keep the reading in Trip only.

When you mark the trip done, **Send to Garage** opens with the fill-ups and the odometer reading. Untick or change what you like; nothing is sent until you press **Send**. You can open it again from the finished trip.

- Trip checks Garage for each fill-up first, so one that is already there isn't added again.
- Garage's odometer only goes up. If it refuses a fill-up because its reading is lower, Trip stops there and shows Garage's reason.
- Anyone who can edit the trip can send. Garage records it as the person whose API key Trip uses; Trip's **Activity log** says who sent it.

API: `GET /api/trips/:id/garage-return` lists what can be sent, in Garage's units. `POST` with `{ "carId", "fillUpIds", "odometer" }` sends it (`odometer` is optional). `GET` answers 409 until the trip is done; before that, `POST` takes only an odometer reading. A fill-up is logged with `fillUp` (`date`, `odometer`, `volume`, `units` as `km:L`, `mi:us_gal` or `mi:imp_gal`, and `full`) on a fuel cost.

## The car's trips, from Garage

`/journal?car=<Garage car id>` on Trip's address opens the journal showing only the finished trips made with that car, with their photos, notes, distance and spending. **Show the whole journal** goes back to all of them. People sign in to Trip as usual, and see only the trips they can open.

Garage can show this as a **Trip journal** tab on each car's page, once Trip's address is saved in Garage's Admin settings (needs a Garage version with that setting).

## Pre-trip checklist data

`GET /api/trips/:id/garage-checklist` reads the linked Garage car's current open tasks, driving restrictions and active reminders. Jobs that limit driving come first. It marks date-based reminders that are overdue, due during the trip or due shortly afterwards (or, for a trip with no dates, within 14 days), reminders Garage calls due soon (`soon_in_garage`), and odometer reminders that fall before the projected trip-end odometer. Completed tasks and completed/manual reminders are omitted. `marginKm` (0 to 10,000) adds a margin to the projected odometer. Jobs closed since the car was linked are in `closedTasks`, and an open job raised by a reminder, or with a target date that falls due the same way, carries why as `reminder`. This is a read-only snapshot; Garage remains the source of truth, so a subsequent request reflects tasks closed in Garage.

## What is tested

CI runs Trip against the real `ghcr.io/trentnbauer/garage:0` image on every pull request. It reads a car and its fuel economy, estimates a trip's fuel, lists an open job, a driving limit and a reminder, ticks the job once it's closed in Garage, sends a fill-up and an odometer reading back exactly once, checks the key is never logged, and checks that a wrong key is reported.
