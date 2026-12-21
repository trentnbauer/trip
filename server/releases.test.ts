import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createReleases, releaseItems } from './releases.ts';
import { createHandler } from './app.ts';

const notes = "## What's Changed\n* Show the version and What's new by @someone in https://github.com/trentnbauer/trip/pull/240\n* Fix the **CrowdSec** stack by @someone in https://github.com/trentnbauer/trip/pull/239\n\n## New Contributors\n* @x made their first contribution in https://github.com/x\n\n**Full Changelog**: https://github.com/trentnbauer/trip/compare/v0.1.0...v0.2.0";
const list = [
  { tag_name: 'v0.2.0', name: 'v0.2.0', html_url: 'https://github.com/trentnbauer/trip/releases/v0.2.0', published_at: '2026-12-22T01:00:00Z', body: notes },
  { tag_name: 'v0.1.1', name: 'v0.1.1', html_url: 'https://github.com/trentnbauer/trip/releases/v0.1.1', published_at: '2026-12-21T01:00:00Z', body: '* A fix' },
  { tag_name: 'v0.1.0', name: 'v0.1.0', html_url: 'https://github.com/trentnbauer/trip/releases/v0.1.0', published_at: '2026-12-20T01:00:00Z', body: '' },
  { tag_name: 'v0.3.0-rc.1', name: 'rc', html_url: 'https://github.com/x', prerelease: true, body: '' },
];
const ok = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

test('release notes become plain lines: PR titles without authors, links or the contributors list', () => {
  assert.deepEqual(releaseItems(notes), ['Show the version and What\'s new', 'Fix the CrowdSec stack']);
  assert.deepEqual(releaseItems('* Pick versions with `TRIP_VER` by @someone in https://x'), ['Pick versions with TRIP_VER']);
  assert.deepEqual(releaseItems(''), []);
});

test('lists releases newer than the running version, and all of them', async () => {
  let calls = 0;
  const releases = createReleases('0.1.0', async () => { calls++; return ok(list)(); });
  const info = await releases('0.1.0');
  assert.equal(info.source, 'github');
  assert.deepEqual(info.releases.map(r => r.name), ['v0.2.0', 'v0.1.1']);
  assert.deepEqual(info.all.map(r => r.name), ['v0.2.0', 'v0.1.1', 'v0.1.0'], 'pre-releases are left out');
  assert.equal(info.all[0].date, '2026-12-22');
  assert.deepEqual((await releases('v0.2.0')).releases, []);
  assert.deepEqual((await releases('dev')).releases, [], 'a dev build never says it is behind');
  assert.equal(calls, 1, 'GitHub is asked at most once an hour');
});

test('GitHub unreachable or answering nonsense: no releases, no error', async () => {
  for (const get of [async () => { throw new Error('offline'); }, async () => new Response('{}', { status: 200 }), async () => new Response('', { status: 503 })]) {
    const info = await createReleases('0.1.0', get as typeof fetch)('0.1.0');
    assert.deepEqual(info, { current: '0.1.0', releases: [], all: [], source: 'none' });
  }
});

test('/api/releases answers with the running version', async t => {
  const server = createServer(createHandler({ releases: async current => ({ current, releases: [], all: [], source: 'none' }) })).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/releases`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).current, process.env.APP_VERSION || 'dev');
});
