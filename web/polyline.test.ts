import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./polyline.js', import.meta.url), 'utf8');

test('decodes a standard encoded route polyline', () => {
  const context = { window: {} as { decodeTripPolyline?: (encoded: string) => number[][] } };
  runInNewContext(source, context);
  const points = context.window.decodeTripPolyline?.('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.ok(points);
  assert.deepEqual(Array.from(points, point => Array.from(point, value => Number(value.toFixed(3)))), [
    [38.5, -120.2],
    [40.7, -120.95],
    [43.252, -126.453],
  ]);
});

test('returns no points for malformed or oversized geometry', () => {
  const context = { window: {} as { decodeTripPolyline?: (encoded: string) => number[][] } };
  runInNewContext(source, context);
  assert.equal(context.window.decodeTripPolyline?.('bad!')?.length, 0);
  assert.equal(context.window.decodeTripPolyline?.('a'.repeat(200001))?.length, 0);
});
