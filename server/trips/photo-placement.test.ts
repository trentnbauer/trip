import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchPhotoPlacement, type PhotoPlacementCandidate } from './photo-placement.ts';

const candidates: PhotoPlacementCandidate[] = [
  { tripDayId: 'day-1', stopId: 'stop-1', latitude: -37.8136, longitude: 144.9631, visitedAt: '2026-12-21T09:00:00Z' },
  { tripDayId: 'day-1', stopId: 'stop-2', latitude: -37.8200, longitude: 144.9700, visitedAt: '2026-12-21T11:00:00Z' },
  { tripDayId: 'day-2', stopId: 'stop-3', latitude: -38.0, longitude: 145.0, visitedAt: '2026-12-22T09:00:00Z' },
];

test('places a GPS photo at the nearest stop inside the distance threshold', () => {
  const result = matchPhotoPlacement({ latitude: -37.81361, longitude: 144.96311 }, candidates);
  assert.deepEqual(result, { kind: 'stop', tripDayId: 'day-1', stopId: 'stop-1', method: 'gps', distanceMetres: 1 });
});

test('does not force a distant GPS photo onto an unrelated stop', () => {
  assert.deepEqual(matchPhotoPlacement({ latitude: -35, longitude: 150 }, candidates), {
    kind: 'unassigned', reason: 'gps_not_near_stop',
  });
});

test('places timestamp-only photos between visits on the same day', () => {
  assert.deepEqual(matchPhotoPlacement({ takenAt: '2026-12-21T10:00:00Z' }, candidates), {
    kind: 'between_stops', tripDayId: 'day-1', fromStopId: 'stop-1', toStopId: 'stop-2', method: 'time',
  });
});

test('does not guess a timezone for EXIF wall-clock timestamps', () => {
  assert.deepEqual(matchPhotoPlacement({ takenAt: '2026-12-21T10:00:00' }, candidates), {
    kind: 'unassigned', reason: 'no_time_match',
  });
});

test('rejects partial and invalid GPS coordinates', () => {
  assert.deepEqual(matchPhotoPlacement({ latitude: 91, longitude: 144 }, candidates), {
    kind: 'unassigned', reason: 'invalid_location',
  });
  assert.deepEqual(matchPhotoPlacement({ latitude: -37 }, candidates), {
    kind: 'unassigned', reason: 'invalid_location',
  });
});

test('leaves photos unassigned when no nearby visit can support a timestamp match', () => {
  assert.deepEqual(matchPhotoPlacement({ takenAt: '2026-12-24T10:00:00Z' }, candidates), {
    kind: 'unassigned', reason: 'no_time_match',
  });
});
