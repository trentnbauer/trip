# Trip completion outcome

`server/trips/completion.ts` defines the first backend contract for recording what happened after a trip. It builds a separate outcome from a trip revision snapshot: visited stops retain their recorded visit times, unvisited stops are marked skipped, and the planned snapshot is not mutated.

Distance uses the best available source in this order: imported track distance, start/end odometer readings (with explicit km/mi units), then the sum of planned route legs. If no distance is available, the outcome reports `unknown` rather than claiming zero. The lifecycle API persists start, completion and reopen state in Trip's existing SQLite database. Completion captures a revision of the planned itinerary, stores visited/skipped outcomes and measured distance, and retains completion history when a trip is reopened. The backend exposes `GET /api/trips/:id/lifecycle` and `POST` routes for `/start`, `/complete` and `/reopen`. No UI is included.
