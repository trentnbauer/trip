import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Script } from 'node:vm';

const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('browser application script parses as JavaScript', () => {
  try { new Script(source, { filename: 'web/app.js' }); }
  catch (error) { throw new Error(error instanceof Error ? error.stack : String(error)); }
});

test('fuel estimate action is present in the trip toolbar', () => {
  assert.match(html, /id="fuel-button"/);
});

test('trip selector exposes a disabled-until-selected duplicate action', () => {
  assert.match(html, /id="duplicate-trip"/);
  assert.match(html, /title="Duplicate selected trip"/);
});

test('AI itinerary controls call the draft and apply endpoints', () => {
  assert.match(source, /\/suggest-itinerary/);
  assert.match(source, /\/apply-suggestion/);
  assert.match(source, /confirmWarnings/);
  assert.match(source, /decodeTripPolyline/);
  assert.match(source, /trip-settings/);
  assert.match(source, /lunchWindow/);
  assert.match(source, /requiredStops/);
  assert.match(source, /api\/providers\/places/);
  assert.match(source, /data-place-id/);
  assert.match(source, /api\/providers\/geocode/);
  assert.match(source, /data-geocode-index/);
  assert.match(source, /duplicate-trip/);
  assert.match(source, /\/duplicate/);
  assert.match(source, /\/fuel-estimate/);
  assert.match(source, /fuel-estimate-form/);
  assert.match(source, /google\.com\/maps\/dir/);
  assert.match(source, /google\.com\/maps\/search/);
  assert.match(source, /maxPoints=5/);
  assert.match(source, /toggleStopVisited/);
  assert.match(source, /\/visited/);
  assert.match(source, /visitedCount/);
  assert.match(source, /data-visited/);
  assert.match(source, /visited-badge/);
  assert.match(source, /visitedCount/);
  assert.match(source, /avoid','tolls/);
});
