import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRouteLegsReplace } from './route-leg-validation.ts';

const validLeg = (order: number) => ({
  order,
  ...(order > 1 ? { fromStopId: 'stop-1' } : {}),
  toStopId: `stop-${order}`,
  fromLocation: { label: 'Example start', latitude: -37.8, longitude: 144.9 },
  toLocation: { label: 'Example finish', latitude: -37.7, longitude: 144.8 },
  distanceMetres: 1200,
  durationSeconds: 240,
  provider: 'example-router',
  calculatedAt: '2027-01-01T00:00:00.000Z',
});

test('accepts ordered route legs and an empty replacement', () => {
  const result = parseRouteLegsReplace({ legs: [validLeg(1), validLeg(2)] });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.legs.map(leg => leg.order), [1, 2]);
    assert.equal(result.value.legs[0].fromStopId, undefined);
    assert.equal(result.value.legs[1].fromStopId, 'stop-1');
  }
  assert.deepEqual(parseRouteLegsReplace({ legs: [] }), { ok: true, value: { legs: [] } });
});

test('rejects malformed request bodies, unknown fields and excessive leg counts', () => {
  assert.equal(parseRouteLegsReplace(null).ok, false);
  assert.equal(parseRouteLegsReplace([]).ok, false);
  assert.equal(parseRouteLegsReplace({ legs: [], tripId: 'not-client-controlled' }).ok, false);
  assert.equal(parseRouteLegsReplace({ legs: Array.from({ length: 501 }, (_, i) => validLeg(i + 1)) }).ok, false);
});

test('rejects non-contiguous order and endpoints without a stop reference', () => {
  const invalid = validLeg(1) as any;
  invalid.order = 2;
  delete invalid.toStopId;
  const result = parseRouteLegsReplace({ legs: [invalid] });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'legs[0].order'));
    assert.ok(result.issues.some(issue => issue.message.includes('At least one route endpoint')));
  }
});

test('rejects invalid coordinates, measurements and provider metadata', () => {
  const invalid = validLeg(1) as any;
  invalid.fromLocation.latitude = 91;
  invalid.distanceMetres = -1;
  invalid.durationSeconds = Number.NaN;
  invalid.provider = ' ';
  invalid.calculatedAt = 'not-a-date';
  invalid.geometry = 'x'.repeat(200001);
  const result = parseRouteLegsReplace({ legs: [invalid] });
  assert.equal(result.ok, false);
  if (!result.ok) {
    for (const path of ['legs[0].fromLocation.latitude', 'legs[0].distanceMetres', 'legs[0].durationSeconds', 'legs[0].provider', 'legs[0].calculatedAt', 'legs[0].geometry']) {
      assert.ok(result.issues.some(issue => issue.path === path), path);
    }
  }
});

test('rejects unknown route leg fields and malformed stop IDs', () => {
  const invalid = { ...validLeg(1), id: 'server-controlled', fromStopId: ' ' };
  const result = parseRouteLegsReplace({ legs: [invalid] });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'legs[0].id'));
    assert.ok(result.issues.some(issue => issue.path === 'legs[0].fromStopId'));
  }
});

test('keeps a leg toll distance and rejects a nonsense one', () => {
  const ok = parseRouteLegsReplace({ legs: [{ ...validLeg(1), tollMetres: 1800 }] });
  assert.equal(ok.ok && ok.value.legs[0].tollMetres, 1800);
  assert.equal(parseRouteLegsReplace({ legs: [{ ...validLeg(1), tollMetres: -1 }] }).ok, false);
  assert.equal(parseRouteLegsReplace({ legs: [{ ...validLeg(1), tollMetres: 'lots' }] }).ok, false);
});
