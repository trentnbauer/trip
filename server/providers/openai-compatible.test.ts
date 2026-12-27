import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiItineraryRequest } from './contracts.ts';
import { DEFAULT_TRIP_PREFERENCES } from '../trips/model.ts';
import {
  AiSuggestionValidationError,
  OpenAICompatibleItineraryProvider,
  ProviderHttpError,
  parseAnswer,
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
    preferences: DEFAULT_TRIP_PREFERENCES,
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
  assert.ok(requestBody.messages[0].content.includes('dailyDrivingTargetMinutes'));
  assert.ok(requestBody.messages[0].content.includes('lunch or dinner candidates'));
  assert.ok(requestBody.messages[0].content.includes('geographically coherent'));
  assert.ok(requestBody.messages[0].content.includes('suitable accommodation candidate as the final stop of a day'));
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


test('caches only validated suggestions and expires them at the configured TTL', async () => {
  const { MemoryProviderCache } = await import('./cache.ts');
  let now = 1000;
  let calls = 0;
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    cache: new MemoryProviderCache({ now: () => now }),
    cacheTtlMs: 500,
    fetchImpl: async () => {
      calls++;
      return completion(JSON.stringify(suggestion));
    },
  });

  const first = await provider.suggest(request);
  const cached = await provider.suggest(request);
  assert.equal(calls, 1);
  assert.deepEqual(cached, first);
  assert.ok(first.metadata.expiresAt);

  now += 501;
  await provider.suggest(request);
  assert.equal(calls, 2);
});

test('does not cache invalid AI output', async () => {
  const { MemoryProviderCache } = await import('./cache.ts');
  let calls = 0;
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    cache: new MemoryProviderCache(),
    fetchImpl: async () => {
      calls++;
      const output = calls === 1
        ? { days: [{ dayNumber: 1, placeIds: ['invented'] }], warnings: [] }
        : suggestion;
      return completion(JSON.stringify(output));
    },
  });
  await assert.rejects(provider.suggest(request), AiSuggestionValidationError);
  const valid = await provider.suggest(request);
  assert.deepEqual(valid.data, suggestion);
  assert.equal(calls, 2);
});

test('uses the shared request executor and only retries AI POSTs when explicitly enabled', async () => {
  let calls = 0;
  const noRetry = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    requestOptions: { maxRetries: 2 },
    fetchImpl: async () => {
      calls++;
      return new Response('unavailable', { status: 503 });
    },
  });
  await assert.rejects(noRetry.suggest(request), ProviderHttpError);
  assert.equal(calls, 1);

  calls = 0;
  const retry = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    requestOptions: { maxRetries: 1, allowUnsafeMethodRetries: true, sleep: async () => undefined },
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? new Response('retry', { status: 503 }) : completion(JSON.stringify(suggestion));
    },
  });
  assert.deepEqual((await retry.suggest(request)).data, suggestion);
  assert.equal(calls, 2);
});

test('applies the configured provider request timeout', async () => {
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    requestOptions: { timeoutMs: 5, maxRetries: 0 },
    fetchImpl: async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }),
  });
  await assert.rejects(provider.suggest(request), /timed out/i);
});

test('requires a cache when a cache TTL is configured', () => {
  assert.throws(() => new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://llm.example/v1',
    model: 'example-model',
    cacheTtlMs: 1000,
  }), /cache is required/i);
});

