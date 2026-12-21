import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readJpegExif } from './photo-metadata.ts';

function jpegWithDate(date = '2026:12:21 08:30:00'): Buffer {
  const tiff = Buffer.alloc(8 + 30 + 18 + 20);
  tiff.write('II', 0, 'ascii'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  // EXIF IFD pointer.
  tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(38, 18);
  // Orientation (inline SHORT).
  tiff.writeUInt16LE(0x0112, 22); tiff.writeUInt16LE(3, 24); tiff.writeUInt32LE(1, 26); tiff.writeUInt16LE(6, 30);
  tiff.writeUInt32LE(0, 34);
  // EXIF IFD with DateTimeOriginal.
  tiff.writeUInt16LE(1, 38);
  tiff.writeUInt16LE(0x9003, 40); tiff.writeUInt16LE(2, 42); tiff.writeUInt32LE(20, 44); tiff.writeUInt32LE(56, 48);
  tiff.writeUInt32LE(0, 52);
  tiff.write(date + '\0', 56, 'ascii');
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0); segment.writeUInt16BE(exif.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment, exif, Buffer.from([0xff, 0xd9])]);
}

test('reads DateTimeOriginal and orientation from a JPEG EXIF segment', () => {
  assert.deepEqual(readJpegExif(jpegWithDate()), {
    takenAt: '2026-12-21T08:30:00', orientation: 6,
  });
});

test('rejects invalid calendar dates and malformed EXIF safely', () => {
  assert.deepEqual(readJpegExif(jpegWithDate('2026:02:31 08:30:00')), { orientation: 6 });
  assert.deepEqual(readJpegExif(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x00])), {});
});

test('distinguishes non-JPEG input and JPEG files without EXIF', () => {
  assert.equal(readJpegExif(Buffer.from('not a jpeg')), null);
  assert.deepEqual(readJpegExif(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), {});
});
