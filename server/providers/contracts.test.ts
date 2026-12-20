import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isProviderResponse } from './contracts.ts';

test('accepts a provider response with valid provenance metadata', () => {
  assert.equal(isProviderResponse({
    data: [],
    metadata: { provider: 'example-provider', retrievedAt: '2027-01-02T03:04:05.000Z' },
  }), true);
});

test('accepts optional verification, expiry and attribution metadata', () => {
  assert.equal(isProviderResponse({
    data: { distanceMetres: 1200 },
    metadata: {
      provider: 'example-provider',
      retrievedAt: '2027-01-02T03:04:05.000Z',
      verifiedAt: '2027-01-01T00:00:00.000Z',
      expiresAt: '2027-01-03T00:00:00.000Z',
      attribution: 'Example attribution',
    },
  }), true);
});

test('rejects missing data or malformed provenance metadata', () => {
  assert.equal(isProviderResponse(null), false);
  assert.equal(isProviderResponse([]), false);
  assert.equal(isProviderResponse({ metadata: { provider: 'provider', retrievedAt: '2027-01-02' } }), false);
  assert.equal(isProviderResponse({ data: [], metadata: { provider: ' ', retrievedAt: '2027-01-02' } }), false);
  assert.equal(isProviderResponse({ data: [], metadata: { provider: 'provider', retrievedAt: 'not-a-date' } }), false);
  assert.equal(isProviderResponse({ data: [], metadata: { provider: 'provider', retrievedAt: '2027-01-02', verifiedAt: 'not-a-date' } }), false);
});
