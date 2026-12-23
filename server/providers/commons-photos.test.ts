import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommonsPhotosProvider, parseCommonsPhotos } from './commons-photos.ts';
import { openSavedChecks } from './saved-checks.ts';

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
// Shaped like a real answer for Hanging Rock, Victoria (December 2026).
const page = (index: number, title: string, info: Record<string, unknown> = {}) => ({
  ns: 6, title: 'File:' + title, index,
  imageinfo: [{
    thumburl: 'https://thumb.wikimedia.org/' + index + '/330px.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:' + index,
    extmetadata: { Artist: { value: '<a href="//example.org">Sam &amp; Lee</a>' }, LicenseShortName: { value: 'CC BY-SA 2.0' } }, ...info,
  }],
});
const answer = (...pages: unknown[]) => ({ batchcomplete: true, query: { pages } });
const at = { latitude: -37.33, longitude: 144.595 };

test('photos titled after the place come first, and ones that only mention it are left out', () => {
  const photos = parseCommonsPhotos(answer(page(3, 'Cockatoo -Hanging Rock, Victoria.jpg'), page(2, '1960 Triumph Roadster.jpg'), page(4, 'Hanging Rock, Victoria.jpg')), 'Hanging Rock');
  assert.deepEqual(photos.map(photo => photo.title), ['Hanging Rock, Victoria', 'Cockatoo -Hanging Rock, Victoria']);
  assert.equal(photos[0].author, 'Sam & Lee');
  assert.equal(photos[0].license, 'CC BY-SA 2.0');
});

test('with no photo titled after the place, ones that mention it are used, three at most', () => {
  const photos = parseCommonsPhotos(answer(...[4, 3, 2, 1].map(n => page(n, 'Bendigo ' + n + '.jpg'))), 'Sacred Heart Cathedral');
  assert.deepEqual(photos.map(photo => photo.title), ['Bendigo 1', 'Bendigo 2', 'Bendigo 3']);
});

test('photos without a licence or from another address are left out, and odd answers give none', () => {
  const evil = ['javascript:alert(1)', 'http://thumb.wikimedia.org/a.jpg', 'https://wikimedia.org.example/a.jpg', undefined];
  assert.deepEqual(parseCommonsPhotos(answer(page(1, 'Rock.jpg', { extmetadata: {} }), ...evil.map(thumburl => page(2, 'Rock.jpg', { thumburl })), page(3, 'Rock.jpg', { descriptionurl: 'javascript:alert(1)' }), null, { title: 'x' }), 'Rock'), []);
  for (const odd of [null, [], 'text', { query: { pages: {} } }, { batchcomplete: true }]) assert.deepEqual(parseCommonsPhotos(odd, 'Rock'), []);
});

test('asks Commons who took what near the place, says who is asking, and remembers the answer', async () => {
  const requests: Array<{ url: URL; agent: string | null }> = [];
  const provider = new CommonsPhotosProvider({ userAgent: 'trip test', request: { fetchImpl: async (url, init) => { requests.push({ url: new URL(String(url)), agent: new Headers(init?.headers).get('user-agent') }); return json(answer(page(1, 'Rock.jpg'))); } } });
  assert.equal((await provider.photos('The "Rock" -intitle:x', at)).data.length, 1);
  await provider.photos('The "Rock" -intitle:x', at);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].agent, 'Trip/dev (https://github.com/trentnbauer/trip; trip test)');
  assert.equal(requests[0].url.searchParams.get('gsrsearch'), '"The Rock -intitle:x" filetype:bitmap nearcoord:5km,-37.330,144.595');
});

test('a busy answer is asked again, then reported as a failure and not remembered as "no photos"', async () => {
  let calls = 0, busyFor = 1;
  const provider = new CommonsPhotosProvider({ userAgent: 'trip test', request: { sleep: async () => {}, fetchImpl: async () => ++calls <= busyFor ? json({ error: { code: 'cirrussearch-too-busy-error' } }) : json(answer(page(1, 'Rock.jpg'))) } });
  assert.equal((await provider.photos('Rock', at)).data.length, 1);
  calls = 0; busyFor = 3;
  await assert.rejects(provider.photos('Other rock', at), /too-busy/);
  assert.equal(calls, 3);
  assert.equal((await provider.photos('Other rock', at)).data.length, 1);
});

test('asked to slow down, it waits as long as Wikimedia says before asking again', async () => {
  const waits: number[] = [], answers = [new Response('', { status: 429, headers: { 'retry-after': '12' } }), new Response('', { status: 429 }), json(answer(page(1, 'Rock.jpg')))];
  const provider = new CommonsPhotosProvider({ userAgent: 'trip test', request: { sleep: async ms => { waits.push(ms); }, fetchImpl: async () => answers.shift()! } });
  assert.equal((await provider.photos('Rock', at)).data.length, 1);
  assert.deepEqual(waits, [12_000, 10_000]);
});

test('photos found once are kept across a restart, also when there are none, but not a failure', async () => {
  const saved = openSavedChecks(':memory:')!;
  let requests = 0, down = true;
  const start = () => new CommonsPhotosProvider({ userAgent: 'trip test', saved, request: { maxRetries: 0, fetchImpl: async url => {
    requests++;
    return down ? json({}, 400) : json(answer(...(String(url).includes('Rock') ? [page(1, 'Rock.jpg')] : [])));
  } } });
  await assert.rejects(start().photos('Rock', at));
  down = false;
  const first = await start().photos('Rock', at);
  await start().photos('Nowhere', at);
  assert.equal(requests, 3);
  assert.deepEqual(await start().photos('Rock', at), first);
  assert.deepEqual((await start().photos('Nowhere', at)).data, []);
  assert.equal(requests, 3);
  saved.close();
});
