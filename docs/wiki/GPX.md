# GPX track parsing

`server/trips/gpx.ts` parses GPX track segments into a measured distance, point/segment counts and optional start/end timestamps and duration. It sums distances within each track segment separately, so it does not invent distance across a gap between separate segments.

The parser is bounded to 10 MiB and 100,000 trackpoints, validates coordinates and timestamps, and rejects document types/entities rather than resolving external resources. GPX originals and parsed measurements are persisted in Trip's existing SQLite database through `POST /api/trips/:id/track`, so normal backups include the source file. The latest uploaded track is used automatically when completing a trip unless an explicit track distance is supplied. Its measured distance and optional start/end times take precedence over odometer and planned-route estimates.

## Recording in driving mode

Driving mode records the drive by itself (the line at the top says so, or that location is off) without a GPX file. The phone's GPS points (fixes worse than ±50 m are skipped) are kept on the phone, thinned on straight roads, and sent every minute (and when recording is paused, driving mode is closed or the app goes to the background) as that day's track. Each send replaces the track sent before, so a day ends with one track. Without a signal the points wait on the phone and go with the next send. Browsers stop GPS when the phone sleeps or the app is left, so recording stops there too; two minutes without a fix starts a new segment, and the gap is not counted as distance. Recordings not yet sent are removed from the phone on sign-out. Tested in a desktop browser with a simulated GPS, not yet on a real phone.

