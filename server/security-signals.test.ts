import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SecuritySignals } from './security-signals.ts';

test('emits one request-flood signal at the configured threshold and applies cooldown', () => {
  const signals = new SecuritySignals({ floodLimit: 3, windowMs: 1000, cooldownMs: 5000 });
  const request = { ip: '203.0.113.8', method: 'GET', path: '/api/trips', statusCode: 200 };
  assert.deepEqual(signals.observe(request, 0), []);
  assert.deepEqual(signals.observe(request, 1), []);
  assert.deepEqual(signals.observe(request, 2), ['trip_http_flood']);
  assert.deepEqual(signals.observe(request, 3), []);
  assert.deepEqual(signals.observe(request, 6000), []);
  assert.deepEqual(signals.observe(request, 6001), []);
  assert.deepEqual(signals.observe(request, 6002), ['trip_http_flood']);
});

test('requires repeated failed requests to known probe paths', () => {
  const signals = new SecuritySignals({ probeLimit: 2, probeWindowMs: 10_000 });
  const request = { ip: '203.0.113.9', method: 'GET', path: '/.env', statusCode: 404 };
  assert.deepEqual(signals.observe(request, 0), []);
  assert.deepEqual(signals.observe(request, 1), ['trip_http_probe']);
  assert.deepEqual(signals.observe({ ...request, path: '/wp-login.php', statusCode: 404 }, 2), []);
  assert.deepEqual(signals.observe({ ...request, path: '/wp-login.php', statusCode: 200 }, 3), []);
});

test('does not flag successful probe paths, ordinary 404s or invalid client addresses', () => {
  const signals = new SecuritySignals({ floodLimit: 1000 });
  assert.deepEqual(signals.observe({ ip: '203.0.113.1', method: 'GET', path: '/.git/config', statusCode: 200 }, 0), []);
  assert.deepEqual(signals.observe({ ip: '203.0.113.1', method: 'GET', path: '/ordinary-page', statusCode: 404 }, 1), []);
  assert.deepEqual(signals.observe({ ip: 'not-an-ip', method: 'GET', path: '/.env', statusCode: 404 }, 2), []);
});

test('bounds tracked client state', () => {
  const signals = new SecuritySignals({ maxTrackedIps: 2, floodLimit: 1000 });
  for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
    signals.observe({ ip, method: 'GET', path: '/', statusCode: 200 }, 0);
  }
  assert.equal(signals.trackedIpCount, 2);
});


test('bounds stored request and probe samples for a noisy client', () => {
  const signals = new SecuritySignals({ floodLimit: 3, probeLimit: 2, maxTrackedIps: 1 });
  for (let i = 0; i < 1000; i++) {
    signals.observe({ ip: '203.0.113.20', method: 'GET', path: '/.env', statusCode: 404 }, i);
  }
  assert.equal(signals.trackedIpCount, 1);
  assert.equal(signals.trackedEventCount, 5);
});

test('rejects invalid signal limits', () => {
  assert.throws(() => new SecuritySignals({ floodLimit: 0 }), /positive safe integers/);
});

test('someone signed in can load many photos without a flood signal, but still trips the probe signal', () => {
  const signals = new SecuritySignals({ floodLimit: 3 });
  for (let i = 0; i < 10; i++) assert.deepEqual(signals.observe({ ip: '203.0.113.30', method: 'GET', path: '/api/trips', statusCode: 200, signedIn: true }, i), []);
  const probe = { ip: '203.0.113.30', method: 'GET', path: '/.env', statusCode: 404, signedIn: true };
  signals.observe(probe, 11);
  assert.deepEqual(signals.observe(probe, 12), ['trip_http_probe']);
});
