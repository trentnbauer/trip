import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from '../app.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

async function startApi(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'trip-export-api-'));
  const store = openTripStore(join(directory, 'trips.sqlite'));
  const parsed = parseTripCreate({
    name: 'Example / weekend',
    startLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = store.create(parsed.value);
  const firstDay = store.createDay(trip.id, { dayNumber: 1, date: '2027-03-12', notes: '' });
  const secondDay = store.createDay(trip.id, { dayNumber: 2, date: '2027-03-13', notes: '' });
  const firstStop = store.createStop({
    name: 'First lookout', category: 'scenic_lookout',
    location: { label: 'Ridge', latitude: -37.7, longitude: 144.8 },
    durationMinutes: 20, origin: 'manual',
  });
  const secondStop = store.createStop({
    name: 'Second cafe', category: 'cafe',
    location: { label: 'Village', latitude: -37.9, longitude: 145 },
    durationMinutes: 30, origin: 'manual',
  });
  store.addStopToDay(firstDay.id, firstStop.id, 1);
  store.addStopToDay(secondDay.id, secondStop.id, 1);
  store.replaceRouteLegs(firstDay.id, [{
    order: 1, toStopId: firstStop.id, fromLocation: trip.startLocation, toLocation: firstStop.location,
    distanceMetres: 1000, durationSeconds: 120, provider: 'test-router',
    calculatedAt: '2026-12-20T00:00:00.000Z',
    geometry: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
  }]);

  const server = createServer(createHandler({ tripStore: store })).listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  return { base: `http://127.0.0.1:${address.port}`, tripId: trip.id };
}

test('downloads a portable JSON itinerary with days and ordered stops', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.json`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Example-weekend-itinerary.json"');
  const document = await response.json() as {
    format: string; formatVersion: number; trip: { name: string };
    days: Array<{ dayNumber: number; stops: Array<{ stop: { name: string } }> }>;
  };
  assert.equal(document.format, 'trip-itinerary');
  assert.equal(document.formatVersion, 1);
  assert.equal(document.trip.name, 'Example / weekend');
  assert.deepEqual(document.days.map(day => [day.dayNumber, day.stops[0].stop.name]), [
    [1, 'First lookout'], [2, 'Second cafe'],
  ]);
});

test('exports only selected days in portable JSON', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.json?days=2`);
  assert.equal(response.status, 200);
  const document = await response.json() as { days: Array<{ dayNumber: number }> };
  assert.deepEqual(document.days.map(day => day.dayNumber), [2]);
});

test('downloads an iCalendar file with dated itinerary stops', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.ics`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/calendar/);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Example-weekend-itinerary.ics"');
  const calendar = await response.text();
  assert.ok(calendar.includes('BEGIN:VCALENDAR'));
  assert.ok(calendar.includes('SUMMARY:First lookout'));
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20270312'));
  assert.ok(calendar.includes('DTEND;VALUE=DATE:20270313'));
  assert.ok(calendar.includes('SUMMARY:Second cafe'));
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20270313'));
  assert.ok(calendar.endsWith('END:VCALENDAR\r\n'));
});

test('exports only selected iCalendar days', async t => {
  const { base, tripId } = await startApi(t);
  const selected = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.ics?days=2`);
  assert.equal(selected.status, 200);
  const calendar = await selected.text();
  assert.ok(calendar.includes('Second cafe'));
  assert.ok(!calendar.includes('First lookout'));
});

test('downloads Google My Maps CSV with the ordered trip stops', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/google-maps.csv`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/csv/);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Example-weekend-google-maps.csv"');
  const csv = await response.text();
  assert.ok(csv.includes('"First lookout"'));
  assert.ok(csv.includes('"Second cafe"'));
  assert.ok(csv.indexOf('"First lookout"') < csv.indexOf('"Second cafe"'));
});


test('downloads GPX with ordered route points grouped by trip day', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.gpx`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/gpx\+xml/);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Example-weekend-itinerary.gpx"');
  const gpx = await response.text();
  assert.ok(gpx.includes('<name>Example / weekend</name>'));
  assert.ok(gpx.includes('<name>Day 1</name>'));
  assert.ok(gpx.includes('<name>Day 2</name>'));
  assert.ok(gpx.includes('<rtept lat="-37.7" lon="144.8">'));
  assert.ok(gpx.indexOf('<name>First lookout</name>') < gpx.indexOf('<name>Second cafe</name>'));
  assert.ok(gpx.includes('<type>scenic_lookout</type>'));
  assert.ok(gpx.includes('<trk><name>Day 1 driving route</name>'));
  assert.ok(gpx.includes('<trkpt lat="38.5" lon="-120.2"/>'));
  assert.ok(gpx.includes('<trkpt lat="43.252" lon="-126.453"/>'));
});

test('exports only selected GPX days and validates the day selection', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.gpx?days=2`);
  assert.equal(response.status, 200);
  const gpx = await response.text();
  assert.ok(gpx.includes('Second cafe'));
  assert.ok(!gpx.includes('First lookout'));
  const invalid = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.gpx?days=1,99`);
  assert.equal(invalid.status, 400);
});

test('downloads KML with day folders and stop coordinates', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.kml`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/vnd\.google-earth\.kml\+xml/);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Example-weekend-itinerary.kml"');
  const kml = await response.text();
  assert.ok(kml.includes('<name>Day 1</name>'));
  assert.ok(kml.includes('<name>Day 2</name>'));
  assert.ok(kml.includes('<coordinates>144.8,-37.7,0</coordinates>'));
});

test('exports only selected days when requested', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/google-maps.csv?days=2`);
  assert.equal(response.status, 200);
  const csv = await response.text();
  assert.ok(csv.includes('"Second cafe"'));
  assert.ok(!csv.includes('"First lookout"'));
});

test('rejects invalid day selections, missing trips and unsupported methods', async t => {
  const { base, tripId } = await startApi(t);
  const invalid = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.kml?days=1,99`);
  assert.equal(invalid.status, 400);
  const missing = await fetch(`${base}/api/trips/missing/exports/itinerary.kml`);
  assert.equal(missing.status, 404);
  const method = await fetch(`${base}/api/trips/${tripId}/exports/google-maps.csv`, { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET');
});


test('downloads KMZ containing the itinerary KML document', async t => {
  const { base, tripId } = await startApi(t);
  const response = await fetch(`${base}/api/trips/${tripId}/exports/itinerary.kmz`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/vnd.google-earth.kmz');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Example-weekend-itinerary.kmz"');
  const archive = Buffer.from(await response.arrayBuffer());
  assert.equal(archive.readUInt32LE(0), 0x04034b50);
  const filenameLength = archive.readUInt16LE(26);
  const compressedLength = archive.readUInt32LE(18);
  assert.equal(archive.subarray(30, 30 + filenameLength).toString('utf8'), 'doc.kml');
  const kml = inflateRawSync(archive.subarray(30 + filenameLength, 30 + filenameLength + compressedLength)).toString('utf8');
  assert.ok(kml.includes('<name>First lookout</name>'));
  assert.ok(kml.includes('<name>Second cafe</name>'));
});
