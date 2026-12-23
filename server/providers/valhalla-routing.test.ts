import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValhallaRoutingProvider } from './valhalla-routing.ts';
import { UnsupportedProviderCapabilityError } from './contracts.ts';
import { createProvidersFromEnv } from './config.ts';
import type { Location } from '../trips/model.ts';

const from: Location = { label: 'Lorne', latitude: -38.541, longitude: 143.975 };
const to: Location = { label: 'Forrest', latitude: -38.522, longitude: 143.713 };
const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const tolled = (toll: boolean) => [{ steps: [{ distance: 500, intersections: toll ? [{ classes: ['toll'] }] : [{}], maneuver: { type: 'depart', location: [143.9, -38.5] }, name: 'A' }] }];
const ok = (toll = false) => json({ code: 'Ok', routes: [{ distance: 51100, duration: 3000, geometry: 'abc', legs: tolled(toll) }] });
/** Records what each request asked of the auto costing, and answers with the given replies in turn. */
function valhalla(...replies: Array<() => Response>) {
  const asked: Array<Record<string, unknown>> = [];
  const provider = new ValhallaRoutingProvider({ baseUrl: 'https://valhalla.example/v', request: { maxRetries: 0, fetchImpl: async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/v/route');
    const body = JSON.parse(url.searchParams.get('json')!);
    assert.equal(body.format, 'osrm');
    asked.push(body.costing_options.auto);
    return replies[Math.min(asked.length - 1, replies.length - 1)]();
  } } });
  return { provider, asked };
}

test('Valhalla leaves out unpaved roads for "Sealed roads only" and reads its OSRM-format answer', async () => {
  const { provider, asked } = valhalla(() => ok());
  const result = await provider.route(from, to, { avoidTolls: false, roadSurface: 'sealed_only' });
  assert.deepEqual(asked, [{ exclude_unpaved: true }]);
  assert.equal(result.data.distanceMetres, 51100);
  assert.equal(result.data.provider, 'valhalla');
  assert.equal(result.data.tollMetres, 0);
});

test('"Sealed only" with no sealed way fails rather than taking gravel; "Prefer sealed" then takes any road', async () => {
  const noRoute = () => json({ error_code: 442, error: 'No path could be found for input' }, 400);
  await assert.rejects(valhalla(noRoute, () => ok()).provider.route(from, to, { avoidTolls: false, roadSurface: 'sealed_only' }), /HTTP 400/);
  const { provider, asked } = valhalla(noRoute, () => ok());
  await provider.route(from, to, { avoidTolls: false, roadSurface: 'sealed_preferred' });
  assert.deepEqual(asked, [{ exclude_unpaved: true }, {}]);
});

test('tolls count as avoided only when the server allowed the exclusion or no tolled section is left', async () => {
  const refused = (toll: boolean) => () => json({ code: 'Ok', warnings: [{ code: 208, text: 'Hard exclusions are not allowed on this server' }], routes: [{ distance: 1, duration: 1, geometry: 'abc', legs: tolled(toll) }] });
  const options = { avoidTolls: true, roadSurface: 'any' as const };
  const allowed = valhalla(() => ok());
  await allowed.provider.route(from, to, options);
  assert.deepEqual(allowed.asked, [{ exclude_tolls: true, use_tolls: 0 }]);
  assert.equal((await valhalla(refused(false)).provider.route(from, to, options)).data.tollMetres, 0);
  await assert.rejects(valhalla(refused(true)).provider.route(from, to, options), UnsupportedProviderCapabilityError);
});

test('Valhalla servers are asked before OSRM ones, which take over when Valhalla does not answer', async () => {
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input)); asked.push(url.host);
    if (url.host === 'valhalla.example') throw new TypeError('fetch failed');
    return ok();
  }) as typeof fetch;
  try {
    const { routing } = createProvidersFromEnv({ VALHALLA_BASE_URL: 'https://valhalla.example', OSRM_BASE_URL: 'https://osrm.example' });
    await routing!.route(from, to, { avoidTolls: false, roadSurface: 'any' });
    assert.deepEqual([...new Set(asked)], ['valhalla.example', 'osrm.example']);
  } finally { globalThis.fetch = realFetch; }
});

test('"Prefer unsealed" does not leave unpaved roads out', async () => {
  const { provider, asked } = valhalla(() => ok());
  await provider.route(from, to, { avoidTolls: false, roadSurface: 'unsealed_preferred' });
  assert.deepEqual(asked, [{}]);
});

test('each Valhalla alternative says how much of it is tolled', async () => {
  const route = (toll: boolean) => ({ distance: 500, duration: 60, geometry: 'abc', legs: tolled(toll) });
  const { provider } = valhalla(() => json({ code: 'Ok', routes: [route(true), route(false)] }));
  const result = await provider.routeAlternatives(from, to, { avoidTolls: false, roadSurface: 'any' }, 2);
  assert.deepEqual(result.data.map(r => r.tollMetres), [500, 0]);
});

test('Valhalla gives drive times between every two points, on sealed roads first', async () => {
  const asked: any[] = [];
  const cells = (missing: boolean) => json({ sources_to_targets: [[{ time: 0 }, { time: missing ? null : 60 }], [{ time: 90 }, { time: 0 }]] });
  const provider = new ValhallaRoutingProvider({ baseUrl: 'https://valhalla.example/v', request: { maxRetries: 0, fetchImpl: async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/v/sources_to_targets');
    asked.push(JSON.parse(url.searchParams.get('json')!));
    return cells(!!asked.at(-1).costing_options.auto.exclude_unpaved);
  } } });
  assert.deepEqual((await provider.durations([from, to], { avoidTolls: true, roadSurface: 'sealed_preferred' })).data, [[0, 60], [90, 0]]);
  assert.deepEqual(asked.map(body => body.costing_options.auto), [{ exclude_unpaved: true, exclude_tolls: true, use_tolls: 0 }, { exclude_tolls: true, use_tolls: 0 }]);
  assert.deepEqual(asked[0].sources, [{ lat: from.latitude, lon: from.longitude }, { lat: to.latitude, lon: to.longitude }]);
  assert.deepEqual(asked[0].targets, asked[0].sources);
  await assert.rejects(provider.durations([from, to], { avoidTolls: false, roadSurface: 'sealed_only' }), /every pair/);
});
