# Planning a trip

**On a phone** the trip sits in a sheet over the map. Drag it by its heading, or tap the heading, to make it low, half or full height. Everything else you open is a sheet too; drag it down to close it.

## Pages, links and the back button

Every page has its own address, so you can bookmark it, open it in another tab, or reload and stay where you were. Your phone's or browser's **back** button closes what you opened last (a panel, a menu, a dialog, driving mode), then goes to the page before.

| Address | What it opens |
| --- | --- |
| `/trips/k7m2x9qd` | A trip. Each has its own 8-character ID, which stays the same when you rename it. |
| `/trips/k7m2x9qd/drive` | Driving mode for that trip |
| `/journal` | The [Journal](Trip-Journal) |
| `/journal/k7m2x9qd` | A finished drive; add `/map` for its Map tab, or `/plan` for its plan on the map |
| `/settings` | [Settings](Settings) |
| `/admin` | [Admin settings](Admin-settings), such as `/admin/ai` for one section |

The ID only names the trip. People still have to sign in, and can open only the trips they own or that are shared with them. To show a trip to someone without an account, [make a link](Sharing-trips).

## Start a trip

Choose **＋ New trip** from the list of trips. It needs a name and a starting place, which is your home if you saved one in [Settings](Settings). Leave the destination empty for a trip that ends where it started.

Tick **Return to starting point** for a round trip, such as Ballarat to Bendigo and back. On a one-day trip the destination becomes a stop. With dates for several days, you get there on the middle day and spend that night there. **✦ Plan it with AI instead** then needs nothing typed: it looks for a different way home, with stops both ways. Without AI ideas, or if you add none of them, the drive back may use the same roads.

Dates are optional: with a start and an end date the trip gets a day for each, up to 100, and without them it begins with one empty day.

**✦ Plan it with AI instead** builds the whole trip from a sentence, such as "2 day road trip from home to Geelong and back". The name, dates, start and destination you have already filled in are kept, and win over what the sentence says. See [AI suggestions](AI-Suggestions).

**Duplicate** copies the open trip with its days, stops and routes, as a new trip of your own. Booking references are left out, because they belong to the trip they were made for. On a phone it is at the end of the list of trips.

## Days and stops

