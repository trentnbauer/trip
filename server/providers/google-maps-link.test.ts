import assert from 'node:assert/strict';
import { test } from 'node:test';
import { locatePlaces, parseMapsUrl, positionFromId, readMapsLink } from './google-maps-link.ts';
import type { GeocodingProvider } from './contracts.ts';

const parse = (url: string) => parseMapsUrl(new URL(url));
const at = (latitude: number, longitude: number) => ({ latitude, longitude });

test('a place link gives the place where its pin is, not where the map was looking', () => {
  assert.deepEqual(parse('https://www.google.com/maps/place/Split+Point+Lighthouse/@-38.4,144.0,12z/data=!3m1!4b1!4m6!3m5!1s0x6ad4:0x1!8m2!3d-38.4682!4d144.1046!16s%2Fm%2F0abc?entry=ttu'),
    { kind: 'places', places: [{ name: 'Split Point Lighthouse', at: at(-38.4682, 144.1046) }] });
  assert.deepEqual(parse('https://www.google.com.au/maps/place/38%C2%B028\'05.5%22S+144%C2%B006\'16.6%22E/@-38.4,144.1,17z/data=!4m4!3m3!8m2!3d-38.4682!4d144.1046'),
    { kind: 'places', places: [{ name: '', at: at(-38.4682, 144.1046) }] }, 'a dropped pin has no name');
  assert.deepEqual(parse('https://maps.google.com/maps?q=Pier+Cafe,+1+Beach+Rd,+Torquay+VIC+3228&ftid=nonsense&entry=gps'),
    { kind: 'places', places: [{ name: 'Pier Cafe', address: 'Pier Cafe, 1 Beach Rd, Torquay VIC 3228' }] }, 'a phone link can have words only');
  assert.deepEqual(parse('https://www.google.com/maps/search/?api=1&query=-38.1%2C144.6'), { kind: 'places', places: [{ name: '', at: at(-38.1, 144.6) }] });
});

test('a directions link gives every place in order, without roads dragged onto the route', () => {
  assert.deepEqual(parse('https://www.google.com/maps/dir/Geelong+VIC/Pier+Cafe,+1+Beach+Rd,+Torquay/-38.54,143.97/@-38.3,144.1,10z/data=!3m1!4b1!4m20!4m19!1m10!1m1!1s0x1:0x2!2m2!1d144.36!2d-38.15!3m4!1m2!1d144.2!2d-38.2!3s0x3:0x4!1m5!1m1!1s0x5:0x6!2m2!1d144.32!2d-38.33!1m0!3e0'), {
    kind: 'places', places: [
      { name: 'Geelong VIC', address: 'Geelong VIC', at: at(-38.15, 144.36) },
      { name: 'Pier Cafe', address: 'Pier Cafe, 1 Beach Rd, Torquay', at: at(-38.33, 144.32) },
      { name: '', at: at(-38.54, 143.97) },
    ] });
  const fromHere = parse('https://www.google.com/maps/dir//Lorne+VIC/@-38.5,143.9,12z/data=!4m8!4m7!1m0!1m5!1m1!1s0x1:0x2!2m2!1d143.97!2d-38.54');
  assert.deepEqual(fromHere, { kind: 'places', places: [{ name: 'Lorne VIC', address: 'Lorne VIC', at: at(-38.54, 143.97) }] }, '"Your location" is left out and shifts nothing');
  const names = (url: string) => { const link = parse(url); return link.kind === 'places' ? link.places.map(p => p.name || p.at) : link.kind; };
  assert.deepEqual(names('https://www.google.com/maps/dir/?api=1&origin=Geelong&waypoints=Torquay%7C-38.4,144.1&destination=Lorne'), ['Geelong', 'Torquay', at(-38.4, 144.1), 'Lorne']);
  assert.deepEqual(names('https://maps.google.com/?saddr=Geelong&daddr=Torquay+to:Lorne'), ['Geelong', 'Torquay', 'Lorne']);
});

test('a saved list, and a link with no place in it, are told apart from places', () => {
  assert.deepEqual(parse('https://www.google.com/maps/@/data=!3m1!4b1!4m3!11m2!2sabc-DEF!3e3'), { kind: 'list' });
  assert.deepEqual(parse('https://www.google.com/maps/placelists/list/abc-DEF'), { kind: 'list' });
  for (const url of ['https://www.google.com/maps/@-38.1,144.6,15z', 'https://www.google.com/maps', 'https://www.google.com/maps/dir/', 'https://www.google.com/maps/place/%E0%A4%A/data=!9m999999!!m', 'https://www.google.com/maps/search/?query=999,999']) assert.doesNotThrow(() => parse(url));
  assert.deepEqual(parse('https://www.google.com/maps/@-38.1,144.6,15z'), { kind: 'unknown' });
});

