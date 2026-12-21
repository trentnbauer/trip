# Photo upload validation

`server/trips/photo-upload.ts` validates supported photo signatures (JPEG, PNG and WebP), checks the declared MIME type against the bytes, enforces a configurable size ceiling and generates a random storage filename with a known extension. The original client filename is not used in the storage path. SVG and unknown formats are rejected.

Trip photos are uploaded as raw JPEG/PNG/WebP request bodies to `POST /api/trips/:id/photos` (maximum 20 MiB). Original bytes and metadata are stored in Trip's existing SQLite database, so normal backups include them. Optional `x-trip-day-id` and `x-trip-stop-id` headers associate a photo manually; JPEG GPS metadata can automatically attach a photo to a nearby visited stop. The original is available through `/api/trips/:id/photos/:photoId/original`. EXIF local capture time is retained without inventing a timezone. Thumbnail generation and a user interface remain follow-up work.