test('a trip brief is checked before it is used', async () => {
  const { parseTripBrief } = await import('./openai-compatible.ts');
  assert.deepEqual(parseTripBrief({ name: ' Coast ', destination: 'Lorne', days: 3, returnToStart: false }), { name: 'Coast', destination: 'Lorne', days: 3, returnToStart: false, start: '', roads: 'any', visit: ['Lorne'], kinds: [], differentWayBack: false, where: '' });
  assert.deepEqual(parseTripBrief({ name: 'High Country', destination: 'Dargo VIC', days: 4, returnToStart: false, start: ' Mansfield VIC ', roads: 'unsealed' }),
    { name: 'High Country', destination: 'Dargo VIC', days: 4, returnToStart: false, start: 'Mansfield VIC', roads: 'unsealed', visit: ['Dargo VIC'], kinds: [], differentWayBack: false, where: '' });
  const asked = parseTripBrief({ name: 'a', destination: 'Bendigo', days: 1, returnToStart: true, visit: ['Bendigo', 7, ' Maldon ', 'Castlemaine', 'Kyneton'], kinds: ['photography', 'castles'], differentWayBack: true, stayMinutes: 150, where: 'back' });
  assert.deepEqual([asked.visit, asked.kinds, asked.differentWayBack, asked.stayMinutes, asked.where], [['Bendigo', 'Maldon', 'Castlemaine'], ['photography'], true, 150, 'back']);
  assert.equal('stayMinutes' in parseTripBrief({ name: 'a', destination: 'b', days: 1, returnToStart: true, stayMinutes: 5000 }), false);
  assert.equal(parseTripBrief({ name: 'a', destination: '', days: 1, returnToStart: true, roads: 'mud' }).roads, 'any');
  const north = { name: 'North', days: 1, returnToStart: true };
  assert.equal(parseTripBrief({ ...north, destination: '', heading: 'North-East' }).heading, 'northeast');
  assert.equal('heading' in parseTripBrief({ ...north, destination: '', heading: 'up' }), false);
  const timed = (more: object) => parseTripBrief({ ...north, destination: '', heading: 'north', ...more }).driving;
  assert.deepEqual(timed({ driveMinutes: 180, drivePer: 'out' }), { minutes: 180, per: 'out' });
  assert.deepEqual(timed({ driveMinutes: 240, drivePer: 'day' }), { minutes: 240, per: 'day' });
  assert.deepEqual(timed({ driveMinutes: 90, drivePer: 'week' }), { minutes: 90, per: 'out' });
  for (const driveMinutes of [0, 5000, '3 hours', undefined]) assert.equal(timed({ driveMinutes }), undefined);
  const misplaced = parseTripBrief({ ...north, destination: 'North', visit: ['north'] });
  assert.deepEqual([misplaced.heading, misplaced.destination, misplaced.visit], ['north', '', []], 'a direction is never looked up as a place');
  for (const bad of [null, { name: '', destination: '', days: 1, returnToStart: true }, { name: 'a', destination: '', days: 0, returnToStart: true }, { name: 'a', destination: '', days: 31, returnToStart: true }, { name: 'a', destination: '', days: 1.5, returnToStart: true }, { name: 'a', destination: '', days: 2, returnToStart: 'yes' }])
    assert.throws(() => parseTripBrief(bad));
});

test('the AI is asked for places it knows itself, and only usable ones are kept', async () => {
  let sent: { messages: Array<{ content: string }> } | undefined;
  const provider = new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: 'm', fetchImpl: async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ places: [
      { name: ' Mount Alexander Lookout ', town: 'Harcourt, Victoria', category: 'scenic_lookout', latitude: 1 },
      { name: '', town: 'Nowhere', category: 'photography' }, { name: 'Odd kind', town: '', category: 'castle' }, 'text',
    ] }) } }] }));
  } });
  const here = { label: 'Ballarat', latitude: -37.5, longitude: 143.8 };
  const ideas = await provider.ideas({ request: 'scenic stops', start: here, end: here, goingTo: ['Bendigo'], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 });
  assert.deepEqual(ideas, [{ name: 'Mount Alexander Lookout', town: 'Harcourt, Victoria', category: 'scenic_lookout' }]);
  assert.match(sent!.messages[1].content, /scenic stops/);
});

test('an answer cut off halfway, or wrapped in other text, still gives what it finished', () => {
  const whole = { places: [{ name: 'A "b" {', town: 'T' }, { name: 'C', town: 'D' }] }, text = JSON.stringify(whole);
  assert.deepEqual(parseAnswer('<think>{hmm}</think>Here you are:\n```json\n' + text + '\n```\nEnjoy {it}'), whole);
  assert.deepEqual(parseAnswer(text.slice(0, text.indexOf('"C"') + 3)), { places: [whole.places[0], { name: 'C' }] });
  assert.deepEqual(parseAnswer('{"days":[{"dayNumber":1,"placeIds":["a","b'), { days: [{ dayNumber: 1, placeIds: ['a'] }] });
  assert.throws(() => parseAnswer('Sorry, no.'));
  assert.throws(() => parseAnswer('{"days'));
});

test('one slip in a plan does not lose the rest of it', async () => {
  const provider = new OpenAICompatibleItineraryProvider({
    baseUrl: 'http://localhost:11434/v1', model: 'local-model',
    fetchImpl: async () => completion(JSON.stringify({ note: 'hi', days: [{ dayNumber: 1, title: 'Day', placeIds: ['place-1', 'made-up', 'place-1'] }, { dayNumber: 9, placeIds: [] }, { placeIds: 'none' }] })),
  });
  assert.deepEqual((await provider.suggest(request)).data, suggestion);
});

