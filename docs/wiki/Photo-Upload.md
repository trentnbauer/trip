# Trip photo ingestion

Trip accepts JPEG, PNG and WebP images as raw request bodies. Multipart form uploads are not currently supported.

## Upload API

All routes run after normal sign-in middleware.

| Method | Route | Behaviour |
|---|---|---|
| GET | `/api/trips/:id/photos` | Lists photo metadata for a trip. |
| POST | `/api/trips/:id/photos` | Uploads one image (maximum 20 MiB). |
| GET | `/api/trips/:id/photos/:photoId` | Reads photo metadata. |
| GET | `/api/trips/:id/photos/:photoId/original` | Streams the original image. |\n| GET | `/api/trips/:id/photos/:photoId/thumbnail` | Streams a bounded WebP thumbnail. |
| DELETE | `/api/trips/:id/photos/:photoId` | Deletes the photo and its stored bytes. |

The request `Content-Type` must match the actual file signature. The original client filename is not used as a storage path; the upload validator generates an opaque UUID-based storage name. Optional `x-trip-day-id` and `x-trip-stop-id` headers associate the photo with records belonging to the same trip.

JPEG EXIF capture time, GPS coordinates and orientation are extracted when available. Missing or malformed EXIF data is treated as absent metadata. GPS placement is only assigned when the photo is near a visited stop with valid coordinates. Photos that cannot be placed remain unassigned.

## Storage and privacy

Original bytes, metadata and thumbnail bytes are stored in the Trip SQLite database. This means the normal database backup includes both image representations. Uploads are decoded and re-encoded as WebP thumbnails, auto-rotated from image orientation, limited to 640 pixels on the longest edge and capped at 512 KiB. Thumbnail encoding strips source metadata; the original remains unchanged. Photo metadata can contain precise location coordinates and capture timestamps; access is protected by the app's normal sign-in middleware. Deleting a photo removes its database record, original bytes and thumbnail.

## Known gap

**Bounded thumbnail generation is not implemented yet.** The API serves originals only. Do not describe thumbnails as available until thumbnail creation, storage, download behaviour and tests have been added. The current implementation also stores bytes in SQLite rather than writing separate image files under the data directory.

The backend has upload-signature, EXIF parsing, placement, store and API tests. No photo UI is included.
