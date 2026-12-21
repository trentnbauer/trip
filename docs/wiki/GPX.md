# GPX track parsing

`server/trips/gpx.ts` parses GPX track segments into a measured distance, point/segment counts and optional start/end timestamps and duration. It sums distances within each track segment separately, so it does not invent distance across a gap between separate segments.

The parser is bounded to 10 MiB and 100,000 trackpoints, validates coordinates and timestamps, and rejects document types/entities rather than resolving external resources. GPX originals and parsed measurements are persisted in Trip's existing SQLite database through `POST /api/trips/:id/track`, so normal backups include the source file. The latest uploaded track is used automatically when completing a trip unless an explicit track distance is supplied. Its measured distance and optional start/end times take precedence over odometer and planned-route estimates.
