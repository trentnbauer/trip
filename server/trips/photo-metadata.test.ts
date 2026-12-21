import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readJpegExif } from './photo-metadata.ts';

function jpegWithDate(date = '2026:12:21 08:30:00'): Buffer {
  const tiff = Buffer.alloc(190);
  tiff.write('II', 0, 'ascii'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  // IFD0: EXIF pointer, GPS pointer and orientation.
  tiff.writeUInt16LE(3, 8);
  tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(50, 18);
  tiff.writeUInt16LE(0x8825, 22); tiff.writeUInt16LE(4, 24); tiff.writeUInt32LE(1, 26); tiff.writeUInt32LE(88, 30);
  tiff.writeUInt16LE(0x0112, 34); tiff.writeUInt16LE(3, 36); tiff.writeUInt32LE(1, 38); tiff.writeUInt16LE(6, 42);
  tiff.writeUInt32LE(0, 46);
  // EXIF IFD with DateTimeOriginal.
  tiff.writeUInt16LE(1, 50);
  tiff.writeUInt16LE(0x9003, 52); tiff.writeUInt16LE(2, 54); tiff.writeUInt32LE(20, 56); tiff.writeUInt32LE(68, 60);
  tiff.writeUInt32LE(0, 64);
  tiff.write(date + '\0', 68, 'ascii');
  // GPS IFD: 37°48'30"N, 144°57'00"W.
  tiff.writeUInt16LE(4, 88);
  tiff.writeUInt16LE(1, 90); tiff.writeUInt16LE(2, 92); tiff.writeUInt32LE(2, 94); tiff.write('N\0', 98, 'ascii');
  tiff.writeUInt16LE(2, 102); tiff.writeUInt16LE(5, 104); tiff.writeUInt32LE(3, 106); tiff.writeUInt32LE(142, 110);
  tiff.writeUInt16LE(3, 114); tiff.writeUInt16LE(2, 116); tiff.writeUInt32LE(2, 118); tiff.write('W\0', 122, 'ascii');
  tiff.writeUInt16LE(4, 126); tiff.writeUInt16LE(5, 128); tiff.writeUInt32LE(3, 130); tiff.writeUInt32LE(166, 134);
  tiff.writeUInt32LE(0, 138);
  [[37,1],[48,1],[30,1]].forEach(([n,d], i) => {
    tiff.writeUInt32LE(n, 142 + i * 8); tiff.writeUInt32LE(d, 146 + i * 8);
  });
  [[144,1],[57,1],[0,1]].forEach(([n,d], i) => {
    tiff.writeUInt32LE(n, 166 + i * 8); tiff.writeUInt32LE(d, 170 + i * 8);
  });
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const segment = Buffer.alloc(4);
  segment.writeUInt16BE(0xffe1, 0); segment.writeUInt16BE(exif.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment, exif, Buffer.from([0xff, 0xd9])]);
}

test('reads DateTimeOriginal and orientation from a JPEG EXIF segment', () => {
  assert.deepEqual(readJpegExif(jpegWithDate()), {
    takenAt: '2026-12-21T08:30:00', latitude: 37.80833333333333, longitude: -144.95, orientation: 6,
  });
});

test('rejects invalid calendar dates and malformed EXIF safely', () => {
  assert.deepEqual(readJpegExif(jpegWithDate('2026:02:31 08:30:00')), { latitude: 37.80833333333333, longitude: -144.95, orientation: 6 });
  assert.deepEqual(readJpegExif(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 0x00])), {});
});

test('distinguishes non-JPEG input and JPEG files without EXIF', () => {
  assert.equal(readJpegExif(Buffer.from('not a jpeg')), null);
  assert.deepEqual(readJpegExif(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), {});
});

test('reads real camera EXIF date, GPS coordinates and orientation from a Nikon Coolpix P6000 JPEG', () => {
  const sample = readFileSync(new URL('../../test/fixtures/exif/DSCN0010.jpg', import.meta.url));
  assert.deepEqual(readJpegExif(sample), {
    takenAt: '2008-10-22T16:28:39',
    latitude: 43.46744833333334,
    longitude: 11.885126666663888,
    orientation: 1,
  });
});
