# Google Maps navigation links

Trip has two kinds of Google Maps links:

- **Individual stops:** **Open in Maps** in a stop's details opens the stop's saved position. **Navigate**, in Today's plan, starts directions to the next stop.
- **Day routes:** the trip's **↗ Google Maps** button lists every day. Each one opens driving directions through that day's stops, and a long day opens in parts.
- **From where I am:** the day you are driving now also has this link. It leaves out the day's start and the stops you have already visited, so Google Maps sets off from your phone's position. Use it when you leave from home and the trip starts in the middle of town.

**Navigate** and [driving mode](On-the-road#driving-mode) always go from where you are to the next stop, so they never send you to the trip's start first. The Google Maps link doesn't hold your position; Google works it out on your phone. The planned times still count from the trip's start, so allow for the extra drive.

The links use Google's public Maps URL format and do not require a Google Maps API key. They are navigation hand-offs only: Google Maps calculates its own route, which may differ from the route estimate shown in Trip.

## Waypoint handling

Google Maps URLs support up to three waypoints in mobile browsers and up to nine on other platforms. Trip deliberately uses a maximum of three waypoints per link so the same link works on mobile. Longer day itineraries are split into consecutive route segments; adjacent segments share the connecting stop so no stop is skipped.

With **Avoid tolls** on in [Settings](Settings), day route links include Google's `avoid=tolls` preference. This asks Google Maps to avoid tolls; it is not a guarantee that a toll-free route is available.

Trip uses coordinates rather than sending its provider place IDs as Google Place IDs. Place identifiers from OpenStreetMap or another provider are not necessarily valid Google Place IDs.

Reference: [Google Maps URLs documentation](https://developers.google.com/maps/documentation/urls/get-started).
