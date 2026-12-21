# GPX track parsing

`server/trips/gpx.ts` parses GPX track segments into a measured distance, point/segment counts and optional start/end timestamps and duration. It sums distances within each track segment separately, so it does not invent distance across a gap between separate segments.

The parser is bounded to 10 MiB and 100,000 trackpoints, validates coordinates and timestamps, and rejects document types/entities rather than resolving external resources. It does not persist uploads yet; lifecycle API integration is a separate follow-up.
