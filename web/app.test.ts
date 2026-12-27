import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext, Script } from 'node:vm';

const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('browser application script parses as JavaScript', () => {
  try { new Script(source, { filename: 'web/app.js' }); }
  catch (error) { throw new Error(error instanceof Error ? error.stack : String(error)); }
});

test('fuel estimate action is present in the trip toolbar', () => {
  assert.match(html, /id="fuel-button"/);
});

test('trip selector exposes a disabled-until-selected duplicate action', () => {
  assert.match(html, /id="duplicate-trip"/);
  assert.match(html, /title="Duplicate selected trip"/);
});

test('opening a trip adds the last drive when it is missing, and only then', async () => {
  const home = { latitude: -37.5, longitude: 143.8 }, falls = { latitude: -37.6, longitude: 144 };
  const run = async (trip: object, stops: object[], legs: object[]) => {
    const refreshed: string[] = [], state = { trip: { id: 't', startLocation: home, ...trip }, days: [{ id: 'd' }], stops: new Map([['d', stops.map((location, i) => ({ stop: { id: 's' + (i || ''), location } }))]]), legs: new Map([['d', legs.map((leg, i) => ({ fromLocation: [home, ...stops][i], ...leg }))]]) };
    const { addEndLeg } = await inApp('// The last day ends with the drive', 'function googleMapsStopUrl(', ['addEndLeg'], {
      state, viewOnly: () => false, samePlace: (a: any, b: any) => Boolean(a && b) && a.latitude === b.latitude, dayStart: () => home, refreshLegs: (id: string) => { refreshed.push(id); }, renderSidebar() {}, renderMap() {},
    });
    await addEndLeg(); return refreshed.length;
  };
  assert.equal(await run({}, [falls], [{ toStopId: 's' }]), 1, 'a loop saved without its drive home gets it');
  assert.equal(await run({}, [falls], [{ toStopId: 's' }, {}]), 0, 'it is there already');
  assert.equal(await run({}, [falls, home], [{ toStopId: 's' }, { toStopId: 's1' }]), 0, 'the last stop is home');
  assert.equal(await run({}, [], []), 0, 'a new loop has nowhere to drive home from');
  assert.equal(await run({ endLocation: falls }, [], []), 1, 'an empty day still drives to the destination');
  assert.equal(await run({}, [falls], [{ toStopId: 's', fromLocation: falls }, {}]), 1, 'a drive left from another order is worked out again');
  assert.equal(await run({}, [falls], [{}, { fromLocation: falls }]), 1, 'and so is one that is missing');
  assert.equal(await run({}, [falls], [{ toStopId: 's' }, {}, { toStopId: 'gone' }]), 1, 'and one to a stop that has left the day');
});

