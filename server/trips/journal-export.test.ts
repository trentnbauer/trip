import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { createHandler } from '../app.ts';
import { openTripCompletionStore } from './completion-store.ts';
import { openJournalStore } from './journal-store.ts';
import { openTripPhotoStore } from './photo-store.ts';
import { createPhotoThumbnail } from './photo-thumbnail.ts';
import { validatePhotoUpload } from './photo-upload.ts';
import { openTripStore } from './store.ts';
import { parseTripCreate } from './validation.ts';

test('downloads the journal as one page, leaving out home and every photo position', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-export-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journals = openJournalStore(path), photos = openTripPhotoStore(path);
  const parsed = parseTripCreate({ name: 'Coast & hills', startDate: '2027-01-10', endDate: '2027-01-11',
    startLocation: { label: '12 Example Street, Home Town', latitude: -37.8, longitude: 144.9 }, preferences: { timeZone: 'Australia/Melbourne' } });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = trips.create(parsed.value);
  const day = trips.createDay(trip.id, { dayNumber: 1, date: '2027-01-10', startLocation: null, endLocation: null, notes: '' });
  for (const [order, name, latitude, longitude] of [[1, 'Leaving home', -37.8005, 144.9], [2, 'Lorne', -38.54, 143.97]] as const) {
    const stop = trips.createStop({ name, category: 'beach', location: { label: name, latitude, longitude }, durationMinutes: 20, origin: 'manual' });
    trips.addStopToDay(day.id, stop.id, order);
    if (name === 'Lorne') trips.setStopVisited(day.id, stop.id, true);
  }
  journals.create(trip.id, { dayId: day.id, title: 'Swim', body: 'Cold water <script>alert(1)</script>', occurredAt: '2027-01-10T03:00:00Z' });
  journals.create(trip.id, { title: 'Packing list', body: 'Towels', occurredAt: '2027-01-09T03:00:00Z' });
  const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: 'orange' } }).jpeg()
    .withExif({ IFD0: { Make: 'TestCam' }, IFD2: { DateTimeOriginal: '2027:01:10 12:00:00' } }).toBuffer();
  photos.create({ tripId: trip.id, upload: validatePhotoUpload(jpeg, 'image/jpeg'), metadata: { takenAt: '2027-01-10T12:00:00', latitude: -38.54, longitude: 143.97 },
    data: jpeg, thumbnail: await createPhotoThumbnail(jpeg), placementMethod: 'gps' });
  // Taken at home on the day, and a saved drive from home: its distance would help work out where home is.
  photos.create({ tripId: trip.id, upload: validatePhotoUpload(jpeg, 'image/jpeg'), metadata: { takenAt: '2027-01-10T07:00:00', latitude: -37.8, longitude: 144.9 },
    data: jpeg, thumbnail: await createPhotoThumbnail(jpeg), placementMethod: 'gps' });
  const lorne = trips.listDayStops(day.id)[1].stop, home = trip.startLocation;
  trips.replaceRouteLegs(day.id, [{ order: 1, toStopId: lorne.id, fromLocation: home, toLocation: lorne.location, distanceMetres: 123_000, durationSeconds: 7200, provider: 'test', calculatedAt: '2027-01-01T00:00:00Z' }]);

  const server = createServer(createHandler({ tripStore: trips, journalStore: journals, photoStore: photos })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { photos.close(); journals.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  const url = `http://127.0.0.1:${address.port}/api/trips/${trip.id}/journal/export.html`;

  const full = await fetch(url);
  assert.equal(full.status, 200);
  assert.match(full.headers.get('content-disposition') ?? '', /attachment; filename="Coast-hills-journal\.html"/);
  assert.match(full.headers.get('content-security-policy') ?? '', /default-src 'none'; img-src data:/);
  const html = await full.text();
  for (const text of ['123 km', '07:00', '12 Example Street', 'Leaving home', 'Lorne', 'visited', 'Packing list', '&lt;script&gt;']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('<script>'), 'notes are escaped');
  assert.ok(!html.includes('143.97') && !html.includes('-38.54'), 'no photo or stop coordinates');
  const embedded = /data:image\/webp;base64,([A-Za-z0-9+/=]+)/.exec(html);
  assert.ok(embedded, 'the photo is embedded');
  assert.equal((await sharp(Buffer.from(embedded[1], 'base64')).metadata()).exif, undefined, 'the embedded photo carries no EXIF');

  const hidden = await (await fetch(url + '?home=hide')).text();
  assert.ok(!hidden.includes('12 Example Street') && !hidden.includes('Leaving home'), 'home and the stop next to it are left out');
  assert.ok(!hidden.includes('123 km') && !hidden.includes('07:00'), 'nor the drive from home, nor the photo taken there');
  assert.ok(hidden.includes('Lorne') && hidden.includes('12:00'));

  assert.equal((await fetch(url.replace(trip.id, 'missing'))).status, 404);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
});

