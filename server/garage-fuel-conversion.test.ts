import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toMetricGarageFuelInputs } from './garage-fuel-conversion.ts';
import type { GarageFuelSummary } from './garage-fuel.ts';

const summary = (values: Partial<GarageFuelSummary>): GarageFuelSummary => ({
  distanceUnit: 'km', volumeUnit: 'L', economy: null, lastPriceByGrade: [], ...values,
});

test('keeps kilometre and litre values in metric units', () => {
  const result = toMetricGarageFuelInputs(summary({
    economy: { value: 8.24, unit: 'L/100km', fillupRecordIds: ['fill-1', 'fill-2'] },
    usualGrade: '95 RON', lastPriceByGrade: [{ grade: '95 RON', pricePerUnit: 1.879, recordId: 'fill-2', date: '2026-12-20' }],
  }), 'L');
  assert.equal(result.consumptionLitresPer100Km, 8.24);
  assert.equal(result.fuelPricePerLitre, 1.879);
  assert.equal(result.fuelGrade, '95 RON');
  assert.deepEqual(result.fillupRecordIds, ['fill-1', 'fill-2']);
});

test('converts US gallons and miles per gallon to metric estimate inputs', () => {
  const result = toMetricGarageFuelInputs(summary({
    distanceUnit: 'mi', volumeUnit: 'gal',
    economy: { value: 25, unit: 'mpg', fillupRecordIds: ['fill-3'] },
    usualGrade: 'Premium', lastPriceByGrade: [{ grade: 'Premium', pricePerUnit: 3.5, recordId: 'fill-3', date: '2026-12-20' }],
  }), 'us_gal');
  assert.equal(result.consumptionLitresPer100Km, 9.41);
  assert.equal(result.fuelPricePerLitre, 0.9246);
});

test('converts Imperial gallons separately from US gallons', () => {
  const result = toMetricGarageFuelInputs(summary({
    distanceUnit: 'mi', volumeUnit: 'gal',
    economy: { value: 30, unit: 'mpg', fillupRecordIds: [] },
    usualGrade: 'Diesel', lastPriceByGrade: [{ grade: 'Diesel', pricePerUnit: 4.5, date: '2026-12-20' }],
  }), 'imp_gal');
  assert.equal(result.consumptionLitresPer100Km, 9.42);
  assert.equal(result.fuelPricePerLitre, 0.9899);
});

test('returns null for missing history and rejects ambiguous volume units', () => {
  const result = toMetricGarageFuelInputs(summary({}), 'L');
  assert.equal(result.consumptionLitresPer100Km, null);
  assert.equal(result.fuelPricePerLitre, null);
  assert.throws(() => toMetricGarageFuelInputs(summary({ distanceUnit: 'mi', volumeUnit: 'gal' }), null), /explicit US or Imperial/);
  assert.throws(() => toMetricGarageFuelInputs(summary({ distanceUnit: 'km', volumeUnit: 'L' }), 'us_gal'), /must use litres/);
});