test('AI ideas shows one text field, for the open trip or for a new one', async () => {
  const shown: string[] = [];
  const el = { addEventListener() {} };
  const run = async (trip: unknown, given?: unknown) => {
    const { openAi } = await inApp('// given: what the New trip dialog had filled in', 'const aiPath=', ['openAi'], {
      state: { trip, days: [], stops: new Map() }, prefs: { home: null, dayStart: '09:00', visitMinutes: 45, photoMinutes: 60 }, AI_EXAMPLES: [], AI_TRIP_EXAMPLES: [], longestDrive: () => null, toHours: Number, HOURS_INPUT: '',
      $: () => el, tl: (text: string) => text, esc: (text: string) => text, chips: () => '', bindAiTrip() {}, bindAiExamples() {}, showDrawer: (_: string, body: string) => { shown.push(body); },
    });
    openAi(given);
  };
  await run({ id: 't', name: 'Bendigo Day Trip' }); await run(null); await run({ id: 't', name: 'Open' }, { name: 'New' });
  assert.deepEqual(shown.map(body => [...body.matchAll(/<textarea id="([^"]+)"/g)].map(m => m[1])), [['ai-prompt'], ['ai-trip-prompt'], ['ai-trip-prompt']]);
});

test('a day of a round trip with a night away gets its drive there when the trip opens', async () => {
  const home = { latitude: -37.5 }, away = { latitude: -36.7 }, refreshed: string[] = [];
  const state = { trip: { id: 't', startLocation: home }, days: [{ id: 'a', endLocation: away }, { id: 'b', startLocation: away }], stops: new Map(), legs: new Map() };
  const { addEndLeg } = await inApp('// The last day ends with the drive', 'function googleMapsStopUrl(', ['addEndLeg'], {
    state, viewOnly: () => false, samePlace: (a: any, b: any) => Boolean(a && b) && a.latitude === b.latitude, dayStart: (i: number) => i ? away : home, refreshLegs: (id: string) => { refreshed.push(id); },
  });
  await addEndLeg();
  assert.deepEqual(refreshed, ['a', 'b']);
});

test('the planner calls the endpoints it needs', () => {
  assert.match(source, /\/suggest-itinerary/);
  assert.match(source, /decodeTripPolyline/);
  assert.match(source, /trip-settings/);
  assert.match(source, /lunchWindow/);
  assert.match(source, /requiredStops/);
  assert.match(source, /api\/providers\/places/);
  assert.match(source, /data-place=/);
  assert.match(source, /api\/providers\/geocode/);
  assert.match(source, /data-address=/);
  assert.match(source, /duplicate-trip/);
  assert.match(source, /\/duplicate/);
  assert.match(source, /\/fuel-estimate/);
  assert.match(source, /fuel-estimate-form/);
  assert.match(source, /google\.com\/maps\/dir/);
  assert.match(source, /google\.com\/maps\/search/);
  assert.match(source, /maxPoints=5/);
  assert.match(source, /toggleStopVisited/);
  assert.match(source, /\/visited/);
  assert.match(source, /visitedCount/);
  assert.match(source, /data-visited/);
  assert.match(source, /visited-badge/);
  assert.match(source, /avoid','tolls/);
});

test('stop removal confirmation helper is defined and browser dialogs are not used', () => {
  assert.match(source, /function askConfirm\(/);
  assert.doesNotMatch(source, /window\.(confirm|alert|prompt)\(/);
});

test('export drawer offers every export format and the selected day', () => {
  for (const file of ['google-maps.csv', 'itinerary.kml', 'itinerary.kmz', 'itinerary.gpx', 'itinerary.ics', 'itinerary.json']) assert.ok(source.includes(file), file);
  assert.match(source, /'\?days='/);
});

test('checklist drawer calls the checklist API', () => {
  assert.match(html, /id="checklist-button"/);
  assert.match(source, /\/checklist'/);
  assert.match(source, /data-check-id/);
  assert.match(source, /data-remove-check/);
});

test('checklist can start from a template and save one', () => {
  for (const name of ['camping', 'photography', 'weekend']) assert.match(source, new RegExp(name + ':\\(\\)=>\\['));
  assert.match(source, /id="packing-form"/);
  assert.match(source, /savePref\('packingLists'/);
  assert.match(source, /have\.has\(text\.trim\(\)\.toLowerCase\(\)\)/);
});

test('each dated day shows its forecast and stops asking when weather is off', () => {
  assert.match(source, /'\/api\/providers\/weather'/);
  assert.match(source, /featureOff\(err\)\)state\.weatherOff=true/);
  assert.match(source, /Rain likely at outdoor stops: \{stops\}\./);
});

test('route refresh allows tolls only when the person turned Avoid tolls off', () => {
  assert.match(source, /'\/route-legs\/refresh'\+\(prefs\.avoidTolls\?'':'\?tolls=allow'\)/);
});

test('map uses a basemap that needs no API key, light and dark', () => {
  const map = readFileSync(new URL('./map.js', import.meta.url), 'utf8');
  assert.match(map, /https:\/\/tiles\.openfreemap\.org/);
  assert.match(map, /styles\/liberty/);
  assert.match(map, /styles\/dark/);
});

/** web/map.js on a stand-in for MapLibre that keeps the style and the lines it is given. */
async function openMap(style: object, theme: string) {
  const { runInNewContext } = await import('node:vm');
  const shown: any = { data: null }, handlers: Record<string, Function[]> = {}, root = { dataset: { theme } };
  let observed = () => {};
  class Map {
    constructor(o: any) { shown.style = o.style; }
    on(name: string, f: Function) { (handlers[name] ??= []).push(f); }
    getSource() { return { setData: (data: any) => { shown.data = data; } }; }
    setStyle(next: any) { shown.style = next; }
    getLayer(id: string) { return shown.style.layers.find((l: any) => l.id === id); }
    setLayoutProperty(id: string, key: string, value: string) { (this.getLayer(id).layout)[key] = value; }
  }
  const window: any = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} };
  runInNewContext(readFileSync(new URL('./map.js', import.meta.url), 'utf8'), {
    window, maplibregl: { Map }, document: { documentElement: root }, queueMicrotask, console,
    requestAnimationFrame() {},
    getComputedStyle: () => ({ getPropertyValue: (name: string) => ' value-of' + name }),
    MutationObserver: class { constructor(f: () => void) { observed = f; } observe() {} },
    fetch: async (url: string) => { shown.asked = url; return { ok: true, json: async () => structuredClone(style) }; },
  });
  const map = window.tripMap({}, {}), settle = () => new Promise(r => setTimeout(r, 5));
  await settle();
  return { map, shown, settle, theme: async (next: string) => { root.dataset.theme = next; observed(); await settle(); } };
}
const SAMPLE_STYLE = { version: 8, sources: { omt: { type: 'vector' } }, layers: [
  { id: 'river-name', type: 'symbol', source: 'omt' }, { id: 'road', type: 'line', source: 'omt', 'source-layer': 'transportation' },
  { id: 'house', type: 'fill', source: 'omt', 'source-layer': 'building', maxzoom: 14 }, { id: 'house-3d', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building' },
  { id: 'town-name', type: 'symbol', source: 'omt' }] };

test('the trip is drawn over every road and under the names, though a style has a name among its roads', async () => {
  const { shown } = await openMap(SAMPLE_STYLE, 'dark');
  assert.match(shown.asked, /styles\/dark$/);
  assert.deepEqual(shown.style.layers.map((l: any) => l.id), ['river-name', 'road', 'house', 'trip-buildings', 'trip-edge', 'trip-line', 'trip-dash', 'town-name']);
});

test('the map follows the theme, keeps the trip\'s lines, and raises buildings only when asked', async () => {
  const { map, shown, settle, theme } = await openMap(SAMPLE_STYLE, 'light');
  const day = map.group(), other = map.group();
  day.line([[-37.5, 143.8], [-36.7, 144.2]], { colour: '--accent' });
  other.line([[-37, 144], [-37, 145]], { colour: '#123456', opacity: .5 });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(shown.data.features[0].geometry.coordinates)), [[143.8, -37.5], [144.2, -36.7]], 'MapLibre wants the longitude first');
  assert.equal(shown.data.features[0].properties.colour, 'value-of--accent');
  await theme('dark');
  assert.match(shown.asked, /styles\/dark$/);
  assert.equal(shown.style.sources.trip.data.features.length, 2);
  const visibility = () => shown.style.layers.find((l: any) => l.id === 'trip-buildings').layout.visibility;
  assert.equal(visibility(), 'none');
  map.buildings(true);
  assert.equal(visibility(), 'visible');
  await theme('light');
  assert.equal(visibility(), 'visible', 'the choice outlives a new style');
  other.fade(true);
  await settle();
  assert.equal(shown.data.features[1].properties.opacity, .2);
  day.show(false);
  await settle();
  assert.equal(shown.data.features.map((f: any) => f.properties.colour).join(), '#123456');
  day.show(true); other.remove();
  await settle();
  assert.equal(shown.data.features.length, 1);
});

test('settings screen is reachable and saves personal preferences in the browser', () => {
  assert.match(html, /id="settings-button"/);
  assert.match(html, /id="settings-view"/);
  assert.match(source, /localStorage\.setItem\('trip-prefs'/);
  assert.match(source, /function renderSettings\(/);
});

test('settings feed distances, new trips, AI ideas and Maps links', () => {
  assert.match(source, /1609\.344/);
  assert.match(source, /preferences:newTripPreferences\(\)/);
  assert.match(source, /photographyVisitDurationMinutes/);
  assert.match(source, /if\(prefs\.avoidTolls\)url\.searchParams\.set\('avoid','tolls'\)/);
});

test('day routes open in Google Maps from the one button at the top, not from each day too', () => {
  assert.match(source, /button\('maps-export','↗ Google Maps'\)/);
  assert.equal(source.match(/googleMapsRouteUrls\(/g)?.length, 3, 'its definition, and the Google Maps drawer, twice');
});

test('theme offers System and is applied before first paint', () => {
  assert.match(source, /\['system','System'\]/);
  assert.match(html, /prefers-color-scheme: dark/);
  assert.match(html, /trip-prefs/);
});

test('admin settings screen reads and writes the admin settings API', () => {
  assert.match(html, /id="admin-view"/);
  assert.match(html, /id="admin-open"/);
  assert.match(source, /\/api\/admin\/settings/);
  assert.match(source, /\/test'/);
  assert.match(source, /type="password" autocomplete="new-password"/);
});

test('sign-in screen covers first setup, sign-in and setup codes, and a 401 brings it back', () => {
  assert.match(html, /id="auth-view"/);
  for (const mode of ['setup', 'login', 'claim']) assert.match(source, new RegExp(`${mode}:\\{title:`));
  assert.match(source, /if \(body\.signIn\) showAuth\('login'\)/);
  assert.match(source, /\/api\/auth\/me/);
  assert.match(source, /\/api\/admin\/users/);
});

test('new trips pick places by search, start from home, and make a day for each date', () => {
  assert.match(source, /function bindPlacePicker/);
  assert.match(source, /placePickerHtml\('start'/);
  assert.match(source, /data-pick-lat/);
  assert.match(source, /bindPlacePicker\('start',prefs\.home\|\|null\)/, 'the starting place is filled in from home');
  const newTrip = source.slice(source.indexOf('function openNewTrip'), source.indexOf('function dayForNewStop'));
  assert.match(newTrip, /label:'Start date \(optional\)'/);
  assert.doesNotMatch(source, /label:'Start latitude',required:true,type:'number',step:'any',placeholder/);
});

test('latitude and longitude are only ever behind an Advanced toggle', () => {
  assert.doesNotMatch(source, /label:'(Start |Destination )?[Ll]atitude'/);
  assert.match(source, /Advanced: latitude and longitude/);
  assert.match(source, /bindPlacePicker\('start',trip\.startLocation\)/);
});

test('the map is the home screen and other trips are in the dropdown under the trip name', () => {
  assert.doesNotMatch(html, /id="trips-view"/);
  assert.match(html, /id="trip-menu"[^>]*role="menu"/);
  for (const group of ['Under way', 'Upcoming', 'Not dated yet', 'Past']) assert.ok(source.includes(`'${group}'`), group);
  assert.match(source, /await loadTrips\(trips\);\n  await openAddress\(\);\n\}/);
  assert.doesNotMatch(source, /loadTrips\(\);openTrips\(\)/);
});

test('the Journal counts, groups and names the finished drives', async () => {
  assert.match(html, /id="journal-button"/);
  const today = new Date().toLocaleDateString('en-CA');
  const at = (visitedAt?: string) => ({ stop: { name: 'S', location: {} }, association: { visitedAt } });
  const drive = (id: string, date: string, metres: number, stops: unknown[]) => ({ trip: { id, name: id, startDate: date }, photos: [], notes: [], days: [{ day: { id: 'd' }, stops }], life: { outcome: { distanceMetres: metres } }, costs: [{ amount: 10 }] });
  const { pastTotals, pastGroups } = await inApp('// Where a finished trip went', '// Shows the drives whose name', ['pastTotals', 'pastGroups'], {
    state: { trip: { id: 'new' } }, tl: (s: string, v: any = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]), esc: String, icon: () => '', today: () => today, actualDates: () => null, fmtDist: (m: number) => m / 1000 + ' km', fmtDate: String, dateRange: (a: string) => a, money: (n: number) => '$' + n, photoUrl: String,
  });
  const past = [drive('new', today, 252_000, [at('2026-01-01T00:00:00Z'), at()]), drive('old', '2019-05-01', 100_000, [at(), at()])];
  assert.deepEqual([...pastTotals(past).matchAll(/stat">([^<]+)/g)].map(m => m[1]), ['2 drives', '352 km', '2 days', '3 places', '$20'], 'only visited stops count, or all when none were marked');
  const groups = pastGroups(past);
  assert.deepEqual([...groups.matchAll(/<h3[^>]*>([^<]+)/g)].map(m => m[1]), ['2019']);
  assert.match(groups, /past-row current" data-trip="new"/);
});

test('a stop ticked at the finish counts as visited, with no made-up time', async () => {
  const e = (visitedAt?: string) => ({ association: { visitedAt } }), { tickedAt } = await inApp('function tickedAt(', 'const finishPhotos', ['tickedAt'], {});
  const { visitTimeKnown } = await inApp('const visitTimeKnown=', '\n', ['visitTimeKnown'], {});
  const day = [e('2026-12-12T00:00:00.000Z'), e(), e('2026-12-12T02:00:00.000Z')];
  day[1].association.visitedAt = tickedAt(day, 1);
  assert.equal(day[1].association.visitedAt, '2026-12-12T00:00:00.001Z', 'just after the stop before it');
  assert.deepEqual(day.map(x => visitTimeKnown(x, day)), [true, false, true]);
  assert.equal(tickedAt([e(), e('2026-12-12T02:00:00.000Z')], 0), '2026-12-12T02:00:00.001Z', 'or the one after');
  assert.ok(Date.now() - Date.parse(tickedAt([e()], 0)) < 5000);
});

test('a finished day adds up what was recorded on it, counting no time twice', async () => {
  const t = (h: string, to: string, distanceMetres: number) => ({ startedAt: `2026-12-12T${h}:00:00Z`, endedAt: `2026-12-12T${to}:00:00Z`, distanceMetres });
  const state = { tracks: [t('04', '06', 50), t('01', '03', 100), t('02', '03', 40), { distanceMetres: 9 }] };
  const { dayDrive } = await inApp('function dayDrive(', '// A stop ticked when', ['dayDrive'], { state, localDay: (s: string) => s.slice(0, 10) });
  assert.deepEqual(plain(dayDrive('2026-12-12')), { metres: 150, start: '2026-12-12T01:00:00Z', end: '2026-12-12T06:00:00Z' });
  assert.equal(dayDrive('2026-12-13'), null);
});

test('Admin security tab shows CrowdSec and Fail2Ban health, blocklists and controls', () => {
  assert.match(source, /\['security','Security'\]/);
  assert.match(source, /api\/admin\/security\/status/);
  assert.match(source, /api\/admin\/security\/test/);
  assert.match(source, /api\/admin\/security\/decisions/);
  assert.match(source, /CrowdSec blocklist/);
  assert.match(source, /Fail2Ban blocklist/);
  assert.match(source, /security-ban-form/);
  assert.match(source, /data-security-unban/);
});

test('sign-in UI can render and submit a Cloudflare Turnstile challenge', () => {
  assert.match(source, /turnstile\.render/);
  assert.match(source, /turnstileToken/);
  assert.match(source, /err\.challenge/);
  assert.match(source, /turnstile-widget/);
  assert.match(source, /turnstileSiteKey/);
});

test('stop cards open a details drawer, and Edit works again', () => {
  assert.match(source, /function editStop\(id\)/, 'the Edit button calls editStop, which must exist');
  assert.match(source, /openStopDetails\(el\.dataset\.stop\)/);
  for (const text of ['Opening hours unknown, check before you go.', 'Added by hand', 'Suggested by AI ideas', 'Place details from {provider}, checked {date}.'])
    assert.ok(source.includes(text), text);
  assert.match(source, /details=placeDetails\(p,places\.value\.metadata\)/, 'a picked place keeps its details');
  assert.match(source, /details=null;/, 'moving the pin by hand drops place details');
});

test('planner can start, finish and reopen a trip', () => {
  assert.match(html, /id="trip-lifecycle"/);
  for (const route of ["lifecycleUrl('start')", "lifecycleUrl('complete')", "lifecycleUrl('reopen')", "'/lifecycle'"]) assert.ok(source.includes(route), route);
  assert.ok(source.includes('The dates for this trip have passed. Mark it done to keep a record of the drive.'));
  // Each odometer reading is asked for when it can be read: the start one when starting, the end one when finishing.
  const start = source.slice(source.indexOf('function startTrip('), source.indexOf('function openCompleteTrip('));
  const finish = source.slice(source.indexOf('function openCompleteTrip('), source.indexOf('async function reopenTrip('));
  assert.match(start, /name:'startOdometer'/);
  assert.doesNotMatch(finish, /startOdometer'/, 'finishing never asks for the start reading');
  assert.match(finish, /hasStart\?\[\{name:'endOdometer'/, 'the end reading is only asked for when there is a start reading');
});

test('Admin has an Env file section that exports through the admin-only API', () => {
  assert.match(source, /\['env','Env file'\]/);
  assert.match(source, /api\/admin\/env\/export/);
  assert.match(source, /href="\/api\/admin\/env\/download"/);
  assert.ok(source.includes("tl('Set · hidden')"), 'secret values are never shown');
});

test('people keep several vehicles, each with its own fuel economy, and can import them from Garage', () => {
  assert.ok(source.includes("tl('Your vehicles')"));
  assert.match(source, /ECONOMY_UNITS=\[\['l100','L\/100 km'\],\['mpg_us','MPG \(US\)'\],\['mpg_uk','MPG \(UK\)'\],\['kwh100','kWh\/100 km'\],\['mi_kwh','mi\/kWh'\]\]/);
  assert.match(source, /api\('\/api\/garage\/vehicles\?units='/, 'the import reads Garage through the members route, not Admin');
  assert.match(source, /id="fuel-vehicle"/, 'the fuel estimate picks a vehicle');
  assert.match(source, /consumption=toLitres\(entered,unit\)/, 'MPG is turned into litres per 100 km before estimating');
  // 30 US mpg and 7.84 L/100 km are the same car.
  const factor = 235.214583;
  assert.equal(Math.round(factor / 30 * 100) / 100, 7.84);
});

test('driving mode: the compass follows the road, and navigation shows the next turn past where you are', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('const toRad='), end = source.indexOf('// Navigation mode:');
  const tl = (t: string, v: Record<string, unknown> = {}) => t.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
  const ctx: Record<string, unknown> = { tl, prefs: {}, fmtDist: (m: number) => (m / 1000).toFixed(1) + ' km' };
  runInNewContext(source.slice(start, end) + ';this.guide=guide;this.bearingTo=bearingTo;this.stepsOnRoute=stepsOnRoute;this.turnText=turnText;this.thenText=thenText;this.shortDist=shortDist;', ctx);
  const { guide, bearingTo, stepsOnRoute, turnText, thenText, shortDist } = ctx as any;
  // The stop is due north, but the road goes 3 km west first, then north: the compass says west.
  const here = { latitude: -38.27, longitude: 144.66 }, stop = { latitude: -38.11, longitude: 144.66 };
  const road: [number, number][] = [[-38.27, 144.66], [-38.27, 144.64], [-38.27, 144.625], [-38.20, 144.625], [-38.11, 144.66]];
  const g = guide(here, road, stop);
  assert.ok(g.byRoad);
  assert.ok(Math.abs(bearingTo(here, g.carrot) - 270) < 5, 'heads west along the road');
  assert.ok(Math.abs(bearingTo(here, stop)) < 5 || Math.abs(bearingTo(here, stop) - 360) < 5, 'the stop itself is north');
  const steps = stepsOnRoute([
    { type: 'depart', name: 'A St', at: road[0] },
    { type: 'turn', modifier: 'right', name: 'B Rd', at: road[2] },
    { type: 'continue', modifier: 'straight', name: 'B Rd', at: road[3] },
    { type: 'arrive', name: '', at: road[4] },
  ], road);
  assert.deepEqual(JSON.parse(JSON.stringify(steps.map((s: any) => [s.type, s.idx]))), [['turn', 2], ['arrive', 4]], 'depart and "continue on the same road" are dropped');
  assert.equal(turnText(steps[0], 'Pier'), 'Turn right');
  assert.equal(turnText(steps[1], 'Pier'), 'Arrive at Pier');
  assert.equal(turnText({ type: 'roundabout', exit: 2 }, 'Pier'), 'At the roundabout, take exit 2');
  assert.equal(thenText({ type: 'arrive', name: '' }, 'Lorne Pier'), 'Then arrive at Lorne Pier');
  assert.equal(thenText({ type: 'turn', modifier: 'left', name: 'Lighthouse Road' }, 'Lorne Pier'), 'Then turn left onto Lighthouse Road');
  assert.equal(shortDist(437), '450 m');
  assert.match(html, /id="drive-turn"/);
  assert.match(source, /'\/api\/providers\/unsealed-roads'/);
  assert.match(source, /https:\/\/www\.google\.com\/maps\/dir\//);
});

test('sunrise, sunset and golden hour are worked out locally for a date and place', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function sunCrossing('), end = source.indexOf('// Golden hour here');
  const ctx: Record<string, unknown> = {};
  runInNewContext(source.slice(start, end) + ';this.sunCrossing=sunCrossing;', ctx);
  const sunCrossing = ctx.sunCrossing as (d: string, lat: number, lon: number, h: number) => [Date, Date] | null;
  const near = (a: Date, iso: string) => Math.abs(a.getTime() - Date.parse(iso)) < 4 * 60_000;
  // Melbourne on 21 Dec 2026: sunrise 5:54 am, sunset 8:42 pm AEDT (UTC+11).
  const [rise, set] = sunCrossing('2026-12-21', -37.8136, 144.9631, -0.833)!;
  assert.ok(near(rise, '2026-12-20T18:54:00Z'), rise.toISOString());
  assert.ok(near(set, '2026-12-21T09:42:00Z'), set.toISOString());
  // London on 21 Jun 2026: sunrise 4:43 am, sunset 9:21 pm BST (UTC+1).
  const [lr, ls] = sunCrossing('2026-06-21', 51.5074, -0.1278, -0.833)!;
  assert.ok(near(lr, '2026-06-21T03:43:00Z'), lr.toISOString());
  assert.ok(near(ls, '2026-06-21T20:21:00Z'), ls.toISOString());
  assert.equal(sunCrossing('2026-06-21', 78.2, 15.6, -0.833), null, 'midnight sun in Svalbard');
  assert.match(source, /stop\.category==='photography'&&day\.date&&sunTimes/);
});

test('a recorded GPX track can be uploaded, drawn on the map and removed', () => {
  assert.match(source, /id="track-button"/);
  assert.match(source, /method:'POST',body:file,headers:\{'content-type':'application\/gpx\+xml'\}/);
  assert.match(source, /getElementsByTagName\('trkpt'\)/);
  assert.match(source, /colour:'--track'/);
  assert.match(source, /data-remove-track/);
});

test('a vehicle\'s range comes from its tank and economy, and an old typed-in range becomes a tank', async () => {
  const { runInNewContext } = await import('node:vm');
  const units = source.slice(source.indexOf('const MPG_FACTOR'), source.indexOf('if(!Array.isArray(prefs.vehicles))'));
  const fn = source.slice(source.indexOf('function vehicleEconomy('), source.indexOf('// Each vehicle is edited'));
  const ctx: Record<string, any> = { state: { legs: new Map() } };
  runInNewContext(units + fn + ';this.range=vehicleRangeKm;this.fromRange=tankFromRange;this.shown=tankShown;this.litres=tankLitres;', ctx);
  assert.equal(ctx.range({ economy: 8, unit: 'l100', tankLitres: 50 }), 625);
  assert.equal(Math.round(ctx.range({ economy: 30, unit: 'mpg_us', tankLitres: ctx.litres(15, 'mpg_us') }) / 1.609344), 450, '15 US gallons at 30 MPG is 450 miles');
  assert.equal(ctx.shown(ctx.litres(15, 'mpg_us'), 'mpg_us'), 15);
  assert.equal(ctx.range({ economy: 15, unit: 'kwh100', tankLitres: 60 }), 400, 'a 60 kWh battery');
  assert.equal(ctx.range({ economy: '', unit: 'l100', tankLitres: 50 }), 0, 'no economy, no range');
  assert.equal(ctx.range(undefined), 0);
  assert.equal(ctx.fromRange({ economy: 8, unit: 'l100', rangeKm: 625 }), 50);
  assert.equal(ctx.fromRange({ economy: '', unit: 'l100', rangeKm: 625 }), 0);
  assert.equal(ctx.range({ economy: '', unit: 'l100', rangeKm: 625 }), 625, 'kept until there is an economy');
});

test('legs longer than the vehicle\'s range are flagged in the planner', () => {
  assert.match(source, /km>0&&leg\.distanceMetres>km\*1000/);
  assert.match(source, /rangeWarning\(leg\)/);
});

test('a leg offers other routes, drawn on the map, and picking one saves it as the leg', () => {
  assert.match(source, /'\/api\/providers\/route-alternatives'/);
  assert.match(source, /altButton\(leg,day\)/);
  assert.match(source, /json\('PUT',\{legs:next\}\)/);
  assert.match(source, /ALT_COLOURS=\['#2f63e0','#d9480f','#f2c200'\]/, 'route 3 is yellow: green is the first day\'s own route');
});

test('road that routes share is drawn once, for all of them, and the rest on its own', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function routeRuns('), end = source.indexOf('async function openAlternatives(');
  const ctx: Record<string, any> = {};
  runInNewContext(source.slice(start, end) + ';this.routeRuns=routeRuns;', ctx);
  const runs = (lines: number[][][]) => JSON.parse(JSON.stringify(ctx.routeRuns(lines))).map((r: any) => [r.routes, r.points]);
  const a = [0, 0], b = [0, 1], c = [0, 2], d = [0, 3], x = [1, 1], y = [2, 1];
  assert.deepEqual(runs([[a, b, c, d], [a, b, x, c, d], [a, y, c, d]]), [
    [[0, 1], [a, b]], [[0], [b, c]], [[0, 1, 2], [c, d]],
    [[1], [b, x, c]],
    [[2], [a, y, c]],
  ]);
  assert.deepEqual(runs([[a, b], []]), [[[0], [a, b]]], 'a route with no shape is left out');
});

test('places import from CSV rows and Google Maps links, never asking for coordinates', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function csvRows('), end = source.indexOf('function placesFromFile(');
  const ctx: Record<string, unknown> = {};
  runInNewContext(source.slice(start, end) + ';this.placesFromCsv=placesFromCsv;', ctx);
  const read = (text: string) => JSON.parse(JSON.stringify((ctx.placesFromCsv as (t: string) => unknown)(text)));
  assert.deepEqual(read('\uFEFFName,Latitude,Longitude,Notes\r\n"Pier, at dawn",-38.11,144.65,"Say ""hi"""\r\nNo place,,,\r\n'), [
    { name: 'Pier, at dawn', latitude: -38.11, longitude: 144.65, notes: 'Say "hi"' },
    { name: 'No place', latitude: null, longitude: null, notes: '' },
  ]);
  // A Google Maps saved list: Title, Note, URL; coordinates only in some links.
  assert.deepEqual(read('Title,Note,URL\nLookout,,https://www.google.com/maps/search/-38.2701,144.6623\nCafé,good,https://www.google.com/maps/place/Cafe/data=!4m2!3m1!1s0x0\nBeach,,"https://www.google.com/maps/search/-38.3,144.7"'), [
    { name: 'Lookout', latitude: -38.2701, longitude: 144.6623, notes: '' },
    { name: 'Café', latitude: null, longitude: null, notes: 'good', link: 'https://www.google.com/maps/place/Cafe/data=!4m2!3m1!1s0x0' },
    { name: 'Beach', latitude: -38.3, longitude: 144.7, notes: '' },
  ]);
  // Google Takeout: the list's description first, an empty row after the header, and things that aren't on a map.
  assert.deepEqual(read('Places to see, one day\n\nTitle,Note,URL,Tags,Comment\n,,,,\nBridge,,https://www.google.com/maps/place/Bridge/data=!4m2!3m1!1s0x6b12ae665e892fdd:0x1,,\nShoes,,https://shop.example/shoes,,\n'), [
    { name: 'Bridge', latitude: null, longitude: null, notes: '', link: 'https://www.google.com/maps/place/Bridge/data=!4m2!3m1!1s0x6b12ae665e892fdd:0x1' },
    { name: 'Shoes', latitude: null, longitude: null, notes: '' },
  ]);
  assert.equal(source.match(/\$\('import-link-form'\)\.addEventListener/g)?.length, 1, 'a pasted link can be imported too');
  assert.equal(source.match(/\$\('import-file'\)\.addEventListener/g)?.length, 1, 'one handler reads the file');
  assert.match(source, /id="import-file"[^>]*accept="\.gpx,\.kml,\.csv"/);
});

test('places a file gives only as links are looked up one by one, and a failing service stops the looking', async () => {
  const asked: string[] = [];
  const { locateLinked } = await inApp('async function locateLinked(', 'function openImport(', ['locateLinked'], {
    json: (_: string, body: unknown) => body,
    api: async (_: string, { link }: { link: string }) => {
      asked.push(link);
      if (link === 'bad') throw Object.assign(new Error('bad'), { status: 422 });
      if (link === 'down') throw Object.assign(new Error('down'), { status: 503 });
      return { places: link === 'unknown' ? [] : [{ name: 'x', latitude: 1, longitude: 2, approximate: true }], skipped: 0 };
    },
  });
  const run = async (links: Array<string | undefined>, progress = (): unknown => undefined) => JSON.parse(JSON.stringify(await locateLinked(links.map((link, i) => ({ name: 'p' + i, notes: '', latitude: 5, longitude: 6, ...(link ? { link } : {}) })), progress)));
  const found = await run(['bad', undefined, 'unknown', 'good', 'down', 'good', undefined]);
  assert.deepEqual(found.places.map((p: any) => [p.name, p.latitude, p.approximate]), [['p1', 5, undefined], ['p3', 1, true], ['p6', 5, undefined]]);
  assert.deepEqual(asked.splice(0), ['bad', 'unknown', 'good', 'down']);
  assert.equal(await run(['good'], () => false), null, 'closing the panel stops it');
  assert.equal(asked.length, 0);
});

test('imported places can be kept for another trip, never past the most Trip keeps', async () => {
  const toasts: string[] = [];
  let saved: any[] = [{ id: 'old' }];
  const { saveImported } = await inApp('async function saveImported(', '// Each segment is its own line', ['saveImported'], {
    MAX_SAVED_PLACES: 3, savedPlaces: () => saved, changeSavedPlaces: async (change: (list: any[]) => any[]) => { saved = change(saved); },
    defaultVisit: () => 45, toast: (t: string) => toasts.push(t), tl: (t: string) => t,
  });
  const place = (name: string) => ({ name, label: name + ' (approximate position)', latitude: 1, longitude: 2, notes: 'n'.repeat(900) });
  await saveImported([place('a'), place('b')], 'cafe');
  await saveImported([place('a'), place('b')], 'cafe');
  assert.equal(saved.map(p => p.name).join(), ',a,b', 'imported again, a place is replaced');
  const { parseStopCreate } = await import('../server/trips/stop-validation.ts');
  const { id, ...stop } = JSON.parse(JSON.stringify(saved[1]));
  assert.ok(id.length <= 500 && parseStopCreate(stop).ok);
  await saveImported([place('c')], 'cafe');
  assert.equal(saved.length, 3);
  assert.match(toasts.at(-1)!, /room for/);
});

test('an imported map file with its own document type or entities is refused before it is parsed', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function csvRows('), end = source.indexOf('function openImport(');
  const ctx: Record<string, unknown> = { DOMParser: class { constructor() { throw new Error('parsed'); } } };
  runInNewContext(source.slice(start, end) + ';this.read=placesFromFile;', ctx);
  const read = ctx.read as (text: string, name: string) => unknown;
  for (const name of ['places.gpx', 'places.kml']) {
    assert.deepEqual(JSON.parse(JSON.stringify(read('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><x>&a;</x>', name))), { places: [], skipped: 0 });
    assert.throws(() => read('<gpx/>', name), /parsed/, 'an ordinary file does reach the parser');
  }
  assert.match(source, /file\.size>MAX_IMPORT_BYTES/);
});

test('today view keeps planned times, and a late start moves later stops but never earlier', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('const hm='), end = source.indexOf('function openToday(');
  const ctx: Record<string, unknown> = {};
  runInNewContext(source.slice(start, end) + ';this.todayTimes=todayTimes;', ctx);
  const stop = (id: string, minutes: number, association: Record<string, unknown> = {}) => ({ stop: { id, durationMinutes: minutes }, association });
  const entries = [stop('a', 30, { visitedAt: '2027-01-01T09:40:00Z' }), stop('b', 60), stop('c', 30, { plannedArrival: '14:00' })];
  const legs = [{ toStopId: 'a', durationSeconds: 1800 }, { toStopId: 'b', durationSeconds: 3600 }, { toStopId: 'c', durationSeconds: 1800 }];
  const times = (now: number | null) => JSON.parse(JSON.stringify((ctx.todayTimes as Function)(entries, legs, 9 * 60, now)));
  // Planned from 09:00: a 09:30–10:00, b 11:00–12:00, c 12:30, whatever time it had before the day was changed.
  assert.deepEqual(times(null).map((t: any) => [t.planned, t.arrive, t.leaveBy, t.late]), [[570, 570, undefined, undefined], [660, 660, 600, false], [750, 750, 720, false]]);
  // At 10:30, half an hour late: b moves to 11:30; c moves with it.
  assert.deepEqual(times(630).map((t: any) => [t.arrive, t.leaveBy, t.late]), [[570, undefined, undefined], [690, 630, true], [780, 750, true]]);
  // At 12:40, c can only be reached at 14:40.
  assert.deepEqual(times(760).slice(1).map((t: any) => [t.arrive, t.late]), [[820, true], [910, true]]);
});

test('a stop reached after the time you must be there says how late, and leaving is timed for it', async () => {
  const tl = (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
  const { fmtMinutes } = await inApp('function fmtMinutes(', '\n', ['fmtMinutes']);
  const state: any = {};
  const { todayTimes, lateNote, bookingText, fmtHm } = await inApp('const hm=', '// The day to drive now', ['todayTimes', 'lateNote', 'bookingText', 'fmtHm'], { fmtMinutes, tl, esc: String, state });
  const entry = (mustArriveBy?: string, visitedAt?: string) => ({ stop: { id: 'b', durationMinutes: 60, mustArriveBy }, association: { visitedAt } });
  const late = lateNote(entry('10:30'), 660);
  assert.ok(late.includes(tl('You get there at {arrive}, {late} too late.', { arrive: fmtHm(660), late: '30m' })), late);
  assert.equal(lateNote(entry('11:00'), 660), '', 'on time to the minute');
  assert.equal(lateNote(entry(), 660), '', 'no fixed time');
  assert.equal(lateNote(entry('10:30', '2027-01-01T11:00:00Z'), 660), '', 'already visited');
  assert.equal(lateNote(entry('10:30'), NaN), '', 'a day without times');
  state.lifecycle = { outcome: {} };
  assert.equal(lateNote(entry('10:30'), 660), '', 'the trip is over');
  // An hour's drive from 10:00 gets there at 11:00; to be there by 10:30 it has to start at 9:30.
  const leaveBy = (by?: string) => todayTimes([entry(by)], [{ toStopId: 'b', durationSeconds: 3600 }], 600, null)[0].leaveBy;
  assert.deepEqual([leaveBy(), leaveBy('12:00'), leaveBy('10:30')], [600, 600, 570]);
  assert.equal(bookingText({ mustArriveBy: '10:30', bookingReference: 'QX7' }), `Be there by ${fmtHm(630)} · Booking QX7`);
  assert.equal(bookingText({}), '');
});

test('a stop says when it is planned and how long for', async () => {
  const { fmtMinutes } = await inApp('function fmtMinutes(', '\n', ['fmtMinutes']);
  const { plannedStop, fmtHm } = await inApp('const hm=', 'function todayTimes(', ['plannedStop', 'fmtHm'], { fmtMinutes });
  assert.equal(plannedStop(570, 90), `${fmtHm(570)} – ${fmtHm(660)} · 1h 30m`);
  assert.equal(plannedStop(570, 0), fmtHm(570), 'no length, only the arrival');
});

test('offline trip keeps the tiles under the route, with no gaps, and the area around stops', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function tileXY('), end = source.indexOf('async function saveOffline(');
  const ctx: Record<string, unknown> = {};
  runInNewContext(source.slice(start, end) + ';this.routeTiles=routeTiles;this.tileXY=tileXY;', ctx);
  const routeTiles = ctx.routeTiles as (p: number[][][], s: number[][], m: number) => string[];
  // Melbourne (144.96, -37.81) at zoom 10 is OSM tile 924/628.
  assert.deepEqual([...(ctx.tileXY as Function)(-37.81, 144.96, 10)].map(Math.floor), [924, 628]);
  const tiles = routeTiles([[[-37.81, 144.96], [-38.38, 142.48]]], [[-38.38, 142.48]], 5000);
  const z13 = tiles.filter((t) => t.startsWith('13/')).map((t) => t.split('/').map(Number));
  const xs = [...new Set(z13.map((t) => t[1]))].sort((a, b) => a - b);
  assert.equal(xs.length, xs[xs.length - 1] - xs[0] + 1, 'every column along a 220 km leg is there');
  assert.equal(routeTiles([], [[-38.38, 142.48]], 5000).length, 9, 'around a stop, at 14, the closest zoom there is');
  assert.ok(!tiles.some((t) => t.startsWith('15/')));
  assert.equal(new Set(tiles).size, tiles.length);
  assert.equal(routeTiles([[[-37.81, 144.96], [-38.38, 142.48]]], [], 10).length, 10, 'capped');
  assert.ok(routeTiles([[[-37.81, 144.96], [-38.38, 142.48]]], [], 10).every((t) => Number(t.split('/')[0]) < 10), 'low zooms are kept first');
});

test('no fuel nearby finds the longest stretch of a route with no station close to it', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('const pt=('), end = source.indexOf('function fuelGap(');
  const ctx: Record<string, unknown> = {};
  const helpers = source.slice(source.indexOf('const toRad='), source.indexOf('\n', source.indexOf('const toRad='))) + '\n' + source.slice(source.indexOf('function metresBetween('), source.indexOf('\n', source.indexOf('function metresBetween(')));
  runInNewContext(helpers + '\n' + source.slice(start, end) + ';this.samplePath=samplePath;this.longestFuelGap=longestFuelGap;', ctx);
  const samplePath = ctx.samplePath as (p: number[][], step: number) => number[][];
  const gap = ctx.longestFuelGap as (p: number[][], s: number[][]) => number;
  // Due east along the equator: 0.01° is about 1.11 km. 300 km of road, sampled every km.
  const road = samplePath([[0, 0], [0, 2.7]], 1000);
  assert.ok(road.length > 290 && road.length < 310);
  assert.deepEqual([...road[road.length - 1]], [0, 2.7], 'the end is kept');
  assert.ok(Math.abs(gap(road, []) - 300_000) < 2000, 'no stations: the whole road');
  // Stations at 0.9° (100 km) and 1.8° (200 km), one 2 km off the road: the longest stretch is 100 km, less the
  // 3 km either side of a station that counts as near it.
  assert.ok(Math.abs(gap(road, [[0, 0.9], [0.018, 1.8]]) - 97_000) < 3000);
  // A station 10 km off the road doesn't count.
  assert.ok(Math.abs(gap(road, [[0, 0.9], [0.09, 1.8]]) - 197_000) < 3000);
});

test('places to stay are offered nearest first, a dozen at most', async () => {
  const { runInNewContext } = await import('node:vm');
  const line = (key: string) => source.slice(source.indexOf(key), source.indexOf('\n', source.indexOf(key)));
  const ctx: Record<string, unknown> = {};
  runInNewContext(line('const toRad=') + '\n' + line('function metresBetween(') + '\n' + line('function nearestFirst(') + ';this.nearestFirst=nearestFirst;', ctx);
  const at = { latitude: -37.8, longitude: 144.9 };
  const place = (name: string, latitude: number) => ({ name, location: { latitude, longitude: 144.9 } });
  const out = (ctx.nearestFirst as Function)([place('Far', -37.9), place('Near', -37.81), place('Mid', -37.85)], at);
  assert.deepEqual(Array.from(out, (p: any) => p.name), ['Near', 'Mid', 'Far']);
  assert.ok(Math.abs(out[0].metres - 1112) < 5);
  assert.equal((ctx.nearestFirst as Function)(Array.from({ length: 20 }, (_, i) => place('P' + i, -37.8 - i / 100)), at).length, 12);
});

test('unsealed distance counts roads the route runs along, not ones it only crosses', async () => {
  const { runInNewContext } = await import('node:vm');
  const line = (key: string) => source.slice(source.indexOf(key), source.indexOf('\n', source.indexOf(key)));
  const fn = (key: string) => { const start = source.indexOf(key); return source.slice(start, source.indexOf('\n}\n', start) + 2); };
  const ctx: Record<string, unknown> = {};
  runInNewContext([line('const toRad='), line('function metresBetween('), line('const pt='), fn('function metresToSegment('), fn('function unsealedStretches('), line('const sumMetres=')].join('\n') + ';this.stretches=unsealedStretches;this.f=(p,r)=>sumMetres(unsealedStretches(p,r));', ctx);
  // A route due east along latitude -37, a point every ~880 m (0.01°).
  const path = Array.from({ length: 11 }, (_, i) => [-37, 144 + i / 100]);
  const along = { points: [[-37.0001, 144.02], [-37.0001, 144.06]] };
  const across = { points: [[-37.01, 144.08], [-36.99, 144.08]] };
  const f = ctx.f as Function;
  assert.ok(Math.abs(f(path, [along]) - 4 * 889) < 20, 'four steps along the gravel road');
  assert.equal(f(path, [across]), 0, 'a crossing road touches one point only');
  assert.equal(f(path, []), 0);
  const far = { points: [[-37.0001, 144.08], [-37.0001, 144.1]] }, near = { points: [[-37.0001, 144.07], [-37.0001, 144.1]] };
  const spots = (...roads: unknown[]) => Array.from((ctx.stretches as Function)(path, roads), (s: any) => s.at[1]);
  assert.deepEqual(spots(along, far), [144.04, 144.09], 'one mark in the middle of each stretch');
  assert.equal(spots(along, near).length, 1, 'stretches under 1 km apart share a mark');
});

test('fires and closed roads: nothing found, not checked and out of date never read as a clear road', async () => {
  const today = new Date().toLocaleDateString('en-CA'), day = { id: 'd', date: today }, at = { latitude: -37.56, longitude: 143.85 };
  const state = { trip: { id: 't', startLocation: at }, days: [day], stops: new Map(), legs: new Map(), mapping: new Map(), lifecycle: null };
  let answer: () => Promise<unknown> = async () => ({});
  const app = await inApp('const roadCheck=', '// Weather per day', ['roadCheck', 'checkRoads', 'roadNoteHtml'], {
    state, window: {}, document: { addEventListener() {}, querySelectorAll: () => [] }, setInterval() {}, localToday: () => today,
    featureOff: (err: { notConfigured?: boolean }) => !!err.notConfigured, api: () => answer(), esc: String, fmtDist: (m: number) => m + ' m',
    tl: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, k) => values[k]!),
  });
  const checkedAt = new Date().toISOString(), ok = { ok: true, checkedAt }, failed = { ok: false, checkedAt };
  const shown = async (body: object, one: object = {}) => {
    answer = async () => ({ days: [{ dayId: 'd', inVictoria: 'all', unmapped: false, alerts: [], ...one }], ...body });
    Object.assign(app.roadCheck, { key: '', tried: 0, data: null }); await app.checkRoads(); return app.roadNoteHtml(day) as string;
  };
  assert.match(app.roadNoteHtml(day), /Checking for fires/);
  const clear = await shown({ emergency: ok, roads: ok });
  assert.match(clear, /No fires or floods listed.*No closed roads listed.*doesn’t mean the way is open.*emergency\.vic\.gov\.au.*traffic\.transport/);
  const noKey = await shown({ emergency: ok });
  assert.match(noKey, /Closed roads aren’t checked on this server/); assert.doesNotMatch(noKey, /No closed roads/);
  const broken = await shown({ emergency: failed, roads: failed });
  assert.match(broken, /Couldn’t fully check VicEmergency.*Couldn’t fully check for closed roads/); assert.doesNotMatch(broken, /listed|Checked /);
  assert.match(await shown({ emergency: ok, roads: ok }, { inVictoria: 'part', unmapped: true }), /outside Victoria isn’t checked.*only checked at each end/);
  assert.match(await shown({}, { inVictoria: 'none' }), /this day isn’t checked/);
  const warned = await shown({ emergency: ok, roads: ok }, { alerts: [{ kind: 'watch', title: 'Watch & Act', place: 'Dereel', metres: 0, url: 'https://emergency.vic.gov.au/' }] });
  assert.match(warned, /leg-warn.*Watch & Act: Dereel.*goes through this area/); assert.doesNotMatch(warned, /No fires/);
  app.roadCheck.at -= 31 * 60_000;
  assert.match(app.roadNoteHtml(day), /Couldn’t check/); assert.doesNotMatch(app.roadNoteHtml(day), /listed/);
  answer = async () => { throw new Error('offline'); };
  Object.assign(app.roadCheck, { key: '', tried: 0, data: null }); await app.checkRoads();
  assert.match(app.roadNoteHtml(day), /Couldn’t check for fires.*Try again.*VicEmergency/);
  answer = async () => ({ days: [{ dayId: 'd', inVictoria: 'all', unmapped: false, alerts: [] }], emergency: ok });
  app.roadCheck.tried = 0; await app.checkRoads(); // what Try again does
  assert.match(app.roadNoteHtml(day), /No fires or floods listed/);
});

test('each drive on unsealed roads is marked in the itinerary with its own distance', async () => {
  const day = { id: 'd' }, legs = [{ geometry: 'line', calculatedAt: 'now', distanceMetres: 9000 }, { geometry: 'line', calculatedAt: 'now', distanceMetres: 8000 }];
  const state = { trip: { preferences: { roadSurface: 'sealed_preferred' } }, legs: new Map([['d', legs]]), mapping: new Map(), unsealed: new Map<string, unknown>() };
  let compared: { unsealed?: string } = {};
  const app = await inApp('const unsealedKey=', '// Fires, floods and closed roads now', ['unsealedKey', 'unsealedNote', 'unsealedLegNote'], {
    compareDrive: () => compared,
    state, checkNote: String, strictestSurface: (surface: string) => surface, tripVehicle: () => null, esc: String, fmtDist: (m: number) => m + ' m',
    tl: (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k) => values[k]!),
  });
  const known = (...metres: Array<number | null>) => { state.unsealed.clear(); state.unsealed.set(app.unsealedKey(day, legs), metres); return legs.map(leg => app.unsealedLegNote(leg, day)); };
  assert.deepEqual(legs.map(leg => app.unsealedLegNote(leg, day)), ['', ''], 'nothing before the check answers');
  const [sealed, gravel] = known(0, 5000);
  assert.equal(sealed, '');
  assert.match(gravel, /leg-warn.*5000 m on unsealed roads/);
  assert.deepEqual(known(0, 500), ['', ''], 'too little for the day to mention');
  assert.ok(known(600, 600).every(Boolean), 'short stretches show when together they earn the day its note');
  assert.match(known(5000, null)[0], /5000 m on unsealed roads/, 'a drive that could not be checked hides nothing about the others');
  const checks: string[] = [];
  assert.match(app.unsealedNote(day, checks), /5000 m of this day(?!.*check every drive).*Try Other routes/);
  assert.match(checks.join(), /check every drive/, 'a failed check is kept apart from the warning');
  state.unsealed.set(app.unsealedKey(day, legs), false);
  assert.equal(app.unsealedNote(day, checks), '');
  assert.match(checks[1]!, /check this route/);
  assert.match(source, /Where to stay tonight.*\n    html\.push\(\.\.\.checks\);/, 'and shown below the day\'s last stop');
  compared = { unsealed: 'less' };
  assert.match(known(0, 5000)[1], /Another route has less/);
  compared = { unsealed: 'least' };
  assert.match(known(0, 5000)[1], /5000 m on unsealed roads, the least of the routes found/);
  assert.doesNotMatch(app.unsealedNote(day, []), /Try Other routes/, 'nothing better to go looking for');
  state.trip.preferences.roadSurface = 'any';
  assert.match(known(0, 5000)[1], /leg-note/, 'no warning when the trip takes any road');
  const before = app.unsealedKey(day, legs);
  legs[1]!.distanceMetres = 8500;
  assert.notEqual(app.unsealedKey(day, legs), before, 'another route from the same answer is checked again');
  assert.match(source, /tollNote\(leg\)\+unsealedLegNote\(leg,day\)/);
});

test('a road driven both ways counts as shared', async () => {
  const { routeRuns } = await inApp('function routeRuns(', '// The lines for routes drawn together', ['routeRuns'], {});
  const [out, , back] = JSON.parse(JSON.stringify(routeRuns([[[0, 0], [0, 1], [0, 2]], [[0, 2], [0, 1], [1, 1]]])));
  assert.deepEqual(out.routes, [0]);
  assert.deepEqual(back.routes, [1]);
  assert.ok(JSON.parse(JSON.stringify(routeRuns([[[0, 0], [0, 1]], [[0, 1], [0, 0]]]))).every((run: any) => String(run.routes) === '0,1'));
});

test('selecting a road finds every drive on it, and not one that only crosses nearby', async () => {
  const { drivesAt } = await inApp('function drivesAt(', 'const ROAD_COLOURS=', ['drivesAt'], {});
  const line = (id: string, ...points: number[][]) => ({ id, flat: points.map(([x, y]) => ({ x: x / 4, y: y / 4 })) });
  const drives = [line('out', [0, 0], [100, 0]), line('back', [100, 0], [50, 0], [50, 80]), line('cross', [70, -50], [70, 50])];
  const at = (x: number, y: number) => [...drivesAt({ x: x / 4, y: y / 4 }, drives, 8, 4)].map((d: any) => d.id);
  assert.deepEqual(at(80, 2), ['out', 'back'], 'the shared road, though the crossing is close');
  assert.deepEqual(at(20, 2), ['out']);
  assert.deepEqual(at(70, 30), ['cross']);
  assert.deepEqual(at(20, 40), [], 'away from any road');
});

test('pointing at a road picks it out until the mouse leaves, and never changes one that was selected', async () => {
  const calls: string[] = [], state: any = { drives: ['a', 'b'] };
  let under: string[] = [];
  const { hoverRoad } = await inApp('function hoverRoad(', '// Selecting a road on the map', ['hoverRoad'], {
    state, roadsAt: () => under,
    showRoad: (found: string[]) => { calls.push('show ' + found); state.road = found; state.roadOff = () => { calls.push('off'); state.road = state.roadOff = null; }; },
  });
  assert.equal(hoverRoad([1, 2]), false);
  under = ['a'];
  assert.equal(hoverRoad([1, 2]), true);
  hoverRoad([1, 3]);
  assert.deepEqual(calls, ['show a'], 'drawn once while the mouse stays on it');
  under = ['a', 'b']; hoverRoad([1, 4]);
  hoverRoad(null); hoverRoad(null);
  assert.deepEqual(calls, ['show a', 'show a,b', 'off']);
  state.roadPopup = {}; state.road = ['b'];
  assert.equal(hoverRoad([1, 2]), true);
  hoverRoad(null);
  assert.equal(calls.length, 3, 'the selected road stays');
});

test('Other routes says which choices use toll or unsealed roads', async () => {
  const { altUnsealed } = await inApp('const altUnsealed=', 'async function openAlternatives(', ['altUnsealed'], {
    WARN_MARK: '', esc: String, fmtDist: (m: number) => m + ' m', tl: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, k) => values[k]!),
  });
  assert.match(altUnsealed(4600), /leg-warn.*About 4600 m on unsealed roads/);
  assert.equal(altUnsealed(0), 'No unsealed roads found.');
  assert.match(altUnsealed(undefined), /Checking/);
  assert.match(altUnsealed(false), /Couldn’t check.*<button[^>]*data-alt-retry>Try again/, 'a failed check never reads as sealed');
  assert.match(source, /r\.tollMetres>0\?/);
  assert.match(source, /geometry:r\.geometry,tollMetres:r\.tollMetres\}/, 'the picked route brings its own tolls, not the old one\'s');
});

test('a drive says how it compares with the routes Other routes found, until the drive changes', async () => {
  const store = new Map<string, string>();
  let now = 1e12;
  const app = await inApp('const COMPARED=', 'function closeAlternatives(', ['saveCompared', 'compareDrive', 'routeTag'], {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    Date: { now: () => now }, renderSidebar() {}, esc: String, tl: String,
  });
  const at = (latitude: number) => ({ latitude, longitude: 144 });
  const route = (distanceMetres: number, durationSeconds: number, tollMetres = 0) => ({ distanceMetres, durationSeconds, tollMetres, geometry: 'line', fromLocation: at(-37), toLocation: at(-38) });
  const first = route(81500, 4680), second = route(71100, 4660), third = route(79200, 5400);
  const compare = (leg: object, metres?: number) => ({ ...app.compareDrive(leg, metres) });
  assert.deepEqual(compare(first, 6000), {}, 'nothing is claimed before Other routes was opened');
  assert.equal(app.routeTag(first), '');

  app.saveCompared(first, [first, second, third], [6000, 14500, 14700]);
  assert.deepEqual(compare(first, 6050), { time: 'fastest', unsealed: 'least' }, 'seconds apart is as fast');
  assert.deepEqual(compare(third), { time: 'faster', unsealed: 'less' }, 'another pick is compared with the same routes');
  assert.match(app.routeTag(first), />Fastest route</);
  assert.match(app.routeTag(third), /is-faster">Faster route available</);
  assert.deepEqual(compare({ ...first, toLocation: at(-39) }, 6000), {}, 'a drive to somewhere else');
  assert.deepEqual(compare({ ...first, geometry: undefined }, 6000), {}, 'a straight line is no route');

  app.saveCompared(first, [first, second], [6000, undefined]);
  assert.equal(compare(first, 6000).unsealed, undefined, 'not the least while a route is unchecked');
  app.saveCompared(first, [route(80000, 3000, 5000), first], []);
  assert.match(app.routeTag(first), /Faster route available, with tolls/);
  now += 31 * 86400000;
  assert.deepEqual(compare(first, 6000), {}, 'forgotten after 30 days');
  store.set('trip-compared', 'null');
  assert.deepEqual(compare(first, 6000), {});
});

test('electric economy units become kWh per 100 km, the same way MPG becomes litres', async () => {
  const { runInNewContext } = await import('node:vm');
  const line = (key: string) => source.slice(source.indexOf(key), source.indexOf('\n', source.indexOf(key)));
  const ctx: Record<string, unknown> = {};
  runInNewContext([line('const MPG_FACTOR='), line('const toLitres='), line('const isElectric=')].join('\n') + ';this.toLitres=toLitres;this.isElectric=isElectric;', ctx);
  const toLitres = ctx.toLitres as Function, isElectric = ctx.isElectric as Function;
  assert.equal(toLitres(18, 'kwh100'), 18);
  assert.ok(Math.abs(toLitres(4, 'mi_kwh') - 15.53) < 0.01, '4 mi/kWh is about 15.5 kWh/100 km');
  assert.deepEqual([isElectric('kwh100'), isElectric('mi_kwh'), isElectric('l100'), isElectric(undefined)], [true, true, false, false]);
});

test('a photo belongs to the day it was added to, else the day it was taken on', async () => {
  const { runInNewContext } = await import('node:vm');
  const line = (key: string) => source.slice(source.indexOf(key), source.indexOf('\n', source.indexOf(key)));
  const state = { days: [{ id: 'd1', date: '2027-01-10' }, { id: 'd2', date: '2027-01-11' }], stops: new Map(), lifecycle: null as unknown };
  const ctx: Record<string, unknown> = { state };
  runInNewContext(source.slice(source.indexOf('const localDay='), source.indexOf('const dateRange=')) + line('function dayDates(') + '\n' + line('function photoDay(') + ';this.dayOf=p=>photoDay(p,dayDates());', ctx);
  const photoDay = ctx.dayOf as Function;
  assert.equal(photoDay({ dayId: 'd1', takenAt: '2027-01-11T09:00:00' }), 'd1');
  assert.equal(photoDay({ takenAt: '2027-01-11T09:00:00' }), 'd2');
  assert.equal(photoDay({ takenAt: '2027-02-01T09:00:00' }), undefined);
  assert.equal(photoDay({}), undefined);
  // Driven in March instead: the real dates count, not the planned ones.
  state.lifecycle = { outcome: { actualStartedAt: '2027-03-02T09:00:00', actualEndedAt: '2027-03-03T17:00:00' } };
  assert.equal(photoDay({ takenAt: '2027-03-03T12:00:00' }), 'd2');
  assert.equal(photoDay({ takenAt: '2027-01-11T09:00:00' }), undefined);
  assert.equal(photoDay({ dayId: 'd1', takenAt: '2027-03-03T12:00:00' }), 'd1');
});

test('looking back maps the stops marked visited, or every stop when none were', async () => {
  const { runInNewContext } = await import('node:vm');
  const line = (key: string) => source.slice(source.indexOf(key), source.indexOf('\n', source.indexOf(key)));
  const ctx: Record<string, unknown> = {};
  runInNewContext(line('function pastPlaces(') + ';this.pastPlaces=pastPlaces;', ctx);
  const pastPlaces = ctx.pastPlaces as Function;
  const stop = (name: string, visitedAt?: string) => ({ stop: { name }, association: visitedAt ? { visitedAt } : {} });
  const names = (days: unknown[]) => JSON.parse(JSON.stringify(pastPlaces({ days }).map((s: { name: string }) => s.name)));
  assert.deepEqual(names([{ stops: [stop('A', 'x'), stop('B')] }, { stops: [stop('C', 'y')] }]), ['A', 'C']);
  assert.deepEqual(names([{ stops: [stop('A'), stop('B')] }]), ['A', 'B']);
  assert.deepEqual(names([]), []);
});

test('the app stays hidden until sign-in is confirmed, so nothing shows before the sign-in screen', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(html, /<body class="signed-out">/, 'hidden from the first paint');
  assert.match(css, /body\.signed-out \.app-shell>:not\(\.auth-view\)\{visibility:hidden\}/);
  const boot = source.slice(source.indexOf('async function boot(){'));
  assert.ok(boot.indexOf("showAuth(") < boot.indexOf("classList.remove('signed-out')"), 'shown only after the user is known');
});

test('driving mode goes dark from sunset to sunrise at the car, or when a light sensor reads dim', () => {
  const pick = (name: string) => source.slice(source.indexOf('function ' + name + '('), source.indexOf('\n}\n', source.indexOf('function ' + name + '(')) + 2);
  const { sunAltitude, driveDark } = new Function(pick('sunAltitude') + pick('driveDark') + 'return { sunAltitude, driveDark };')();
  const melbourne = [-37.81, 144.96];
  // Melbourne, 21 Dec 2026: sunrise about 05:55, sunset about 20:42 local time (UTC+11).
  assert.ok(sunAltitude(Date.UTC(2026, 11, 21, 2), ...melbourne) > 60, 'high at 1 pm');
  assert.ok(sunAltitude(Date.UTC(2026, 11, 21, 12), ...melbourne) < -10, 'below the horizon at 11 pm');
  assert.ok(Math.abs(sunAltitude(Date.UTC(2026, 11, 21, 9, 42), ...melbourne) + 0.833) < 1.5, 'at the horizon around sunset');
  // Above the Arctic Circle in December the sun never rises, which sunrise/sunset times can't say.
  assert.ok(sunAltitude(Date.UTC(2026, 11, 21, 11), 78.2, 15.6) < 0, 'polar night is dark at noon');
  assert.equal(driveDark('auto', 30, null, false), false);
  assert.equal(driveDark('auto', -5, null, false), true);
  assert.equal(driveDark('auto', 30, 3, false), true, 'tunnel by day');
  assert.equal(driveDark('auto', 30, 30, true), true, 'stays dark until clearly bright again');
  assert.equal(driveDark('auto', 30, 80, true), false);
  assert.equal(driveDark('auto', null, null, false), null, 'no fix yet: leave the theme alone');
  assert.equal(driveDark('dark', 30, 500, false), true);
  assert.equal(driveDark('light', -20, 0, true), false);
});

test('saving the app’s name fills in the public map servers, only where empty and not set by the environment', () => {
  for (const url of ['https://nominatim.openstreetmap.org', 'https://overpass-api.de/api/interpreter', 'https://api.open-meteo.com']) assert.ok(source.includes("'" + url + "'"), url);
  assert.match(source, /filter\(\(\[k\]\)=>!views\[k\]\?\.set&&!views\[k\]\?\.locked\)/);
  assert.match(source, /i\.dataset\.admin==='PROVIDER_USER_AGENT'&&i\.value\.trim\(\)\?mapDefaults\(\):\{\}/);
});

test('recording the drive thins straight roads, keeps corners, splits at a gap, and makes a GPX file Trip reads as a track', async () => {
  const { runInNewContext } = await import('node:vm');
  const { parseGpxTrack } = await import('../server/trips/gpx.ts');
  const start = source.indexOf('const toRad='), end = source.indexOf('// Navigation mode:');
  const ctx: Record<string, unknown> = { tl: (t: string) => t, prefs: {}, fmtDist: (m: number) => m };
  runInNewContext(source.slice(start, end) + ';this.addRecPoint=addRecPoint;this.recGpx=recGpx;this.recMetres=recMetres;', ctx);
  const { addRecPoint, recGpx, recMetres } = ctx as any;
  const kept: any[] = [], t0 = Date.parse('2026-12-22T01:00:00Z');
  let s = 0;
  const fix = (lat: number, lon: number) => { s += 3; addRecPoint(kept, { latitude: lat, longitude: lon, t: t0 + s * 1000 }); };
  // 3 km due north then 1 km due east, about 100 km/h with a fix every 3 s (110 fixes).
  for (let i = 0; i <= 36; i++) fix(-38 + i * 0.00075, 145);
  const corner = { latitude: -38 + 36 * 0.00075, longitude: 145 };
  for (let i = 1; i <= 12; i++) fix(corner.latitude, 145 + i * 0.00095);
  assert.ok(kept.length <= 12, 'a straight road keeps a point every 500 m, not every fix: ' + kept.length);
  assert.ok(kept.some(p => p.latitude === corner.latitude && p.longitude === corner.longitude), 'the corner is kept');
  // Standing still adds nothing; ten minutes later, 5 km on, a new segment begins.
  const before = kept.length;
  fix(corner.latitude, 145 + 12 * 0.00095);
  assert.equal(kept.length, before);
  s += 600; fix(-37.95, 145.05); fix(-37.949, 145.05); fix(-37.945, 145.05);
  const track = parseGpxTrack(recGpx(kept));
  assert.equal(track.segmentCount, 2);
  assert.equal(track.pointCount, kept.length);
  assert.ok(Math.abs(track.distanceMetres - recMetres(kept)) < 1, 'the phone shows the distance the server will count');
  assert.ok(track.distanceMetres > 3900 && track.distanceMetres < 4700, 'the corner keeps the true length and the gap is not counted: ' + track.distanceMetres);
  assert.equal(track.startedAt, '2026-12-22T01:00:03.000Z');
  assert.match(html, /id="drive-record"/);
});

test('driving mode asks once per trip before it records, and the button changes the answer', async () => {
  const { runInNewContext } = await import('node:vm');
  const saved = new Map<string, string>(), asked: string[] = [];
  let answer = false, sent = 0;
  const rec = { textContent: '', disabled: false, classList: { toggle() {}, contains: () => false } };
  const ctx: Record<string, unknown> = {
    drive: { rec: null }, state: { trip: { id: 't1' } }, window: {}, tl: (s: string) => s, $: () => rec, fmtDist: () => '', recMetres: () => 0, localToday: () => '2027-01-10',
    localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) },
    askConfirm: async (title: string) => { asked.push(title); return answer; }, api: async () => { sent++; return { id: 'k' }; }, recGpx: () => '', loadTracks: async () => {},
  };
  runInNewContext(source.slice(source.indexOf('const REC_PREFIX='), source.indexOf('// Navigation mode: the map is tilted')) + ';Object.assign(this,{setRecording,askRecord,recChoice,startRec,flushRec});', ctx);
  const { setRecording, askRecord, recChoice, startRec, flushRec, drive, state } = ctx as { setRecording: Function; askRecord: Function; recChoice: Function; startRec: Function; flushRec: Function; drive: any; state: any };
  startRec(recChoice() === 'yes');
  assert.equal(drive.rec.on, false, 'nothing is recorded before the answer');
  await askRecord();
  assert.deepEqual([asked.length, recChoice(), drive.rec.on, rec.textContent], [1, 'no', false, 'Record this drive']);
  setRecording(true);
  assert.deepEqual([recChoice(), drive.rec.on], ['yes', true]);
  const same = drive.rec; same.data.points.push({}, {});
  setRecording(false); setRecording(true);
  assert.equal(drive.rec, same, 'turning it off and on again goes on with the same track');
  await flushRec(); await new Promise(r => setImmediate(r));
  assert.equal(sent, 1);
  state.trip = { id: 't2' }; drive.rec = null;
  assert.equal(recChoice(), null, 'another trip asks again');
  answer = true; await askRecord();
  assert.deepEqual([recChoice(), drive.rec.on], ['yes', true]);
  assert.match(source, /startRec\(recChoice\(\)==='yes'\)/);
  assert.match(source, /if\(!recChoice\(\)&&!window\.tripDemo&&!window\.tripShared\)await askRecord\(\)/);
});

test('Navigation draws the route again only when it changes, not at every GPS fix', async () => {
  const el = { classList: { contains: () => false, toggle() {}, add() {}, remove() {} }, dataset: {}, textContent: '', setAttribute() {} };
  let cleared = 0, lines = 0, moved = 0;
  const prefs = { driveMode: 'nav' }, stop = { id: 'a', name: 'Pier', category: 'beach', location: { latitude: -38, longitude: 144 } }, day = { id: 'd' };
  const drive: any = { pos: { latitude: -37.9, longitude: 144 }, route: { stopId: 'a', points: [[-37.9, 144], [-38, 144]] }, undone: new Set(), map: { gl: { setPadding() {} } },
    layers: { clear: () => cleared++, line: () => lines++, pin() {} } };
  const { renderDrive } = await inApp('function renderDrive(){', '// Unsealed roads between you and the stop', ['renderDrive'], {
    $: () => el, document: { querySelectorAll: () => [] }, window: { tripShared: true }, prefs, drive, state: { days: [day] }, categories: {}, iconFor: {}, STOP_NEAR: 100, WAYS: [], STOP_WAYS: [], COMPASS: [],
    tl: String, esc: String, lookAhead() {}, renderSpeed() {}, viewOnly: () => true, driveTarget: () => ({ day, entry: { stop } }), ensureDriveRoute() {}, guide: () => ({ carrot: stop.location, remaining: 9000, idx: 0 }),
    metresBetween: () => 9000, bearingTo: () => 0, turnCompass() {}, loadSpeeds() {}, fmtDist: String, canVisit: () => false, facing: () => 0, eighth: () => 0, colour: () => '#123456',
    renderNav: () => moved++, renderRough() {}, fitCompass() {},
  });
  renderDrive(); drive.pos = { latitude: -37.91, longitude: 144 }; renderDrive();
  assert.deepEqual([cleared, lines, moved], [1, 1, 2], 'the map still follows the car');
  drive.route.points = [[-37.91, 144], [-38, 144]]; renderDrive();
  assert.equal(lines, 2, 'a new route');
  prefs.driveMode = 'compass'; renderDrive(); renderDrive();
  assert.equal(lines, 4, 'the compass line starts where you are');
  prefs.driveMode = 'nav'; renderDrive();
  assert.equal(lines, 5, 'back from the compass');
});

test('What’s ahead gives the next place of each kind along the road, asks once for each stretch, and says when it could not look', async () => {
  const geo = await inApp('function metresToSegment(', '// Each stretch has its length', ['metresToSegment'], { toRad: (d: number) => d * Math.PI / 180 });
  const { metresBetween, toRad } = await inApp('const toRad=', 'function bearingTo(', ['metresBetween', 'toRad']);
  const { samplePath, pt } = await inApp('const pt=', '// Metres between points of the path', ['samplePath', 'pt'], { metresBetween });
  const { guide } = await inApp('function guide(', '// Each turn is pinned', ['guide'], { metresBetween });
  // A straight road north, 400 km long with a point every 500 m or so, whose first 200 km are the drive to the next stop.
  const road = Array.from({ length: 721 }, (_, i) => [-38 + i * .005, 144]);
  const el = { innerHTML: '', dataset: {} as Record<string, string>, classList: { toggle() {} }, setAttribute() {} };
  const drive: any = { pos: pt(road[0]), route: { stopId: 'a', points: road.slice(0, 361) } }, asked: number[][][] = [];
  let answer = async (): Promise<unknown> => ({ data: [] });
  const app = await inApp('// What\'s ahead:', "$('share-button').addEventListener('click',()=>openShare", ['lookAhead', 'showAhead', 'passes', 'ahead'], {
    metresToSegment: geo.metresToSegment, metresBetween, samplePath, pt, guide, drive, window: { decodeTripPolyline: true }, decodeTripPolyline: (g: unknown) => g, document: {},
    state: { legs: new Map([['d', [{ toStopId: 'a', geometry: road.slice(0, 361) }, { toStopId: 'b', geometry: road.slice(360) }]]]) },
    driveTarget: () => ({ day: { id: 'd' }, entry: { stop: { id: 'a', location: pt(road[360]) } } }), tripVehicle: () => null, isElectric: () => false,
    $: (id: string) => id === 'drive-ahead-retry' ? null : el, tl: (s: string, v: Record<string, string> = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]), esc: String, featureOff: () => false,
    shortDist: (m: number) => Math.round(m / 1000) + ' km', fmtDist: (m: number) => Math.round(m / 1000) + ' km',
    json: (_: string, body: { path: number[][] }) => body, api: async (_: string, body: { path: number[][] }) => { asked.push(body.path); return answer(); },
  });
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const shown = () => [...el.innerHTML.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(m => m[1] + ': ' + m[2].replace(/<[^>]+>/g, ' ').trim().replace(/ +/g, ' '));

  const place = (kinds: string[], north: number, name?: string, east = 144) => ({ kinds, latitude: -38 + north / 111.195, longitude: east, name });
  answer = async () => asked.length === 1 ? { data: [place(['fuel', 'toilets'], 20, 'Ampol'), place(['food'], 30, 'Pub', 144.007), place(['fuel'], 10, 'Two km off', 144.025)] } : { data: [place(['rest'], 210)] };
  app.showAhead(true); await settle();
  assert.deepEqual(shown(), ['Fuel: 20 km Ampol', 'Toilets: 20 km Ampol', 'Food: 30 km Pub · 1 km off the road', 'Rest area: 210 km'], 'the rest area is on the drive after the next stop');
  assert.equal(asked.length, 2);
  assert.ok(asked.every(path => path.length <= 200), 'the server takes at most 200 points');

  drive.pos = pt(road[108]); app.lookAhead(); await settle(); // 60 km on, past the fuel
  assert.match(shown()[0], /Fuel: None in the next 300 km/);
  assert.equal(asked.length, 3, 'only the stretch not asked about yet, although fuel is missing');
  app.lookAhead(); app.showAhead(false); app.showAhead(true); await settle();
  assert.equal(asked.length, 3, 'saved while the page is open');

  // A detour the plan doesn't cover, with the service down.
  answer = async () => { throw Object.assign(new Error('The places service isn’t answering right now.'), { status: 503 }); };
  drive.route = { stopId: 'a', points: road.slice(0, 100).map(([lat, lon]) => [lat, lon + .1]) }; drive.pos = pt(drive.route.points[0]);
  app.lookAhead(); await settle(); app.lookAhead(); await settle();
  assert.match(shown()[0], /Fuel: Not known/); assert.match(el.innerHTML, /role="alert">The places service isn’t answering right now\. <button/);
  assert.equal(asked.length, 4, 'a failure is not asked again until Try again is pressed');

  // Out and back on one road passes a place twice; one just passed is not ahead.
  const there = [[-38, 144], [-37.9, 144], [-37.8, 144]], back = [...there, [-37.9, 144.0001], [-38, 144.0001]], at = back.map((_, i) => i * 11_120);
  assert.deepEqual([...app.passes(back, at, place([], 5))].map((x: any) => Math.round(x.at / 1000)), [5, 39]);
});

test('Navigation shows your speed and the limit of the road you are on, with - for what is not known', async () => {
  const { metresToSegment } = await inApp('function metresToSegment(', '// Each stretch has its length', ['metresToSegment'], { toRad: (d: number) => d * Math.PI / 180 });
  const { metresBetween, toRad } = await inApp('const toRad=', 'function bearingTo(', ['metresBetween', 'toRad']);
  const { bearingTo } = await inApp('function bearingTo(', 'const COMPASS=', ['bearingTo'], { toRad });
  const { samplePath, pt } = await inApp('const pt=', '// Metres between points of the path', ['samplePath', 'pt'], { metresBetween });
  const els: Record<string, any> = {}, prefs: Record<string, string> = {}, drive: any = {}, asked: number[][][] = [];
  const $ = (id: string) => els[id] ??= { textContent: '', setAttribute(_: string, v: string) { this.label = v; } };
  // North for 100 km, then the day's next drive goes on for 50 km more.
  const road = Array.from({ length: 1351 }, (_, i) => [-38 + i * .001, 144]), first = road.slice(0, 901), legs = [{ toStopId: 'a', geometry: first }, { toStopId: 'b', geometry: road.slice(900) }];
  let answer = async (): Promise<unknown> => ({ data: [] }), shared = false;
  const app = await inApp('// What\'s ahead:', "$('share-button').addEventListener('click',()=>openShare", ['loadSpeeds', 'renderSpeed', 'speedRoad', 'speeds'], {
    metresToSegment, metresBetween, bearingTo, samplePath, pt, drive, prefs, $, document: {}, state: { legs: new Map([['d', legs]]) },
    window: { decodeTripPolyline: true, get tripShared() { return shared; } }, decodeTripPolyline: (g: unknown) => g,
    tl: (s: string, v: Record<string, string> = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]), featureOff: (e: any) => !!e.notConfigured,
    json: (_: string, body: { path: number[][] }) => body, api: async (_: string, body: { path: number[][] }) => { asked.push(body.path); return answer(); },
  });
  const shown = () => { app.renderSpeed(); return [els['drive-limit'].textContent, els['drive-pace-number'].textContent, els['drive-pace-unit'].textContent]; };
  assert.deepEqual(shown(), ['-', '-', 'km/h'], 'no GPS yet');
  assert.deepEqual([els['drive-limit'].label, els['drive-pace'].label], ['Speed limit not known', 'Your speed isn’t known']);

  // The whole day is asked for, a stretch at a time, and never twice.
  const load = () => app.loadSpeeds({ id: 'd' }, { id: 'a' }, first, 0);
  shared = true; await load(); assert.equal(asked.length, 0, 'a shared link has no such answers'); shared = false;
  answer = async () => { throw { status: 503 }; };
  await load(); await load(); assert.equal(asked.length, 1, 'a failure is left alone for a minute');
  app.speeds.retryAt = 0; answer = async () => ({ data: [{ id: 1, points: [[-38, 144], [-37.95, 144]], limit: 100, back: 80 }, { id: 2, points: [[-37.95, 144], [-37.9, 144]] }] });
  for (let i = 0; i < 20; i++) await load();
  const count = asked.length;
  assert.ok(count >= 4 && count <= 7, String(count)); assert.ok(asked.every(path => path.length <= 200), 'the server takes at most 200 points');
  assert.equal(asked.at(-1)!.at(-1)![0], road.at(-1)![0], 'to the end of the day');
  await app.loadSpeeds({ id: 'd' }, { id: 'a' }, road.slice(300, 901), 0); assert.equal(asked.length, count, 'a new route on the same road asks nothing');

  const at = (latitude: number, course: number | null, extra = {}) => { drive.pos = { latitude, longitude: 144.0001, accuracy: 5, course, speed: 22.2, ...extra }; return shown(); };
  assert.deepEqual(at(-37.98, 2), ['100', '80', 'km/h']); assert.equal(els['drive-limit'].label, 'Speed limit 100 km/h');
  assert.equal(at(-37.98, 178)[0], '80', 'the other way has its own limit');
  assert.equal(at(-37.98, null, { speed: 0 })[0], '80', 'stopped, it is still the way you were going'); assert.equal(shown()[1], '0');
  assert.equal(at(-37.93, 0)[0], '-', 'a road the map has no limit for');
  assert.equal(at(-37.98, 90)[0], '-', 'a road you only cross');
  assert.equal(at(-37.98, 0, { accuracy: 200 })[0], '-', 'not sure where you are');
  prefs.distance = 'mi'; assert.deepEqual(at(-37.98, 0, { speed: null }), ['62', '-', 'mph']);

  // Two roads side by side: the one you were on, else nothing when their limits differ.
  const side = (id: number, longitude: number, limit?: number, more = {}) => ({ id, points: [[-38, longitude], [-37.9, longitude]], limit, back: limit, ...more });
  const pos = { latitude: -37.95, longitude: 144, accuracy: 5 }, freeway = side(1, 144.00005, 100), beside = side(2, 144.0001, 50);
  assert.equal(app.speedRoad(pos, 0, [freeway, beside], { id: 2 }).limit, 50);
  assert.equal(app.speedRoad(pos, 0, [freeway, beside], null), null);
  assert.equal(app.speedRoad(pos, 0, [freeway, side(2, 144.0001, 100)], null).limit, 100);
  assert.equal(app.speedRoad(pos, 180, [side(1, 144, 100, { oneway: true }), side(3, 144.0002, 60)], null).limit, 60, 'not the other side of a divided road');
});

test('Navigation and Compass share the mode switch, the time left, and Exit beside Skip this stop', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const view = html.slice(html.indexOf('id="drive-view"'), html.indexOf('id="drawer"'));
  assert.match(css, /\[data-mode=nav\] \.drive-head>:not\(\.drive-record,\.drive-modes,\.drive-ahead\)\{display:none\}/);
  assert.match(view, /id="drive-time".*id="drive-sub".*class="drive-actions"><button id="drive-exit" class="drive-exit">Exit<\/button><button id="drive-skip" class="secondary-button">Skip this stop</);
  assert.ok(source.includes("$('drive-exit').addEventListener('click',closeDrive)"));
  assert.doesNotMatch(css, /\[data-mode=nav\] \.drive-(?:bottom|sheet|actions)[^{]*\{[^}]*display:none/);
  assert.doesNotMatch(view, /Navigate<|drive-visited|drive-north-up/);
});

test('driving mode marks a stop visited after two minutes there, and Undo holds until you leave', async () => {
  const { metresBetween } = await inApp('const toRad=', 'function bearingTo(', ['metresBetween']);
  const stops = [{ id: 'a', name: 'Lookout', location: { latitude: -38, longitude: 144 } }, { id: 'b', name: 'Lake', location: { latitude: -39, longitude: 144 } }];
  const run = async (view = false, shared: unknown = undefined) => {
    let now = 1e6, timer: (() => void) | null = null; const visited = new Set<string>(), said: any[] = [];
    const drive: any = { undone: new Set(), skipped: new Set() };
    const { checkStopped } = await inApp('// Driving mode marks the next stop visited', 'async function openDrive(', ['checkStopped'], {
      drive, metresBetween, window: { tripShared: shared }, viewOnly: () => view, renderDrive() {}, Date: { now: () => now }, tl: (s: string, v: any) => s.replace('{name}', v.name),
      driveTarget: () => { const stop = stops.find(s => !visited.has(s.id)); return stop ? { day: { id: 'd' }, entry: { stop } } : null; },
      toggleStopVisited: (_: string, id: string) => { visited.has(id) ? visited.delete(id) : visited.add(id); }, toast: (text: string, undo: () => void) => said.push({ text, undo }),
      setTimeout: (f: () => void) => { timer = f; return 1; }, clearTimeout: () => { timer = null; },
    });
    const fix = (seconds: number, latitude: number, more = {}) => { now += seconds * 1000; drive.pos = { latitude, longitude: 144, accuracy: 10, speed: 0, ...more }; checkStopped(); return [...visited].join(); };
    return { fix, said, quiet: (seconds: number) => { now += seconds * 1000; timer?.(); return [...visited].join(); } };
  };
  const a = await run();
  assert.equal(a.fix(0, -38), ''); assert.equal(a.fix(100, -38.0005, { speed: 1.2 }), '', 'walking around is still there');
  assert.equal(a.fix(10, -38.0005, { accuracy: 900 }), '', 'a rough fix changes nothing');
  assert.equal(a.fix(10, -38), 'a'); assert.equal(a.said[0].text, '✓ Lookout visited');
  a.said[0].undo(); assert.equal(a.fix(300, -38), '', 'not marked again while still there');
  a.fix(60, -38.1, { speed: 20 }); a.fix(60, -38); assert.equal(a.fix(121, -38), 'a', 'back later');
  const b = await run(); b.fix(0, -38); b.fix(60, -38, { speed: 9 }); b.fix(1, -38); assert.equal(b.fix(100, -38), '', 'driving past starts again');
  const c = await run(); c.fix(0, -38); assert.equal(c.quiet(121), 'a', 'a still phone may send no more positions');
  const d = await run(true); d.fix(0, -38); assert.equal(d.fix(121, -38), '', 'someone who can only look');
  const e = await run(true, { drive: 'x' }); e.fix(0, -38); assert.equal(e.fix(121, -38), 'a', 'a co-driver');
});

test('Compass turns with you, and its time is only a rough one', async () => {
  const drive: any = { pos: null, heading: null, map: { fit: (points: unknown, o: any) => fits.push(o.bearing) } }, fits: number[] = [], view = { dataset: { mode: 'compass' } };
  const { facing, eighth, fitCompass, turnDriveMap, WAYS } = await inApp('// The way you are facing', '// Called for every compass reading', ['facing', 'eighth', 'fitCompass', 'turnDriveMap', 'WAYS'], { drive, $: () => view });
  assert.equal(facing(), null); drive.course = 90; assert.equal(facing(), 90, 'stopped, the way it last moved');
  drive.heading = 200; assert.equal(facing(), 200); drive.pos = { course: 234 }; assert.equal(facing(), 234, 'moving, the way the car goes');
  assert.deepEqual([234, 280, 54, 190].map(to => WAYS[eighth(to, 234)]), ['Straight ahead', 'Ahead to the right', 'Behind you', 'Ahead to the left']);
  fitCompass([]); drive.pos.course = 238; turnDriveMap(); drive.pos.course = 250; turnDriveMap();
  assert.deepEqual(fits, [234, 250], 'a small wobble leaves the map alone');
  view.dataset.mode = 'nav'; drive.pos.course = 0; turnDriveMap(); assert.equal(fits.length, 2);
  const { roughTime } = await inApp('function roughTime(', 'function renderRough(', ['roughTime'], { Date, fmtMinutes: (s: number) => s / 60 + 'm', tl: (s: string, v: any) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]) });
  const at = Date.parse('2026-12-13T12:01:00Z'), rough = (min: number) => { const { text, there } = roughTime(min * 60, at); return [text, there.toISOString().slice(11, 16)]; };
  assert.deepEqual([rough(21), rough(4), rough(50), rough(100)], [['20–30 min', '12:30'], ['Under 10 min', '12:00'], ['50m – 70m', '13:00'], ['90m – 150m', '14:00']]);
});

test('the next stop says when to leave and when that gets you there', async () => {
  const { leaveText } = await inApp('function leaveText(', '// The day dated today', ['leaveText'], { fmtHm: String, tl: (s: string, v: any) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]) });
  assert.equal(leaveText({ leaveBy: 5, arrive: 20 }, null), 'Leave by 5 to arrive at 20');
  assert.equal(leaveText({ leaveBy: 5, arrive: 20, planned: 10, late: true }, 5), 'Leave now to arrive at 20, planned 10');
});

test('driving mode takes the screen lock back when the app is shown again', async () => {
  const { runInNewContext } = await import('node:vm');
  const from = source.indexOf("document.addEventListener('visibilitychange',async()=>"), line = source.slice(from, source.indexOf('}});', from) + 4);
  let handler: () => Promise<void> = async () => {}, locks = 0;
  const doc = { hidden: false, addEventListener: (_: string, f: () => Promise<void>) => { handler = f; } };
  const drive = { watch: 1 as number | null, wake: { released: true } as { released: boolean } | null };
  runInNewContext(line, { document: doc, drive, flushRec: () => {}, navigator: { wakeLock: { request: async () => { locks++; return { released: false }; } } } });
  await handler(); assert.equal(locks, 1, 'a released lock is taken back');
  await handler(); assert.equal(locks, 1, 'a held lock is left alone');
  drive.watch = null; drive.wake = null; await handler(); assert.equal(locks, 1, 'not after driving mode closes');
});

test('a vehicle\'s road needs are the least its trips ask for', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('const SURFACE_RANK='), end = source.indexOf('function tripVehicle(){');
  const ctx: Record<string, unknown> = {};
  runInNewContext(source.slice(start, end) + ';this.strictestSurface=strictestSurface;', ctx);
  const strictest = ctx.strictestSurface as (s: string, v?: object) => string;
  assert.equal(strictest('any', { roads: 'sealed_only' }), 'sealed_only');
  assert.equal(strictest('unsealed_preferred', { roads: 'sealed_preferred' }), 'sealed_preferred');
  assert.equal(strictest('sealed_only', { roads: 'sealed_preferred' }), 'sealed_only', 'never loosens the trip');
  assert.equal(strictest('unsealed_preferred', { roads: 'any', offRoad: true }), 'unsealed_preferred');
  assert.equal(strictest('sealed_preferred', undefined), 'sealed_preferred');
});

test('town and highway economy weigh each leg by its average speed', async () => {
  const { runInNewContext } = await import('node:vm');
  const units = source.slice(source.indexOf('const MPG_FACTOR='), source.indexOf('if(!Array.isArray(prefs.vehicles))'));
  const fn = source.slice(source.indexOf('function vehicleEconomy('), source.indexOf('// Each vehicle is edited'));
  const ctx: Record<string, unknown> = { state: { legs: new Map() } };
  runInNewContext(units + fn + ';this.vehicleEconomy=vehicleEconomy;', ctx);
  const econ = ctx.vehicleEconomy as (v: object, legs?: object[]) => number | string;
  const town = { distanceMetres: 10000, durationSeconds: 1200 }, road = { distanceMetres: 90000, durationSeconds: 3600 }; // 30 and 90 km/h
  assert.equal(econ({ economy: 8, townEconomy: 10, highwayEconomy: 6, unit: 'l100' }, [town, road]), 6.4);
  assert.equal(econ({ economy: 8, unit: 'l100' }, [town, road]), 8, 'combined only');
  assert.equal(econ({ economy: 8, townEconomy: 10, highwayEconomy: 6, unit: 'l100' }, []), 8, 'no legs yet');
  // MPG is blended as fuel used, not as an average of MPG figures: 10% at 20 mpg and 90% at 40 mpg is about 36.4 mpg.
  assert.equal(econ({ townEconomy: 20, highwayEconomy: 40, unit: 'mpg_us' }, [town, road]), 36.4);
});

test('the Plan menu chooses the trip\'s Garage car through the trip link API', () => {
  assert.match(html, /id="car-button"/);
  assert.match(source, /\/garage-vehicle'/);
  assert.match(source, /json\('PUT',\{carId:id,distanceUnit,volumeUnit\}\)/);
});

test('Android opens the file browser for photos, as its photo picker takes their location out', () => {
  const line = /^const PHOTO_TYPES=.*$/m.exec(source)![0], types = (userAgent: string) => { const ctx: any = { navigator: { userAgent } }; runInNewContext(line + ';this.types=PHOTO_TYPES', ctx); return ctx.types.split(','); };
  assert.ok(types('Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro) Chrome/143.0.0.0 Mobile').some((t: string) => !t.startsWith('image/')), 'one type that is not an image keeps the picker away');
  for (const other of ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)']) assert.ok(types(other).every((t: string) => t.startsWith('image/')), other);
});

test('a photo known only by its day still gets a stop or a pin to choose', () => {
  const start = source.indexOf('function showPlaced('), code = source.slice(start, source.indexOf('\n}\n', start) + 3);
  const ctx: any = {
    html: '', state: { photos: [{ id: 'a', takenAt: '2026-12-24T13:39:55+11:00' }], days: [], stops: new Map() }, dayDates: () => [], photoDay: () => ({ id: 'day' }),
    esc: String, tl: (s: string) => s, photoUrl: () => '', photoAlt: () => '', photoPicker: () => '', photoBase: () => '',
    openSheet: (_: string, html: string) => { ctx.html = html; }, $: () => ({ querySelectorAll: () => [] }),
  };
  runInNewContext(code, ctx);
  ctx.showPlaced(['a']);
  assert.match(ctx.html, /<select/); assert.match(ctx.html, /data-place="pin"/); assert.doesNotMatch(ctx.html, /On their day/);
  ctx.showPlaced(['a'], [], ['a']);
  assert.match(ctx.html, /On their day/); assert.doesNotMatch(ctx.html, /data-place="pin"/);
});

test('a finished trip colours each stop and road, cuts the recorded road at the stops, and gives photos the colour of where they were taken', () => {
  const cut = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  const place = (latitude: number, longitude: number) => ({ latitude, longitude }), home = place(0, 0), a = place(0, 1), skipped = place(0, 1.5), b = place(0, 2);
  const entry = (id: string, location: object, visitedAt?: string) => ({ stop: { id, name: id, location }, association: { visitedAt } });
  const leg = (fromLocation: object, toLocation: object) => ({ fromLocation, toLocation });
  const ctx: any = {
    window: {}, toRad: (d: number) => d * Math.PI / 180, tl: (s: string, v?: any) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]), localDay: (iso: string) => iso.slice(0, 10), photoDay: (p: any) => p.dayId,
    state: {
      days: [{ id: 'd' }], stops: new Map([['d', [entry('A', a, '2026-12-12T01:00:00Z'), entry('Skipped', skipped), entry('B', b, '2026-12-12T03:00:00Z')]]]),
      legs: new Map([['d', [leg(home, a), leg(a, skipped), leg(skipped, b), leg(b, home)]]]),
      // Out along the equator and back the same way: A is passed twice, and only the first time counts.
      tracks: [{ startedAt: '2026-12-12T00:00:00Z', points: [[[0, 0], [0, .9], [0, 1.2], [0, 2], [0, .5]]] }],
      photos: [
        { id: 'atA', dayId: 'd', stopId: 'A', latitude: 0, longitude: 1 },
        { id: 'toA', dayId: 'd', latitude: .001, longitude: .5, takenAt: '2026-12-12T00:30:00Z' }, { id: 'back', dayId: 'd', latitude: .001, longitude: .5, takenAt: '2026-12-12T05:00:00Z' },
        { id: 'timeOnly', dayId: 'd', takenAt: '2026-12-12T02:00:00Z' }, { id: 'nothing', dayId: 'd' },
      ],
    },
  };
  runInNewContext(cut('function metresBetween(', '\n') + cut('const pt=', '\n') + '\n' + cut('const visitTimeKnown=', '\n') + '\n' + cut('const PART_COLOURS=', 'let storyParts=') + ';this.run=()=>tripParts(["2026-12-12"]);', ctx);
  let { days, photos } = ctx.run(), { roads, stops } = days.get('d');
  assert.deepEqual([...roads.map((r: any) => r.name)], ['On the way to A', 'On the way to B', 'On the way from B'], 'no road to a stop that was skipped');
  const colours = [...roads.map((r: any) => r.colour), ...[...stops.values()].map((s: any) => s.colour)];
  assert.equal(new Set(colours).size, 5);
  const ends = (r: any) => [r.lines[0][0][1], r.lines.at(-1).at(-1)[1]].map(n => Math.round(n * 100) / 100);
  assert.deepEqual([...roads.map(ends)], [[0, 1], [1, 2], [2, .5]]);
  assert.ok(roads.every((r: any) => !r.guess));
  const colourOf = (id: string) => photos.get(id)?.colour;
  assert.deepEqual(['atA', 'toA', 'back', 'timeOnly', 'nothing'].map(colourOf), [stops.get('A').colour, roads[0].colour, roads[2].colour, roads[1].colour, undefined]);
  ctx.state.tracks = [];
  ({ days, photos } = ctx.run()); ({ roads } = days.get('d'));
  assert.deepEqual([...roads.map((r: any) => r.lines.length)], [1, 2, 1], 'nothing recorded: the plan, past the skipped stop');
});

test('the left panel plans and drives the trip, and the right toolbar keeps the journal, sharing and settings', () => {
  const panel = html.slice(html.indexOf('<aside id="itinerary"'), html.indexOf('</aside>', html.indexOf('<aside id="itinerary"')));
  for (const id of ['get-ready', 'car-button', 'checklist-button', 'fuel-button', 'trip-settings', 'trip-lifecycle', 'day-filters', 'ai-button']) assert.match(panel, new RegExp('id="' + id + '"'), id);
  const bar = html.slice(html.indexOf('<header class="topbar">'), html.indexOf('</header>'));
  for (const id of ['journal-button', 'share-button', 'export-button', 'theme-button', 'settings-button']) assert.match(bar, new RegExp('id="' + id + '"'), id);
  for (const gone of ['today-button', 'drive-button', 'new-trip"', 'gmaps-button']) assert.ok(!html.includes('id="' + gone), gone);
  // Get ready shows only before the trip starts; Drive only once it is under way.
  assert.match(source, /\$\('get-ready'\)\.classList\.toggle\('hidden',!trip\|\|ro\|\|!planned\)/);
  assert.match(source, /button\('lifecycle-drive','▲ Drive'/);
});

test('Mark trip done is a button, and the main one once nothing is left to drive', async () => {
  const { runInNewContext } = await import('node:vm');
  const box: any = { classList: { toggle() {} } }, other: any = { classList: { toggle() {} } };
  const stop = (visitedAt?: string) => ({ stop: {}, association: { visitedAt } });
  const state: any = { trip: { id: 't' }, days: [{ id: 'd1', date: '2027-01-10' }, { id: 'd2', date: '2027-01-11' }], stops: new Map(), lifecycle: { phase: 'underway', startedAt: '2027-01-10T00:00:00Z' } };
  const ctx: any = { window: {}, state, ro: false, today: '2027-01-11', $: (id: string) => id === 'trip-lifecycle' ? box : id === 'trip-actions' || id === 'get-ready' ? other : null };
  runInNewContext('const esc=x=>x,tl=x=>x,viewOnly=()=>ro,localToday=()=>today,renderPhoneView=()=>{},garageList=()=>null;'
    + source.slice(source.indexOf('function tripFinished('), source.indexOf('// Get ready: the car')) + ';this.renderLifecycle=renderLifecycle;', ctx);
  // The id of each full-width button in order, with its kind.
  const buttons = () => { ctx.renderLifecycle(); return [...box.innerHTML.matchAll(/id="lifecycle-(\w+)" class="(\w+)-button drive-wide"/g)].map((m: string[]) => m[1] + ' ' + m[2]); };
  const driving = ['drive primary', 'complete secondary'], finished = ['complete primary', 'drive secondary'];
  assert.deepEqual(buttons(), driving, 'no stops yet');
  state.stops = new Map([['d1', [stop('2027-01-10T02:00:00Z')]], ['d2', [stop()]]]);
  assert.deepEqual(buttons(), driving, 'a stop is left on the last day');
  ctx.today = '2027-01-12';
  assert.deepEqual(buttons(), finished, 'the last day is over');
  ctx.today = '2027-01-10';
  state.stops.set('d2', [stop('2027-01-10T05:00:00Z')]);
  assert.deepEqual(buttons(), finished, 'every stop is visited');
  ctx.ro = true;
  assert.deepEqual(buttons(), ['drive primary'], 'someone who can only view');
});

test('a dragged phone sheet rests at the nearest stop, and a flick carries it to the next one', () => {
  const start = source.indexOf('function nearestSnap(');
  const nearestSnap = new Function(source.slice(start, source.indexOf('\n}\n', start) + 2) + 'return nearestSnap;')();
  const stops = { peek: 120, half: 420, full: 780 };
  assert.equal(nearestSnap(400, 0, stops), 'half');
  assert.equal(nearestSnap(700, 0, stops), 'full');
  assert.equal(nearestSnap(60, 0, stops), 'peek');
  assert.equal(nearestSnap(450, 2, stops), 'full', 'flicked up');
  assert.equal(nearestSnap(390, -2, stops), 'peek', 'flicked down');
});

test('the phone layout switches at the same width in the script and the stylesheet, and is kept offline', () => {
  const css = readFileSync(new URL('./phone.css', import.meta.url), 'utf8');
  const width = source.match(/const phone=matchMedia\('\((max-width:\d+px)\)'\)/)?.[1];
  assert.ok(width && css.includes('@media(' + width + '){'));
  assert.match(html, /href="\/phone\.css"/);
  assert.match(source, /cache\.addAll\(\[[^\]]*'\/phone\.css'/);
});

test('the icons in the phone\'s top bar sit in the middle of their buttons', () => {
  const css = readFileSync(new URL('./phone.css', import.meta.url), 'utf8');
  assert.match(css, /\.top-actions \.subtle-button,\.top-actions \.icon-button\{[^}]*justify-content:center/);
});

test('photo pins fill their frame whatever the photo\'s shape', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.photo-frame img\{width:100%;height:100%;[^}]*object-fit:cover/);
});

test('names from a trip reach map popups escaped, and map tips as text', () => {
  assert.match(source, /<strong>'\+esc\(stop\.name\)/);
  assert.match(readFileSync(new URL('./map.js', import.meta.url), 'utf8'), /tip\.setText\(line\.tip\)/);
});

test('Other routes shows only the drive being changed, and the trip comes back when it closes', async () => {
  const calls: string[] = [], state: any = { alt: { remove: () => calls.push('choices gone') }, altRoads: { remove: () => {} }, layers: { show: (on: boolean) => calls.push('trip ' + on) } };
  const { closeAlternatives } = await inApp('function closeAlternatives(', '\n', ['closeAlternatives'], { state });
  closeAlternatives(); closeAlternatives();
  assert.deepEqual(calls, ['choices gone', 'trip true']);
  assert.match(source, /state\.layers\.show\(false\);state\.alt=/);
});

test('an offline save takes the fonts a style names, plain or inside an expression', async () => {
  const { styleFonts } = await inApp('function styleFonts(', '// What both of the map', ['styleFonts'], {});
  const fonts = styleFonts({ layers: [{ layout: { 'text-font': ['Noto Sans Bold'] } }, { layout: {} }, {}, { layout: { 'text-font': ['match', ['get', 'class'], 'a', ['literal', ['Noto Sans Italic']], ['literal', ['Noto Sans Bold']]] } }] });
  assert.deepEqual([...fonts], ['Noto Sans Bold', 'Noto Sans Italic']);
});

test('screens use the size and corner tokens from DESIGN.md, not one-off numbers', () => {
  const own = /\.drive-|\.photo-|\.map-pin|\.compass|\.alt-swatch/; // driving mode and map pins keep their own sizes
  for (const file of ['./styles.css', './phone.css', './src/admin-panels.css']) {
    const css = readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const strays = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector, body]) => !own.test(selector!) && /(?:font-size|font|border-radius):[^;]*?\b(?!0px|16px)\d+px/.test(body!.replace(/^.*--text-xs:.*$/s, '')))
      .map(([, selector]) => selector!.trim());
    assert.deepEqual(strays, [], file);
    assert.doesNotMatch(css, /font:[^;}]*px inherit/, 'browsers drop a font shorthand that ends in inherit');
  }
});

