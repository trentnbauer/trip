# Photo metadata groundwork

The backend's bounded JPEG EXIF reader is in `server/trips/photo-metadata.ts`. It extracts the camera's DateTimeOriginal (or DateTime fallback), GPS latitude/longitude and orientation from a JPEG APP1 EXIF segment. Tests include a camera-produced Nikon COOLPIX P6000 JPEG with real DateTimeOriginal, GPS and orientation tags (`test/fixtures/exif/DSCN0010.jpg`); the fixture attribution and CC BY-SA 4.0 licence are recorded beside the image.

EXIF capture times are returned as local wall-clock values without a timezone because the common EXIF date tags do not reliably identify an offset. A missing or malformed EXIF block yields no metadata; a non-JPEG input is identified separately. The photo upload API uses this metadata before storing the original and its bounded thumbnail. Parser tests cover both constructed edge cases and the real camera-produced sample.
