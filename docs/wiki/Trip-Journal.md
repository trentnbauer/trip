# Trip journal domain

`server/trips/journal.ts` defines the backend write contract for day-by-day journal entries and a reusable search helper.

Entries have optional titles, required text, an occurrence timestamp and an optional trip-day association. Write validation bounds text size and requires an explicit ISO 8601 timezone for supplied timestamps; omitted times use the server's current time. The store/API layer must still verify that a referenced day belongs to the same trip.

Search matches every query term across title and body, ignores case and diacritics, and returns newest entries first with a bounded result count. Persistence, ownership checks and HTTP endpoints are separate follow-up work.