test('every icon a screen draws is in the icon set', () => {
  const have = new Set([...html.matchAll(/<symbol id="i-([a-z]+)"/g)].map(m => m[1]));
  const used = [...html.matchAll(/href="#i-([a-z]+)"/g), ...source.matchAll(/\bicon\('([a-z]+)'\)/g)].map(m => m[1]);
  assert.ok(used.length > 10);
  assert.deepEqual(used.filter(name => !have.has(name)), []);
});

/** Runs part of app.js with stand-ins for the rest: `names` are what the test gets back. */
async function run(names: string[], from: string, to: string, ctx: Record<string, unknown> = {}): Promise<any> {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  const tl = (t: string, v: Record<string, unknown> = {}) => t.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
  Object.assign(ctx, { tl });
  runInNewContext(source.slice(start, end) + names.map(n => `;this.${n}=${n}`).join(''), ctx);
  return ctx;
}

test('Save sends a form once however often it is pressed, and works again after a failure', async () => {
  const elements: Record<string, any> = {};
  const $ = (id: string) => elements[id] ??= { textContent: '', innerHTML: '', open: false, classList: { remove() {} }, remove() {}, showModal() { this.open = true; }, close() { this.open = false; } };
  const { openEditor } = await run(['openEditor'], 'function openEditor(', '\n', { $, fields: () => '', FormData: class { entries() { return []; } } });
  const press = () => $('editor-form').onsubmit({ preventDefault() {} });
  let saves = 0, finish!: (error?: Error) => void;
  const onSave = () => { saves++; return new Promise<void>((resolve, reject) => { finish = error => error ? reject(error) : resolve(); }); };
  openEditor('Add stop', [], onSave);
  const first = press(); press();
  assert.equal(saves, 1, 'a double-click adds one stop');
  assert.equal($('editor-submit').disabled, true);
  finish(new Error('No signal')); await first;
  assert.deepEqual([$('editor').open, $('editor-error').textContent, $('editor-submit').disabled], [true, 'No signal', false]);
  const again = press(); finish(); await again;
  assert.deepEqual([saves, $('editor').open], [2, false]);
  // A slow save must not close, or write its error in, a form opened since.
  openEditor('Add stop', [], onSave); const slow = press(), finishSlow = finish;
  openEditor('Trip settings', [], onSave); finishSlow(); await slow;
  assert.equal($('editor').open, true);
  assert.equal($('editor-submit').disabled, false);
});