test('a short link is followed to its place, and only ever by asking Google\'s short-link hosts', async () => {
  const asked: string[] = [];
  const follow = (text: string, location: string | null, status = 302) => readMapsLink(text, { sleep: async () => {}, fetchImpl: (async (url: URL, init: RequestInit) => {
    asked.push(String(url)); assert.equal(init.redirect, 'manual');
    return new Response(null, { status, headers: location ? { location } : {} });
  }) as typeof fetch });
  assert.deepEqual(await follow('Lighthouse https://maps.app.goo.gl/abc?g_st=ic', 'https://www.google.com/maps/place/Lighthouse/data=!3d-38.4!4d144.1'),
    { kind: 'places', places: [{ name: 'Lighthouse', at: at(-38.4, 144.1) }] });
  assert.deepEqual(asked.splice(0), ['https://maps.app.goo.gl/abc?g_st=ic'], 'the full address itself is never fetched');
  for (const elsewhere of ['http://169.254.169.254/latest', 'http://localhost/maps/place/x', 'https://google.com.evil.example/maps/place/x', 'https://www.google.com/url?q=x']) {
    assert.deepEqual(await follow('https://maps.app.goo.gl/abc', elsewhere), { kind: 'unknown' });
    assert.equal(asked.splice(0).length, 1);
    assert.equal(await follow(elsewhere, null), undefined);
  }
  assert.equal(await follow('Torquay', null), undefined);
  assert.equal(asked.length, 0);
  assert.deepEqual(await follow('maps.app.goo.gl/abc', null, 404), { kind: 'unknown' }, 'an expired link');
  assert.deepEqual(await follow('https://maps.app.goo.gl/loop', 'https://maps.app.goo.gl/loop'), { kind: 'unknown' });
  await assert.rejects(follow('https://maps.app.goo.gl/abc', null, 503));
});

test('a place given in words is looked up by name and address, then by address, else left out', async () => {
  const queries: string[] = [];
  const geocoding = { search: async ({ query }: { query: string }) => { queries.push(query); return { data: query === '1 Beach Rd, Torquay' ? [{ label: 'x', ...at(-38.3, 144.3) }] : [], metadata: { provider: 't', retrievedAt: '' } }; } } as GeocodingProvider;
  const places = [{ name: 'Pin', at: at(1, 2) }, { name: 'Pier Cafe', address: 'Pier Cafe, 1 Beach Rd, Torquay' }, { name: 'Nowhere', address: 'Nowhere' }];
  assert.deepEqual(await locatePlaces(places, geocoding), { places: [{ name: 'Pin', ...at(1, 2) }, { name: 'Pier Cafe', ...at(-38.3, 144.3), approximate: true }], skipped: 1 });
  assert.deepEqual(queries, ['Pier Cafe, 1 Beach Rd, Torquay', '1 Beach Rd, Torquay', 'Nowhere']);
  assert.deepEqual((await locatePlaces([{ ...places[1], roughly: at(-38.31, 144.31) }], geocoding)).places, [{ name: 'Pier Cafe', ...at(-38.31, 144.31), approximate: true }], 'its own rough position beats the middle of its town');
  assert.equal((await locatePlaces(places)).skipped, 2, 'no address search set up');
});

test('a common name is matched to the place near Google\'s own position, not to a namesake elsewhere', async () => {
  const data = [{ label: 'far', ...at(-33.8, 151.2) }, { label: 'near', ...at(-37.07, 144.22) }], metadata = { provider: 't', retrievedAt: '' };
  const place = (roughly: { latitude: number; longitude: number }) => [{ name: 'Railway Hotel', address: 'Railway Hotel', roughly }];
  const search = (answer: () => Promise<any>) => ({ search: answer }) as GeocodingProvider;
  assert.deepEqual((await locatePlaces(place(at(-37.06, 144.21)), search(async () => ({ data, metadata })))).places, [{ name: 'Railway Hotel', ...at(-37.07, 144.22) }]);
  const rough = [{ name: 'Railway Hotel', ...at(-30, 140), approximate: true }];
  assert.deepEqual((await locatePlaces(place(at(-30, 140)), search(async () => ({ data, metadata })))).places, rough);
  assert.deepEqual((await locatePlaces(place(at(-30, 140)), search(async () => { throw new Error('down'); }))).places, rough);
});

test('Google\'s id for a place says roughly where it is', () => {
  // Real ids of the Sydney Opera House, the Empire State Building, the Colosseum and the Taj Mahal: four sides of the globe.
  for (const [id, latitude, longitude] of [['0x6b12ae665e892fdd', -33.8568, 151.2153], ['0x89c259a9b3117469', 40.7484, -73.9857], ['0x132f61b6532013ad', 41.8902, 12.4922], ['0x39747121d702ff6d', 27.1751, 78.0421]] as const) {
    const found = positionFromId(id + ':0x1')!;
    assert.ok(Math.abs(found.latitude - latitude) < 0.003 && Math.abs(found.longitude - longitude) < 0.003, id);
  }
  for (const id of [null, '', '0x0:0x1', '0xffffffffffffffff:0x1', 'ChIJabc']) assert.equal(positionFromId(id), undefined);
  const link = parse('https://maps.google.com/maps?q=Opera+House,+Sydney+NSW&ftid=0x6b12ae665e892fdd:0x1');
  assert.ok(link.kind === 'places' && link.places[0].roughly && !link.places[0].at);
});
