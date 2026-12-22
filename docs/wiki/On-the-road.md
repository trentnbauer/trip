# On the road

A trip is **planned**, then **under way**, then **done**. You move it along yourself; dates never start or finish a trip. When a trip's end date has passed, Trip offers to mark it done.

## Before you leave: keep it offline

**Trip settings › ⤓ Keep offline** saves the trip and the map along its route on your phone, for places with no signal. Do it before you start the trip, because Trip settings can't be opened after that.

- One trip at a time, on that device only, and only when Trip is opened over HTTPS.
- Changes made with no signal are not saved.
- Signing out removes it.

## Start the trip

Press **▶ Start trip**. You can enter the odometer reading, which gives you the real distance at the end. **Get ready** makes way for **▲ Drive**. You can still add, move and remove stops.

## Today's plan

**Today's plan** lists one day's stops with the time you should reach each one. The next stop shows when to leave, a button to navigate there in Google Maps, and **Mark visited**. If you're running late, the later stops show their new times next to the planned ones.

On a phone this is the **Drive** view of the trip, shown first once it's under way. **Plan** beside it shows every day.

It opens the day dated today. If no day has that date, it opens the next day with stops left. See [Dates](Planning-a-trip#dates) for why that is the usual case.

## Driving mode

**▲ Drive** follows your phone's GPS to the next stop. Allow location when the browser asks; Trip must be open over HTTPS.

- **Navigation** turns the map to face the way you're going, with the next turn and the time left.
- **Compass** points along the road to the stop, not straight at it, and shows a rough map. Unsealed roads nearby are marked.
- **✓ Visited** marks the stop and moves to the next. **Skip** passes over it until you reload the page, without changing the plan.
- **↗ Navigate** opens Google Maps instead.
- The screen stays on while driving mode is open. It turns dark from sunset to sunrise; choose Auto, Light or Dark in [Settings](Settings).

**It records the road you drive** for as long as it is open, and says so on screen. Recording stops when the phone sleeps or you leave the page. See [Recorded tracks](GPX).

Driving mode has been tested with a simulated GPS, not yet on a real phone in a car. Set it up before you drive, or have a passenger use it.

## Mark it done

**Mark trip done** when you get home. If you gave a starting odometer reading, it asks for the one at the end.

- Stops you didn't mark visited are recorded as skipped.
- The distance comes from the latest recorded track if there is one, then the odometer readings, then the planned route. Trip says which it used. On a trip of several days, a recorded track holds only one day; see [Recorded tracks](GPX).
- Your plan isn't changed.
- With a [Garage](Garage) car on the trip, you're offered to send fill-ups and the odometer back to Garage.

The trip then shows in the [Journal](Trip-Journal) with your other finished trips.

## Reopen it

**Reopen trip** makes it planned again so you can change it. The record of the finished drive is kept, and marking it done again adds a new one.

Apps can do all of this through the [Trip lifecycle API](Trip-Completion).
