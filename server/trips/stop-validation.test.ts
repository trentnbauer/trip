import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStopCreate } from './stop-validation.ts';

const validStop = () => ({
  name: 'Example lookout',
  category: 'scenic_lookout',
  location: { label: 'Example ridge', latitude: -37.8, longitude: 144.9, providerPlaceId: 'place-123' },
  durationMinutes: 25,
  description: 'A short walk to a viewpoint.',
  notes: 'Bring a camera.',
});

test('parses a valid stop and trims its identifying text', () => {
  const input = validStop();
  input.name = '  Example lookout  ';
  input.location.label = '  Example ridge  ';
  const result = parseStopCreate(input);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.name, 'Example lookout');
    assert.equal(result.value.location.label, 'Example ridge');
    assert.equal(result.value.durationMinutes, 25);
    assert.equal('origin' in result.value, false);
  }
});

test('rejects arrays, null and objects with custom prototypes', () => {
  assert.equal(parseStopCreate(null).ok, false);
  assert.equal(parseStopCreate([]).ok, false);
  assert.equal(parseStopCreate(Object.assign(Object.create({ inherited: true }), validStop())).ok, false);
});

test('rejects unsupported categories, invalid coordinates and invalid durations', () => {
  const input: any = validStop();
  input.category = 'imaginary';
  input.location.longitude = 181;
  input.durationMinutes = -1;
  const result = parseStopCreate(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'category'));
    assert.ok(result.issues.some(issue => issue.path === 'location.longitude'));
    assert.ok(result.issues.some(issue => issue.path === 'durationMinutes'));
  }
});

test('rejects oversized fields and malformed place references', () => {
  const input: any = validStop();
  input.name = 'x'.repeat(121);
  input.placeId = ' ';
  input.description = 'x'.repeat(2001);
  input.notes = 'x'.repeat(4001);
  const result = parseStopCreate(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'name'));
    assert.ok(result.issues.some(issue => issue.path === 'placeId'));
    assert.ok(result.issues.some(issue => issue.path === 'description'));
    assert.ok(result.issues.some(issue => issue.path === 'notes'));
  }
});

test('does not accept an origin field from the client', () => {
  const input: any = validStop();
  input.origin = 'generated';
  const result = parseStopCreate(input);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal('origin' in result.value, false);
});
