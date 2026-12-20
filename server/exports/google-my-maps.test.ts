import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportGoogleMyMapsCsv, type ExportDay } from './google-my-maps.ts';

const days = (): ExportDay[] => [
  {
    dayNumber: 2,
    stops: [{
      association: { order: 2 },
      stop: { id: 'b', name: 'Second stop', category: 'cafe', location: { label: 'Example', latitude: -37.9, longitude: 145.1 }, durationMinutes: 30 },
    }],
  },
  {
    dayNumber: 1,
    stops: [
      {
        association: { order: 2, plannedArrival: '13:00' },
        stop: { id: 'z', name: 'Lookout, east', category: 'scenic_lookout', location: { label: 'Ridge', latitude: -37.8, longitude: 144.9 }, description: 'A view with "wide" horizons', durationMinutes: 20, notes: 'Bring a camera' },
      },
      {
        association: { order: 1 },
        stop: { id: 'a', name: 'Starting point', category: 'rest', location: { label: 'Town', latitude: -37.7, longitude: 144.8 }, durationMinutes: 10 },
      },
    ],
  },
];

test('exports days and stops in itinerary order with My Maps location columns', () => {
  const csv = exportGoogleMyMapsCsv(days());
  const rows = csv.trimEnd().split('\r\n');
  assert.equal(rows.length, 4);
  assert.equal(rows[0], '"Name","Description","Latitude","Longitude","Day","Stop order","Category","Visit duration (minutes)","Planned arrival","Planned departure"');
  assert.ok(rows[1].startsWith('"Starting point","", "-37.7"') === false);
  assert.ok(rows[1].includes('"-37.7"') && rows[1].includes('"144.8"'));
  assert.ok(rows[2].includes('"Lookout, east"'));
  assert.ok(rows[2].includes('"A view with ""wide"" horizons\nBring a camera"'));
  assert.ok(rows[2].includes('"13:00"'));
  assert.ok(rows[3].startsWith('"Second stop"'));
});

test('exports only selected days when requested', () => {
  const csv = exportGoogleMyMapsCsv(days(), { selectedDayNumbers: [2] });
  const rows = csv.trimEnd().split('\r\n');
  assert.equal(rows.length, 2);
  assert.ok(rows[1].startsWith('"Second stop"'));
});

test('exports a header-only CSV when no selected day contains stops', () => {
  const csv = exportGoogleMyMapsCsv(days(), { selectedDayNumbers: [3] });
  assert.equal(csv.trimEnd().split('\r\n').length, 1);
});

test('quotes CSV cells and neutralises formula-leading user text', () => {
  const input: ExportDay[] = [{
    dayNumber: 1,
    stops: [{
      association: { order: 1 },
      stop: { id: 'x', name: '=HYPERLINK("x")', category: 'photography', location: { label: 'Example', latitude: 1, longitude: 2 }, durationMinutes: 5, notes: '@SUM(A1:A2)' },
    }],
  }];
  const csv = exportGoogleMyMapsCsv(input);
  assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'));
  assert.ok(csv.includes('"\'@SUM(A1:A2)"'));
});

test('rejects invalid coordinates, durations and day numbers', () => {
  const invalidCoordinates = days();
  invalidCoordinates[1].stops[0].stop.location.latitude = 91;
  assert.throws(() => exportGoogleMyMapsCsv(invalidCoordinates), /invalid coordinates/i);

  const invalidDuration = days();
  invalidDuration[1].stops[0].stop.durationMinutes = -1;
  assert.throws(() => exportGoogleMyMapsCsv(invalidDuration), /invalid visit duration/i);

  assert.throws(() => exportGoogleMyMapsCsv([{ dayNumber: 0, stops: [] }]), /positive whole-number/i);
});
