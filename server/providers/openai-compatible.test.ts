import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiItineraryRequest } from './contracts.ts';
import {
  AiSuggestionValidationError,
  OpenAICompatibleItineraryProvider,
  ProviderHttpError,
} from './openai-compatible.ts';

const location = { label: 'Example', latitude: -37.8, longitude: 144.9 };
const candidate = (id: string) => ({
  placeId: id,
  place: {
    id, name: `Example ${id}`, category: 'attraction' as const, location,
    source: { provider: 'example-places', providerPlaceId: id },
  },
});
const request: AiItineraryRequest = {
  trip: {
    startDate: '2027-03-12',
    endDate: '2027-03-13',
    startLocation: location,
    preferences: {
      dailyDrivingTargetMinutes: 180,
      dailyDrivingMaxMinutes: 300,
      roadSurface: 'sealed_preferred',
      interests: [],
      avoidTolls: false,
      mealWindows: { lunch: { start: '11:30', end: '14:00' }, dinner: { start: '17:00', end: '20:00' } },
    },
  },
  candidates: [candidate('place-1'), candidate('place-2')],
  requiredPlaceIds: ['place-1'],
  lockedStops: [{ placeId: 'place-2', dayNumber: 2, order: 1 }],
};
const suggestion = {
  days: [
    { dayNumber: 1, placeIds: ['place-1'] },
    { dayNumber: 2, placeIds: ['place-2'] },
  ],
  warnings: [],
};

const completion = (content: string) => new Response(JSON.stringify({
  choices: [{ message: { role: 'assistant', content } }],
}), { status: 200, headers: { 'content-type': 'application/json' } });

test('sends the candidate-only request and returns a validated provider response', async () => {
  let requestedUrl = '';
  let requestBody: any;
  let authorization = '';
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    apiKey: 'test-secret',
    providerName: 'local-llm',
    fetchImpl: async (url, init) => {
      requestedUrl = String(url);
      requestBody = JSON.parse(String(init?.body));
      authorization = new Headers(init?.headers).get('authorization') ?? '';
      return completion(JSON.stringify(suggestion));
    },
  });

  const result = await provider.suggest(request);
  assert.equal(requestedUrl, 'https://llm.example/v1/chat/completions');
  assert.equal(authorization, 'Bearer test-secret');
  assert.equal(requestBody.model, 'example-model');
  assert.deepEqual(requestBody.response_format, { type: 'json_object' });
  assert.equal(requestBody.messages[0].role, 'system');
  assert.ok(requestBody.messages[0].content.includes('Never invent place IDs'));
  const sentRequest = JSON.parse(requestBody.messages[1].content);
  assert.deepEqual(sentRequest.candidates.map((item: { placeId: string }) => item.placeId), ['place-1', 'place-2']);
  assert.deepEqual(sentRequest.lockedStops, [{ placeId: 'place-2', dayNumber: 2, order: 1 }]);
  assert.deepEqual(result.data, suggestion);
  assert.equal(result.metadata.provider, 'local-llm');
  assert.ok(!Number.isNaN(Date.parse(result.metadata.retrievedAt)));
});

test('rejects hallucinated place IDs returned by the model', async () => {
  const invalid = { days: [{ dayNumber: 1, placeIds: ['made-up-place'] }], warnings: [] };
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'http://localhost:11434/v1',
    model: 'local-model',
    fetchImpl: async () => completion(JSON.stringify(invalid)),
  });
  await assert.rejects(provider.suggest(request), error => {
    assert.ok(error instanceof AiSuggestionValidationError);
    assert.ok(error.issues.some(issue => issue.message.includes('real place candidate')));
    return true;
  });
});

test('reports provider HTTP errors without exposing response bodies', async () => {
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    fetchImpl: async () => new Response('private provider response', { status: 503 }),
  });
  await assert.rejects(provider.suggest(request), error => {
    assert.ok(error instanceof ProviderHttpError);
    assert.equal(error.status, 503);
    assert.ok(!error.message.includes('private provider response'));
    return true;
  });
});

test('rejects malformed completion envelopes and malformed itinerary JSON', async () => {
  const malformedEnvelope = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    fetchImpl: async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }),
  });
  await assert.rejects(malformedEnvelope.suggest(request), /did not contain a chat completion message/i);

  const malformedContent = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    fetchImpl: async () => completion('not-json'),
  });
  await assert.rejects(malformedContent.suggest(request), /invalid JSON itinerary content/i);
});

test('supports local endpoints without API keys and validates configuration', async () => {
  let authorization: string | null = 'unexpected';
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'http://localhost:11434/v1/',
    model: 'local-model',
    fetchImpl: async (_url, init) => {
      authorization = new Headers(init?.headers).get('authorization');
      return completion(JSON.stringify(suggestion));
    },
  });
  await provider.suggest(request);
  assert.equal(authorization, null);

  assert.throws(() => new OpenAICompatibleItineraryProvider({ baseUrl: 'file:///tmp', model: 'model' }), /HTTP or HTTPS/i);
  assert.throws(() => new OpenAICompatibleItineraryProvider({ baseUrl: 'https://llm.example/v1', model: ' ' }), /model is required/i);
});
