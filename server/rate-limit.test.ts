import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressKey, rateLimiter } from './rate-limit.ts';

test('limits each address per minute and resets after the window', () => {
  const limiter = rateLimiter(2);
  assert.deepEqual([1, 2, 3].map(() => limiter.over('203.0.113.9', 0)), [false, false, true]);
  assert.equal(limiter.over('203.0.113.10', 0), false);
  assert.equal(limiter.over('203.0.113.9', 60_000), false);
});

test('can count over a longer window', () => {
  const limiter = rateLimiter(1, 10, 3_600_000);
  limiter.over('a link', 0);
  assert.deepEqual([limiter.over('a link', 3_599_999), limiter.over('a link', 3_600_000)], [true, false]);
});

test('never limits loopback, and 0 turns the limit off', () => {
  const limiter = rateLimiter(1);
  for (let i = 0; i < 5; i++) assert.equal(limiter.over('127.0.0.1', 0), false);
  const off = rateLimiter(0);
  for (let i = 0; i < 5; i++) assert.equal(off.over('203.0.113.9', 0), false);
});

test('forgets the oldest address once the table is full', () => {
  const limiter = rateLimiter(1, 2);
  limiter.over('203.0.113.1', 0); limiter.over('203.0.113.2', 0); limiter.over('203.0.113.3', 0);
  assert.equal(limiter.over('203.0.113.1', 0), false);
});

test('a limit given as a function is read on each request, so a saved change applies at once', () => {
  let limit = 1;
  const limiter = rateLimiter(() => limit);
  assert.equal(limiter.over('203.0.113.5', 0), false);
  assert.equal(limiter.over('203.0.113.5', 1), true);
  limit = 0;
  assert.equal(limiter.over('203.0.113.5', 2), false);
});

test('counts an IPv6 connection as one, whichever of its addresses it uses', () => {
  assert.equal(addressKey('2001:db8:1:2:aaaa::1'), addressKey('2001:0DB8:1:2:bbbb:cccc:dddd:1'));
  assert.equal(addressKey('2001:db8::1'), addressKey('2001:db8:0:0:9::'));
  assert.notEqual(addressKey('2001:db8:1:2::1'), addressKey('2001:db8:1:3::1'));
  assert.equal(addressKey('::ffff:203.0.113.9'), '203.0.113.9');
  for (const ip of ['203.0.113.9', '', 'unknown']) assert.equal(addressKey(ip), ip);
  assert.equal(addressKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
  const limiter = rateLimiter(1);
  assert.equal(limiter.over('2001:db8:1:2::1', 0), false);
  assert.equal(limiter.over('2001:db8:1:2::2', 0), true);
});
