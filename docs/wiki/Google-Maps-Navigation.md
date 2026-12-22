# Google Maps navigation links

Trip has two kinds of Google Maps links:

- **Individual stops:** **Open in Maps** in a stop's details opens the stop's saved position. **Navigate**, in Today's plan and driving mode, starts directions to the next stop.
- **Day routes:** **Open route in Google Maps** on each day, and the trip's **↗ Google Maps** button for every day at once, open driving directions through that day's stops.

The links use Google's public Maps URL format and do not require a Google Maps API key. They are navigation hand-offs only: Google Maps calculates its own route, which may differ from the route estimate shown in Trip.

## Waypoint handling

Google Maps URLs support up to three waypoints in mobile browsers and up to nine on other platforms. Trip deliberately uses a maximum of three waypoints per link so the same link works on mobile. Longer day itineraries are split into consecutive route segments; adjacent segments share the connecting stop so no stop is skipped.

With **Avoid tolls** on in [Settings](Settings), day route links include Google's `avoid=tolls` preference. This asks Google Maps to avoid tolls; it is not a guarantee that a toll-free route is available.

Trip uses coordinates rather than sending its provider place IDs as Google Place IDs. Place identifiers from OpenStreetMap or another provider are not necessarily valid Google Place IDs.

Reference: [Google Maps URLs documentation](https://developers.google.com/maps/documentation/urls/get-started).
