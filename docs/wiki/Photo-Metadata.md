# Photo metadata groundwork

The backend's bounded JPEG EXIF reader is in `server/trips/photo-metadata.ts`. It extracts the camera's DateTimeOriginal (or DateTime fallback), GPS latitude/longitude and orientation from a JPEG APP1 EXIF segment.

EXIF capture times are returned as local wall-clock values without a timezone because the common EXIF date tags do not reliably identify an offset. A missing or malformed EXIF block yields no metadata; a non-JPEG input is identified separately. The photo upload API uses this metadata before storing the original and its bounded thumbnail. EXIF parsing tests currently use constructed JPEG metadata segments; they are not a substitute for validating a camera-produced sample image.
