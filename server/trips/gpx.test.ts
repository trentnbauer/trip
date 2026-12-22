import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseGpxTrack } from './gpx.ts';

const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Trip">
  <trk><name>Road trip</name><trkseg>
    <trkpt lat="-37.8136" lon="144.9631"><time>2026-12-21T08:00:00Z</time></trkpt>
    <trkpt lat="-37.8200" lon="144.9700"><time>2026-12-21T08:10:00Z</time></trkpt>
    <trkpt lat="-37.8300" lon="144.9800"><time>2026-12-21T08:20:00Z</time></trkpt>
  </trkseg></trk>
</gpx>`;

test('parses track points, segment distance and elapsed time', () => {
  const result = parseGpxTrack(gpx);
  assert.equal(result.pointCount, 3);
  assert.equal(result.segmentCount, 1);
  assert.ok(result.distanceMetres > 2000 && result.distanceMetres < 3000);
  assert.equal(result.startedAt, '2026-12-21T08:00:00Z');
  assert.equal(result.endedAt, '2026-12-21T08:20:00Z');
  assert.equal(result.durationSeconds, 1200);
});

test('does not connect separate GPX track segments', () => {
  const input = `<gpx><trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0" lon="0.01"/></trkseg><trkseg><trkpt lat="40" lon="40"/><trkpt lat="40" lon="40.01"/></trkseg></trk></gpx>`;
  const result = parseGpxTrack(input);
  assert.equal(result.segmentCount, 2);
  assert.ok(result.distanceMetres < 3000);
});

test('supports GPX documents without timestamps', () => {
  const result = parseGpxTrack('<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1.01" lon="2.01"/></trkseg></trk></gpx>');
  assert.equal('startedAt' in result, false);
  assert.equal('durationSeconds' in result, false);
});

test('rejects invalid documents, coordinates, timestamps, entities and oversized tracks', () => {
  assert.throws(() => parseGpxTrack(''), /empty/);
  assert.throws(() => parseGpxTrack('<html/>'), /not a GPX/);
  assert.throws(() => parseGpxTrack('<!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]><gpx/>'), /entities are not supported/);
  assert.throws(() => parseGpxTrack('<gpx><trk><trkseg><trkpt lat="91" lon="2"/><trkpt lat="1" lon="2"/></trkseg></trk></gpx>'), /invalid coordinate/);
  assert.throws(() => parseGpxTrack('<gpx><trk><trkseg><trkpt lat="1" lon="2"><time>yesterday</time></trkpt><trkpt lat="2" lon="3"/></trkseg></trk></gpx>'), /invalid timestamp/);
  assert.throws(() => parseGpxTrack('<gpx><trk><trkseg><trkpt lat="1" lon="2"/></trkseg><trkseg><trkpt lat="2" lon="3"/></trkseg></trk></gpx>'), /at least two points in one segment/);
  assert.throws(() => parseGpxTrack('x'.repeat(10 * 1024 * 1024 + 1)), /10 MiB/);
});

test('rejects non-chronological timestamps within a segment', () => {
  const input = '<gpx><trk><trkseg><trkpt lat="1" lon="2"><time>2026-12-21T10:00:00Z</time></trkpt><trkpt lat="1.1" lon="2.1"><time>2026-12-21T09:00:00Z</time></trkpt></trkseg></trk></gpx>';
  assert.throws(() => parseGpxTrack(input), /chronological/);
});

test('a file full of unclosed tags is refused quickly', () => {
  const files = ['<gpx><trkseg>' + '<trkpt lat="1" lon="1">'.repeat(50_000) + '</trkseg></gpx>', '<gpx>' + '<trkseg>'.repeat(100_000),
    '<gpx><trkseg><trkpt lat="1" lon="1"><time>' + ' '.repeat(20_000) + 'x</trkpt></trkseg></gpx>'];
  const started = performance.now();
  for (const file of files) assert.throws(() => parseGpxTrack(file), /at least two points/);
  assert.ok(performance.now() - started < 2000);
});
