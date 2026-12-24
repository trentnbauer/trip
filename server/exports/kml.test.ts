import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportGpx } from './gpx.ts';
import { exportKml, type KmlExportDay } from './kml.ts';

const days = (): KmlExportDay[] => [
  {
    dayNumber: 2,
    stops: [{
      association: { order: 1 },
      stop: { id: 'c', name: 'Second day stop', category: 'cafe', location: { label: 'Example', latitude: -38, longitude: 145 }, durationMinutes: 25 },
    }],
  },
  {
    dayNumber: 1,
    stops: [
      {
        association: { order: 2, plannedArrival: '12:30' },
        stop: { id: 'b', name: 'Lookout & <ridge>', category: 'scenic_lookout', location: { label: 'Ridge', latitude: -37.8, longitude: 144.9 }, description: 'A "great" view', durationMinutes: 20, notes: 'Bring camera' },
      },
      {
        association: { order: 1 },
        stop: { id: 'a', name: 'First stop', category: 'rest', location: { label: 'Town', latitude: -37.7, longitude: 144.8 }, durationMinutes: 10 },
      },
    ],
  },
];

test('exports valid KML with days and stops in itinerary order', () => {
  const kml = exportKml(days());
  assert.ok(kml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(kml.indexOf('<name>Day 1</name>') < kml.indexOf('<name>Day 2</name>'));
  assert.ok(kml.indexOf('<name>First stop</name>') < kml.indexOf('<name>Lookout &amp; &lt;ridge&gt;</name>'));
  assert.ok(kml.includes('<coordinates>144.9,-37.8,0</coordinates>'));
  assert.ok(kml.includes('<value>12:30</value>'));
  assert.ok(kml.includes('A &quot;great&quot; view'));
});

test('exports only selected days', () => {
  const kml = exportKml(days(), { selectedDayNumbers: [2] });
  assert.ok(kml.includes('Second day stop'));
  assert.ok(!kml.includes('First stop'));
});

test('escapes XML special characters in notes and names', () => {
  const kml = exportKml([{
    dayNumber: 1,
    stops: [{
      association: { order: 1 },
      stop: { id: 'x', name: "A & B's", category: 'photography', location: { label: 'Example', latitude: 1, longitude: 2 }, durationMinutes: 5, notes: '<script>' },
    }],
  }]);
  assert.ok(kml.includes('A &amp; B&apos;s'));
  assert.ok(kml.includes('&lt;script&gt;'));
});

test('rejects invalid coordinates, durations and day numbers', () => {
  const badCoordinates = days();
  badCoordinates[1].stops[0].stop.location.longitude = 181;
  assert.throws(() => exportKml(badCoordinates), /invalid coordinates/i);

  const badDuration = days();
  badDuration[1].stops[0].stop.durationMinutes = -1;
  assert.throws(() => exportKml(badDuration), /invalid visit duration/i);

  assert.throws(() => exportKml([{ dayNumber: 0, stops: [] }]), /positive whole-number/i);
});

test('control characters, which XML can\'t hold, are left out of KML and GPX', () => {
  const [day] = days(), entry = day.stops[0], named = [{ ...day, stops: [{ ...entry, stop: { ...entry.stop, name: 'Look\u0007out\u0000' } }] }];
  for (const file of [exportKml(named), exportGpx(named as never)]) {
    assert.match(file, /Lookout/);
    assert.doesNotMatch(file, /[\x00-\x08\x0b\x0c\x0e-\x1f]/);
  }
});
