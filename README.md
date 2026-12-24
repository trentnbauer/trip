<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.svg">
    <img alt="Trip: plan a road trip on a map, then keep a record of the drive" src="docs/readme/hero-light.svg" width="100%">
  </picture>
</p>

<br>

<p align="center">
  <a href="https://trentnbauer.github.io/trip/"><b>Live demo</b></a> ·
  <a href="../../wiki">Documentation</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#why-trip">Why Trip?</a>
</p>

<p align="center"><sub>This project is coded by AI.</sub></p>

<br>

- **Plan on the map:** Days and stops on one map, with driving times and route lines between them, the best order for a day's stops or the whole trip's, warnings when you'd be late for a booking or find a stop closed, places along the way (lookouts, beaches, cafés, stays) and a weather forecast for each day. The map is light or dark, with 3D buildings if you want them.
- **AI ideas:** Ask for a day out, or click the map to ask what is around there, and real places pop up on the map as they are found, with photos and times, to add or dismiss.
- **On the road:** Start the trip and the panel turns from getting ready to driving: Today shows the next stop and when to leave; driving mode navigates or points a compass at it, shows your speed, the road’s limit and how far the next fuel, toilets, food and rest area are, and can record the road you drive; in Victoria, Australia, it warns of fires, floods and closed roads near today's and tomorrow's drives; send the route to Google Maps.
- **Fuel and your car:** Fuel cost and range warnings from your vehicle's economy, with cars, fuel costs, open jobs and reminders read from [Garage](https://github.com/trentnbauer/Garage), and fill-ups sent back after the trip.
- **Checklists:** A packing and pre-trip checklist for each trip.
- **Memories:** Photos placed on the route by when they were taken, a journal for each day, what you spent, and a page to keep or share once you're home.
- **Sharing:** Invite people to plan with you, or share a link that needs no account: one to look at, a co-driver link to navigate and mark stops visited, or one to a finished drive that hides where you live.
- **Your data:** Self-hosted, with backups; export to GPX, KML, iCal, JSON or Google My Maps, and keep a trip offline on your phone, where visits, notes and costs wait for signal.
- **Email:** Invites, password resets and update notices through your own mail server or a provider such as Gmail.
- **Security:** Built-in Cloudflare tunnel, CrowdSec or Fail2Ban support, Turnstile, single sign-on (OpenID Connect), and roles for everyone.

## Quick start

```bash
curl -O https://raw.githubusercontent.com/trentnbauer/trip/main/compose.yaml
curl -o .env https://raw.githubusercontent.com/trentnbauer/trip/main/.env.example
docker compose up -d
```

Then open http://localhost:3000.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/dashboard.webp" alt="Your trips"><br><br><sub><b>Your trips</b></sub><br><br></td>
    <td width="50%"><img src="docs/screenshots/planner.webp" alt="The planner"><br><br><sub><b>The planner</b>: days and stops on the map</sub><br><br></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/stop-details.webp" alt="Stop details"><br><br><sub><b>Stop details</b></sub><br><br></td>
    <td width="50%"><img src="docs/screenshots/finished-trip.webp" alt="A finished trip"><br><br><sub><b>A finished trip</b></sub><br><br></td>
  </tr>
</table>

<br>

<p align="center"><img src="docs/screenshots/planner-dark.webp" alt="The planner in the dark theme" width="100%"><br><br><sub><b>The planner</b> in the dark theme</sub></p>

<br>

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/driving.webp" alt="Driving mode on a phone: the next turn, the road ahead and the time to the next stop"><br><br><sub><b>Driving mode</b>: the next turn and the time to go</sub><br><br></td>
    <td width="33%"><img src="docs/screenshots/driving-dark.webp" alt="Driving mode on a phone in the dark theme"><br><br><sub><b>Driving mode</b> after dark</sub><br><br></td>
    <td width="33%"><img src="docs/screenshots/driving-compass.webp" alt="Driving mode on a phone, with a compass pointing to the next stop"><br><br><sub><b>Compass</b>: the way to the next stop</sub><br><br></td>
  </tr>
</table>

<br>

<p align="center"><a href="../../wiki"><b>Explore the documentation →</b></a></p>

<br>

## Why Trip?

Most trip planners stop when you leave the driveway, and most travel journals start when you get home. Trip covers both, for road trips.

- **Built for driving:** Days are legs of a drive, with real routes, driving times, fuel and range, not a list of attractions.
- **Plan, drive, remember:** The same trip goes from a plan, to Today and driving mode on the road, to a journal with your photos and costs.
- **Places, not guesses:** Stops come from searches for real places, and every place AI ideas suggests is looked up on the map first; one that isn't listed is marked as a guess.
- **Self-hosted:** Your trips, photos and location history stay on your server.

## Trip's gaps

- Fires, floods and closed roads: Victoria (Australia) only so far, and not yet tried against the live services.
- A native phone app: Trip is a web app with a phone layout.
- Languages: translation-ready, but only English so far.
- Single sign-on: people need adding in Trip first, and links from Trip to Garage still take one press of Garage's sign-in button.
- Garage: fill-ups and odometer readings go back only when you agree to it, at the start and end of the trip.
