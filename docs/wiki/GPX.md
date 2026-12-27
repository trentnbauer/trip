# Recorded tracks

A track is the road you actually drove. Trip draws it next to the planned route, uses it for the distance when you [mark the trip done](On-the-road), and uses it to place [photos](Photos) that have no GPS.

## Recording in driving mode

The first time you press **Drive** on a trip, Trip asks whether to record the road you drive. It keeps the answer for that trip on that device, and records while driving mode is open; you don't need a GPX file. **Stop recording** and **Record this drive** in driving mode change the answer.

- Points are kept on the phone and sent every 5 minutes, and when you close driving mode or leave the app. With no signal they wait and go with the next send.
- Each send replaces the one before, so a day ends with one track.
- GPS fixes worse than 50 m are skipped.
- **Browsers stop GPS when the phone sleeps or you leave the page, so recording stops too.** A gap of two minutes or more shows as a break in the line and isn't counted as distance.
- Signing out removes anything not yet sent.

This has been tested with a simulated GPS, not yet on a real phone.

## Uploading a file

Open **Journal › Tracks** and choose a GPX file from your car, watch or phone. You can also download or remove a track there. A file can be up to 10 MiB with 100,000 points, and a trip can hold 50 tracks.

When a trip has several tracks, such as one a day from driving mode, **their distances are added up** and all of them place photos. Where two tracks cover the same time, only the longer one counts, so a drive recorded twice isn't doubled. Tracks without times can't be compared: they are left out when others have times, and if none do, the most recent upload is used.

Tracks are used ahead of odometer readings, even if some of the drive wasn't recorded. To have the odometer used instead, download and then remove the tracks before you mark the trip done.

Distance is measured within each segment of the file, never across a gap between segments.

## API

`GET` and `POST /api/trips/:id/track` list and upload tracks, `GET /api/trips/:id/track/:trackId/original` returns the file, and `DELETE /api/trips/:id/track/:trackId` removes one. They need a sign-in session, or an [API key](API) under `/api/v1`.
