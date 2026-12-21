# Trip completion outcome

`server/trips/completion.ts` defines the first backend contract for recording what happened after a trip. It builds a separate outcome from a trip revision snapshot: visited stops retain their recorded visit times, unvisited stops are marked skipped, and the planned snapshot is not mutated.

Distance uses the best available source in this order: imported track distance, start/end odometer readings (with explicit km/mi units), then the sum of planned route legs. If no distance is available, the outcome reports `unknown` rather than claiming zero. This module is a domain layer only; persistence, lifecycle transitions and HTTP routes are separate follow-up work.
