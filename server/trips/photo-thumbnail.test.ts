import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { createPhotoThumbnail, publicPhoto, PHOTO_THUMBNAIL_MAX_BYTES, PHOTO_THUMBNAIL_MAX_EDGE, PHOTO_THUMBNAIL_MIME_TYPE } from './photo-thumbnail.ts';

test('creates a bounded WebP thumbnail within the configured dimensions', async () => {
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

test('photos for a link are read and drawn one at a time, and a broken one does not stop the next', async () => {
  const data = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#357' } }).jpeg().toBuffer();
  let open = 0, most = 0;
  const ask = (input?: Uint8Array) => publicPhoto(() => { most = Math.max(most, ++open); return input; }).finally(() => { open--; });
  const [first, broken, gone, last] = await Promise.allSettled([ask(data), ask(Buffer.from('no photo')), ask(), ask(data)]);
  assert.equal(most, 1);
  assert.deepEqual([first.status, broken.status, last.status], ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(gone.status === 'fulfilled' && gone.value, undefined);
});