test('the page shows photos that fit no day, and a finished trip\'s real dates and distance', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-journal-export-')), path = join(dir, 'trips.sqlite');
  const trips = openTripStore(path), journals = openJournalStore(path), photos = openTripPhotoStore(path), completions = openTripCompletionStore(path);
  const parsed = parseTripCreate({ name: 'Coast', startDate: '2027-01-10', endDate: '2027-01-11', startLocation: { label: 'Home', latitude: -37.8, longitude: 144.9 } });
  if (!parsed.ok) throw new Error('Test trip input is invalid.');
  const trip = trips.create(parsed.value);
  for (const [dayNumber, date] of [[1, '2027-01-10'], [2, '2027-01-11']] as const) trips.createDay(trip.id, { dayNumber, date, startLocation: null, endLocation: null, notes: '' });
  const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: 'orange' } }).jpeg().toBuffer();
  const add = async (metadata: object) => photos.create({ tripId: trip.id, upload: validatePhotoUpload(jpeg, 'image/jpeg'), metadata, data: jpeg, thumbnail: await createPhotoThumbnail(jpeg), placementMethod: 'gps' } as Parameters<typeof photos.create>[0]);
  await add({}); // no date
  await add({ takenAt: '2020-05-01T12:00:00' }); // not one of the trip's days
  await add({ takenAt: '2027-01-10T12:00:00' }); // day 1
  await add({ takenAt: '2020-05-01T12:00:00', latitude: -37.8, longitude: 144.9 }); // at home
  await add({ takenAt: '2027-03-02T12:00:00' }); // the date day 1 is really driven
  const server = createServer(createHandler({ tripStore: trips, journalStore: journals, photoStore: photos, completionStore: completions })).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => { completions.close(); photos.close(); journals.close(); trips.close(); rmSync(dir, { recursive: true, force: true }); resolve(); })));
  const get = async (query = '') => (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${trip.id}/journal/export.html${query}`)).text();
  const count = (html: string) => html.split('data:image/webp').length - 1;

  const planned = await get();
  assert.equal(count(planned), 5, 'no photo is left out');
  assert.equal(count(planned.slice(planned.indexOf('Other photos'))), 4);
  assert.match(planned, /2027-01-10 – 2027-01-11/);
  assert.equal(count(await get('?home=hide')), 4, 'a copy without home leaves out the loose photo taken there');

  // Driven later than planned: 20:00 UTC on 1 March is already 2 March in Melbourne.
  completions.complete(trip.id, { tripId: trip.id, completedAt: '2027-03-03T03:00:00Z', actualStartedAt: '2027-03-01T20:00:00Z', actualEndedAt: '2027-03-03T03:00:00Z', distanceMetres: 200_000, distanceSource: 'odometer', stops: [] });
  const done = await get();
  assert.doesNotMatch(await get('?home=hide'), /200 km/, 'the total counts the drives to and from home');
  assert.match(done, /2027-03-02 – 2027-03-03 · 200 km driven, from odometer readings/);
  assert.match(done, /Day 1<\/h2><p class="muted">2027-03-02</);
  const day1 = done.slice(done.indexOf('Day 1<'), done.indexOf('Day 2<'));
  assert.match(day1, /Photo taken 2027-03-02/, 'photos go by the dates really driven');
  assert.doesNotMatch(day1, /Photo taken 2027-01-10/);
  assert.match(done, /Day 2<\/h2><p class="muted">2027-03-03</);
  assert.doesNotMatch(done, /muted">[^<]*2027-01-1/, 'the planned dates are gone');
});
