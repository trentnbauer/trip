import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Stop } from './model.ts';
import { parseStopUpdate } from './stop-update-validation.ts';

const existingStop = (): Stop => ({
  id: 'stop-id',
  placeId: 'place-id',
  name: 'Example lookout',
  category: 'scenic_lookout',
  location: { label: 'Example ridge', latitude: -37.8, longitude: 144.9 },
  description: 'A viewpoint.',
  durationMinutes: 30,
  notes: 'Bring a camera.',
  origin: 'manual',
});

test('updates only supplied stop fields and preserves the rest', () => {
  const result = parseStopUpdate({ name: 'Updated lookout' }, existingStop());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.name, 'Updated lookout');
    assert.equal(result.value.category, 'scenic_lookout');
    assert.equal(result.value.durationMinutes, 30);
    assert.equal(result.value.placeId, 'place-id');
  }
});

test('allows clearing optional place, description and notes fields', () => {
  const result = parseStopUpdate({ placeId: null, description: null, notes: null }, existingStop());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.placeId, undefined);
    assert.equal(result.value.description, undefined);
    assert.equal(result.value.notes, undefined);
    assert.equal('placeId' in result.value, true);
    assert.equal('description' in result.value, true);
    assert.equal('notes' in result.value, true);
  }
});

test('rejects non-object bodies and server-owned or unknown fields', () => {
  assert.equal(parseStopUpdate(null, existingStop()).ok, false);
  assert.equal(parseStopUpdate([], existingStop()).ok, false);
  const result = parseStopUpdate({ id: 'other', origin: 'generated', unexpected: true }, existingStop());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'id'));
    assert.ok(result.issues.some(issue => issue.path === 'origin'));
    assert.ok(result.issues.some(issue => issue.path === 'unexpected'));
  }
});

test('rejects invalid categories, coordinates and durations', () => {
  const result = parseStopUpdate({
    category: 'unknown',
    location: { label: 'Bad', latitude: 91, longitude: 0 },
    durationMinutes: -1,
  }, existingStop());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'category'));
    assert.ok(result.issues.some(issue => issue.path === 'location.latitude'));
    assert.ok(result.issues.some(issue => issue.path === 'durationMinutes'));
  }
});
