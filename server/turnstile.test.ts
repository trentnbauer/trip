import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INVALID_TURNSTILE, TURNSTILE_UNAVAILABLE, verifyTurnstile } from './turnstile.ts';

const response = (success: boolean, ok = true) => ({ ok, json: async () => ({ success }) }) as Response;

test('Turnstile submits the secret, token and client IP to Cloudflare', async () => {
  let sent: { url: URL; init: RequestInit } | undefined;
  const result = await verifyTurnstile(async (url, init) => { sent = { url: new URL(String(url)), init: init! }; return response(true); }, 'secret-key', '203.0.113.8', 'challenge-token');
  assert.equal(result, '');
  assert.equal(sent?.url.toString(), 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(sent?.init.method, 'POST');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent?.init.body as string)), { secret: 'secret-key', response: 'challenge-token', remoteip: '203.0.113.8' });
  assert.ok(sent?.init.signal);
});

test('Turnstile rejects unsuccessful, missing and malformed tokens', async () => {
  assert.equal(await verifyTurnstile(async () => response(false), 'secret', '203.0.113.8', 'bad'), INVALID_TURNSTILE);
  assert.equal(await verifyTurnstile(async () => response(true), '', '203.0.113.8', 'token'), INVALID_TURNSTILE);
  assert.equal(await verifyTurnstile(async () => response(true, false), 'secret', '203.0.113.8', 'token'), TURNSTILE_UNAVAILABLE);
});

test('Turnstile reports network failures without throwing', async () => {
  assert.equal(await verifyTurnstile(async () => { throw new Error('offline'); }, 'secret', '203.0.113.8', 'token'), TURNSTILE_UNAVAILABLE);
});

test('a missing token is still checked with Cloudflare, so an unreachable Cloudflare is told apart from a bad token', async () => {
  const sent: string[] = [];
  const fake = (ok: boolean) => async (_url: unknown, init?: RequestInit) => { sent.push(new URLSearchParams(init!.body as string).get('response') ?? 'none'); return response(false, ok); };
  assert.equal(await verifyTurnstile(fake(true), 'secret', '203.0.113.8', undefined), INVALID_TURNSTILE);
  assert.equal(await verifyTurnstile(fake(false), 'secret', '203.0.113.8', ''), TURNSTILE_UNAVAILABLE);
  assert.deepEqual(sent, ['', '']);
});
