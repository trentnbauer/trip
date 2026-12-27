import sharp from 'sharp';

export const PHOTO_THUMBNAIL_MIME_TYPE = 'image/webp';
export const PHOTO_THUMBNAIL_MAX_BYTES = 512 * 1024;
export const PHOTO_THUMBNAIL_MAX_EDGE = 640;
const MAX_INPUT_PIXELS = 40_000_000;

/**
 * Re-encodes an uploaded image as a small, metadata-free WebP thumbnail.
 * Input pixel limits and bounded output sizes keep image processing finite.
 */
export async function createPhotoThumbnail(input: Uint8Array): Promise<Buffer> {
  try {
    const source = sharp(Buffer.from(input), {
      failOn: 'error',
      limitInputPixels: MAX_INPUT_PIXELS,
      sequentialRead: true,
    }).rotate();

    for (const edge of [PHOTO_THUMBNAIL_MAX_EDGE, 480, 320, 240]) {
      for (const quality of [70, 50, 30]) {
        const result = await source.clone()
          .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
          .webp({ quality, effort: 4 })
          .toBuffer();
        if (result.byteLength > 0 && result.byteLength <= PHOTO_THUMBNAIL_MAX_BYTES) return result;
      }
    }
  } catch {
    throw new TypeError('Photo could not be decoded as a supported image.');
  }
  throw new TypeError('Photo could not be reduced to the thumbnail size limit.');
}

let drawing: Promise<unknown> = Promise.resolve();
/**
 * A photo for someone without an account, large enough for a whole screen: drawn again, so no location, time or camera is left inside the file.
 * One at a time, and only then read from the database, as anyone with a link can ask for hundreds at once.
 */
export function publicPhoto(load: () => Uint8Array | undefined): Promise<Buffer | undefined> {
  const photo = drawing.then(() => {
    const input = load();
    return input && sharp(Buffer.from(input), { limitInputPixels: MAX_INPUT_PIXELS, sequentialRead: true }).rotate()
      .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  });
  drawing = photo.catch(() => {});
  return photo;
}