- Each day lists where it starts, its stops, and on the last day where the trip ends and when you get there. **＋ Add stop** and **＋ Add day** sit between the start and the end. **Change** beside the start or the end picks another place, and the drives and times are worked out again. A new stop goes last on that day; drag it to where you want it.
- **＋ Add day** adds a day at the end. A day starts where the one before it ended.
- **Depart at** or **Arrive at**, beside each day, is that day's own time. With **Depart at** it is when you set off, and until you change it, it is *Day starts* from your [Settings](Settings). With **Arrive at** it is when you want to be at the end of the day: its last stop, or where you drive after that one, such as home. Trip works out when to leave from the drives and visit lengths, shows it beside the start, and works it out again when you change the day. Switching between the two keeps the day as it was until you change the time. The times on the day's stops move with it. Each stop shows when you arrive and leave, worked out from the drives and visit lengths, and the end shows when you get there.
- **Remove day**, beside the day's name, removes it with its stops, and later days move up by one. Photos, journal notes and costs from that day stay with the trip.
- **＋ Add stop** opens the stop's form with the search ready: look for a place or an address, or choose **Pick the place on the map instead** and click the spot. **Day** says which day it goes on: the one you're looking at, or day 1 when all days are shown. Places you [saved for another trip](AI-Suggestions#adding-or-dismissing-ideas) are listed under the search.
- **Drag a stop** up or down to move it, within its day or onto another one. A line shows where it will land, and the list scrolls when you reach its top or bottom. On a phone or tablet, hold the stop for a moment first. Press Esc or let go beside the list to leave it where it was. To drag to another day, show **All days**; while you're searching for a stop, dragging is off.
- **Must be there by**, under **Edit**, is for a booking or anything else with a fixed time, such as a ferry or a tour. **Booking reference** keeps its number or code beside it. Both show on the stop, and Trip [warns you](#routes-and-warnings) when the day runs too late to make it.
- The arrows on a stop also move it within its day, and **Edit** → **Day** puts it at the end of another one.
- **⇅ Best order** puts a day's stops in the order with the least driving, see below.
- Choosing a day shows only that day in the list and on the map. **Find a stop in this trip** searches stop names and notes.

Changing stops recalculates the driving for that day and the next one with stops. The change shows straight away. A small loading circle marks each drive still being worked out, with a rough distance and time from a straight line until its road arrives. You can keep making changes meanwhile.

The last day ends with the drive to the destination, or home on a loop, even when it has no stops yet. The map marks the start with ▶ and the destination with ⚑, or both on one pin for a loop.

### Best order

**⇅ Best order**, beside **＋ Add stop**, works out the order with the least driving for that day and shows it with the new times and what it saves. Nothing changes until you choose **Use this order**. It shows on days with at least two stops that can move, and works for up to 50 places at a time.

- Lunch and dinner keep their places. The other stops go around them, so that each meal is still reached within the trip's meal times if that can be done without a lot more driving.
- When lunch or dinner costs 10 minutes of driving or more, it asks whether you want to change it. **Find lunch closer to the route** offers up to three towns or places to eat near where you would be at that time, with what each saves. Lunch only moves if you pick one. Its notes and visit length stay as they were. This needs a places server.
- Visited stops and places to stay keep their position in the day.
- The drive to where the day ends counts too, or to the next day's first stop.
- It avoids drives longer than the trip's **Max drive in 1 go**, even if that means a bit more driving in all. When no order can avoid one, the drive is marked, and a stop in between is the way to break it up.
- A stop with a **Must be there by** time is reached by then if any order can do that, whatever it costs in driving. A stop with that time or a booking reference stays on its day, and a booked lunch or dinner is never offered for a swap.
- It visits places while they are open, by the [opening hours](#routes-and-warnings) Trip has for them, and goes a fair way around to do that. For the whole trip, that can move a stop to a day when it is open. Without dates or hours it can't tell.
- What no order can fix is marked in the proposal: a stop that is closed, too late for its fixed time, or a drive that is too long.
- It doesn't look at sunset or how far your fuel lasts, so check the new times.

**⇅ Best order for the whole trip**, at the end of the list when all days are shown, does the same for every day at once and can move stops to another day. A stop that changes day says which day it came from.

- Lunch, dinner and places to stay keep their day. Days before the last one with a visited stop don't change, nor do past days once the trip is under way.
- Driving comes first, but it avoids days longer than your longest one is now, over the trip's daily driving maximum, or ending after dinner time. It never empties a day that has stops, and prefers more even days when the driving is much the same.

Drive times come from the routing server. If none answers, it uses straight lines and says so. To go back to the old order, use **Trip settings › History**.

## Stop details

Open a stop from the list to see:

| Detail | Where it comes from |
|---|---|
| When | Its day, and the arrival time if the day was scheduled by AI ideas. The list shows a time on every stop |
| Light | Sunrise, sunset and golden hour, for **Photography** stops on a dated day. Times are in your device's time zone. |
| Address, opening hours, website | The place you picked from search. Hours come from OpenStreetMap and can be missing or out of date, so check before you go. You can type them yourself under **Edit**. |
| Must be there by, booking reference | What you typed, when the stop has them |
| Notes | What you typed |
| Visited | When you marked it visited, on this trip or another one |
| Where this came from | Added by hand, suggested by AI ideas or imported, with the source of the place's details and when they were checked |

From here you can edit it, open it in Google Maps, mark it visited or remove it. If an admin has set up [Google Maps details](Google-Maps-Details), Google's photos, rating, reviews and hours are shown below them. Trip's own opening hours row is hidden while they show, so you see one set of hours. Trip's hours are still under **Edit**.

A stop you marked visited on another trip shows **Visited before** in the list, and its details say when and on which trip. Trip knows it is the same place when both stops came from the same search result, or have the same name within 300 m of each other. Only trips you can open count: yours, ones shared with you, and ones open to everyone.

**Edit** changes the name, day, category, visit length (in hours), the time you must be there by, booking reference, address, [opening hours](#routes-and-warnings) and notes. The category matters: *Lunch* and *Dinner* count as meal stops, a *Cafe* does when you stay 45 minutes or more at mealtime, *Accommodation* is where the next day starts, and lookouts, beaches and photography stops get rain warnings. Moving a stop by typing coordinates drops the opening hours and website of the place it was.

## Routes and warnings

The drive to each stop shows its distance and time. A **≈** and "straight line" mean no routing server answered, so it is only an estimate. **Other routes** draws up to three ways to drive a leg and lets you pick one. The rest of the trip is hidden from the map until you close it. Each says how much of it is toll road (when the routing server knows) and how much is on unsealed roads, and a **!** on the map shows where. Where routes share a road, the line is striped in the colours of each route that uses it. Point at a route, on the map or in the list, to make it stand out. Your choice lasts until that day's route is recalculated. Once you have opened **Other routes** for a drive, the itinerary says whether you have the **Fastest route** or a **Faster route available**, and whether yours has the least unsealed road. Trip doesn't look for other routes by itself, so a drive has no tag until then. The routes are saved for 30 days, so opening them again for the same drive asks no map server; the tags are kept in the browser you opened them in. **＋ Stop** adds a stop into that drive; **✦ Find with AI** in its form finds some for you to pick from, see [AI suggestions](AI-Suggestions).

**Click a stop's pin on the map** to see its day, when you are planned to arrive and leave, photos of it from Wikimedia Commons, or Google's card for it with [Google Maps details](Google-Maps-Details) set up, a link to Google Maps, and **Edit** and **Remove**. An admin can turn the photos off; see [Admin settings](Admin-settings).

**Click a road on the map** to see which stops it runs between and when you are planned to be on it, from leaving one stop to arriving at the next. The whole drive is highlighted, and both its stops are outlined in the itinerary. Where several drives use the same road, each gets its own colour and the shared part is striped. Click elsewhere on the map to clear it. With a mouse, pointing at a road highlights it the same way until you move off it.

**Click anywhere else on the map** to ask the AI what is around there, or press **✦ Find places around here** after clicking a road, see [AI suggestions](AI-Suggestions).

Trip warns when:

- a drive between two stops is longer than the trip's **max drive in 1 go**. It says how many stops would break it up, and **✦ Find a stop** looks for some along that drive, near its middle when one stop is enough (**＋ Add stop** opens the form when AI ideas are off);
- a leg is longer than your vehicle's range (worked out from its tank size and economy), or a long stretch has no fuel station near the road (or charging station, for an electric vehicle);
- part of the day is on unsealed roads and the trip prefers sealed ones. Each drive that uses them is marked 〰 with its distance, so you know where to try **Other routes**. A trip that doesn't prefer sealed roads shows the same distances without the warning. What is found for a drive is saved for 30 days;
- you would reach a stop after the time you **must be there by**. It says how late, from the day's start time, the drives and the visit lengths before it;
- a day with an **Arrive at** time takes so long that you would have to leave before midnight;
- a stop is closed when you get there, or closes before your visit ends, see below;
- a leg uses a toll road;
- rain is likely at an outdoor stop on a dated day.

Apart from the times you must be there by or want to arrive at, these need a places, routing or weather server, set by an admin in [Admin settings](Admin-settings). While a check runs, or when its service didn't answer, the bottom of the day says so; **Try again** asks once more. The reason it failed is in the container's log, on a line starting `Trip provider`. A missing warning isn't a promise: they are only as good as OpenStreetMap's data for the area.

**Closed when you get there.** On a dated day, Trip compares when you are planned to be at each stop with the stop's opening hours. The warning shows in the itinerary, on the stop's pin, in its details and in today's plan, and it follows every change you make to the day. Today's plan goes by when you will really arrive if you are running late. A place to stay only has to be open when you arrive.

- The hours come from OpenStreetMap, when you add a place from search or from AI ideas. Stops pinned on the map, imported, or added from an address search before Trip read hours there have none, so there is no warning; pick the place again under **Edit** to look for them, or type them in.
- Type hours like `Mon-Fri 7am-3pm; Sat 8am-2pm; Sun closed`, or `Daily 9am-5pm`. Days you leave out count as closed. The warning and **Best order** then use them. Typing coordinates by hand or picking another place clears hours that belonged to the old place.
- The hours on [Google's card](Google-Maps-Details) are not used: Google's terms don't let Trip read or save them.
- There is no warning on days without a date, or for hours Trip can't read, such as seasons or "sunrise to sunset". It doesn't know about public holidays either.

**Where to stay tonight** lists places to stay within 20 km of where a day ends. The one you pick becomes the day's last stop, and the next day starts there.

### Fires, floods and closed roads

A day dated today or tomorrow says what the State of Victoria lists on or near its route right now. So does **Start trip**, and **Today's plan** once you are under way. **It covers Victoria only.** Always check [VicEmergency](https://emergency.vic.gov.au/respond/) and [VicTraffic](https://traffic.transport.vic.gov.au/) before you leave; every note links to them.

| What | When it shows |
|---|---|
| Official warnings (Advice, Watch & Act, Emergency Warning, evacuation), except ones about animals | Your route goes through the warning area or within 1 km of it, or within 5 km when the warning is only a point. Statewide warnings always show. |
| Bushfires that aren't safe yet | Within 5 km of your route, or 1 km once under control or contained. The distance is to the fire's point on the official map, not its edge. |
| Floods | Within 1 km of your route |
| Closed roads, and roads with flooding, fire or a landslip on them | On your route or right beside it. Needs a free key set by an admin in [Admin settings](Admin-settings#fires-floods-and-closed-roads). |

- **No note is not an all-clear.** The official lists can be late or miss something. Trip never says a road is open. When a list couldn't be read, or is out of date, the day says so instead.
- Not shown: burning off, building and rubbish fires, crashes, fallen trees, roadworks, and marine warnings.
- A day partly outside Victoria says that the rest isn't checked. A day outside it says it isn't checked at all.
- A drive shown as a straight line is only checked at each end, because Trip doesn't know the road.
- It is checked again every 10 minutes while Trip is open. It needs a signal, and isn't in a trip kept offline or on a shared link.
- Trip downloads the lists for the whole state, so nobody is told where you are going.

Data: State of Victoria, Australia. Emergencies are under [CC BY 3.0 AU](https://creativecommons.org/licenses/by/3.0/au/), road closures from Transport Victoria under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## The map

The map comes from [OpenFreeMap](https://openfreemap.org), which is free and needs no key. Your browser loads it straight from there. It is light or dark with Trip's theme. Each day's drives are in the colour of its dot in the itinerary.

- **3D** tilts the map and raises the buildings once you zoom in to a town. Press it again for a flat map. The choice stays on that device. A building with no height in OpenStreetMap is drawn 5 m tall, so many towns look low.
- Drag with the right mouse button, or turn two fingers, to turn and tilt the map. **Fit stops** puts north back at the top.
- The browser needs WebGL, which nearly all have. Without it, Trip shows a message in place of the map and everything else works.

## Get ready

Until a trip starts, **Get ready** holds:

- **Car:** the car you're taking: one of your vehicles from [Settings](Settings), or a [Garage](Garage) car. A vehicle that needs sealed roads raises the trip's road setting to match.
- **Checklist:** things to pack and do. Add a template (camping, photography, a weekend away, or your own), or save the current list as one. **Edit templates** opens them in [Settings](Settings). Garage jobs that limit driving, and maintenance due around the trip, show here too.
- **Fuel:** a [fuel estimate](Fuel-Estimates).
- **Settings:** the trip's settings, below.

An unfinished checklist doesn't stop you starting.

## Trip settings

- **Name, dates, start and destination.**
- **Driving:** a daily target and maximum in hours (`3.5` or `2.75` work), the most to drive in 1 go (empty for no limit; trips made before this setting have none), and which roads to use. *Sealed roads only* and *Prefer sealed roads* need a Valhalla routing server. A vehicle that needs sealed roads raises this setting to match.
- **Time zone:** used to place photos that have no GPS, and for the dates and times in a downloaded journal. *Automatic* is the zone of the starting place, or the server's `TZ` if the starting place is out at sea. See [Photos](Photos).
- **Interests, exclusions, required stops and meal times:** used by [AI ideas](AI-Suggestions). Interests are tick boxes. Meal times also set when a day warns that it has no lunch or dinner stop. A café visit shorter than 45 minutes is taken as a coffee, so if a quick one is your lunch, set its category to *Lunch* and the warning goes. **＋ Add stop** beside that warning opens the form set to *Lunch* or *Dinner*, and puts the stop into the drive nearest that mealtime. It lists cafés, restaurants, pubs and bakeries near where you'll be then, with towns that have a choice of places first, and its search only looks for places to eat, towns and addresses. Pick another **Category** to search for anything.
- **Import places, from a Google Maps link:** in Google Maps choose **Share**, then **Copy link**, and paste it here. A link to a place gives that place; a link to directions gives every place on the route, in order, up to 30. Untick any you don't want, then choose the day, or **Saved for another trip** to [keep them](AI-Suggestions#adding-or-dismissing-ideas) for any trip.
  - Your server opens short links (`maps.app.goo.gl`) to see where they lead. It asks Google for nothing else and needs no key.
  - Some links hold only a name and address. Trip then uses its own address search. If that doesn't know the place, it goes near its real spot, or in the middle of its town, and the list says **approximate position**: check it on the map after adding it. A place Trip can't find at all is left out and counted.
  - *Your location* in shared directions is left out, because the link doesn't say where that was.
  - A link to a saved list doesn't work: Google doesn't put the places in it, and its terms don't let an app copy them from its page. Import the list as a file instead, below.
  - Tested with full Google Maps addresses, and with a stand-in for Google's short links.
- **Import places, from a file:** adds stops from a GPX, KML or CSV file, up to 10 MB and 200 places at a time. Add them to a day, or keep them in **Saved for another trip**. Places with no location in the file are left out.
- **Import places, a Google Maps saved list:** at [Google Takeout](https://takeout.google.com/) choose **Deselect all**, tick **Saved**, and create the export. Google emails a download with one CSV file for each of your lists. Choose that file under **File**.
  - Google's file has each place's name and link but not its position. Trip works that out as it does for a link with only a name, about a second each, and marks the ones it isn't sure of as **approximate position**.
  - Takeout exports your own lists. For someone else's list, ask them for the file, or share its places one at a time.
  - Tested with files made to match Google's description of the export, not yet with a real one.
- **Keep offline:** see [On the road](On-the-road).
- **History** and **Removed stops:** see [Old versions](#old-versions) and [Removed stops](#removed-stops).
- **Delete trip:** removes it for everyone it's shared with, photos and journal included. Only its owner or an admin can, and it can't be undone.

Once a trip has started, **Get ready** is gone and **Trip settings** is a link under **Mark trip done**. It stays there after the trip is done.

## Dates

The dates in Trip settings put the trip in order in your list and say when it is over. The start date also dates each day: day 1 is the start date, day 2 the day after, and so on. Dated days get the weather forecast, *Light*, and Today choosing the right day by itself. Change the start date and the days move with it.

When new dates cover more days than the trip has, Trip adds the missing days. It never removes days by itself: when the dates cover fewer, the list says so. If the dates match the days, adding or removing a day moves the end date too.

A day given a different date through the [API](API) keeps it when the trip moves. So does a day that [AI ideas](AI-Suggestions) added before the start date was changed in an older version of Trip.

## Old versions

Trip saves a version before each change to a trip, its days or its stops, and keeps the last 25 of each trip. Saving a newer one deletes the oldest for good, including any you saved yourself.

**Trip settings › History** lists them, and **Save snapshot** adds one. **Restore** puts the trip's days, stops, routes and settings back to a saved version, and saves the trip as it is now first, so you can undo it. Visited marks, the checklist, journal, photos and costs are kept; ones on a day that the old version doesn't have move to *Other*.

Marking a stop visited isn't a change to the plan, so it saves no version.

## Undo and redo

On a keyboard, **Ctrl+Z** undoes the last change to the trip's days, stops, routes or settings, and **Ctrl+Y** or **Ctrl+Shift+Z** brings it back. On a Mac, use **⌘Z** and **⇧⌘Z**. Press again to go further.

- It goes back as far as when you opened the trip or loaded the page. For anything older, use **History**.
- On a shared trip that includes changes someone else made in that time.
- Changes made less than a second apart are undone together, as one action often saves several.
- Undoing uses up none of the 25 versions. After a new change, what you undid can't be brought back.
- Visited marks, the checklist, notes, photos and costs are not undone. In a text box the keys undo your typing instead.

## Removed stops

**Trip settings › Removed stops** lists the stops taken off the trip, with their notes and the day they were on, whether you removed them, their day went, a restore took them out or AI ideas replaced them. It is kept apart from the old versions and holds no routes, so a stop stays on it after its version is gone. The newest 200 of each trip are kept.

**Put back** adds the stop to the end of the day it was on, or of the last day if there is no such day now, and works out the drives again. It comes back as not visited.