/** The app's own code for working drives out again, with a server that answers each day when told to. */
async function mappingApp(stops: Record<string, number[]>, answer: (id: string) => Promise<unknown[]> | unknown[], stopMoves = Promise.resolve()) {
  const at = (latitude: number) => ({ latitude, longitude: 0 });
  const state: any = { trip: { id: 't', startLocation: at(0) }, days: Object.keys(stops).map(id => ({ id })), legs: new Map(), mapping: new Map(), stops: new Map(Object.entries(stops).map(([id, list]) => [id, list.map(n => ({ stop: { id: 's' + n, location: at(n) } }))])) };
  const asked: string[] = [], drawn: string[] = [];
  const app = await inApp('// A day\'s drives while', 'const spinner=', ['guessLegs', 'refreshLegs'], {
    state, stopMoves, prefs: { avoidTolls: true }, samePlace: (a: any, b: any) => a.latitude === b.latitude, metresBetween: (a: any, b: any) => Math.abs(a.latitude - b.latitude) * 1000,
    dayStart: (i: number) => state.days.slice(0, i).reverse().map((d: any) => state.stops.get(d.id)?.at(-1)?.stop.location).find(Boolean) || state.trip.startLocation,
    render: () => { drawn.push(state.days.filter((d: any) => state.mapping.has(d.id)).map((d: any) => d.id).join('')); },
    api: async (path: string) => { const id = path.split('/')[5]!; asked.push(id); return { routeLegs: await answer(id) }; },
  });
  return { ...app, state, asked, drawn, at };
}

test('a change of route is worked out through empty days, so the last one keeps the drive to the destination', async () => {
  const { refreshLegs, asked, drawn, state } = await mappingApp({ a: [1], b: [], c: [], d: [2], e: [] }, id => [{ id, fromLocation: { latitude: 9 }, toLocation: { latitude: 9 } }]);
  await refreshLegs('a');
  assert.deepEqual(asked.splice(0), ['a', 'b', 'c', 'd'], 'up to the next day with stops');
  assert.deepEqual(drawn, ['abcd', 'bcd', 'cd', 'd', ''], 'shown at once, then each day as it comes');
  await refreshLegs('d');
  assert.deepEqual(asked, ['d', 'e'], 'and to the end when none follow');
  assert.equal(state.legs.get('e')[0].id, 'e');
});

test('while drives are worked out, known ones stay and the rest are guessed', async () => {
  const { refreshLegs, state, at } = await mappingApp({ a: [1, 3, 2] }, () => { throw new Error('offline'); });
  state.legs.set('a', [{ id: 'known', fromLocation: at(0), toLocation: at(1), toStopId: 's1', distanceMetres: 1234, durationSeconds: 60, provider: 'osrm' }]);
  const done = refreshLegs('a'), legs = plain(state.legs.get('a'));
  assert.deepEqual(legs.map((l: any) => [l.fromStopId, l.toStopId, l.distanceMetres, !!l.pending]), [[undefined, 's1', 1234, false], ['s1', 's3', 2000, true], ['s3', 's2', 1000, true], ['s2', undefined, 2000, true]]);
  await done;
  assert.equal(state.mapping.size, 0, 'the loading circle stops when the server can\'t be reached');
  assert.equal(state.legs.get('a').length, 4, 'and the guesses stay');
});

test('a day changed again while its drives are worked out never shows the old answer', async () => {
  const answers: Array<(legs: string[]) => void> = [];
  const { refreshLegs, state, asked } = await mappingApp({ a: [1] }, () => new Promise(resolve => { answers.push(resolve); }));
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const done = refreshLegs('a'); await wait();
  refreshLegs('a'); answers[0]!(['old']); await wait();
  assert.notDeepEqual(plain(state.legs.get('a')), ['old']);
  assert.ok(state.mapping.has('a'), 'still being worked out');
  answers[1]!(['new']); await done;
  assert.deepEqual([asked, state.legs.get('a'), state.mapping.size].map(plain), [['a', 'a'], ['new'], 0]);
});

