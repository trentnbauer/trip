import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';
import { exportKmz } from './kmz.ts';

test('packages KML as a single compressed doc.kml ZIP entry', () => {
  const kml = '<?xml version="1.0" encoding="UTF-8"?><kml><Document><name>Example</name></Document></kml>';
  const archive = exportKmz(kml);
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  assert.equal(archive.readUInt16LE(8), 8); // DEFLATE
  const filenameLength = archive.readUInt16LE(26);
  const compressedLength = archive.readUInt32LE(18);
  const filename = archive.subarray(30, 30 + filenameLength).toString('utf8');
  assert.equal(filename, 'doc.kml');
  const compressed = archive.subarray(30 + filenameLength, 30 + filenameLength + compressedLength);
  assert.equal(inflateRawSync(compressed).toString('utf8'), kml);

  const centralOffset = 30 + filenameLength + compressedLength;
  assert.equal(archive.readUInt32LE(centralOffset), 0x02014b50);
  const endOffset = archive.length - 22;
  assert.equal(archive.readUInt32LE(endOffset), 0x06054b50);
  assert.equal(archive.readUInt16LE(endOffset + 10), 1);
});

test('rejects empty KML input', () => {
  assert.throws(() => exportKmz(''), /non-empty KML/i);
  assert.throws(() => exportKmz('   '), /non-empty KML/i);
});
