import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePhotoUpload } from './photo-upload.ts';

test('recognises supported image signatures and creates opaque storage names', () => {
  const samples = [
    { data: Buffer.from([0xff, 0xd8, 0xff, 0x00]), type: 'image/jpeg', ext: 'jpg' },
    { data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), type: 'image/png', ext: 'png' },
    { data: Buffer.from('RIFF\x04\x00\x00\x00WEBPVP8 ', 'binary'), type: 'image/webp', ext: 'webp' },
  ];
  for (const sample of samples) {
    const result = validatePhotoUpload(sample.data, sample.type);
    assert.equal(result.mimeType, sample.type);
    assert.equal(result.extension, sample.ext);
    assert.match(result.storageName, new RegExp(`^[0-9a-f-]{36}\\.${sample.ext}$`));
    assert.equal(result.sha256.length, 64);
  }
});

test('rejects empty, oversized, unsupported and MIME-mismatched uploads', () => {
  assert.throws(() => validatePhotoUpload(new Uint8Array()), /empty/);
  assert.throws(() => validatePhotoUpload(Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg', 2), /size limit/);
  assert.throws(() => validatePhotoUpload(Buffer.from('<svg/>'), 'image/svg+xml'), /JPEG, PNG or WebP/);
  assert.throws(() => validatePhotoUpload(Buffer.from([0xff, 0xd8, 0xff]), 'image/png'), /does not match/);
});

test('does not include the original filename or path in generated storage metadata', () => {
  const result = validatePhotoUpload(Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg');
  assert.equal(result.storageName.includes('..'), false);
  assert.ok(!JSON.stringify(result).includes('private-camera-roll'));
});