test('drives are only worked out once the change is saved', async () => {
  let save = () => {};
  const { refreshLegs, asked } = await mappingApp({ a: [1] }, () => [], new Promise<void>(resolve => { save = resolve; }));
  const done = refreshLegs('a'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(asked, []);
  save(); await done;
  assert.deepEqual(asked, ['a']);
});

test('adding or removing a day keeps the end date in step only when the dates matched before', async () => {
  const sent: any[] = [];
  const state: any = { trip: { id: 't', startDate: '2026-12-30', endDate: '2026-12-31' }, days: [1, 2, 3] };
  const { moveEndDate } = await run(['daySpan'], 'const daySpan=', 'const dayLabel=', {}).then(async ({ daySpan }) =>
    run(['moveEndDate'], 'async function moveEndDate(', 'async function addDay(', { daySpan, state, json: (_m: string, b: object) => b, api: async (_p: string, b: object) => { sent.push(b); } }));
  assert.equal(await moveEndDate(2), '2027-01-01');
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ endDate: '2027-01-01' }]);
  assert.equal(await moveEndDate(5), '', 'dates that never matched are left alone');
  assert.equal(sent.length, 1);
});

test('driving mode asks for a route with the trip\'s road setting and the tolls setting', async () => {
  const asked: any[] = [];
  const state = { trip: { preferences: { roadSurface: 'sealed_only' } }, legs: new Map() }, prefs = { avoidTolls: true };
  const { ensureDriveRoute } = await run(['ensureDriveRoute'], 'async function ensureDriveRoute(', '// Called for every compass reading', { state, prefs, drive: {}, window: {}, Date, renderDrive() {}, json: (_m: string, b: object) => b, api: async (_p: string, b: object) => { asked.push(b); return null; } });
  await ensureDriveRoute({ latitude: 1, longitude: 2 }, { id: 's', location: {} }, { id: 'd' });
  assert.deepEqual(JSON.parse(JSON.stringify([asked[0].options, asked[0].relax])), [{ avoidTolls: true, roadSurface: 'sealed_only' }, true]);
});

test('one of the person\'s own vehicles can replace the trip\'s Garage car, and raises the road setting it needs', async () => {
  const calls: string[] = [], saved: Record<string, string> = { 'trip-fuel:t': '{"vehicleId":"garage","economy":9}' }, toasts: string[] = [];
  const state: any = { trip: { id: 't', preferences: { roadSurface: 'any' } }, car: { linked: true } };
  const { useOwnVehicle } = await run(['useOwnVehicle'], 'async function useOwnVehicle(', 'async function openFuelEstimate(', {
    state, setTripCar: async () => { calls.push('DELETE /car'); }, render() {}, toast: (m: string) => toasts.push(m), $: () => ({ classList: { add() {} } }), strictestSurface: () => 'sealed_only',
    localStorage: { getItem: (k: string) => saved[k], setItem: (k: string, v: string) => { saved[k] = v; } }, json: (method: string, body: object) => ({ method, body }),
    api: async (path: string, o: any) => { calls.push(o.method + ' ' + path); return o.method === 'DELETE' ? { linked: false } : { trip: { preferences: { roadSurface: 'sealed_only' } } }; } });
  await useOwnVehicle({ id: 'v', name: 'Van' });
  assert.deepEqual(calls, ['DELETE /car', 'PATCH /api/trips/t']);
  assert.equal(state.trip.preferences.roadSurface, 'sealed_only');
  assert.equal(saved['trip-fuel:t'], '{"vehicleId":"v"}', 'figures typed for the last car are dropped');
  assert.match(toasts[0], /Van needs sealed roads/);
});

