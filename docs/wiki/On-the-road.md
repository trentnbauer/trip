# On the road

A trip is **planned**, then **under way**, then **done**. You move it along yourself; dates never start or finish a trip, and the trip list shows a trip as under way only once you've started it. When a trip's end date has passed, Trip offers to mark it done.

## Before you leave: keep it offline

**Trip settings › Keep offline** saves the trip and the map along its route on your phone, for places with no signal. Do it while you still have a signal.

- One trip at a time, on that device only, and only when Trip is opened over HTTPS.
- The map is saved along every drive, with more around each stop. OpenFreeMap allows 3,000 map tiles and 50 MB in one save, so a very long trip has less detail towards its end.
- A trip saved before the map changed to OpenFreeMap keeps its old map. Save it again to get the new one.
- Signing out removes it.

## With no signal

Marking a stop visited, and adding, changing or removing a journal note or a cost, works with no signal. The change shows at once, is kept on your phone, and is saved by itself when Trip can be reached again. A visit keeps the time you marked it.

- **Changes waiting for signal** in the trip panel says how many are waiting. Press it to see them, or to try now. A waiting note or cost says so in the journal.
- Trip has to be open to send them, so open it again once you have signal. They survive closing or reloading the page, but opening Trip with no signal needs the trip [kept offline](#before-you-leave-keep-it-offline).
- If Trip can't accept one later, for example because the stop was removed meanwhile, it stays in that list with the reason until you discard it. A note or cost from a day that was removed stays with the trip.
- They belong to you and that device. Signing out sends them first, and warns you if some can't be sent, because signing out removes them.
- If someone else changed the same visit, note or cost meanwhile, the last one to reach Trip wins.
- **Photos wait too.** They are kept on your phone and upload by themselves once Trip is open and has a signal. The same line counts them, and pressing it shows them. If the phone has no room to keep one, it needs a signal.
- Other changes, such as adding or moving stops and trip settings, still need a signal.

## Start the trip

Press **▶ Start trip**. In Victoria it shows any [fires, floods and closed roads](Planning-a-trip#fires-floods-and-closed-roads) listed near the first day's route. You can enter the odometer reading, which gives you the real distance at the end. If the trip has a [Garage](Garage) car, a ticked box sends the reading there too. **Get ready** makes way for **▲ Drive**. You can still add, move and remove stops.

## Today's plan

**Today's plan** lists one day's stops with the time you should reach each one. The next stop shows when to leave and when that gets you there, a button to navigate there in Google Maps, and **Mark visited**. If you're running late, the later stops show their new times next to the planned ones. A stop with a time you [must be there by](Planning-a-trip#days-and-stops) says when to leave to make it, and warns when you would get there too late.

[Fires, floods and closed roads](Planning-a-trip#fires-floods-and-closed-roads) near the day's route show at the top. Driving mode doesn't show them.

On a phone this is the **Drive** view of the trip, shown first once it's under way. **Plan** beside it shows every day.

It opens the day dated today. If no day has that date, it opens the next day with stops left. Days get their dates from the trip's [start date](Planning-a-trip#dates).

## Driving mode

**▲ Drive** follows your phone's GPS to the next stop. Allow location when the browser asks; Trip must be open over HTTPS.

- **Navigation** tilts the map and turns it to face the way you're going, with the next turn and the time left. Place names stay readable as it turns. The route is in the day's colour.
- It shows 3D buildings when **3D** is on in the [planner](Planning-a-trip#the-map).
- **Compass** has an arrow to drive towards: up is straight ahead. It points along the road to the stop, not straight at it. The rough map under it turns with you too, and marks unsealed roads nearby. Until Trip knows which way you're facing, north is up.
- Both show the time left. Navigation follows the route, so it gives a time of arrival. Compass doesn't know which road you'll take, so it gives a rough range and a rough time instead.
- The route from where you are follows the trip's road setting and **Avoid tolls** in [Settings](Settings), as the plan does. If the routing server can't leave out unsealed or toll roads, you get the nearest route it can give.
- **Trip marks a stop visited by itself** once you've stopped within about 150 m of it for 2 minutes, and moves to the next. **Undo** takes it back. This needs driving mode open with the screen on: a web page gets no position while the phone is locked. You can always mark a stop by hand in the **Drive** view.
- **Skip this stop** passes over it until you reload the page, without changing the plan. **Undo** brings it back.
- **What’s ahead** shows how far it is to the next fuel, toilets, food and rest area on the road to your next stop and through the rest of the day, and marks them on the map. See [below](#whats-ahead).
- **Navigation** also shows your speed and the road's speed limit. See [below](#speed-and-speed-limits).
- Switch between **Navigation** and **Compass** at the top of the screen. **Exit** leaves driving mode from either one.
- **Add photos** shows while you're stopped. The **Drive** view has it too, and shows each stop's photos under it. See [Photos](Photos).
- The screen stays on while driving mode is open. It turns dark from sunset to sunrise; choose Auto, Light or Dark in [Settings](Settings).

**It can record the road you drive.** Trip asks the first time you press **Drive** on a trip and keeps the answer for that trip on that device. **Stop recording** and **Record this drive** on the screen change it. Recording stops when the phone sleeps or you leave the page. See [Recorded tracks](GPX).

### What's ahead

Press **What’s ahead** in driving mode to see the distance by road to the next of each, and press it again to close it. The distances count down as you drive. With an electric vehicle on the trip, it looks for charging instead of fuel.

- It looks up to 300 km ahead, no further than the end of the day's drives, for places within 1 km of the road. One that is 300 m or more away says how far off the road it is.
- **None in the next 120 km** means that much of the road was checked and OpenStreetMap has none there. **Not known** means it couldn't be checked.
- Places come from OpenStreetMap, which can be missing some or list ones that have closed. Trip doesn't check opening hours here, or which side of a divided road a place is on. Don't rely on it for your last tank of fuel.
- It needs a signal and the [Places server](Admin-settings), and asks only while it is open. What it finds stays until you reload the page, so open it before you leave coverage. The server also keeps each answer for 30 days.
- If the places service isn't answering, it says so and offers **Try again**. It can take a minute or two to give up.

It has been tested against a stand-in places server, not yet a live one.

### Speed and speed limits

**Navigation** shows the limit of the road you're on in a red ring, with your speed under it, in km/h or mph as in [Settings](Settings). **-** means it isn't known.

- **The limit is a guide: go by the signs.** It comes from OpenStreetMap, which has no limit for some roads and an old one for others. It leaves out school zone times, roadworks and electronic signs.
- It also shows **-** when the GPS isn't sure which of two roads you're on, or when no [Places server](Admin-settings) is set up.
- Trip looks up the rest of the day's road, up to 300 km ahead, when you open Navigation. What it has found still works without a signal until you reload the page. The server keeps each answer for 30 days.
- Your speed comes from the phone's GPS, so it can differ a little from the car's. Some devices don't give one.

Speed limits have been tested against a stand-in places server, not yet a live one.

Driving mode has been tested with a simulated GPS, not yet on a real phone in a car. Set it up before you drive, or have a passenger use it.

## Mark it done

Press **✓ Mark trip done** when you get home. It is under **▲ Drive** while the trip is under way, and moves above it as the main button once every stop is visited or the last day is over. On a phone it is in the **Drive** view. Driving mode shows it too when there are no more stops. Before it is done, Trip shows what it has and asks for what is missing:

- Stops you didn't mark visited are listed. Tick the ones you did go to; the rest are recorded as skipped. A stop ticked here shows as visited with no time.
- If you gave a starting odometer reading, it asks for the one at the end.
- You can add photos here, or later.
- The distance comes from the recorded tracks if there are any, added up over the days, then the odometer readings, then the planned route. Trip says which it used. See [Recorded tracks](GPX).
- Your plan isn't changed.
- With a [Garage](Garage) car on the trip, you're offered to send fill-ups and the odometer back to Garage.

The trip then opens on [its own page](Trip-Journal#a-finished-trips-page). It leaves the list of trips at the top left and is in the [Journal](Trip-Journal) with your other finished trips.

## Reopen it

**Reopen trip**, under **⋯** on the trip's page, puts it back under way so you can carry on driving. Its visits, photos, notes, costs and starting odometer reading stay. A trip that was marked done without being started goes back to planned. The record of the finished drive is kept, and marking it done again adds a new one.

You don't need to reopen a trip to add photos, notes or costs.

Apps can do all of this through the [Trip lifecycle API](Trip-Completion).
