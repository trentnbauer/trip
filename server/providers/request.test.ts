import { getDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestProvider } from './request.ts';

test('retries transient server responses with exponential backoff', async () => {
  let calls = 0;
  const delays: number[] = [];
  const response = await requestProvider('https://provider.example/places', {}, {
    maxRetries: 2,
    baseDelayMs: 100,
    maxDelayMs: 500,
    sleep: async delay => { delays.push(delay); },
    fetchImpl: async () => {
      calls++;
      return new Response(calls < 3 ? 'retry' : 'ok', { status: calls < 3 ? 503 : 200 });
    },
  });
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
});

test('respects Retry-After for rate-limited responses within the configured cap', async () => {
  let calls = 0;
  const delays: number[] = [];
  const response = await requestProvider('https://provider.example/places', {}, {
    maxRetries: 1,
    baseDelayMs: 100,
    maxDelayMs: 1000,
    now: () => 0,
    sleep: async delay => { delays.push(delay); },
    fetchImpl: async () => {
      calls++;
      return calls === 1
        ? new Response('slow down', { status: 429, headers: { 'retry-after': '5' } })
        : new Response('ok', { status: 200 });
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(delays, [1000]);
});

test('does not retry client errors', async () => {
  let calls = 0;
  const response = await requestProvider('https://provider.example/places', {}, {
    maxRetries: 3,
    fetchImpl: async () => {
      calls++;
      return new Response('bad request', { status: 400 });
    },
  });
  assert.equal(response.status, 400);
  assert.equal(calls, 1);
});

test('does not retry non-idempotent methods unless explicitly enabled', async () => {
  let calls = 0;
  const noRetry = await requestProvider('https://provider.example/places', { method: 'POST', body: '{}' }, {
    maxRetries: 2,
    fetchImpl: async () => {
      calls++;
      return new Response('unavailable', { status: 503 });
    },
  });
  assert.equal(noRetry.status, 503);
  assert.equal(calls, 1);

  calls = 0;
  const retry = await requestProvider('https://provider.example/places', { method: 'POST', body: '{}' }, {
    maxRetries: 1,
    allowUnsafeMethodRetries: true,
    fetchImpl: async () => {
      calls++;
      return new Response('result', { status: calls === 1 ? 503 : 200 });
    },
  });
  assert.equal(retry.status, 200);
  assert.equal(calls, 2);
});

test('retries network failures and throws the final error after the retry budget', async () => {
  let calls = 0;
  const delays: number[] = [];
  await assert.rejects(
    requestProvider('https://provider.example/places', {}, {
      maxRetries: 2,
      baseDelayMs: 25,
      sleep: async delay => { delays.push(delay); },
      fetchImpl: async () => {
        calls++;
        throw new TypeError('network unavailable');
      },
    }),
    /network unavailable/,
  );
  assert.equal(calls, 3);
  assert.deepEqual(delays, [25, 50]);
});

test('aborts a provider request when its per-attempt timeout expires', async () => {
  await assert.rejects(
    requestProvider('https://provider.example/slow', {}, {
      timeoutMs: 5,
      maxRetries: 0,
      fetchImpl: async (_input, init) => await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
    }),
    /timed out/i,
  );
});

test('validates provider URLs and retry settings', async () => {
  await assert.rejects(requestProvider('file:///etc/passwd'), /HTTP or HTTPS/i);
  await assert.rejects(requestProvider('https://provider.example', {}, { maxRetries: -1 }), /settings are invalid/i);
  await assert.rejects(requestProvider('https://provider.example', {}, { timeoutMs: 0 }), /settings are invalid/i);
});


test('parses HTTP-date Retry-After values using the injected clock', async () => {
  const now = Date.parse('2027-01-01T00:00:00.000Z');
  const retryAt = new Date(now + 1500).toUTCString();
  const delays: number[] = [];
  let calls = 0;
  const response = await requestProvider('https://provider.example/places', {}, {
    maxRetries: 1,
    baseDelayMs: 100,
    maxDelayMs: 2000,
    now: () => now,
    sleep: async delay => { delays.push(delay); },
    fetchImpl: async () => {
      calls++;
      return calls === 1
        ? new Response('retry', { status: 503, headers: { 'retry-after': retryAt } })
        : new Response('ok', { status: 200 });
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(delays, [1000]);
});

test('a server far away has more than 250 ms to accept a connection', () => {
  assert.equal(getDefaultAutoSelectFamilyAttemptTimeout(), 2000);
});
