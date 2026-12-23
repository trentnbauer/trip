# Settings

Open **Settings** (the sliders icon in the top bar). Changes save as you make them. They are **saved to your account**, so every device you sign in on has them, and nobody else sees them. The theme and how driving mode looks stay with each device. With sign-in turned off (`AUTH_DISABLE`) there is no account, so everything stays in the browser.

Settings made before Trip saved them to the account are kept: each browser adds its own the first time you open Trip there. Vehicles and checklist templates are joined. If two browsers had different values for a single setting, such as home, the first one opened wins. A change made with no signal is sent when there is one.

| Setting | What it changes |
|---|---|
| Account | Your display name, email address and password, and **Sign out**. See [Signing in](Signing-in). |
| Home | Where new trips start. It is never sent to other people unless you use it in a trip you share. |
| API keys | Keys for scripts and other apps. See [API](API). |
| Distance (km / mi) | Every distance the planner shows: day totals, route legs and fuel estimates. Stored data stays in metres. |
| Currency | The symbol in front of fuel estimates and trip costs. No conversion is done. |
| Fuel price | The price a fuel estimate starts from, per litre, or per US gallon when your first vehicle that takes fuel is in US MPG. |
| Your vehicles | Each vehicle is edited in its own dialog: its economy (combined, or in town and on the highway: a trip then weighs each leg by its average speed, under 60 km/h counting as town), fuel tank size (or battery size, for a kWh unit), the roads it can use and whether it's off-road capable. A vehicle that needs sealed roads keeps the trips it's used on to them: choosing it in Trip settings raises the trip's road surface preference to match. A trip set to prefer unsealed roads with a vehicle not marked off-road capable gets a warning. Its range is worked out from the tank and economy, so it needs both. The fuel estimate starts with the trip's vehicle; values entered on a trip are remembered for that trip and win. |
| Show Garage reminders due within | How far past the end of a trip a Garage reminder can fall due and still be listed in the trip's checklist. |
| Day starts, default visit, photography stop | The starting values in **Ask AI for ideas**, used where the AI doesn't say how long to stay. The visit lengths are in hours, such as `0.75` for 45 minutes, and are also filled in when you add a stop or import places. Lunch is always filled in as 1 hour and dinner as 1.5 hours. *Day starts* is used for every day that has no start time of its own: for the times on its stops, in [Today's plan](On-the-road) and in the food stop warning. |
| Checklist templates | Lists you can add to any trip's checklist. Camping, Photography and A weekend away are there to start with; change or delete them, or add your own. Checklists you already made stay as they are. |
| Max driving per day, max drive in 1 go, prefer sealed roads, meal windows | The preferences given to **new** trips. Both driving maximums are in hours, such as `3.5` or `2.75`. *Max drive in 1 go* is the longest drive between two stops, 2 hours to start with; leave it empty for no limit. Existing trips keep theirs; change them in **Trip settings**. A day that is on the road during a meal window with no café, lunch or dinner stop at that time says so. |
| Avoid tolls | Whether routes, and links to Google Maps, skip toll roads where the routing server can. A leg that still uses one says so. |
| Theme | Dark, Light or System (follows the device). The half-circle button switches between dark and light. |
| Driving mode | Auto turns dark from sunset to sunrise where you are. Or always Light or Dark. |
| Accent colour | Buttons, highlights and the selected day. |

**What's new** lists the changes in each version. Admins also find **Admin settings ›** here; see [Admin settings](Admin-settings).

There is no language choice yet: the web app is English only (see [Translating](Translating)).
