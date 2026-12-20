import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateFuel } from './fuel.ts';

test('estimates fuel use and cost from distance, consumption and price', () => {
  assert.deepEqual(estimateFuel({
    distanceMetres: 250_000,
    consumptionLitresPer100Km: 8,
    fuelPricePerLitre: 2.1,
  }), {
    distanceKm: 250,
    estimatedLitres: 20,
    estimatedCost: 42,
  });
});

test('supports fractional distance and rounds only the estimated cost to cents', () => {
  const estimate = estimateFuel({
    distanceMetres: 12_345,
    consumptionLitresPer100Km: 7.5,
    fuelPricePerLitre: 1.899,
  });
  assert.equal(estimate.distanceKm, 12.345);
  assert.equal(estimate.estimatedLitres, 0.925875);
  assert.equal(estimate.estimatedCost, 1.76);
});

test('returns zero fuel and cost for a zero-length route', () => {
  assert.deepEqual(estimateFuel({
    distanceMetres: 0,
    consumptionLitresPer100Km: 8,
    fuelPricePerLitre: 2,
  }), { distanceKm: 0, estimatedLitres: 0, estimatedCost: 0 });
});

test('rejects invalid distance, consumption and fuel price', () => {
  for (const distanceMetres of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => estimateFuel({ distanceMetres, consumptionLitresPer100Km: 8, fuelPricePerLitre: 2 }), RangeError);
  }
  for (const consumptionLitresPer100Km of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => estimateFuel({ distanceMetres: 1000, consumptionLitresPer100Km, fuelPricePerLitre: 2 }), RangeError);
  }
  for (const fuelPricePerLitre of [-0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => estimateFuel({ distanceMetres: 1000, consumptionLitresPer100Km: 8, fuelPricePerLitre }), RangeError);
  }
});