test('a model that refuses a temperature is asked without one, and from then on straight away', async () => {
  const sent: boolean[] = [];
  const provider = new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: 'm', requestOptions: { maxRetries: 0 }, fetchImpl: async (_, init) => {
    const refused = 'temperature' in JSON.parse(String(init?.body)); sent.push(refused);
    return refused ? new Response('{}', { status: 400 }) : new Response(JSON.stringify({ choices: [{ message: { content: '{"places":[{"name":"Mill","town":"Town","category":"attraction"}]}' } }] }));
  } });
  const here = { label: 'Here', latitude: -37, longitude: 144 };
  const ask = () => provider.ideas({ start: here, end: here, goingTo: [], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 });
  assert.equal((await ask())[0].name, 'Mill');
  await ask();
  assert.deepEqual(sent, [true, false, false]);
});

test('the next model is asked when one is busy or silent, and goes first for a while', async () => {
  const asked: string[] = [], here = { label: 'Here', latitude: -37, longitude: 144 };
  const make = (first: () => Response) => new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: 'one, two', fetchImpl: async (_, init) => {
    const { model } = JSON.parse(String(init?.body)); asked.push(model);
    return model === 'one' ? first() : completion('{"places":[{"name":"Mill","town":"Town","category":"attraction"}]}');
  } });
  const ask = (provider: OpenAICompatibleItineraryProvider) => provider.ideas({ start: here, end: here, goingTo: [], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 });
  for (const first of [() => new Response('busy', { status: 503 }), () => { throw new DOMException('Provider request timed out.', 'TimeoutError'); }]) {
    const provider = make(first); asked.length = 0;
    assert.equal((await ask(provider))[0].name, 'Mill');
    await ask(provider);
    assert.deepEqual(asked, ['one', 'two', 'two']);
  }
  // A refused key is the same for every model.
  asked.length = 0;
  await assert.rejects(ask(make(() => new Response('no', { status: 401 }))), ProviderHttpError);
  assert.deepEqual(asked, ['one']);
  // Another service may still answer then, and each gets only its own key.
  const sent: string[] = [], keys = [randomUUID(), randomUUID()];
  const both = new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: 'one, two', apiKey: keys[0], others: [{ baseUrl: 'https://other.example/v1', model: 'three', apiKey: keys[1] }], fetchImpl: async (url, init) => {
    const key = new Headers(init?.headers).get('authorization')!.slice(7);
    sent.push(new URL(String(url)).host + ' ' + JSON.parse(String(init?.body)).model + ' ' + keys.indexOf(key));
    return key === keys[0] ? new Response('no', { status: 401 }) : completion('{"places":[{"name":"Mill","town":"Town","category":"attraction"}]}');
  } });
  assert.equal((await ask(both))[0].name, 'Mill');
  assert.deepEqual(sent, ['ai.example one 0', 'other.example three 1']);
  assert.throws(() => new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: ' , ' }), /model is required/);
});