const inApp = async (from: string, to: string, names: string[], globals: Record<string, unknown> = {}) => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  const ctx: Record<string, any> = { ...globals };
  runInNewContext(source.slice(start, end) + ';' + names.map(n => `this.${n}=${n};`).join(''), ctx);
  return ctx;
};
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test('a drive longer than the most in 1 go asks for a stop in between', async () => {
  const tl = (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
  const state: any = { trip: { preferences: { maxLegMinutes: 60 } }, stops: new Map([['d', [{ stop: { id: 'b' }, association: {} }]]]) };
  let viewing = false, ai = true;
  const { longDriveNote } = await inApp('function longDriveNote(', "// Offline trip: this trip's", ['longDriveNote'], { state, fmtMinutes: String, tl, esc: String, viewOnly: () => viewing, featureOn: () => ai });
  const note = (hours: number) => longDriveNote({ id: 'leg', toStopId: 'b', durationSeconds: hours * 3600 }, { id: 'd' });
  assert.equal(note(1), '');
  assert.match(note(2), /Add a stop in between.*data-break-leg="leg".*Find a stop/);
  assert.match(note(3.5), /at least 3 stops/);
  ai = false;
  assert.match(note(2), /＋ Add stop/);
  viewing = true;
  assert.doesNotMatch(note(2), /button/);
  state.stops.get('d')[0].association.visitedAt = 'now';
  assert.equal(note(2), '', 'already driven');
  state.stops.clear(); state.trip.preferences = {};
  assert.equal(note(9), '', 'no limit set');
  assert.match(source, /longDriveNote\(leg,day\)/);
});

test('opening hours typed for a stop are kept with the rest of its details', async () => {
  await import('./hours.js');
  const { withHours } = await inApp('function withHours(', 'const providerNames=', ['withHours'], { typedHours: (globalThis as any).typedHours, tl: String });
  const kept = (details: unknown, text: string) => JSON.parse(JSON.stringify(withHours(details, text)));
  const osm = { address: '1 Pier St', openingHours: ['sunrise-sunset'], source: { provider: 'nominatim' } };
  assert.deepEqual(kept(null, 'Mon-Fri 7am-3pm'), { source: { provider: 'manual' }, openingHours: ['Mo-Fr 07:00-15:00'] });
  assert.deepEqual(kept(osm, 'Daily 7am-3pm'), { ...osm, openingHours: ['Mo-Su 07:00-15:00'] });
  assert.deepEqual(kept(osm, ''), { address: osm.address, source: osm.source });
  assert.equal(withHours({ source: { provider: 'manual' }, openingHours: ['24/7'] }, ''), null);
  assert.throws(() => withHours(osm, 'most days'), /can't read/);
});

test('Trip\'s own hours row is hidden only while Google\'s card shows', async () => {
  let hidden = false;
  const row = { classList: { toggle: (_: string, on: boolean) => { hidden = on; } } }, card = (parts: string[], away = false) => ({ hidden: away, querySelector: (part: string) => parts.includes(part) || null });
  let children: object[] = [];
  const { showOneHours } = await inApp('function showOneHours(', '// Google\'s card under a stop', ['showOneHours'], { $: (id: string) => id === 'details-hours' ? row : { children } });
  const says = (...cards: object[]) => { children = cards; showOneHours(); return hidden; };
  assert.equal(says(), false, 'Google is not set up');
  assert.equal(says(card(['iframe', '[role=status]'])), false, 'still asking');
  assert.equal(says(card(['[role=status]'])), false, 'Google has no answer');
  assert.equal(says(card(['iframe'], true)), false, 'another stop\'s card');
  assert.equal(says(card(['iframe'], true), card(['iframe'])), true);
});

test('a stop that is closed when you get there says so', async () => {
  await import('./hours.js');
  const { openTimes } = globalThis as any, tl = (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
  const state: any = {}, clock = (m: number) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, '0')}`;
  const { closedNote } = await inApp('function closedText(', '// "No car for this trip"', ['closedNote'], { state, openTimes, tl, esc: String, fmtHm: clock });
  const friday = { date: '2027-03-12' };
  const note = (hours: string | undefined, arrive: number, { minutes = 60, category = 'attraction', day = friday as object, visitedAt = undefined as string | undefined } = {}) =>
    closedNote({ stop: { durationMinutes: minutes, category, details: hours ? { openingHours: [hours] } : undefined }, association: { visitedAt } }, day, arrive).replace(/<[^>]*>/g, '');
  const hours = 'Mo-Fr 09:00-12:00,13:00-17:00';
  assert.equal(note(hours, 540), '');
  assert.equal(note(hours, 960), '', 'leaves as it closes');
  assert.equal(note(hours, 480), '⚠ Closed when you get there. It opens at 9:00.');
  assert.equal(note(hours, 720), '⚠ Closed when you get there. It opens at 13:00.', 'closed over lunch');
  assert.equal(note(hours, 990), '⚠ Closes at 17:00, before your visit ends.');
  assert.equal(note(hours, 1020), '⚠ Closed when you get there. It closes at 17:00.');
  assert.equal(note('Sa-Su 09:00-17:00', 600), '⚠ Closed all day on Friday.');
  assert.equal(note('Sa 00:00-03:00', 1500), '', 'a day that runs past midnight is into Saturday');
  assert.equal(note(hours, 1500), '⚠ Closed all day on Saturday.');
  assert.equal(note(hours, 990, { category: 'accommodation' }), '', 'a place to stay only has to be open on arrival');
  for (const [what, text] of Object.entries({ 'no hours': note(undefined, 480), unreadable: note('by appointment', 480), 'no date': note(hours, 480, { day: {} }), 'no times': note(hours, NaN), visited: note(hours, 480, { visitedAt: 'x' }) })) assert.equal(text, '', what);
  state.lifecycle = { outcome: {} };
  assert.equal(note(hours, 480), '', 'the trip is done');
  assert.equal(source.match(/\+closedNote\((?:entry|e|\{stop,association\}),day,/g)?.length, 4, 'in the itinerary, the stop\'s details, its popup and today\'s plan');
});

test('a day on the road over a meal with no food stop at the time says so', async () => {
  const { todayTimes } = await inApp('const hm=', '// The day to drive now', ['todayTimes']);
  const { missingMeals } = await inApp('const FOOD_STOPS=', 'function mealNote(', ['missingMeals'], { todayTimes });
  const stop = (id: string, category: string, durationMinutes: number) => ({ stop: { id, category, durationMinutes }, association: {} });
  const windows = [['lunch', 660, 840], ['dinner', 1020, 1200]];
  const meals = (entries: unknown[], legs: unknown[] = []) => plain(missingMeals(entries, legs, 540, windows)).map((w: any) => w[0]);
  assert.deepEqual(meals([stop('a', 'beach', 60)]), [], 'home before lunch');
  assert.deepEqual(meals([stop('a', 'beach', 180)]), ['lunch']);
  assert.deepEqual(meals([stop('a', 'beach', 60)], [{ durationSeconds: 3 * 3600 }]), ['lunch'], 'the drive home counts');
  assert.deepEqual(meals([stop('a', 'beach', 122), stop('b', 'cafe', 30), stop('c', 'beach', 180)]), ['lunch'], 'a coffee at 11:02 is not lunch');
  assert.deepEqual(meals([stop('a', 'beach', 150), stop('b', 'cafe', 45)]), [], 'a longer visit is');
  assert.deepEqual(meals([stop('a', 'beach', 80), stop('b', 'cafe', 45), stop('c', 'beach', 180)]), ['lunch'], 'unless most of it is before lunchtime');
  assert.deepEqual(meals([stop('a', 'beach', 270), stop('b', 'cafe', 45), stop('c', 'beach', 30)]), [], 'a late one that ends after lunchtime still counts');
  assert.deepEqual(meals([stop('a', 'beach', 122), stop('b', 'lunch', 30), stop('c', 'beach', 180)]), [], 'a stop marked Lunch counts however short');
  assert.deepEqual(meals([stop('b', 'cafe', 30), stop('a', 'beach', 180)]), ['lunch'], 'a morning coffee is not lunch');
  assert.deepEqual(meals([stop('a', 'beach', 150), stop('b', 'lunch', 60), stop('c', 'beach', 300)]), ['dinner']);
  assert.match(source, /unsealedNote\(day,checks\)\+mealNote\(day\)/);
});

test('a stop\'s popup on the map gives its day and the itinerary\'s planned times', async () => {
  const { fmtMinutes } = await inApp('function fmtMinutes(', '\n', ['fmtMinutes']);
  const times = await inApp('const hm=', '// The day to drive now', ['plannedStop', 'todayTimes', 'fmtHm'], { fmtMinutes });
  const stop = (id: string, name: string, durationMinutes: number) => ({ stop: { id, name, durationMinutes, category: name.startsWith('Lunch') ? 'lunch' : 'photo', location: { label: name.replace('Lunch in ', ''), latitude: 1, longitude: 2 } }, association: {} });
  const days = [{ id: 'one' }, { id: 'two' }];
  const state = { days, stops: new Map([['two', [stop('a', 'Lake', 60), stop('b', '<Ruins>', 15), stop('c', 'Cabin', 0), stop('d', 'Lunch in Daylesford', 60)]]]), legs: new Map([['two', [{ toStopId: 'a', durationSeconds: 1800 }, { toStopId: 'b', durationSeconds: 1800 }]]]) };
  let viewing = false, google = false;
  const looked: string[] = [], known = new Map<string, unknown>(), photo = await inApp('// Photos of stops, from', 'async function findPhotos(', ['photoKey'], { esc: String });
  Object.assign(state, { placePhotos: known });
  const { stopPopup } = await inApp('function stopPopup(', 'function renderMap(', ['stopPopup'], {
    closedNote: () => '<closed>',
    ...times, state, featureOn: () => true, googleOn: () => google, googleSmall: (place: any) => 'GOOGLE ' + place.name, photoKey: photo.photoKey, placePhotosHtml: () => '', findPhotos: (place: any) => looked.push(place.name), viewOnly: () => viewing, categories: { photo: 'Photography' }, dayStartMin: () => 540, googleMapsStopUrl: () => '#',
    esc: (text: string) => String(text).replace(/</g, '&lt;'), tl: (text: string, values: any = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]),
  });
  // 9:00 drive, Lake 9:30 to 10:30, drive, the ruins 11:00 to 11:15.
  const html = stopPopup(days[1], 1);
  assert.ok(html.includes('Day 2 · ' + times.fmtHm(660) + ' – ' + times.fmtHm(675)), html);
  assert.ok(html.includes('&lt;Ruins>'), 'names are escaped');
  assert.ok(stopPopup(days[1], 2).includes('Day 2 · ' + times.fmtHm(675) + '</span>'), 'only an arrival for a stop with no length');
  assert.match(html, /data-popup-remove="b" data-day-id="two"/);
  assert.match(html, /data-popup-edit="b"/);
  assert.deepEqual(looked, [], 'no photos are looked up when there is no room for them');
  assert.match(stopPopup(days[1], 0, true), /ai-photos loading/);
  stopPopup(days[1], 3, true);
  assert.deepEqual(looked, ['Lake', 'Daylesford'], 'a meal in a town is pictured by the town');
  known.set('Lake|1,2', []);
  assert.doesNotMatch(stopPopup(days[1], 0, true), /loading/);
  assert.equal(looked.length, 2, 'a place with no photos is not looked up again');
  google = true; known.clear();
  assert.match(stopPopup(days[1], 3, true), /GOOGLE Daylesford/);
  assert.doesNotMatch(stopPopup(days[1], 3), /GOOGLE/, 'nor is Google when the details panel shows it already');
  assert.equal(looked.length, 2, 'Wikimedia is only the backup while Google is on');
  viewing = true;
  assert.doesNotMatch(stopPopup(days[1], 1), /data-popup-(edit|remove)/, 'a trip shared to look at has no Edit or Remove');
});

test('a missing meal is added into the drive under way at mealtime', async () => {
  const { todayTimes } = await inApp('const hm=', '// The day to drive now', ['todayTimes']);
  const { driveTimes, mealDrive, pointAlong } = await inApp('function driveTimes(', '// When a day sets off', ['driveTimes', 'mealDrive', 'pointAlong'], { todayTimes, metresBetween: (a: any, b: any) => Math.hypot(a.latitude - b.latitude, a.longitude - b.longitude) });
  const stop = (id: string, durationMinutes: number) => ({ stop: { id, durationMinutes }, association: {} });
  const leg = (toStopId: string | undefined, hours: number) => ({ toStopId, durationSeconds: hours * 3600 });
  const day = [stop('a', 120), stop('b', 240)], legs = [leg('a', 1), leg('b', 1), leg(undefined, 2)];
  // 9:00 drive, a 10:00 to 12:00, drive, b 13:00 to 17:00, drive home until 19:00.
  assert.deepEqual(plain(driveTimes(day, legs, 540).map((t: any) => [t.leave, t.arrive])), [[540, 600], [720, 780], [1020, 1140]], 'shown when a road is selected on the map');
  assert.deepEqual(plain(driveTimes([], [legs[2]], 540)), [{ leg: plain(legs[2]), leave: 540, arrive: 660 }], 'a day that is only a drive');
  assert.equal(mealDrive(day, legs, 540, 660, 840).leg.toStopId, 'b', 'lunch goes between a and b');
  assert.equal(mealDrive(day, legs, 540, 1020, 1200).leg, legs[2], 'dinner goes on the drive home');
  assert.deepEqual([[660, 840], [1020, 1200], [540, 600]].map(([from, to]) => mealDrive(day, legs, 540, from, to).share), [0.5, 0.75, 0.5], 'how far along that drive the middle of the mealtime is');
  assert.equal(mealDrive(day, legs, 540, 600, 700).share, 1, 'a mealtime spent at a stop looks around that stop');
  assert.deepEqual(plain([0, 0.5, 0.75, 1].map(share => pointAlong([[0, 0], [0, 2], [0, 2], [2, 2]], share))), [[0, 0], [0, 2], [1, 2], [2, 2]].map(([latitude, longitude]) => ({ latitude, longitude })));
  assert.deepEqual(plain(pointAlong([[1, 1], [1, 1]], 0.5)), { latitude: 1, longitude: 1 }, 'a drive to the same place');
  assert.deepEqual(plain(mealDrive(day, [], 540, 660, 840).leg), { toStopId: 'b' }, 'also with no route worked out');
  assert.equal(mealDrive([], [], 540, 660, 840).leg, undefined, 'an empty day takes it last');
  assert.match(source, /data-add-stop="'\+esc\(day\.id\)\+'" data-meal=/, 'data-add-stop also hides the button on a trip shared to look at');
});

test('the trip menu leaves finished trips to the journal', async () => {
  const menu: any = { innerHTML: '', querySelectorAll: () => [] };
  const trip = (id: string, status: string) => ({ id, name: id, status, updatedAt: '2026-12-01' });
  const state: any = { trips: [trip('plan', 'draft'), trip('finished', 'completed'), trip('old', 'archived')], started: {} }, isDone = (t: any) => t.status !== 'draft';
  const { renderTrips } = await inApp('const today=()=>new Date()', '// Totals change with every edit', ['renderTrips'],
    { state, isDone, icon: () => '', tl: (x: string) => x, esc: (x: string) => x, viewOnly: () => false, $: (id: string) => id === 'trip-menu' ? menu : { addEventListener() {} } });
  const listed = () => { renderTrips(); return [...menu.innerHTML.matchAll(/data-trip="(\w+)"/g)].map((m: string[]) => m[1]); };
  assert.deepEqual(listed(), ['plan']);
  state.trips.shift();
  assert.deepEqual(listed(), []);
  assert.match(menu.innerHTML, /Finished trips are in the Journal/);
});

test('trips are under way once started, whatever their dates say', async () => {
  const state: any = { started: {} };
  const { tripGroup } = await inApp('function tripGroup(', '\n', ['tripGroup'], { state, today: () => '2026-12-23' });
  const dated = { id: 'a', status: 'planned', startDate: '2026-12-22', endDate: '2026-12-25' };
  assert.equal(tripGroup(dated), 'upcoming', 'its dates have come but nobody has started it');
  assert.equal(tripGroup({ ...dated, startDate: '2026-12-01', endDate: '2026-12-02' }), 'past');
  assert.equal(tripGroup({ id: 'b', status: 'draft' }), 'undated');
  state.started = { a: '2026-12-22T08:00:00Z', b: '2026-12-22T08:00:00Z' };
  assert.equal(tripGroup(dated), 'now');
  assert.equal(tripGroup({ id: 'b', status: 'draft' }), 'now', 'also with no dates');
  assert.equal(tripGroup({ ...dated, status: 'completed' }), 'done');
});

test('fuel is priced per US gallon beside US MPG, and kept per litre', async () => {
  const { pricePer, priceLitre } = await inApp('const pricePer=', 'const priceLabel=', ['pricePer', 'priceLitre']);
  assert.equal(pricePer(priceLitre(3.499, 'mpg_us'), 'mpg_us'), 3.499);
  assert.equal(pricePer(1, 'mpg_us'), 3.7854);
  assert.equal(pricePer(1.859, 'mpg_uk'), 1.859, 'the UK sells fuel by the litre');
  assert.equal(pricePer('', 'mpg_us'), '');
});

test('interests are tick boxes, and new stops start with the default visit', () => {
  assert.match(source, /name:'interests',label:'Interests',type:'checks'/);
  assert.doesNotMatch(source, /Unknown interests/);
  assert.match(source, /value:toHours\(s\?\.durationMinutes\?\?defaultVisit\(meal\)\)/);
});

test('lengths are typed in hours, and saved minutes survive the round trip', async () => {
  const { toHours, toMinutes } = await inApp('// Lengths are typed in hours', 'function fmtMinutes(', ['toHours', 'toMinutes'], {});
  assert.equal(toMinutes('3.5'), 210); assert.equal(toMinutes('2.75'), 165);
  assert.equal(toHours(45), 0.75);
  for (let m = 0; m <= 1440; m++) assert.equal(toMinutes(String(toHours(m))), m);
  assert.doesNotMatch(source, /label:'[^']*\(minutes\)'|step="5"/, 'no field asks for minutes');
});

// The settings code with a stand-in account, browser storage and server.
async function settingsApp(store: Record<string, string>, account: Record<string, unknown>, user = 'ada') {
  const localStorage = new Proxy(store, { get: (t, k: string) => k === 'getItem' ? (key: string) => t[key] ?? null : k === 'setItem' ? (key: string, v: string) => { t[key] = v; } : t[k] });
  const net = { down: false };
  const api = async (_path: string, options?: { body: string }) => {
    if (net.down) throw new Error('offline');
    if (options) { Object.assign(account, JSON.parse(options.body)); return {}; }
    return { preferences: structuredClone(account) };
  };
  const defaults = source.slice(source.indexOf('const PREF_DEFAULTS'), source.indexOf('// Vehicles, each with')).replace('const prefs = loadPrefs();', 'const prefs = loadPrefs();if(!prefs.vehicles)prefs.vehicles=[];');
  const { runInNewContext } = await import('node:vm');
  const ctx: Record<string, any> = { localStorage, api, me: { user: { id: user }, authDisabled: false }, state: {}, applyAccent() {}, renderSidebar() {}, toast() {}, json: (method: string, body: unknown) => ({ method, body: JSON.stringify(body) }), window: { addEventListener() {} } };
  runInNewContext(defaults + source.slice(source.indexOf('function savePref('), source.indexOf('// Sign-in (server/auth.ts)')) + ';Object.assign(this,{prefs,syncPrefs,savePref,pushPrefs});', ctx);
  return { ...ctx, net, sync: async () => { const changed = await ctx.syncPrefs(); await ctx.pushPrefs(); return changed; } } as Record<string, any>;
}

test('what each browser already held is kept when settings move to the account', async () => {
  const account: Record<string, any> = {};
  const outback = { id: '1', name: 'Outback', economy: 8, unit: 'l100' };
  // The phone goes first, with nothing but defaults: it must not stop the computer's settings getting in.
  const phone = await settingsApp({}, account);
  await phone.sync();
  assert.deepEqual(account, {});
  const computer = await settingsApp({ 'trip-prefs': JSON.stringify({ visitMinutes: 90, home: { label: 'Lorne' }, vehicles: [outback], packingLists: [{ name: 'Beach', items: ['Towels'] }] }) }, account);
  await computer.sync();
  assert.equal(account.visitMinutes, 90); assert.deepEqual(account.home, { label: 'Lorne' });
  assert.equal(await phone.sync(), true);
  assert.equal(phone.prefs.visitMinutes, 90); assert.equal(phone.prefs.vehicles[0].name, 'Outback');
  // A tablet with the same car under another id, a car of its own, and a different list.
  const tablet: Record<string, string> = { 'trip-prefs': JSON.stringify({ vehicles: [{ ...outback, id: '9' }, { id: '2', name: 'Van', economy: 11, unit: 'l100' }], packingLists: [{ name: 'Beach', items: ['Umbrella'] }] }), 'trip-fuel:t1': JSON.stringify({ vehicleId: '9' }) };
  await (await settingsApp(tablet, account)).sync();
  assert.deepEqual(account.vehicles.map((v: any) => v.id), ['1', '2'], 'the same car is not listed twice');
  assert.deepEqual(account.packingLists, [{ name: 'Beach', items: ['Towels', 'Umbrella'] }]);
  assert.equal(JSON.parse(tablet['trip-fuel:t1']!).vehicleId, '1', 'the trip still has its car');
  // Removed on one device stays removed on the others.
  computer.savePref('vehicles', []); await computer.pushPrefs(); await phone.sync();
  assert.deepEqual(plain(phone.prefs.vehicles), []);
});

test('a setting changed with no signal is sent later, and wins over the account until then', async () => {
  const account: Record<string, any> = { visitMinutes: 30 }, browser: Record<string, string> = {};
  const app = await settingsApp(browser, account);
  await app.sync();
  app.net.down = true;
  app.savePref('visitMinutes', 75); await app.pushPrefs();
  assert.equal(account.visitMinutes, 30);
  const reopened = await settingsApp(browser, account);
  await reopened.sync();
  assert.equal(reopened.prefs.visitMinutes, 75); assert.equal(account.visitMinutes, 75);
});

test('the next person to sign in on a browser never gets the last one\'s settings', async () => {
  const browser: Record<string, string> = { 'trip-prefs': JSON.stringify({ home: { label: 'Ada\'s house' }, visitMinutes: 90 }) };
  await (await settingsApp(browser, {})).sync();
  const mia: Record<string, any> = {}, app = await settingsApp(browser, mia, 'mia');
  app.net.down = true;
  await app.syncPrefs().catch(() => {});
  assert.equal(app.prefs.home, undefined, 'not even with no signal'); assert.equal(app.prefs.visitMinutes, 45);
  app.net.down = false; await app.sync();
  assert.deepEqual(mia, {}); assert.doesNotMatch(browser['trip-prefs']!, /Ada/);
});

test('AI ideas show each stop\'s photos with their credit, and can ask again after a failure', async () => {
  const note: any = { isConnected: true, textContent: '', insertAdjacentHTML() {}, querySelector: () => ({ addEventListener(_: string, f: () => Promise<void>) { note.retry = f; } }) };
  const place = (id: string, name: string, extra = {}) => ({ id, name, location: { label: name, latitude: 1, longitude: 2 }, ...extra });
  const rock = place('a', 'Rock'), lunch = { ...place('b', 'Daylesford', { eateries: 9 }), name: 'Lunch in Daylesford' };
  const classList = { remove() {} }, boxes = [{ dataset: { placePhotos: 'a' }, innerHTML: '', classList }, { dataset: { placePhotos: 'b' }, innerHTML: '', classList }];
  const asked: string[] = [];
  let down = true;
  const { loadPlacePhotos } = await inApp('// Photos of stops, from', '// The trip\'s Garage car.', ['loadPlacePhotos'], {
    state: { placePhotos: new Map() }, featureOn: () => true, googleOn: () => false, featureOff: () => false, json: (_: string, body: unknown) => ({ body }), document: { querySelectorAll: () => boxes },
    esc: (text: string) => String(text).replace(/</g, '&lt;'), tl: (text: string, v: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => v[key]),
    api: async (_: string, o: any) => {
      asked.push(o.body.label);
      if (o.body.label === 'Rock' && down) throw new Error('busy');
      return { data: [{ thumbUrl: 'https://thumb.wikimedia.org/a.jpg', pageUrl: 'https://commons.wikimedia.org/a', title: 'A', author: '<b>Sam', license: 'CC BY 2.0' }] };
    },
  });
  await loadPlacePhotos([rock, lunch], note);
  assert.deepEqual(asked, ['Rock', 'Daylesford'], 'a meal in a town is pictured by the town');
  assert.equal(boxes[0].innerHTML, '');
  assert.match(boxes[1].innerHTML, /&lt;b>Sam, CC BY 2\.0/);
  assert.match(note.textContent, /couldn’t be loaded/);
  down = false;
  await note.retry();
  assert.deepEqual(asked, ['Rock', 'Daylesford', 'Rock'], 'only the one that failed is asked for again');
  assert.match(boxes[0].innerHTML, /thumb\.wikimedia\.org/);
  assert.equal(note.textContent, '');
});

test('planning a new trip with AI keeps what the New trip dialog had filled in', async () => {
  const at = (label: string, latitude: number) => ({ label, latitude, longitude: 146 });
  let asked: string | undefined;
  const run = async (given: unknown, brief: object, home: unknown = null, prompt = 'three days of beaches') => {
    const elements: Record<string, any> = {}, sent: any[] = [];
    asked = undefined;
    const $ = (id: string) => elements[id] ??= { value: prompt, addEventListener(_: string, f: unknown) { this.submit = f; } };
    const api = async (path: string, o: any) => {
      if (path === '/api/ai/trip-brief') return { brief: { name: 'AI name', destination: '', days: 2, returnToStart: true, start: '', roads: 'any', ...brief } };
      if (path === '/api/providers/geocode') return { data: o.body.query === 'Nowhere' ? [] : [at(o.body.query, 1)] };
      sent.push(o.body); return { trip: { id: 't' }, day: { id: 'd' } };
    };
    const json = (method: string, body: unknown) => ({ method, body }), samePlace = (a: any, b: any) => Boolean(a && b) && a.latitude === b.latitude;
    const { addTripDays } = await inApp('/** Adds a new trip\'s days.', 'function openNewTrip', ['addTripDays'], { api, json, encodeURIComponent, shortPlace: (l: any) => l.label.split(',')[0], tl: (text: string) => text });
    const { bindAiTrip } = await inApp('// given: details from the New trip dialog.', '// Photos of stops, from', ['bindAiTrip'], {
      $, api, addTripDays, defaultVisit: () => 45, shortPlace: (l: any) => l.label.split(',')[0], findIdeas: (_: string, prompt: string) => { asked = prompt; }, json, document: { querySelectorAll: () => [] }, prefs: { home, vehicles: [] }, tl: (text: string, v: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => v[key]),
      state: {}, newTripPreferences: () => ({}), loadTrips() {}, selectTrip() {}, bindAiExamples() {}, encodeURIComponent,
      samePlace, daySpan: (a: string, b: string) => a && b ? (Date.parse(b) - Date.parse(a)) / 864e5 + 1 : 0,
    });
    bindAiTrip(given);
    await elements['ai-trip-form'].submit({ preventDefault() {} });
    return { trip: plain(sent[0] ?? null), days: sent.length - 1, added: plain(sent.slice(1)), error: elements['ai-trip-error'].textContent };
  };
  const start = at('Mansfield', 5), end = at('Dargo', 6), given = { name: 'Bush run', startDate: '2027-01-01', endDate: '2027-01-04', start, end };
  const kept = await run(given, { start: 'Elsewhere', destination: 'Nowhere' });
  assert.equal(kept.error, '', 'no home needed, and an unknown place in the request does not stop it');
  assert.deepEqual(kept.trip, { name: 'Bush run', startDate: '2027-01-01', endDate: '2027-01-04', startLocation: start, endLocation: end, preferences: {} });
  assert.equal(kept.days, 4, 'a day for each date');
  // Nothing filled in: the request and the saved home decide, as before.
  const none = await run({ name: '', startDate: '', endDate: '', start: null, end: null }, { destination: 'Geelong', returnToStart: false }, at('Home', 9));
  assert.deepEqual(none.trip, { name: 'AI name', startLocation: at('Home', 9), endLocation: at('Geelong', 1), preferences: {} });
  assert.equal(none.days, 2);
  assert.match((await run(undefined, {})).error, /Say where the trip starts/);
  assert.match((await run(undefined, { start: 'Nowhere' })).error, /Couldn’t find/);

  // A round trip ends where it starts and has its destination on the way: a stop on one day, the middle night over several.
  const back = { name: '', startDate: '', endDate: '', start, end, back: true };
  const day = await run(back, {}, null, '');
  assert.equal(day.error, '');
  assert.equal(asked, '', 'nothing has to be typed');
  assert.deepEqual(day.trip, { name: 'Dargo and back', startLocation: start, preferences: {} });
  assert.deepEqual(day.added, [{ dayNumber: 1, notes: '' }, { name: 'Dargo', category: 'attraction', durationMinutes: 45, location: end }]);
  const typed = await run(back, { days: 1, destination: 'Nowhere', returnToStart: false, stayMinutes: 150 });
  assert.equal(typed.error, '', 'the destination filled in wins over the request');
  assert.equal(typed.trip.endLocation, undefined);
  assert.equal((typed.added as any)[1].durationMinutes, 150);
  const dated = await run({ ...back, startDate: '2027-01-01', endDate: '2027-01-03' }, {}, null, '');
  assert.deepEqual(dated.added, [{ dayNumber: 1, notes: '' }, { dayNumber: 2, notes: '', endLocation: end }, { dayNumber: 3, notes: '', startLocation: end }]);
  assert.equal((await run({ ...back, start: null }, {}, null, '')).trip, null, 'without a start there is nothing to plan yet');
});

test('the trip\'s default Garage car is linked by itself, once, and never on someone else\'s trip or against a choice', async () => {
  const load = async (answer: object, access?: string, vehicle: object = { garageId: 'merc', name: 'Merc' }, status = 'planned', down = false) => {
    const calls: string[] = [], state: any = { trip: { id: 't', status }, access: access ? { t: access } : {}, unowned: [] };
    const { loadCar } = await inApp('const carBase=', '// The car\'s Garage jobs', ['loadCar'], { state, encodeURIComponent, featureOn: () => true, tripVehicle: () => vehicle, render() {}, loadGarageList: async () => {},
      garageUnits: async () => ({ value: 'km:L' }), json: (method: string, body: object) => ({ method, body }),
      api: async (_p: string, o?: any) => { if (!o) return answer; calls.push(o.method + ' ' + o.body.carId); if (down) throw new Error('down'); return { linked: true, carId: o.body.carId }; } });
    await loadCar();
    return { calls, car: state.car };
  };
  const off = { linked: false, declined: false };
  assert.deepEqual((await load(off)).calls, ['PUT merc']);
  assert.deepEqual((await load(off, 'owner')).calls, ['PUT merc']);
  assert.deepEqual((await load(off, 'edit')).calls, []);
  assert.deepEqual((await load({ linked: false, declined: true })).calls, []);
  assert.deepEqual((await load({ linked: true })).calls, []);
  assert.deepEqual((await load(off, 'owner', { name: 'Van' })).calls, []);
  assert.deepEqual((await load(off, 'owner', undefined, 'completed')).calls, []);
  assert.equal((await load(off, 'owner', undefined, 'planned', true)).car.unreachable, 'Merc');
});

test('checklist templates can be added, changed and deleted, the built-in ones too', async () => {
  const prefs: any = {};
  const { templates, saveTemplate } = await inApp('const PACKING=', 'function editTemplate(', ['templates', 'saveTemplate'], { prefs, tl: (x: string) => x, savePref: (k: string, v: unknown) => { prefs[k] = v; } });
  const names = () => plain(templates().map((x: any) => x.name));
  assert.deepEqual(names(), ['Camping', 'Photography', 'A weekend away']);
  saveTemplate(templates()[0], { name: 'Camping', items: ['Swag'] });
  assert.deepEqual(names(), ['Photography', 'A weekend away', 'Camping']);
  assert.deepEqual(plain(templates()[2].items), ['Swag']);
  saveTemplate(templates()[0], null);
  saveTemplate(null, { name: 'Beach', items: ['Towels'] });
  saveTemplate(templates()[1], { name: 'Camp', items: ['Swag', 'Mat'] });
  assert.deepEqual(names(), ['A weekend away', 'Camp', 'Beach']);
  saveTemplate(templates()[1], null);
  assert.deepEqual(plain(prefs), { packingLists: [{ name: 'Beach', items: ['Towels'] }], packingHidden: ['camping', 'photography'] });
});

test('each day shows where it starts, and the last one where the trip ends', async () => {
  const at = (label: string) => ({ label, latitude: 0, longitude: 0 });
  const state = { trip: { startLocation: at('Ballarat, Victoria') } as Record<string, unknown>, days: [{ id: 'a' }, { id: 'b' }] as Array<Record<string, unknown>>, stops: new Map([['a', [{ stop: { name: 'Bendigo Motel' } }]]]) };
  const { dayEnds } = await inApp('function dayEnds(', 'function dayEndRow(', ['dayEnds'], { state, shortPlace: (l: { label: string }) => l.label.split(',')[0] });
  // Compared as text: the function runs in its own context, where objects have other prototypes.
  const ends = (i: number) => JSON.stringify(dayEnds(i));
  assert.equal(ends(0), '{"from":"Ballarat","to":""}');
  assert.equal(ends(1), '{"from":"Bendigo Motel","to":"Ballarat"}');
  state.trip.endLocation = at('Echuca, Victoria');
  assert.equal(ends(1), '{"from":"Bendigo Motel","to":"Echuca"}');
});

test('new stops go into the chosen drive in order, and stay there when a later one fails', async () => {
  const patched: string[][] = [];
  let failAt = 9, n = 0;
  const { insertStops } = await inApp('// Adds stops in order into a drive', '// leg: the drive a new stop goes into', ['insertStops'], {
    state: { trip: { id: 't' }, stops: new Map([['d', [{ stop: { id: 'a' } }, { stop: { id: 'b' } }]]]) }, json: (method: string, body: any) => ({ method, body }),
    api: async (_: string, { method, body }: any) => { if (method === 'PATCH') { patched.push([...body.orderedStopIds]); return; } if (++n === failAt) throw new Error('No signal'); return { stop: { id: 'new' + n } }; },
  });
  await insertStops('d', { toStopId: 'b' }, [{}, {}]);
  await insertStops('d', {}, [{}]);
  failAt = 5;
  await assert.rejects(insertStops('d', { toStopId: 'a' }, [{}, {}]), /No signal/);
  assert.deepEqual(patched, [['a', 'new1', 'new2', 'b'], ['new4', 'a', 'b']], 'the drive home adds after the last stop, which needs no reordering');
});

/** The app's own code for AI ideas on a trip with one day: stops a and b, and whatever is added. */
async function ideasApp(found: any, more: any = {}) {
  const spot = (latitude: number) => ({ label: '', latitude, longitude: 0 });
  const stops = new Map<string, any[]>([['d1', [{ association: {}, stop: { id: 'a', name: 'A', location: spot(1), durationMinutes: 60 } }, { association: {}, stop: { id: 'b', name: 'B', location: spot(3), durationMinutes: 60 } }]]]);
  const prefs: Record<string, unknown> = { dayStart: '09:00' };
  const state: any = { trip: { id: 't', name: 'Trip', startLocation: spot(0) }, days: [{ id: 'd1' }], stops, legs: new Map(), ...more };
  const net = { offline: false, starts: [] as string[], saved: new Map<string, any>() }, elements: Record<string, any> = {}, toasts: string[] = [];
  const element = () => ({ dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelectorAll: () => [], setAttribute() {}, after() {}, insertAdjacentHTML() {}, getBoundingClientRect: () => ({}) });
  const { todayTimes } = await inApp('const hm=', '// The day to drive now', ['todayTimes']);
  const { driveTimes } = await inApp('// Each drive of a day', '// The drive a meal goes into', ['driveTimes'], { todayTimes });
  const app = await inApp('// The events of an answer that comes', "document.addEventListener('click',e=>{\n  const card", ['openIdeas', 'planIdeas', 'foundIdea', 'lookForIdeas', 'closeIdeas', 'addIdea', 'addAllIdeas', 'dropIdea', 'ideaWhen', 'saveIdeaForLater', 'forgetPlace', 'savedPlaces', 'syncIdeas', 'ideaPin'], {
    icon: (name: string) => '#i-' + name + '"',
    window: {}, viewOnly: () => false, dayStartMin: (day: any) => day.untimed ? NaN : 540, driveTimes, mapPadding: () => ({}), cardPadding: {}, phone: { matches: false },
    syncPrefs: async () => false, savePref(key: string, value: unknown) { prefs[key] = value; },
    state, $: (id: string) => elements[id] ??= element(), document: { createElement: element, body: element(), querySelector: () => null }, prefs, CSS: { escape: String }, encodeURIComponent,
    esc: String, tl: (text: string, v: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(v[key])), hm: (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)), fmtHm: (m: number) => Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'), fmtMinutes: (x: number) => x / 60 + 'm',
    closeRoad() {}, closeAlternatives() {}, showDrawer() {}, loadPlacePhotos() {}, categories: {}, mapRun: null, aiPath: () => 'ask', AbortController, TextDecoder, placeDetails: () => ({}), refreshLegs() {}, selectTrip() {}, fitRoute() {}, toast: (text: string) => toasts.push(text), featureOn: () => false, googleOn: () => false, colours: ['red'],
    ideaCard: () => '', placePhotosHtml: () => '', photoName: () => '', googleMapsPlaceUrl: () => '', visitedBeforeBadge: () => '',
    dayStart: () => state.trip.startLocation, metresBetween: (a: any, b: any) => Math.abs(a.latitude - b.latitude), json: (method: string, body: any) => ({ method, body }),
    growDays: async (n: number) => { while (state.days.length < n) { state.days.push({ id: 'd' + (state.days.length + 1) }); stops.set(state.days.at(-1).id, []); } },
    api: async (path: string, o: any) => { if (path === 'ask') return more.answer(o);
      if (path.endsWith('/ideas')) {
        if (net.offline) throw new Error('No signal');
        for (const idea of o?.body.save ?? []) net.saved.set(idea.id, plain(idea));
        for (const id of o?.body.remove ?? []) net.saved.delete(id);
        return { ideas: [...net.saved.values()] };
      }
      if (o) { net.starts.push(path.split('/').at(-1) + ' ' + o.body.startTime); return {}; } return { stops: stops.get(path.split('/').at(-2)!) }; },
    insertStops: async (day: string, leg: any, [body]: any[], onAdded: () => void) => {
      if (net.offline) throw new Error('No signal');
      onAdded();
      const list = [...stops.get(day)!], at = list.findIndex(x => x.stop.id === leg?.toStopId);
      list.splice(at < 0 ? list.length : at, 0, { association: {}, stop: { id: 'new-' + body.name, name: body.name, location: body.location, durationMinutes: body.durationMinutes } }); stops.set(day, list);
      return ['new-' + body.name];
    },
  });
  const show = (found: any) => app.planIdeas(app.openIdeas({ tripId: found.tripId, params: {} }), { ideas: found.stops, days: found.days });
  show(found);
  const error = { textContent: '' }, card = { querySelectorAll: () => [], querySelector: () => error };
  return { ...app, show, elements, state, net, toasts, error, add: (i: number) => app.addIdea(i, card), later: (i: number) => app.saveIdeaForLater(i, card), order: (day = 'd1') => stops.get(day)!.map(x => x.stop.name).join(' ') };
}
const anIdea = (name: string, latitude = 2, more = {}) => ({ place: { id: name, name, category: 'cafe', location: { label: '', latitude, longitude: 0 } }, durationMinutes: 30, dayNumber: 1, ...more });

test('an idea is saved for another trip once, leaves the map and adds no stop', async () => {
  const day = [{ dayNumber: 1, stops: [{ idea: 0 }, { idea: 1 }] }];
  const app = await ideasApp({ tripId: 't', stops: [anIdea('x'), anIdea('y')], days: day });
  await app.later(0);
  assert.deepEqual([[...app.state.ideas.left], app.state.ideas.saving, app.order(), app.toasts], [[1], false, 'A B', ['Saved for another trip']]);
  app.show({ tripId: 't', stops: [anIdea('x', 2, { durationMinutes: 90 })], days: [{ dayNumber: 1, stops: [{ idea: 0 }] }] });
  await app.later(1); // y, from the first search, is still number 0
  assert.deepEqual(plain(app.savedPlaces().map((p: any) => [p.id, p.name, p.durationMinutes, p.location.latitude])), [['x', 'x', 90, 2]], 'saved again, it replaces the first');
  await app.forgetPlace('x');
  assert.equal(app.savedPlaces().length, 0);
});

test('a full list of saved places says so and keeps the idea on the map', async () => {
  const app = await ideasApp({ tripId: 't', stops: [...Array(201).keys()].map(n => anIdea('p' + n)), days: [{ dayNumber: 1, stops: [] }] });
  for (let i = 0; i < 201; i++) await app.later(i);
  assert.match(app.error.textContent, /You have 200 saved places/);
  assert.deepEqual([app.savedPlaces().length, [...app.state.ideas.left]], [200, [200]]);
});

test('AI ideas are added in the order of the plan, whichever is picked first', async () => {
  const app = await ideasApp({ tripId: 't', stops: ['x', 'y', 'z'].map(name => anIdea(name)), days: [{ dayNumber: 1, stops: [{ stopId: 'a' }, { idea: 0 }, { idea: 1 }, { idea: 2 }, { stopId: 'b' }] }] });
  await app.add(2); await app.add(0);
  app.net.offline = true; await app.add(1);
  assert.equal(app.error.textContent, 'No signal');
  assert.deepEqual([...app.state.ideas.left], [1], 'one that could not be saved stays on the map');
  app.net.offline = false; await app.add(1);
  assert.equal(app.order(), 'A x y z B');
  assert.equal(app.state.ideas.left.size, 0, 'the bar stays, to ask for more');
});

test('Add all puts every idea on its day, makes the days it needs, and sets a start time once', async () => {
  const app = await ideasApp({ tripId: 't', stops: [anIdea('x'), anIdea('y', 9, { dayNumber: 2 }), anIdea('gone')], days: [{ dayNumber: 1, startTime: '07:30', stops: [{ idea: 2 }, { stopId: 'a' }, { stopId: 'b' }, { idea: 0 }] }, { dayNumber: 2, startTime: '09:00', stops: [{ idea: 1 }] }] });
  app.dropIdea(2);
  await app.addAllIdeas();
  assert.deepEqual([app.order('d1'), app.order('d2')], ['A B x', 'y']);
  assert.deepEqual(app.net.starts, ['d1 07:30'], 'a day that starts at the usual time is left alone');
  assert.deepEqual([app.state.ideas, app.toasts.at(-1)], [null, '2 stops added']);
});

test('Add all stops at the first idea that can’t be saved and keeps the rest', async () => {
  const app = await ideasApp({ tripId: 't', stops: [anIdea('x'), anIdea('y')], days: [{ dayNumber: 1, stops: [{ idea: 0 }, { idea: 1 }] }] });
  app.net.offline = true; await app.addAllIdeas();
  assert.deepEqual([[...app.state.ideas.left], app.state.ideas.saving, app.toasts.at(-1), app.order()], [[0, 1], false, 'No signal', 'A B']);
});

test('an idea put on another day goes where it adds the least distance there', async () => {
  const app = await ideasApp({ tripId: 't', stops: [anIdea('x', 2, { dayNumber: 2 })], days: [{ dayNumber: 2, stops: [{ idea: 0 }] }] }, {});
  app.state.ideas.stops[0].toDay = 1;
  await app.add(0);
  assert.equal(app.order(), 'A x B');
});

test('an idea says when it is, and moves earlier once one before it is dismissed', async () => {
  const app = await ideasApp({ tripId: 't', stops: [anIdea('x', 2, { arrivalTime: '10:00', extraDrivingMinutes: 10 }), anIdea('y', 2, { arrivalTime: '11:00', extraDrivingMinutes: 0 }), anIdea('z')], days: [{ dayNumber: 1, stops: [{ stopId: 'a' }, { idea: 0 }, { idea: 1 }, { idea: 2 }] }] });
  assert.match(app.ideaWhen(1), /about 11:00, leave about 11:30.*After x · on the way/);
  assert.match(app.ideaWhen(0), /about 10:00, leave about 10:30.*After A · 10m more driving/);
  app.dropIdea(0);
  assert.match(app.ideaWhen(1), /about 10:20, leave about 10:50.*After A/);
  assert.match(app.ideaWhen(2), /After y/);
});

test('the map is fitted again when a pin is under the ideas bar or the phone’s sheet', async () => {
  const fits = async (pinTop: number, isPhone = true) => {
    let fitted = 0;
    const rect = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ left: 0, right: 40, top, bottom }) });
    const { keepIdeasInView } = await inApp('// Fits the map again when', '// The points of a circle', ['keepIdeasInView'], {
      $: (id: string) => id === 'map' ? rect(0, 800) : rect(60, 300), phone: { matches: isPhone }, tripSheet: { height: () => 120 }, fitIdeas: () => { fitted++; },
    });
    keepIdeasInView({ left: new Set([0]), stops: [{}], pins: [{ marker: { getElement: () => rect(pinTop, pinTop + 36) } }] });
    return fitted;
  };
  assert.equal(await fits(400), 0);
  assert.equal(await fits(100), 1, 'under the bar');
  assert.equal(await fits(700), 1, 'under the sheet');
  assert.equal(await fits(700, false), 0);
});

test('an idea pin shows the kind of place, beside the AI mark', async () => {
  const app = await ideasApp({ tripId: 't', stops: [], days: [] });
  const { categories } = await inApp('const categories =', 'const iconFor', ['categories']);
  app.openIdeas({ tripId: 't', params: {} });
  const icons = Object.keys(categories).map(category => app.ideaPin({ place: { category }, dayNumber: 1 }).match(/#(i-\w+)".*✦/)?.[1]);
  for (const id of icons) assert.ok(html.includes('<symbol id="' + id + '"'), id);
  assert.equal(new Set(icons).size, icons.length - 1, 'only lunch and dinner share one');
});

test('an idea without a planned time gets a rough one, from the stop before it and the pace of its drive', async () => {
  const app = await ideasApp({ tripId: 't', stops: [], days: [] }), { state } = app;
  // From 09:00: 30 minutes to A, an hour there, then 100 km as the crow flies to B in 2 hours.
  state.stops.get('d1').forEach((x: any, i: number) => { x.stop.location.latitude = [0, 100_000][i]; });
  state.legs.set('d1', [{ toStopId: 'a', durationSeconds: 1800 }, { toStopId: 'b', durationSeconds: 7200 }]);
  const leg = { fromStopId: 'a', toStopId: 'b', fromLocation: {}, toLocation: {} };
  const show = (idea: any, request: any) => { app.closeIdeas(); app.foundIdea(app.openIdeas({ tripId: 't', params: {}, ...request }), idea); return app.ideaWhen(0); };
  assert.match(show(anIdea('half way', 50_000), { leg, dayId: 'd1' }), /^<p><strong>Arrive about 11:30, leave about 12:00<\/strong><\/p>$/);
  assert.match(show(anIdea('half way', 50_000), { around: {} }), /about 11:30.*least driving/);
  state.legs.set('d1', []); // no routes: 60 km/h with some bends
  assert.match(show(anIdea('near A', 10_000), { around: {} }), /about 10:15/);
  state.days[0].untimed = true;
  assert.doesNotMatch(show(anIdea('half way', 50_000), { around: {} }), /Arrive/);
});

test('a new search keeps the ideas nobody has acted on, once each, and still gets its own plan', async () => {
  const app = await ideasApp({ tripId: 't', stops: [anIdea('x', 2, { arrivalTime: '10:00' }), anIdea('y'), anIdea('gone')], days: [{ dayNumber: 1, stops: [{ idea: 0 }, { idea: 1 }, { idea: 2 }] }] });
  app.dropIdea(2);
  const first = app.state.ideas, leg = { fromStopId: 'a', toStopId: 'b', fromLocation: {}, toLocation: {} };
  const next = app.openIdeas({ tripId: 't', params: {}, leg, dayId: 'd1', from: 'A', to: 'B' });
  assert.deepEqual(plain([next.stops.map((s: any) => s.place.name), next.stops[0].arrivalTime ?? null]), [['x', 'y'], null]);
  app.planIdeas(next, { stops: [anIdea('x'), anIdea('new')] }, next.stops.length);
  assert.deepEqual(plain([[...next.left], next.days[0].stops]), [[0, 1, 2], [{ stopId: 'a' }, { idea: 0 }, { idea: 2 }, { stopId: 'b' }]]);
  await app.add(1);
  assert.deepEqual(plain([[...next.left], first === app.state.ideas]), [[0, 2], false]);
  assert.match(app.elements['ideas-text'].textContent, /^1 AI idea between A and B.* 1 from an earlier search/);
  assert.equal(app.openIdeas({ tripId: 'other', params: {} }).stops.length, 0, 'another trip starts empty');
});

test('waiting ideas are the same on every device, whoever adds, dismisses or clears them', async () => {
  const tick = () => new Promise(resolve => setTimeout(resolve, 5)), device = () => ({ ideas: null, layers: { points: [] }, map: { group: layer, fit() {}, closePopup() {} } });
  const layer = () => ({ pin: () => ({ remove() {}, marker: { getElement: () => ({ focus() {}, getBoundingClientRect: () => ({}) }) } }), line() {}, remove() {}, points: [] });
  const computer = await ideasApp({ tripId: 't', stops: [], days: [] }, device()), phone = await ideasApp({ tripId: 't', stops: [], days: [] }, device());
  phone.net.saved = computer.net.saved; phone.closeIdeas();
  const left = (app: any) => app.state.ideas && [...app.state.ideas.left].map(i => app.state.ideas.stops[i].place.name).join(' ');

  computer.show({ tripId: 't', stops: ['w', 'x', 'y', 'z'].map((name, i) => anIdea(name, 10 + i * 5)), days: [{ dayNumber: 1, stops: [] }] });
  await tick(); await phone.syncIdeas();
  assert.equal(left(phone), 'w x y z');
  assert.match(phone.elements['ideas-text'].textContent, /^4 AI ideas are waiting/);

  phone.dropIdea(0); await phone.add(1); await tick();
  await computer.syncIdeas();
  assert.equal(left(computer), 'y z');

  computer.net.offline = true; computer.dropIdea(2); await tick();
  await computer.syncIdeas();
  assert.equal(left(computer), 'z', 'dismissed without signal, it does not come back');
  computer.net.offline = false; await computer.syncIdeas(); await phone.syncIdeas();
  assert.equal(left(phone), 'z');

  computer.net.saved.clear(); await phone.syncIdeas();
  assert.equal(left(phone), null, 'cleared elsewhere, the bar goes too');
});

test('ideas show as they arrive, can be added before the plan is ready, and stay when it fails', async () => {
  const asked: any[] = [];
  let write!: (event: object | null) => void;
  const answer = (o: any) => {
    asked.push(o.body);
    // Sent in odd pieces, as a network does.
    return new Response(new ReadableStream({ start(c) { write = event => { if (!event) { c.close(); return; } const bytes = new TextEncoder().encode(':\n\ndata: ' + JSON.stringify(event) + '\n\n'); c.enqueue(bytes.slice(0, 9)); c.enqueue(bytes.slice(9)); }; } }));
  };
  const app = await ideasApp({ tripId: 't', stops: [], days: [] }, { answer }), tick = () => new Promise(resolve => setTimeout(resolve, 5));
  const looking = app.lookForIdeas(app.openIdeas({ tripId: 't', prompt: 'bridges', params: {} }));
  await tick();
  assert.match(app.elements['ideas-text'].textContent, /^Looking for ideas/);
  const early = (name: string, latitude: number) => { const { dayNumber: _, ...idea } = anIdea(name, latitude); return { idea }; };
  write(early('x', 2)); write(early('y', 4)); await tick();
  assert.match(app.elements['ideas-text'].textContent, /^2 found so far/);
  assert.match(app.ideaWhen(0), /still working out the times/);
  await app.add(0);
  assert.equal(app.order(), 'A x B', 'where it adds the least distance');
  write({ done: true, ideas: [anIdea('x'), anIdea('Z', 5, { arrivalTime: '10:00' })], days: [{ dayNumber: 1, stops: [{ stopId: 'a' }, { idea: 0 }, { stopId: 'b' }, { idea: 1 }] }], warnings: [] });
  write(null); await looking;
  assert.deepEqual([...app.state.ideas.left], [1, 2], 'y is an extra, and x is not shown again');
  assert.match(app.ideaWhen(2), /10:00.*After B/);

  const again = app.lookForIdeas(app.state.ideas); await tick();
  assert.deepEqual(plain(asked[1].shown.map((x: any) => x.name)), ['x', 'y', 'Z']);
  write(early('w', 1.5)); await tick(); write({ error: 'Too busy' }); await again;
  assert.deepEqual([[...app.state.ideas.left], app.elements['ideas-problem'].textContent, app.state.ideas.looking], [[1, 2, 3], 'Too busy', null]);
  const cut = app.lookForIdeas(app.state.ideas); await tick(); write(null); await cut;
  assert.match(app.state.ideas.problem, /connection was lost/);
  const { signal } = (app.lookForIdeas(app.state.ideas), app.state.ideas.looking); app.closeIdeas();
  assert.ok(signal.aborted, 'closing calls it off');
});

test('ideas around a spot on the map are asked for there, and each goes on the day it is nearest to', async () => {
  const asked: any[] = [], around = { latitude: 2, longitude: 0 };
  const answer = (o: any) => { asked.push(o.body); const { dayNumber: _, ...idea } = anIdea('x'); return new Response('data: ' + JSON.stringify({ idea }) + '\n\ndata: ' + JSON.stringify({ done: true, stops: [idea], warnings: [] }) + '\n\n'); };
  const app = await ideasApp({ tripId: 't', stops: [], days: [] }, { answer });
  await app.lookForIdeas(app.openIdeas({ tripId: 't', prompt: 'mills', params: { radiusMetres: '5000' }, around }));
  assert.deepEqual(plain(asked), [{ prompt: 'mills', around }]);
  assert.deepEqual([app.state.ideas.problem, [...app.state.ideas.left]], ['', [0]]);
  assert.match(app.elements['ideas-text'].textContent, /^1 AI idea in the circle/);
  assert.match(app.ideaWhen(0), /least driving/);
  await app.add(0);
  assert.equal(app.order(), 'A x B');
});

test('selecting an empty part of the map offers to ask the AI, unless a popup was open', async () => {
  const opened: any[] = [], state: any = { trip: { id: 't' }, map: { gl: { getZoom: () => 9 }, popup: (at: unknown, html: string) => { opened.push([at, html]); return {}; } } };
  let popup: object | null = null, on = true, view = false;
  const { askAround, aroundMetres } = await inApp('function askAround(', '// Outlines both ends', ['askAround', 'aroundMetres'], {
    state, $: () => ({ clientWidth: 1440, clientHeight: 900, querySelector: () => popup, focus() {} }), featureOn: () => on, viewOnly: () => view, phone: { matches: false }, window: { matchMedia: () => ({ matches: false }) },
    tl: (text: string, v: any) => text.replace('{distance}', v?.distance), fmtDist: (m: number) => m / 1000 + ' km', stopAskHtml: String, bindStopAsk() {},
  });
  askAround([-37, 144]);
  assert.match(opened[0][1], /within about 20 km/);
  state.map.gl.getZoom = () => 11; assert.equal(aroundMetres([-37, 144]), 14_000);
  state.map.gl.getZoom = () => 16; assert.equal(aroundMetres([-37, 144]), 5000);
  popup = {}; askAround([-37, 144]); popup = null; on = false; askAround([-37, 144]); on = true; view = true; askAround([-37, 144]); view = false; state.trip = null; askAround([-37, 144]);
  assert.equal(opened.length, 1);
});

test('the longest drive is found over all days', async () => {
  const { longestDrive } = await inApp('const longestDrive=', 'const AI_TRIP_EXAMPLES=', ['longestDrive'], {
    state: { days: [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }], legs: new Map([['d1', [{ durationSeconds: 600 }]], ['d2', [{ durationSeconds: 900 }, { durationSeconds: 7200 }]]]) },
  });
  const { day, leg } = longestDrive();
  assert.deepEqual([day.id, leg.durationSeconds], ['d2', 7200]);
});

test('the map library is only run if it is the exact file expected', () => {
  const tags = [...html.matchAll(/<(?:link|script)[^>]*unpkg\.com[^>]*>/g)].map(m => m[0]);
  assert.equal(tags.length, 2);
  for (const tag of tags) assert.match(tag, /integrity="sha256-[^"]+" crossorigin/);
});

test('the offline worker leaves fonts and photos from elsewhere to the page', async () => {
  const { runInNewContext } = await import('node:vm');
  const listeners: Record<string, (event: object) => void> = {}, taken: string[] = [];
  const self = { location: { origin: 'https://trip.example' }, addEventListener: (name: string, f: (event: object) => void) => { listeners[name] = f; } };
  runInNewContext(readFileSync(new URL('./sw.js', import.meta.url), 'utf8'), { self, URL, fetch: async () => ({}) });
  for (const url of ['https://trip.example/app.js', 'https://tiles.openfreemap.org/styles/dark', 'https://unpkg.com/x.js', 'https://upload.wikimedia.org/a.jpg', 'https://fonts.googleapis.com/css2'])
    listeners.fetch({ request: { method: 'GET', url }, respondWith: () => { taken.push(new URL(url).host); } });
  assert.deepEqual(taken, ['trip.example', 'tiles.openfreemap.org', 'unpkg.com']);
});

test('opening another trip while one is loading never mixes the two', async () => {
  let release = () => {};
  const slow = new Promise<void>(resolve => { release = resolve; });
  const state: any = { trips: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], stops: new Map(), legs: new Map(), mapping: new Map() };
  const { selectTrip } = await inApp('async function selectTrip(', 'function render()', ['selectTrip'], {
    unsent: () => [], showUnsentVisits() {}, window: {}, state, mapped: new Map(), $: () => ({}), localStorage: { setItem() {} }, encodeURIComponent, render() {}, closeIdeas() {}, fitRoute() {}, addEndLeg() {}, loadCar() {}, syncIdeas() {}, loadTracks: async () => {}, loadPhotos: async () => {},
    api: async (path: string) => { if (path.startsWith('/api/trips/a')) await slow; return path.endsWith('/days') ? { days: [{ id: 'day-' + path[11] }] } : {}; },
  });
  const first = selectTrip('a'); await selectTrip('b'); release(); await first;
  assert.deepEqual([state.trip.id, state.days.map((d: { id: string }) => d.id), [...state.stops.keys()]], ['b', ['day-b'], ['day-b']]);
});

test('with no trips left, nothing of the last one stays on the map', async () => {
  const state: any = { trip: { id: 'a' }, days: [{}], stops: new Map([['d', []]]), legs: new Map([['d', []]]), tracks: [{}], photos: [{}], car: {}, lifecycle: {} };
  const { loadTrips } = await inApp('async function loadTrips(', 'async function selectTrip(', ['loadTrips'], { state, api: async () => ({ trips: [] }), $: () => ({}), tl: String, render() {}, closeIdeas() {} });
  await loadTrips();
  assert.deepEqual([state.trip, state.days, state.stops.size, state.legs.size, state.tracks, state.photos, state.car, state.lifecycle].map(plain), [null, [], 0, 0, [], [], null, null]);
});

test('a day sets off from its own start, else from where the days before it finished', async () => {
  const state: any = { trip: { startLocation: 'home' }, days: [{ id: '1' }, { id: '2' }, { id: '3', endLocation: 'motel' }, { id: '4' }, { id: '5', startLocation: 'airport' }], stops: new Map([['1', [{ stop: { location: 'falls' } }]]]) };
  const { dayStart } = await inApp('function dayStart(', 'function googleMapsRouteUrls(', ['dayStart'], { state });
  assert.deepEqual([0, 1, 2, 3, 4].map(i => dayStart(i)), ['home', 'falls', 'falls', 'motel', 'airport']);
});

test('a day opens in Google Maps from where you are, skipping the start and the stops already visited', async () => {
  const at = (latitude: number) => ({ latitude, longitude: 144 });
  const stop = (latitude: number, visitedAt?: string) => ({ association: { visitedAt }, stop: { location: at(latitude) } });
  const state: any = { trip: { startLocation: at(-37) }, days: [{ id: 'd' }], stops: new Map() };
  const { googleMapsRouteUrls } = await inApp('function dayStart(', '// Shown at once; sending', ['googleMapsRouteUrls'], { state, prefs: {}, URL, googleMapsStopUrl: () => 'stop' });
  const links = (stops: unknown[], fromHere?: boolean) => { state.stops.set('d', stops); return plain(googleMapsRouteUrls(state.days[0], fromHere)).map((u: string) => { const q = new URL(u).searchParams; return [q.get('origin'), q.get('waypoints'), q.get('destination')]; }); };
  assert.deepEqual(links([stop(1), stop(2)]), [['-37,144', '1,144', '2,144']]);
  assert.deepEqual(links([stop(1), stop(2)], true), [[null, '1,144', '2,144']]);
  assert.deepEqual(links([stop(1)], true), [[null, null, '1,144']]);
  assert.deepEqual(links([stop(-37), stop(1)], true), [[null, '-37,144', '1,144']], 'a stop at the start is still a stop');
  assert.deepEqual(links([stop(1, 'then'), stop(2)], true), [[null, null, '2,144']]);
  assert.deepEqual(links([stop(1, 'then')], true), [], 'nothing left to drive to');
  assert.deepEqual(links([1, 2, 3, 4, 5].map(n => stop(n)), true), [[null, '1,144|2,144|3,144', '4,144'], ['4,144', null, '5,144']]);
  delete state.trip.startLocation; // a shared link that hides the start
  assert.deepEqual(links([stop(1), stop(2)], true), [[null, '1,144', '2,144']]);
});

test('names in a list to choose from are never read as HTML', async () => {
  const { fields } = await inApp('function fields(', '// One save at a time', ['fields'], { tl: String, HOURS_INPUT: '', esc: (v: unknown) => String(v).replace(/</g, '&lt;') });
  assert.doesNotMatch(fields([{ name: 'vehicle', label: 'Vehicle', type: 'select', options: [{ value: 'v', label: '<img src=x>' }] }]), /<img/);
});

test('choosing a second photo to pin forgets the first', async () => {
  const sent: string[] = [], state: any = {};
  const { pickForPhoto, pinPhoto } = await inApp('function pickForPhoto(', '// failed: what went wrong', ['pickForPhoto', 'pinPhoto'], { state, $: () => ({ classList: { toggle() {} } }), api: async (url: string) => { sent.push(url); }, json: () => ({}), tl: String, toast() {}, renderStory() {}, showMap() {}, loadPhotos: async () => {} });
  pickForPhoto('/one'); pickForPhoto('/two'); await pinPhoto({ lat: 1, lng: 2 });
  assert.deepEqual([sent, state.photoPin], [['/two'], null]);
});

test('trying an AI trip again after opening it fails never makes the trip twice', async () => {
  const run = async (failAt: 'load' | 'select') => {
    const elements: Record<string, any> = {}, state: any = { trip: null }, made: string[] = [], opened: unknown[] = [];
    const $ = (id: string) => elements[id] ??= { value: 'beaches', isConnected: true, classList: { contains: () => false }, addEventListener(_: string, f: unknown) { this.submit = f; } };
    let failures = 1;
    const fail = (at: string) => { if (at === failAt && failures-- > 0) throw new Error('Too busy'); };
    const { bindAiTrip } = await inApp('// given: details from the New trip dialog.', '// Photos of stops, from', ['bindAiTrip'], {
      $, state, json: (_: string, body: unknown) => body, prefs: { home: { latitude: 1 }, vehicles: [] }, tl: String, encodeURIComponent, bindAiExamples() {}, addTripDays() {}, newTripPreferences: () => ({}), samePlace: () => false, daySpan: () => 1,
      api: async (path: string) => { if (path === '/api/trips') made.push(path); return path === '/api/ai/trip-brief' ? { brief: { name: 'Beaches', days: 1, returnToStart: true } } : { trip: { id: 't' } }; },
      loadTrips: async () => fail('load'), selectTrip: async (id: string) => { state.trip = { id }; fail('select'); }, findIdeas() {}, openAi: () => { opened.push(plain(state.aiRequest)); },
    });
    bindAiTrip();
    const submit = () => elements['ai-trip-form'].submit({ preventDefault() {} });
    await submit();
    if (failAt === 'load') { assert.equal(elements['ai-trip-error'].textContent, 'Too busy'); await submit(); }
    return { made: made.length, opened, error: elements['ai-error']?.textContent };
  };
  assert.deepEqual(await run('load'), { made: 1, opened: [], error: undefined });
  assert.deepEqual(await run('select'), { made: 1, opened: [{ tripId: 't', prompt: 'beaches' }], error: 'Too busy' }, 'the open trip\'s own form carries on, with the request in it');
});

test('moving a stop shows at once, then saves its day and its place in it', async () => {
  const entry = (id: string) => ({ stop: { id } });
  const run = async (move: (app: any) => unknown, failing = false) => {
    const saved: unknown[] = [], legs: string[] = [], toasts: string[] = [];
    let reloaded = 0;
    const state = { trip: { id: 't' }, days: [{ id: 'd1' }, { id: 'd2' }], stops: new Map([['d1', ['a', 'b', 'c'].map(entry)], ['d2', ['x', 'y'].map(entry)]]) };
    const app = await inApp('let stopMoves=', '// Stops are dragged by their card', ['placeStop', 'moveStop', 'dropRow'], {
      state, render() {}, tl: (text: string) => text, toast: (text: string) => { toasts.push(text); }, json: (_: string, body: unknown) => body,
      api: async (path: string, body: unknown) => { if (failing) throw new Error('offline'); saved.push([path.split('/days/')[1], body]); },
      refreshLegs: async (id: string) => { legs.push(id); }, selectTrip: async () => { reloaded++; },
    });
    const done = move(app), shown = [...state.stops.values()].map(list => list.map(x => x.stop.id).join(''));
    await done;
    return plain({ shown, saved, legs, toasts, reloaded });
  };
  const within = await run(app => app.placeStop('d1', 'c', 'd1', 'a'));
  assert.deepEqual(within, { shown: ['cab', 'xy'], saved: [['d1/stops', { orderedStopIds: ['c', 'a', 'b'] }]], legs: ['d1'], toasts: [], reloaded: 0 });
  const across = await run(app => app.placeStop('d1', 'a', 'd2', 'y'));
  assert.deepEqual(across.shown, ['bc', 'xay']);
  assert.deepEqual(across.saved, [['d1/stops/a', { dayId: 'd2' }], ['d2/stops', { orderedStopIds: ['x', 'a', 'y'] }]]);
  assert.deepEqual(across.legs, ['d1', 'd2']);
  assert.deepEqual((await run(app => app.placeStop('d1', 'a', 'd2'))).saved, [['d1/stops/a', { dayId: 'd2' }]], 'last on another day needs no order');
  assert.deepEqual((await run(app => app.placeStop('d1', 'a', 'd1', 'b'))).saved, [], 'dropped where it was');
  assert.deepEqual((await run(app => app.moveStop('d1', 'a', 1))).shown, ['bac', 'xy']);
  assert.deepEqual((await run(app => app.moveStop('d1', 'c', -1))).shown, ['acb', 'xy']);
  assert.deepEqual((await run(app => app.moveStop('d1', 'c', 1))).saved, []);
  const failed = await run(app => app.placeStop('d1', 'c', 'd1', 'a'), true);
  assert.deepEqual([failed.reloaded, failed.toasts], [1, ['offline']], 'what was not saved is not left on show');
});

test('a stop is removed at once, and comes back when that can\'t be saved', async () => {
  const run = async (failing: boolean, offline = false) => {
    const toasts: string[] = [], state: any = { trip: { id: 't' }, stops: new Map([['d', [{ stop: { id: 'a' } }, { stop: { id: 'b' } }]]]), legs: new Map() };
    let reloaded = 0;
    const app = await inApp('async function removeStop(', '// Puts a stop before another one', ['removeStop'], {
      state, askConfirm: async () => true, $: () => null, tl: String, render() {}, refreshLegs() {}, toast: (text: string) => { toasts.push(text); },
      api: async () => { shown = state.stops.get('d').map((x: any) => x.stop.id).join(''); if (failing) throw new Error('No signal'); },
      selectTrip: async () => { reloaded++; if (offline) throw new Error('No signal'); },
    });
    let shown = '';
    await app.removeStop('d', 'a');
    return [shown, state.stops.get('d').map((x: any) => x.stop.id).join(''), reloaded, ...toasts];
  };
  assert.deepEqual(await run(false), ['b', 'b', 0, 'Stop removed']);
  assert.deepEqual(await run(true, true), ['b', 'ab', 1, 'No signal'], 'with no signal to load it again either');
});

test('a dragged stop lands before the first row whose middle is below the pointer', async () => {
  const { dropRow } = await inApp('function dropRow(', '\n', ['dropRow']);
  const rows = [0, 100, 200].map(top => ({ top, getBoundingClientRect: () => ({ top, height: 60 }) }));
  assert.deepEqual([-50, 29, 31, 170, 900].map(y => dropRow(rows, y).top), [0, 0, 100, 200, 200]);
});

const bestOrderCode = () => inApp('// How far a visit is from fitting', 'const ORDER_POINTS=', ['routeOf', 'bestPlan', 'placeAt', 'closedMinutes'], { performance });
const grid = (points: number[][]) => points.map(a => points.map(b => Math.hypot(a[0] - b[0], a[1] - b[1])));
const planDay = (day: object = {}) => ({ start: null, end: null, startMin: 540, head: [], tail: [], closed: false, keep: true, maxDrive: Infinity, maxLeg: Infinity, finish: Infinity, maxLong: Infinity, ...day });

test('the best order is the shortest there is, with meals at mealtime', async () => {
  const { bestPlan, routeOf } = await bestOrderCode();
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const orders = (list: any[]): any[][] => list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.toSpliced(i, 1)).map(rest => [x, ...rest]));
  for (let run = 0; run < 25; run++) {
    const drive = grid(Array.from({ length: 8 }, () => [random() * 90, random() * 90]));
    const stops: any[] = Array.from({ length: 6 }, (_, i) => ({ id: i, at: i + 1, visit: 40 }));
    stops[2].window = [660, 840];
    // Half of the runs split the stops over two days.
    const days = run % 2 ? [planDay({ start: 0, end: 7 })] : [planDay({ start: 0, maxLong: 300 }), planDay({ end: 7, maxLong: 300 })];
    const plans = orders(stops).flatMap(order => days.length === 1 ? [[order]] : [1, 2, 3, 4, 5].map(cut => [order.slice(0, cut), order.slice(cut)]));
    const best = bestPlan(days, drive, days.map((_, d) => d ? [] : stops)), least = Math.min(...plans.map(lists => routeOf(days, lists, drive).cost));
    assert.ok(best.cost <= least + .01, `run ${run}: ${best.cost} against ${least}`);
  }
  // Lunch is on the way out, but reached at 9:10 there; the day drives back to it instead.
  const line = grid([[0, 0], [10, 0], [60, 0]]);
  const { lists } = bestPlan([planDay({ start: 0, end: 0 })], line, [[{ id: 'lunch', at: 1, visit: 60, window: [660, 840] }, { id: 'lake', at: 2, visit: 60 }]]);
  assert.deepEqual(plain(lists[0].map((s: any) => s.id)), ['lake', 'lunch']);
});

test('a drive over the most in 1 go is broken up, when the order can do that', async () => {
  const { bestPlan } = await bestOrderCode();
  const stops = [1, 2, 3].map(at => ({ id: at, at, visit: 30 }));
  // Here the shortest order drives the 95 minutes home in one go.
  const line = [[0, 40, 45, 95], [40, 0, 10, 65], [45, 10, 0, 62], [95, 65, 62, 0]];
  const ids = (maxLeg: number) => plain(bestPlan([planDay({ start: 0, end: 0, maxLeg })], line, [stops]).lists[0].map((s: any) => s.id));
  assert.notEqual(ids(Infinity)[1], 3);
  assert.equal(ids(70)[1], 3);
});

test('a stop with a fixed time is reached by then, whatever that costs in driving', async () => {
  const { bestPlan } = await bestOrderCode();
  // The ferry is at the far end: the shortest order gets there last, at 11:40.
  const drive = grid([[0, 0], [20, 0], [40, 0], [100, 0]]), stop = (at: number, more: object = {}) => ({ id: at, at, visit: 30, ...more });
  const ids = (by?: number) => plain(bestPlan([planDay({ start: 0, end: 3 })], drive, [[stop(1), stop(2), stop(3, { by })]]).lists[0].map((s: any) => s.id));
  assert.deepEqual(ids(), [1, 2, 3]);
  assert.deepEqual(ids(700), [1, 2, 3]);
  assert.equal(ids(645)[0], 3);
  assert.deepEqual(ids(900), [1, 2, 3], 'being early is no reason to drive around');
});

test('places are visited while they are open, on another day if need be', async () => {
  const { bestPlan, routeOf, closedMinutes } = await bestOrderCode();
  const open = [[600, 720], [780, 1020]], fit = (arrive: number, visit: number, hours?: number[][]) => closedMinutes(hours, arrive, arrive + visit);
  assert.deepEqual([fit(610, 60, open), fit(800, 60, open), fit(700, 30, open), fit(590, 60, open), fit(1020, 10, open), fit(600, 60, []), fit(600, 60)], [0, 0, 10, 40, 40, 300, 0]);
  const drive = grid([[0, 0], [10, 0], [30, 0], [50, 0]]), stop = (at: number, more: object = {}) => ({ id: at, at, visit: 60, ...more });
  const ids = (days: object[], lists: object[][]) => plain(bestPlan(days, drive, lists).lists.map((list: any[]) => list.map(s => s.id)));
  // The first one on the way only opens at 11.
  assert.deepEqual(ids([planDay({ start: 0, end: 3 })], [[stop(1), stop(2)]]), [[1, 2]]);
  assert.deepEqual(ids([planDay({ start: 0, end: 3 })], [[stop(1, { open: [[[660, 1020]]] }), stop(2)]]), [[2, 1]]);
  // Closed on day 1, open on day 2.
  assert.ok(ids([planDay({ start: 0, end: 0 }), planDay({ start: 0, end: 0 })], [[stop(1, { open: [[], [[540, 1020]]] }), stop(2)], [stop(3)]])[1].includes(1));
  const cost = (night: boolean) => routeOf([planDay({ start: 0 })], [[stop(1, { night, open: [[[540, 560]]] })]], drive).cost;
  assert.deepEqual([cost(true), cost(false)], [10, 260], 'a place to stay only has to be open on arrival');
});

test('across days, fixed stops, meals and days behind you stay, and no day is emptied or overfilled', async () => {
  const { bestPlan, routeOf } = await bestOrderCode();
  const at = (id: string, point: number, more: object = {}) => ({ id, at: point, visit: 60, ...more });
  const drive = grid([[0, 0], [100, 0], [10, 0], [90, 0], [20, 0], [80, 0]]);
  const names = (plan: any) => plain(plan.lists.map((list: any[]) => list.map(s => s.id)));
  const motel = at('motel', 1), days = [planDay({ start: 0, tail: [motel] }), planDay({ end: 0 })];
  assert.deepEqual(names(bestPlan(days, drive, [[at('east', 3), at('west', 2)], [at('mid', 4), at('far', 5)]])).flat().sort(), ['east', 'far', 'mid', 'west']);
  const lunch = at('lunch', 3, { day: 1, window: [660, 840] });
  assert.ok(names(bestPlan(days, drive, [[], [lunch, at('west', 2)]]))[1].includes('lunch'));
  assert.deepEqual(names(bestPlan([planDay({ start: 0, closed: true }), planDay({ end: 0 })], drive, [[], [at('a', 2)]])), [[], ['a']]);
  const two = [planDay({ start: 0, maxLong: 200 }), planDay({ end: 0, maxLong: 200 })], spread = bestPlan(two, drive, [[at('a', 2), at('b', 4), at('c', 3), at('d', 5)], []]);
  assert.deepEqual(names(spread).map((list: string[]) => list.length), [2, 2]);
  assert.ok(routeOf(two, spread.lists, drive).driving < 210);
  assert.equal(names(bestPlan([planDay({ start: 0 }), planDay({ end: 0 })], drive, [[at('a', 2)], [at('b', 2)]])).filter((list: string[]) => list.length).length, 2);
});

test('where the day is at mealtime is between the stops it is driving between, or at one', async () => {
  const { placeAt } = await bestOrderCode();
  const points = [0, 10, 20].map(longitude => ({ latitude: 0, longitude })), stops = [{ at: 1, visit: 60 }], drive = [[0, 100, 200], [100, 0, 100], [200, 100, 0]];
  assert.deepEqual([550, 660, 750, 2000].map(when => placeAt([planDay({ start: 0, end: 2, startMin: 500 })], [stops], points, drive, 0, when).longitude), [5, 10, 19, 20]);
});

test('Best order changes nothing until accepted, and a meal only when another place is picked', async () => {
  const at = (longitude: number, latitude = 0) => ({ label: 'x', latitude, longitude });
  const stop = (id: string, category: string, location: object, visitedAt?: string) => ({ stop: { id, name: id, category, location, durationMinutes: 60 }, association: { visitedAt } });
  const run = async (entries: any[], { pick, second, ...extra }: { pick?: boolean; second?: any[]; trip?: object } = {}) => {
    const saved: unknown[] = [], toasts: string[] = [], asked: any[] = [];
    let save: undefined | (() => Promise<void>), boxes: any[] = [], html = '';
    const element = () => ({ textContent: '', innerHTML: '', disabled: false });
    const byId: Record<string, any> = {};
    const state = { trip: { id: 't', startLocation: at(0), preferences: { roadSurface: 'any', dailyDrivingMaxMinutes: 300 }, ...extra.trip }, days: second ? [{ id: 'd' }, { id: 'e' }] : [{ id: 'd' }], stops: new Map([['d', entries], ['e', second]]), lifecycle: null };
    const app = await inApp('// How far a visit is from fitting', '// Where a dragged stop lands: before', ['openBestOrder', 'splitStops'], {
      performance, localToday: () => '2026-12-23', render() {}, samePlace: (a: any, b: any) => a.latitude === b.latitude && a.longitude === b.longitude,
      hm: (t?: string) => t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : null, lateNote: ({ stop }: any, arrive: number) => stop.mustArriveBy && arrive > Number(stop.mustArriveBy.slice(0, 2)) * 60 ? ' late' : '',
      state, stopMoves: Promise.resolve(), prefs: { avoidTolls: true }, dayStartMin: () => 540, mealWindows: () => [['lunch', 660, 840], ['dinner', 1020, 1200]],
      tl: (text: string, v: any = {}) => text.replace(/\{(\w+)\}/g, (_, k) => v[k]), esc: String, fmtHm: String, fmtMinutes: (s: number) => Math.round(s / 60) + 'm', toast: (text: string) => toasts.push(text), json: (_: string, body: unknown) => body, placeDetails: () => ({}), openTimes: (hours: any) => hours, closedNote: ({ stop }: any, day: any, arrive: number) => stop.details?.openingHours?.every(([from, to]: number[]) => arrive < from || arrive >= to) ? ' closed ' + day.id : '',
      api: async (path: string, body: any) => {
        if (path.endsWith('route-matrix')) { asked.push(body); return { data: grid(body.points.map((p: any) => [p.longitude, p.latitude])).map(row => row.map(m => m * 60)), metadata: { provider: 'test' } }; }
        if (path.endsWith('places')) { asked.push(body); return { data: [{ id: 'p', name: 'Daylesford', category: 'lunch', eateries: 9, location: { label: 'Daylesford', latitude: 1, longitude: 60 } }], metadata: {} }; }
        saved.push([path.split('/t/')[1], plain(body)]);
      },
      refreshLegs: async (id: string) => { saved.push('legs ' + id); }, selectTrip: async () => {},
      openEditor: (_: string, __: unknown, onSave: () => Promise<void>, body: string) => { save = onSave; html = body; },
      $: (id: string) => byId[id] ??= element(),
      document: { querySelectorAll: () => boxes = [...html.matchAll(/data-meal-detour/g)].map(() => {
        const box: any = { innerHTML: '', isConnected: true, inputs: [], querySelector: (q: string) => q === 'button' && box.innerHTML.includes('<button') ? { addEventListener: (_: string, f: any) => { box.press = () => f({ currentTarget: element() }); } } : null,
          querySelectorAll: () => box.inputs = [...box.innerHTML.matchAll(/value="(\d*)"/g)].map(m => ({ value: m[1], addEventListener(_: string, f: any) { this.change = f; } })) };
        return box;
      }) },
    });
    await app.openBestOrder(second ? '' : 'd');
    const before = saved.length, summary = byId['best-summary']?.textContent;
    if (pick) { await boxes[0].press(); boxes[0].inputs[1].change(); }
    await save?.();
    return plain({ before, saved, toasts, summary, list: byId['best-stops']?.innerHTML, meals: boxes.map(b => b.innerHTML), asked, opened: !!save });
  };
  const mixed = [stop('far', 'beach', at(100)), stop('near', 'beach', at(30)), stop('mid', 'beach', at(60))];
  const shorter = await run(mixed, { trip: { endLocation: at(110) } });
  assert.equal(shorter.before, 0);
  assert.deepEqual(shorter.saved, [['stops', { days: [{ dayId: 'd', orderedStopIds: ['near', 'mid', 'far'] }] }], 'legs d']);
  assert.match(shorter.summary, /^Saves about 140m of driving/);
  assert.deepEqual(shorter.asked[0].points.at(-1), { latitude: 0, longitude: 110 }, 'the drive to the destination counts');
  const limited = await run([mixed[1], stop('far', 'beach', at(100))], { trip: { startLocation: at(0), endLocation: at(110), preferences: { roadSurface: 'any', dailyDrivingMaxMinutes: 300, maxLegMinutes: 60 } } });
  assert.equal(limited.opened, false, 'a long drive no order can avoid is not a reason to change it');
  const long = await run([mixed[0], mixed[1]], { trip: { endLocation: at(110), preferences: { roadSurface: 'any', dailyDrivingMaxMinutes: 300, maxLegMinutes: 60 } } });
  assert.match(long.list, /far<span class="leg-warn" role="note">⚠ 70m of driving in 1 go/);
  const already = await run([mixed[1], mixed[2]], { trip: { endLocation: at(110) } });
  assert.deepEqual([already.opened, already.toasts], [false, ['These stops are already in the best order']]);
  assert.equal((await run([stop('far', 'beach', at(100), 'yes'), mixed[1]])).opened, false, 'one stop left has nothing to swap with');
  const lunch = [stop('near', 'beach', at(30)), stop('Pub', 'lunch', at(60, 40)), stop('far', 'beach', at(100))], trip = { trip: { endLocation: at(110) } };
  const kept = await run(lunch, trip);
  assert.match(kept.meals[0], /Pub adds about 37m of driving/);
  assert.deepEqual(kept.saved.filter((x: any) => x[1]?.location), [], 'lunch stays where it was');
  const changed = await run(lunch, { ...trip, pick: true });
  assert.match(changed.meals[0], /Keep Pub[\s\S]*Lunch in Daylesford/);
  assert.deepEqual(changed.saved[0], ['days/d/stops/Pub', { placeId: 'p', name: 'Lunch in Daylesford', location: { label: 'Daylesford', latitude: 1, longitude: 60 }, description: null, details: {} }]);
  assert.equal(changed.saved.length, 2, 'the order was fine, so only lunch is saved');
  const booked = (entry: any, more: object) => ({ ...entry, stop: { ...entry.stop, ...more } });
  for (const more of [{ mustArriveBy: '13:00' }, { bookingReference: 'ABC' }]) assert.equal((await run([lunch[2], booked(lunch[1], more), lunch[0]], trip)).meals.length, 0, 'a booked meal is never swapped for another place');
  const ferry = await run([mixed[1], booked(mixed[0], { mustArriveBy: '10:00' })], { trip: { endLocation: at(110) } });
  assert.deepEqual(ferry.saved[0], ['stops', { days: [{ dayId: 'd', orderedStopIds: ['far', 'near'] }] }]);
  assert.match(ferry.list, /far late/, 'as early as it can be, and still marked when that is too late');
  const museum = (...hours: number[][]) => booked(mixed[1], { details: { openingHours: hours } });
  const hours = await run([museum([660, 1020]), mixed[2]], { trip: { endLocation: at(110) } });
  assert.deepEqual(hours.saved[0], ['stops', { days: [{ dayId: 'd', orderedStopIds: ['mid', 'near'] }] }], 'the museum opens at 11');
  assert.doesNotMatch(hours.list, /closed/);
  assert.match((await run([mixed[0], museum([1, 2])], { trip: { endLocation: at(110) } })).list, /near closed d/, 'what no order can fix is marked');
  const trip2 = await run([stop('east', 'beach', at(90)), stop('Motel', 'accommodation', at(100))], { second: [stop('west', 'beach', at(10)), stop('mid', 'beach', at(60, 5))], trip: { endLocation: at(100, 50) } });
  assert.deepEqual(trip2.saved, [['stops', { days: [{ dayId: 'd', orderedStopIds: ['west', 'mid', 'Motel'] }, { dayId: 'e', orderedStopIds: ['east'] }] }], 'legs d', 'legs e']);
  assert.match(trip2.list, /Day 1[\s\S]*west <small>from day 2[\s\S]*Motel[\s\S]*Day 2[\s\S]*east <small>from day 1/);
  const { splitStops } = await inApp('function splitStops(', 'const canReorder=', ['splitStops']);
  const parts = (list: any[]) => plain(Object.values(splitStops(list)).map((part: any) => part.map((e: any) => e.stop.id)));
  assert.deepEqual(parts([stop('inn', 'accommodation', at(1)), stop('a', 'beach', at(1)), stop('b', 'beach', at(1), 'yes'), stop('c', 'beach', at(1)), stop('motel', 'accommodation', at(1))]), [['inn', 'a', 'b'], ['c'], ['motel']]);
  assert.deepEqual(parts([stop('a', 'beach', at(1)), stop('motel', 'accommodation', at(1), 'yes')]), [['a', 'motel'], [], []]);
});

/** The app's own code for changes made without signal, over a stand-in server that adds a note or cost once per id. */
async function unsentApp(browser: Record<string, string> = {}, user = 'ada') {
  const net = { down: false, answersLost: false, refuse: 0 as number | undefined, calls: [] as any[] }, server = new Map<string, any>(), toasts: string[] = [];
  const api = async (path: string, { method, body }: any) => {
    if (net.down) throw new TypeError('Failed to fetch');
    net.calls.push([method, path, body]);
    if (net.refuse) throw Object.assign(new Error('Refused'), { status: net.refuse });
    if (body?.dayId === 'gone') throw Object.assign(new Error('Choose a day of this trip.'), { status: 400 });
    if (method === 'POST') server.set(body.id, body); else if (method === 'PATCH') server.set(path, body);
    else if (!server.delete(path.split('/').at(-1)!)) throw Object.assign(new Error('Not found'), { status: 404 });
    if (net.answersLost) throw new TypeError('Failed to fetch');
    return {};
  };
  const element = { classList: { toggle() {} }, addEventListener() {}, textContent: '' };
  const state: any = { trip: { id: 't' }, trips: [], stops: new Map([['d', [{ stop: { id: 's', name: 'Pier' }, association: {} }]]]) };
  const shared = {
    state, api, me: { user: { id: user } }, window: { addEventListener() {} }, crypto, AbortSignal, encodeURIComponent, setTimeout: () => 0, clearTimeout() {}, $: () => element, esc: String,
    tl: (text: string, v: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(v[key])), json: (method: string, body: any) => ({ method, body }),
    localStorage: { getItem: (k: string) => browser[k] ?? null, setItem: (k: string, v: string) => { browser[k] = v; } },
    document: { body: { classList: { contains: () => false } }, addEventListener() {}, querySelectorAll: () => [] }, toast: (text: string) => toasts.push(text), renderSidebar() {}, renderMap() {},
  };
  const app = await inApp('// Changes made without signal:', '// Toll roads a leg uses', ['keepChange', 'pushUnsent', 'unsent', 'withUnsent', 'showUnsentVisits', 'KEPT'], shared);
  const { toggleStopVisited } = await inApp('async function toggleStopVisited(', '// A place marked visited on another trip', ['toggleStopVisited'], { ...shared, keepChange: app.keepChange, KEPT: app.KEPT });
  return { ...app, toggleStopVisited, net, server, state, toasts, element } as Record<string, any>;
}
const aNote = (more = {}) => ({ kind: 'journal', trip: 't', id: 'n1', name: 'Lunch', body: { body: 'Lunch by the river', dayId: 'd' }, ...more });

test('a visit, note and cost made with no signal survive a reload and are saved once back in range', async () => {
  const browser: Record<string, string> = {}, app = await unsentApp(browser);
  app.net.down = true;
  await app.toggleStopVisited('d', 's');
  const at = app.state.stops.get('d')[0].association.visitedAt;
  assert.ok(at, 'ticked at once');
  assert.equal(await app.keepChange(aNote()), false);
  assert.equal(await app.keepChange({ kind: 'costs', trip: 't', id: 'c1', name: 'Food', body: { category: 'food', amount: 12 } }), false);
  assert.deepEqual([app.server.size, app.toasts, app.element.textContent], [0, [app.KEPT], 'Changes waiting for signal: 3']);

  const reopened = await unsentApp(browser), stops = new Map([['d', [{ stop: { id: 's' }, association: { order: 1 } }]]]);
  reopened.showUnsentVisits('t', stops, reopened.unsent());
  assert.deepEqual(plain(stops.get('d')![0].association), { order: 1, visitedAt: at });
  assert.deepEqual(plain(reopened.withUnsent('t', 'journal', [{ id: 'n0' }], reopened.unsent())).map((n: any) => n.id), ['n0', 'n1']);
  await reopened.pushUnsent();
  assert.deepEqual(plain(reopened.server.get('/api/trips/t/days/d/stops/s/visited')), { visited: true, visitedAt: at }, 'with the time it was marked, not the time it was sent');
  assert.deepEqual([...reopened.server.keys()].slice(1), ['n1', 'c1']);
  assert.deepEqual([reopened.unsent().length, reopened.element.textContent], [0, '']);
});

test('a note whose answer was lost is sent again under the same id, with any change made since', async () => {
  const app = await unsentApp();
  app.net.answersLost = true;
  assert.equal(await app.keepChange(aNote()), false);
  await app.keepChange(aNote({ body: { body: 'Dinner' } }));
  app.net.answersLost = false; await app.pushUnsent();
  assert.deepEqual([[...app.server.values()].map((n: any) => n.body), app.unsent().length], [['Dinner'], 0]);
  app.net.down = true; await app.keepChange(aNote({ remove: true, body: undefined }));
  assert.equal(app.withUnsent('t', 'journal', [{ id: 'n1' }], app.unsent()).length, 0);
  app.net.down = false; await app.pushUnsent();
  assert.deepEqual([app.server.size, app.unsent().length], [0, 0]);
});

test('a change the server refuses says why, and one refused later is kept with the reason', async () => {
  const app = await unsentApp();
  app.net.refuse = 403;
  await assert.rejects(app.keepChange(aNote()), /Refused/);
  assert.equal(app.unsent().length, 0, 'the form is still open with the text');
  await app.toggleStopVisited('d', 's'); await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([app.state.stops.get('d')[0].association.visitedAt, app.toasts], [undefined, ['Refused']]);
  app.net.down = true; await app.keepChange(aNote()); app.net.down = false; await app.pushUnsent();
  assert.deepEqual(plain(app.unsent()).map((e: any) => [e.id, e.problem]), [['n1', 'Refused']]);
  const calls = app.net.calls.length; await app.pushUnsent();
  assert.equal(app.net.calls.length, calls, 'not sent again by itself');
  await assert.rejects(app.keepChange(aNote({ body: { body: 'Shorter' } })));
  assert.equal(app.unsent()[0].body.body, 'Lunch by the river', 'refused again while editing, the kept one stays');
});

test('a server that is failing keeps the change, and one that fails does not hold up the rest', async () => {
  const app = await unsentApp();
  app.net.refuse = 503;
  assert.equal(await app.keepChange(aNote()), false); assert.equal(await app.keepChange(aNote({ id: 'n2' })), false);
  assert.deepEqual(app.net.calls.map((c: any) => c[2].id), ['n1', 'n1', 'n2']);
});

test('a note from a day that was removed meanwhile stays with the trip', async () => {
  const app = await unsentApp();
  assert.equal(await app.keepChange(aNote({ body: { body: 'Lunch', dayId: 'gone' } })), true);
  assert.deepEqual(plain(app.server.get('n1')), { body: 'Lunch', id: 'n1' });
});

test('changes waiting on a shared browser are never sent as someone else', async () => {
  const browser: Record<string, string> = {}, ada = await unsentApp(browser);
  ada.net.down = true; await ada.keepChange(aNote());
  const mia = await unsentApp(browser, 'mia');
  await mia.pushUnsent();
  assert.deepEqual([mia.unsent().length, mia.net.calls.length], [0, 0]);
  const back = await unsentApp(browser); await back.pushUnsent();
  assert.equal(back.server.size, 1);
});

test('a day with a time to arrive at sets off early enough, and Best order knows', async () => {
  const { todayTimes } = await inApp('const hm=', '// The day to drive now', ['todayTimes']);
  const { driveTimes } = await inApp('function driveTimes(', '// The drive a meal goes into', ['driveTimes'], { todayTimes });
  const hm = (time?: string) => time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null;
  const state = { stops: new Map(), legs: new Map() };
  const { dayStartMin } = await inApp('const dayStartMin=', '// A day\'s one time', ['dayStartMin'], { hm, state, driveTimes, prefs: { dayStart: '09:00' } });
  const start = (day: object) => dayStartMin({ id: 'd', ...day });
  assert.deepEqual([start({}), start({ startTime: '07:00' }), start({ arriveTime: '17:00' })], [540, 420, 1020]);
  state.stops.set('d', [{ stop: { id: 'a', durationMinutes: 45 }, association: {} }]);
  state.legs.set('d', [{ toStopId: 'a', durationSeconds: 5399 }]);
  assert.equal(start({ arriveTime: '17:00' }), 930, 'the last stop is the end of the day');
  state.legs.get('d').push({ fromStopId: 'a', durationSeconds: 3600 });
  assert.deepEqual([start({ arriveTime: '17:00' }), start({ arriveTime: '02:00' })], [825, 0]);
  assert.ok(Number.isNaN(start({ arriveTime: '17:00', untimed: true })));

  const { routeOf } = await bestOrderCode();
  const times = (day: object) => { const out: number[] = []; routeOf([planDay({ start: 0, end: 0, arriveMin: 1020, ...day })], [[{ id: 'a', at: 1, visit: 45 }]], [[0, 90], [60, 0]], (_: number, x: any) => out.push(x.leave, x.arrive)); return out; };
  assert.deepEqual([times({ endsThere: true }), times({})], [[825, 915, 960, 1020], [930, 1020, 1065, 1125]]);
});

test('switching a day between departing and arriving keeps the plan as it is', async () => {
  const sent: unknown[] = [], day: any = { id: 'd', startTime: '09:00' };
  const { switchDayTime } = await inApp('async function switchDayTime(', 'async function removeDay(', ['switchDayTime'], {
    state: { days: [day] }, dayStartMin: () => 545, routeMinutes: () => 200, CSS: { escape: String }, document: { querySelector: () => null },
    setDayTime: async (...args: unknown[]) => { sent.push(args); },
  });
  await switchDayTime('d', 'startTime');
  await switchDayTime('d', 'arriveTime');
  Object.assign(day, { startTime: undefined, arriveTime: '12:25' });
  await switchDayTime('d', 'startTime');
  assert.deepEqual(sent, [['d', 'arriveTime', '12:25'], ['d', 'startTime', '09:05']]);
});

test('a trip that can\'t be loaded leaves the one before it open', async () => {
  const state: any = { trips: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], stops: new Map(), legs: new Map(), mapping: new Map() }, saved: Record<string, string> = {}, name: any = {};
  const { selectTrip } = await inApp('async function selectTrip(', 'function render()', ['selectTrip'], {
    unsent: () => [], showUnsentVisits() {}, window: {}, state, mapped: new Map(), $: () => name, localStorage: { setItem(key: string, value: string) { saved[key] = value; } }, encodeURIComponent, render() {}, closeIdeas() {}, fitRoute() {}, addEndLeg() {}, loadCar() {}, syncIdeas() {}, loadTracks: async () => {}, loadPhotos: async () => {},
    api: async (path: string) => { if (path.startsWith('/api/trips/b')) throw new Error('No signal'); return path.endsWith('/days') ? { days: [{ id: 'day-a' }] } : {}; },
  });
  await selectTrip('a');
  await assert.rejects(selectTrip('b'), /No signal/);
  assert.deepEqual([state.trip.id, name.textContent, saved['trip-last'], state.days[0].id], ['a', 'A', 'a', 'day-a']);
});

test('ids are only made in the way that also works over plain HTTP', () => {
  assert.equal(source.match(/crypto\.randomUUID\(/), null);
});

test('a co-driver link sends only visits and routes to the server, and keeps its own list of what is waiting', async () => {
  const page = (drive?: string) => {
    const calls: unknown[][] = [], window: any = {};
    const document = { getElementById: () => ({ textContent: JSON.stringify({ answers: { '/api/trips': { trips: [] } }, note: '', drive }) }) };
    runInNewContext(readFileSync(new URL('./shared.js', import.meta.url), 'utf8'), { window, document, Response, location: { pathname: '/shared/token' },
      fetch: async (path: string, options: any) => { calls.push([path, options.method, JSON.parse(options.body)]); return new Response('{}'); } });
    return { calls, ask: async (path: string, method?: string, body?: unknown) => (await window.tripShared.fetch(path, { method, body: JSON.stringify(body) })).status };
  };
  const visit = ['/api/trips/shared/days/d1/stops/abc/visited', 'PATCH', { visited: true }] as const, route = ['/api/providers/route', 'POST', { from: 1, to: 2, options: {} }] as const;
  const guest = page('key'), viewer = page();
  assert.deepEqual([await guest.ask('/api/trips'), await guest.ask(...visit), await guest.ask(...route)], [200, 200, 200]);
  assert.deepEqual(guest.calls, [['/shared/token/visited', 'PATCH', { visited: true, stop: 'abc' }], ['/shared/token/route', 'POST', { from: 1, to: 2 }]]);
  for (const [path, method] of [['/api/trips/shared', 'PATCH'], ['/api/trips/shared/days/d1/stops/abc', 'DELETE'], ['/api/providers/roadside', 'POST'], ['/api/providers/speed-limits', 'POST'], ['/api/me/preferences', 'GET']]) assert.equal(await guest.ask(path, method, method === 'GET' ? undefined : {}), 404, path);
  assert.deepEqual([await viewer.ask(...visit), await viewer.ask(...route), viewer.calls.length, guest.calls.length], [404, 404, 0, 2]);
  assert.match(source, /const UNSENT='trip-unsent'\+\(window\.tripShared\?':'\+tripShared\.drive:''\);/, 'the trip’s owner may use the same browser');
});

test('photos wait on the device without a signal, and a refused one says why', async () => {
  const saved = new Map<string, any>(), body = { classList: { contains: () => false } }, said: string[] = [];
  let answer: (p: any) => unknown = () => { throw new Error('offline'); }, ids = 0;
  const from = source.indexOf('// Photos wait the same way'), to = source.indexOf('// A button that picks photos.');
  const ctx: any = {
    state: { trip: { id: 't' } }, me: {}, window: {}, document: { body }, newId: () => 'p' + ++ids, renderUnsent() {}, loadPhotos: async () => {}, toast: (text: string) => said.push(text),
    tl: (s: string, v: any = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]), setTimeout: () => 1, clearTimeout() {}, AbortSignal, encodeURIComponent,
    api: async (_: string, o: any) => { const id = o.headers['x-photo-id']; answer(id); return { id }; }, saved,
  };
  runInNewContext(source.slice(from, to).replace(/async function photoStore\([\s\S]*?\n\}\n/, "async function photoStore(act){return act({put:p=>{saved.set(p.id,p);},delete:id=>{saved.delete(id);},getAll:()=>[...saved.values()]});}\n")
    + ';this.addPhotos=addPhotos;this.pushPhotos=pushPhotos;this.queue=()=>photoQueue;this.readPhotoQueue=readPhotoQueue;', ctx);
  const file = (name: string) => ({ name, type: 'image/jpeg' });
  assert.deepEqual(plain(await ctx.addPhotos([file('a'), file('b')])), { added: [], failed: [] });
  assert.deepEqual([saved.size, said.at(-1)!.startsWith('No connection')], [2, true]);
  await ctx.readPhotoQueue(); assert.equal(ctx.queue().length, 2, 'still there after a reload');
  answer = () => {}; await ctx.pushPhotos(); assert.deepEqual([saved.size, ctx.queue().length], [0, 0]);
  answer = id => { if (id === 'p4') throw Object.assign(new Error('Not an image'), { status: 400 }); };
  assert.deepEqual(plain(await ctx.addPhotos([file('c'), file('d')])), { added: ['p3'], failed: ['d: Not an image'] }); assert.equal(saved.size, 0);
  assert.equal(said.at(-1), '1 photo added. Not added: 1.');
  answer = () => { throw Object.assign(new Error('busy'), { status: 503 }); };
  await ctx.addPhotos([file('e')]); assert.equal(saved.size, 1, 'a busy server gets it later');
});

test('closing goes back, opening goes on, and a page that has moved replaces its address', async () => {
  const state = { trips: [{ id: '1', shortId: 'aaaaaaaa' }, { id: '2', shortId: 'bbbbbbbb' }, { id: '3', shortId: 'dddddddd', done: true }] };
  const { historyStep, pageFor, viewKey } = await inApp('// A trip goes by its short id there.', 'function syncPage(', ['historyStep', 'pageFor', 'viewKey'], { state, isDone: (t: any) => Boolean(t?.done), $: () => ({}), window: {}, document: {} });
  const at = (page: string, over: string[] = [], trail: string[] = []) => ({ page, over, trail }), A = '/trips/aaaaaaaa', B = '/trips/bbbbbbbb', D = '/journal/dddddddd';
  assert.equal(historyStep(null, at(A)), 'replace', 'the first page');
  assert.equal(historyStep(at('/'), at(A)), 'replace');
  assert.equal(historyStep(at(A), at(A)), null);
  assert.equal(historyStep(at(A), at('/settings')), 'push');
  assert.equal(historyStep(at(A), at(A, ['drawer'])), 'push');
  assert.equal(historyStep(at(A, ['drawer'], [A]), at(A)), -1, 'closing a panel leaves no step behind');
  assert.equal(historyStep(at('/admin/ai', [], [A, '/settings']), at(A)), -2, 'closing Admin closes Settings too');
  assert.equal(historyStep(at('/admin'), at('/admin/ai')), 'replace', 'sections are not steps');
  assert.equal(historyStep(at('/settings'), at(A)), 'replace', 'opened from a bookmark, then closed');
  assert.equal(historyStep(at(A, ['menu'], [A]), at(B)), 'replace', 'the menu a trip was chosen from is gone');
  assert.equal(historyStep(at(B, [], [B, A]), at(D)), 'push');
  assert.deepEqual([historyStep(at(D), at(D + '/map')), historyStep(at(D + '/map'), at(D))], ['replace', 'replace'], 'nor are the tabs of a finished drive');
  assert.equal(historyStep(at(D + '/map'), at(D + '/plan')), 'push');
  assert.equal(historyStep(at(D, [], [A, '/journal']), at(A)), 'push', 'only what was opened over a page is closed');
  assert.equal(historyStep(at('/trips/dddddddd'), at(D)), 'replace', 'a trip that has just been finished');
  assert.deepEqual([A, '/trips/1', D + '/plan', '/trips/dddddddd', '/trips/cccccccc', '/settings'].map(p => pageFor(p)), [A, '/trips/1', D + '/plan', D, null, '/settings']);
  assert.equal(viewKey(at(A, ['drawer', 'editor'])), A + ' drawer editor');
});

test('with no signal every page opens from the copy kept of the first one, but a shared link does not', async () => {
  const { runInNewContext } = await import('node:vm');
  const listeners: Record<string, (event: object) => void> = {}, home = { home: true };
  const self = { location: { origin: 'https://trip.example' }, addEventListener: (name: string, f: (event: object) => void) => { listeners[name] = f; } };
  runInNewContext(readFileSync(new URL('./sw.js', import.meta.url), 'utf8'), { self, URL, fetch: async () => { throw new Error('offline'); }, caches: { open: async () => ({ match: async (key: unknown) => key === '/' ? home : undefined }) } });
  const ask = (path: string, mode = 'navigate') => new Promise(resolve => listeners.fetch({ request: { method: 'GET', mode, url: 'https://trip.example' + path }, respondWith: (answer: Promise<unknown>) => resolve(answer.catch(() => null)) }));
  assert.equal(await ask('/trips/k7m2x9qd'), home);
  assert.equal(await ask('/shared/abc'), null);
  assert.equal(await ask('/api/trips', 'cors'), null);
});

test('a finished drive goes to its Map tab and back to its Timeline', async () => {
  let press = (_: object) => {};
  const state: any = { storyTab: null };
  await inApp("$('story-view').addEventListener('click'", "$('drawer-content').addEventListener('click',entryClick)", [], {
    state, renderStory() {}, $: () => ({ addEventListener: (_: string, f: typeof press) => { press = f; }, querySelector: () => ({ focus() {} }) }),
  });
  const tab = (storyTab: string) => { press({ target: { closest: () => ({ dataset: { storyTab } }) } }); return state.storyTab; };
  assert.deepEqual([tab('map'), tab('')], ['map', null]);
});

test('⋯ › Download a copy works on both views of a finished trip', async () => {
  const pressed: string[] = [], rows = new Map<string, () => void>();
  const body = { innerHTML: '', querySelectorAll: () => [...body.innerHTML.matchAll(/data-more="(\w+)"/g)].map(([, more]) => ({ dataset: { more }, addEventListener: (_: string, run: () => void) => rows.set(more, run) })) };
  const { openStoryMore } = await inApp('function openStoryMore(', 'function showStoryPlan(', ['openStoryMore'], {
    state: { trip: { id: 't', name: 'Coast' }, storyTab: 'map' }, viewOnly: () => false, copyUrl: () => '/copy', toast: (text: string) => assert.fail(text),
    $: (id: string) => id === 'sheet-body' ? body : { open: true, close() {} }, tl: (s: string) => s, esc: (s: string) => s, icon: () => '',
    // On the Map view there is no other download link to press.
    document: { querySelector: () => null, body: { append() {} }, createElement: () => ({ href: '', click() { assert.equal((this as any).download, '', 'closing the panel would cancel opening a page'); pressed.push(this.href); }, remove() {} }) },
  });
  openStoryMore(); rows.get('copy')!();
  assert.deepEqual(pressed, ['/copy?home=hide']);
});
