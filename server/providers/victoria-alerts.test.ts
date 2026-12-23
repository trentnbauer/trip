import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readClosures, readEmergencies, VictoriaAlerts } from './victoria-alerts.ts';
import { area, closure, fire, warning } from './victoria-alerts.samples.ts';

const now = () => Date.parse('2026-12-23T11:30:00Z');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const feed = (...features: unknown[]) => ({ type: 'FeatureCollection', features });
const quiet = async <T>(run: () => Promise<T>): Promise<T> => { const warn = console.warn; console.warn = () => {}; try { return await run(); } finally { console.warn = warn; } };

test('reads VicEmergency warnings by their area, in its own words, with a link to the warning', () => {
  const { ok, alerts } = readEmergencies(feed(warning()), now());
  assert.equal(ok, true);
  assert.equal(alerts[0].kind, 'watch');
  assert.equal(alerts[0].title, 'Watch & Act · Grass Fire · Not Safe to Return');
  assert.equal(alerts[0].place, 'Dereel');
  assert.equal(alerts[0].url, 'https://emergency.vic.gov.au/respond/#!/warning/44139/moreinfo');
  assert.deepEqual(alerts[0].shapes.map(s => s.type), ['area'], 'the label point is not part of the area');
  const level = (category1: string) => readEmergencies(feed(warning({ category1 })), now()).alerts[0].kind;
  assert.deepEqual(['Emergency Warning', 'Watch and Act', 'Advice', 'Community Update', 'Something new'].map(level), ['emergency', 'watch', 'advice', 'info', 'info']);
});

test('lists fires and floods that are not over, and leaves the rest out', () => {
  const kinds = (...list: unknown[]) => readEmergencies(feed(...list), now()).alerts.map(a => a.kind + ' ' + a.within);
  assert.deepEqual(kinds(fire(), fire({ status: 'Under Control' }), fire({ category2: 'Grass Fire', status: 'Responding' })), ['fire 5000', 'fire 1000', 'fire 5000']);
  assert.deepEqual(kinds(fire({ category1: 'Flooding', category2: 'Flooding', status: 'Request For Assistance' })), ['flood 1000']);
  assert.deepEqual(kinds(fire({ status: 'Safe' }), fire({ status: 'Complete' }), fire({ category2: 'Building Fire' }), fire({ category2: 'Other' }),
    fire({ category1: 'Tree Down', category2: 'Tree Down' }), fire({ category1: 'Met', category2: 'Strong Wind' }), fire({ feedType: 'burn-area' }),
    warning({ cap: { category: 'Env', event: 'Dangerous Animal', eventCode: 'animalDanger' } })), []);
});

test('a feed that is empty, stopped or not a feed fails, and one bad warning makes the check incomplete', () => {
  for (const bad of [null, [], {}, { features: 'x' }, feed()]) assert.throws(() => readEmergencies(bad, now()));
  assert.throws(() => readEmergencies({ ...feed(fire()), properties: { lastUpdated: '2026-12-23T07:00:00Z' } }, now()), /hours/);
  assert.equal(readEmergencies({ ...feed(fire()), properties: { lastUpdated: '2026-12-23T11:20:00Z' } }, now()).ok, true);
  const broken = { ...warning(), geometry: { type: 'Polygon', coordinates: [[['a', 'b']]] } };
  const part = readEmergencies(feed(broken, fire()), now());
  assert.equal(part.ok, false);
  assert.equal(part.alerts.length, 1, 'what could be read is still shown');
  assert.equal(readEmergencies(feed({ ...fire(), geometry: null }), now()).ok, false);
});

test('reads closed roads, and flooded ones that are not closed', () => {
  const { ok, alerts } = readClosures([closure()]);
  assert.equal(ok, true);
  assert.equal(alerts[0].title, 'Road closed · Fire · Both directions');
  assert.equal(alerts[0].place, 'Colac-Ballarat Road, Enfield');
  const count = (p: object) => readClosures([closure(p)]).alerts.length;
  assert.equal(count({ impact: { impactType: 'Lanes closed' }, eventType: 'Flooding' }), 1);
  assert.equal(count({ impact: null, roadAccessType: 'Emergency services access only' }), 1);
  assert.equal(count({ impact: { impactType: 'Lanes closed' }, eventType: 'Crash' }), 0);
  assert.equal(count({ impact: { impactType: 'Lanes closed' }, eventType: 'Vehicle fire' }), 0);
  assert.equal(count({ status: 'Inactive' }), 0);
  assert.equal(count({ eventLocationStatus: 'Reopened' }), 0);
  assert.equal(readClosures([{ ...closure(), geometry: null }]).ok, false);
});

test('reads every page of closures with the key, keeps the answer 5 minutes and asks nothing about roads without a key', async () => {
  let at = now();
  const asked: Array<{ url: string; key: string | null }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push({ url: String(url), key: new Headers(init.headers).get('KeyId') });
    return String(url).includes('osom') ? json(feed(fire())) : json({ meta: { total_pages: 2 }, data: feed(closure({ impactId: String(asked.length) })) });
  }) as typeof fetch;
  const alerts = new VictoriaAlerts({ roadsKey: 'k'.repeat(5), fetchImpl, now: () => at });
  const [first] = await Promise.all([alerts.check(), alerts.check()]);
  assert.equal(first.roads?.alerts.length, 2);
  assert.equal(asked.length, 3);
  assert.ok(asked.every(a => a.url.includes('osom') === (a.key === null)), 'the key goes to the roads feed only');
  at += 4 * 60_000; await alerts.check(); assert.equal(asked.length, 3);
  at += 2 * 60_000; await alerts.check(); assert.equal(asked.length, 6);
  assert.equal((await new VictoriaAlerts({ fetchImpl, now }).check()).roads, undefined);
});

test('a feed that fails is never an empty answer, and is asked again after a minute', () => quiet(async () => {
  let at = now(), calls = 0;
  const fetchImpl = (async (url: string) => { if (String(url).includes('osom')) { calls++; return json({}, 500); } return json({ data: feed() }); }) as typeof fetch;
  const alerts = new VictoriaAlerts({ roadsKey: 'k', fetchImpl, now: () => at });
  const checks = await alerts.check();
  assert.equal(checks.emergency.ok, false);
  assert.equal(checks.roads?.ok, false, 'an answer that does not say how long it is may be cut short');
  await alerts.check(); assert.equal(calls, 1);
  at += 61_000; await alerts.check(); assert.equal(calls, 2);
  const huge = await new VictoriaAlerts({ roadsKey: 'k', now, fetchImpl: (async () => json({ meta: { total_pages: 99 }, data: feed() })) as typeof fetch }).check();
  assert.equal(huge.roads?.ok, false);
  assert.ok(area.length);
}));