test('two services asked at once each hand over their places as they answer, the same place once, and one can fail', async () => {
  const here = { label: 'Here', latitude: -37, longitude: 144 }, places = (...items: Array<[string, string]>) => completion(JSON.stringify({ places: items.map(([name, town]) => ({ name, town, category: 'attraction' })) }));
  const input = { start: here, end: here, goingTo: [], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 };
  const asked: string[] = [];
  const make = (cloud: () => Response | Promise<Response>, local: () => Response | Promise<Response>, always = true) => new OpenAICompatibleItineraryProvider({
    baseUrl: 'https://ai.example/v1', model: 'cloud', apiKey: randomUUID(), others: [{ baseUrl: 'http://192.168.1.20:11434/v1', model: 'local', always }],
    fetchImpl: async (url, init) => {
      const atHome = String(url) === 'http://192.168.1.20:11434/v1/chat/completions';
      asked.push(atHome ? 'local' : 'cloud');
      if (atHome) assert.equal(new Headers(init?.headers).has('authorization'), false, 'no key is sent to a service without one');
      return atHome ? local() : cloud();
    },
  });
  let answer!: (response: Response) => void;
  const slow = new Promise<Response>(resolve => { answer = resolve; }), some: string[][] = [];
  const all = make(() => places(['Mill', 'Town, Victoria'], ['Lookout', 'Town']), () => slow).ideas(input, ideas => {
    some.push(ideas.map(idea => idea.name + ' ' + idea.town));
    // The local one only answers once the first one's places have been handed over.
    if (some.length === 1) answer(places(['mill', 'Town, VIC'], ['Lookout', 'Elsewhere'], ['Cave', 'Town']));
  });
  assert.deepEqual((await all).map(idea => idea.name), ['Mill', 'Lookout', 'Lookout', 'Cave']);
  assert.deepEqual(some, [['Mill Town, Victoria', 'Lookout Town'], ['Lookout Elsewhere', 'Cave Town']]);

  const busy = () => new Response('busy', { status: 503 }), mill = () => places(['Mill', 'Town']);
  assert.equal((await make(busy, mill).ideas(input)).length, 1);
  assert.equal((await make(mill, () => { throw new TypeError('fetch failed'); }).ideas(input)).length, 1);
  await assert.rejects(make(busy, () => { throw new TypeError('fetch failed'); }).ideas(input), ProviderHttpError);
  // As a backup it is left alone while the first one answers.
  asked.length = 0;
  await make(mill, mill, false).ideas(input);
  assert.deepEqual(asked, ['cloud']);
});

test('the second of two services asked at once gets longer to answer than the first', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const here = { label: 'Here', latitude: -37, longitude: 144 }, cut: string[] = [];
  const provider = new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: 'cloud', others: [{ baseUrl: 'http://192.168.1.20:11434/v1', model: 'local', always: true }], fetchImpl: (_, init) => new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => { cut.push(JSON.parse(String(init!.body)).model); reject(init!.signal!.reason); });
  }) });
  const ideas = assert.rejects(provider.ideas({ start: here, end: here, goingTo: [], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 }), { name: 'TimeoutError' });
  t.mock.timers.tick(60_000); assert.deepEqual(cut, ['cloud']);
  t.mock.timers.tick(59_000); assert.deepEqual(cut, ['cloud']);
  t.mock.timers.tick(1_000); assert.deepEqual(cut, ['cloud', 'local']);
  await ideas;
  // As a backup too, also while the first one is asked last because it was busy.
  const asked: string[] = [], backup = new OpenAICompatibleItineraryProvider({ baseUrl: 'https://ai.example/v1', model: 'cloud', others: [{ baseUrl: 'http://192.168.1.20:11434/v1', model: 'local' }], fetchImpl: (_, init) => {
    const { model } = JSON.parse(String(init!.body)); asked.push(model);
    return model === 'cloud' ? Promise.resolve(new Response('busy', { status: 503 })) : new Promise((resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
      setTimeout(() => resolve(completion('{"places":[]}')), 100_000);
    });
  } });
  for (let i = 1; i <= 2; i++) {
    const answer = backup.ideas({ start: here, end: here, goingTo: [], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 });
    while (asked.length < 1 + i) await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(100_000);
    assert.deepEqual(await answer, []);
  }
  assert.deepEqual(asked, ['cloud', 'local', 'local']);
});

test('of several services, backups follow the first one in turn and the ones always asked are asked beside it', async () => {
  const here = { label: 'Here', latitude: -37, longitude: 144 }, asked: string[] = [];
  const at = (model: string, always?: boolean) => ({ baseUrl: 'https://' + model + '.example/v1', model, always });
  const provider = new OpenAICompatibleItineraryProvider({ ...at('one'), others: [at('two'), at('three', true), at('four')], fetchImpl: async url => {
    const model = new URL(String(url)).hostname.split('.')[0]; asked.push(model);
    return model === 'one' || model === 'two' ? new Response('busy', { status: 503 }) : completion(JSON.stringify({ places: [{ name: model, town: 'Town', category: 'attraction' }] }));
  } });
  assert.equal(provider.asksAtOnce, 2);
  const ideas = await provider.ideas({ start: here, end: here, goingTo: [], alreadyOnTrip: [], near: [], kinds: [], interests: [], exclusions: [], days: 1 });
  assert.deepEqual(ideas.map(idea => idea.name).sort(), ['four', 'three']);
  assert.deepEqual(asked.filter(model => model !== 'three'), ['one', 'two', 'four']);
  assert.equal(asked.length, 4);
});
