# Trip

Plan a road trip on a map, drive it, then keep a record of it. **[Live demo](https://trentnbauer.github.io/trip/)**

## Using Trip

- [Signing in](Signing-in): the first account, adding people, and getting back in.
- [Planning a trip](Planning-a-trip): days, stops, stop details, routes, warnings, checklists and trip settings.
- [AI suggestions](AI-Suggestions): ask for ideas, and add or dismiss them on the map.
- [On the road](On-the-road): start a trip, Today, driving mode, and marking it done.
- [Journal](Trip-Journal): your finished trips, with photos, notes and costs.
- [Photos](Photos): upload photos and put them on the map.
- [Recorded tracks](GPX): the road you actually drove.
- [Fuel estimates](Fuel-Estimates): fuel or electricity use, and what it costs.
- [Google Maps navigation](Google-Maps-Navigation): open stops and whole days in Google Maps.
- [Sharing trips](Sharing-trips): who can see and change a trip, and read-only links.
- [Garage](Garage): use your cars, fill-ups, jobs and reminders from Garage.
- [Settings](Settings): your account, units, vehicles, home and defaults.

## Running a server

- [Installation](Installation): run it with Docker Compose.
- [Admin settings](Admin-settings): maps, places, routing, AI, security, backups and people.
- [Environment variables](Environment-variables): every setting you can put in `.env`.
- [Self-hosting maps](Self-hosting-maps): run location search and places yourself, and the disk space each needs.
- [Google Maps details](Google-Maps-Details): show Google's photos, rating, reviews and hours for each stop, and get the API key.
- [Cloudflare Tunnel](Cloudflare-Tunnel): reach Trip from outside your network with no open ports.
- [Email](Email): invites, password resets and update notices through your mail server.
- [Turnstile](Turnstile): a challenge at sign-in.
- [Single sign-on](Single-sign-on): sign in to Trip and Garage with the same identity provider.
- [CrowdSec](CrowdSec): block addresses with a CrowdSec Security Engine.
- [Fail2Ban](Fail2Ban): the alternative to CrowdSec.
- [Database backup](Database-Backup): scheduled backups, and restoring one.
- [Versions and releases](Versions-and-releases): how versions are numbered and how to update.

## For developers

- [API](API): API keys, trips and days, request formats and response codes.
- [Stop API](Stop-API): manage stops and their day associations.
- [Route legs API](Route-Legs-API): save and read route estimates.
- [Checklist API](Checklist-API): manage packing and preparation items.
- [Progress API](Progress-API): trip-wide and per-day visit progress.
- [Trip lifecycle API](Trip-Completion): start, complete and reopen a trip.
- [Revision API](Revision-API): save, read and restore versions of a trip, and list its removed stops.
- [Export API](Export-API): download CSV, KML, KMZ, GPX, iCalendar and JSON files.
- [Provider integration](Provider-Integration): how map, weather and AI services plug in.
- [Translating](Translating): add a language, and write text that can be translated.
- [Development](Development): working on the code.
