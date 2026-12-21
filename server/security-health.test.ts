import assert from 'node:assert/strict';
import { test } from 'node:test';
import { securityHealth } from './security-health.ts';

test('reports healthy CrowdSec with fresh ingestion and active decisions', () => {
  const result = securityHealth({ provider: 'crowdsec', enabled: true, engineError: '', machineError: '',
    logExists: true, lastEvent: { timestamp: '2026-12-21T00:00:00.000Z' }, decisions: [{ ip: '203.0.113.1' }] },
  Date.parse('2026-12-21T01:00:00.000Z'));
  assert.equal(result.healthy, true); assert.equal(result.engineReachable, true);
  assert.equal(result.machineAuthenticated, true); assert.equal(result.ingestion, 'fresh');
  assert.equal(result.activeBans, 1); assert.deepEqual(result.degradedReasons, []);
});

test('reports unreachable CrowdSec and stale ingestion as degraded', () => {
  const result = securityHealth({ provider: 'crowdsec', enabled: true, engineError: 'connection refused',
    machineError: '', logExists: true, lastEvent: { timestamp: '2026-12-19T00:00:00.000Z' }, decisions: [] },
  Date.parse('2026-12-21T01:00:00.000Z'));
  assert.equal(result.healthy, false); assert.equal(result.engineReachable, false);
  assert.equal(result.ingestion, 'stale');
  assert.deepEqual(result.degradedReasons, ['crowdsec_lapi_unreachable', 'auth_event_ingestion_stale']);
});

test('distinguishes disabled provider and missing event history', () => {
  const result = securityHealth({ provider: 'off', enabled: false, logExists: false }, Date.now());
  assert.equal(result.healthy, false); assert.equal(result.ingestion, 'not_configured');
  assert.deepEqual(result.degradedReasons, ['security_provider_disabled']);
});
