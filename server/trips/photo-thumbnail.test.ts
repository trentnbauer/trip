import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { createPhotoThumbnail, PHOTO_THUMBNAIL_MAX_BYTES, PHOTO_THUMBNAIL_MAX_EDGE, PHOTO_THUMBNAIL_MIME_TYPE } from './photo-thumbnail.ts';

test('creates a bounded WebP thumbnail with orientation-normalised dimensions', async () => {
  const original = await sharp({
    create: { width: 1600, height: 800, channels: 3, background: { r: 30, g: 90, b: 150 } },
  }).png().toBuffer();
  const thumbnail = await createPhotoThumbnail(original);
  const metadata = await sharp(thumbnail).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, PHOTO_THUMBNAIL_MAX_EDGE);
  assert.equal(metadata.height, PHOTO_THUMBNAIL_MAX_EDGE / 2);
  assert.ok(thumbnail.byteLength > 0);
  assert.ok(thumbnail.byteLength <= PHOTO_THUMBNAIL_MAX_BYTES);
  assert.equal(PHOTO_THUMBNAIL_MIME_TYPE, 'image/webp');
});

test('rejects data that is not a decodable image', async () => {
  await assert.rejects(createPhotoThumbnail(Buffer.from('not an image')), {
    name: 'TypeError',
    message: 'Photo could not be decoded as a supported image.',
  });
});
