# Photo placement

`server/trips/photo-placement.ts` provides conservative photo-to-itinerary matching. GPS coordinates attach a photo only to a visited stop within the configured distance (250 metres by default). A distant GPS photo remains unassigned rather than being pinned to an unrelated place.

A photo without GPS can be placed between two visited stops on the same trip day using an absolute timestamp. Photos outside a supported time window remain unassigned for later manual placement. EXIF DateTimeOriginal is a local wall-clock value without a guaranteed timezone; it must not be passed as an absolute timestamp until a trip timezone/offset is known.
