# Photo upload validation

`server/trips/photo-upload.ts` validates supported photo signatures (JPEG, PNG and WebP), checks the declared MIME type against the bytes, enforces a configurable size ceiling and generates a random storage filename with a known extension. The original client filename is not used in the storage path. SVG and unknown formats are rejected.

This is the upload-validation foundation; multipart request handling, persistent storage, thumbnails and photo-to-trip associations are separate follow-up PRs.
