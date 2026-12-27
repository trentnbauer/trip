// Builds the GitHub Pages demo into dist-demo/: the real web app, with its API answered in the browser
// (web/demo/api.js) from sample data. The sample data comes from the real server, seeded here through its own API,
// so the demo's answers have exactly the shapes the app gets in production.
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(process.argv[2] ?? join(root, 'dist-demo'));
const dataDir = mkdtempSync(join(tmpdir(), 'trip-demo-'));
const port = 20000 + Math.floor(Math.random() * 12000);
const base = `http://127.0.0.1:${port}`;

const server = spawn(process.execPath, [join(root, 'server/index.ts')], {
  env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, AUTH_DISABLE: 'true' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

async function call(path: string, method = 'GET', body?: unknown): Promise<any> {
  const response = await fetch(base + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const preferences = { dailyDrivingTargetMinutes: 180, dailyDrivingMaxMinutes: 300, roadSurface: 'sealed_preferred', interests: ['scenic', 'coastal'], exclusions: [], requiredStops: [], lunchWindow: { start: '11:00', end: '14:00' }, dinnerWindow: { start: '17:00', end: '20:00' } };
const hours = (open: string, close: string) => [`Mo-Su ${open}-${close}`];
type SampleStop = { name: string; category: string; minutes: number; lat: number; lng: number; address?: string; open?: [string, string] };

// Days from today: start is a midnight UTC date, so round up or an afternoon run lands a day early.
async function trip(name: string, start: string | null, days: SampleStop[][], from: [string, number, number]) {
  const t = (await call('/api/trips', 'POST', { name, ...(start ? { startDate: start, endDate: day(Math.ceil((Date.parse(start) - Date.now()) / 86_400_000) + days.length - 1) } : {}), startLocation: { label: from[0], latitude: from[1], longitude: from[2] }, preferences })).trip;
  for (const [index, stops] of days.entries()) {
    const d = (await call(`/api/trips/${t.id}/days`, 'POST', { dayNumber: index + 1, ...(start ? { date: day(Math.ceil((Date.parse(start) - Date.now()) / 86_400_000) + index) } : {}), notes: '' })).day;
    for (const s of stops) {
      await call(`/api/trips/${t.id}/days/${d.id}/stops`, 'POST', {
        name: s.name, category: s.category, durationMinutes: s.minutes, notes: '',
        location: { label: s.address ?? s.name, latitude: s.lat, longitude: s.lng },
        ...(s.address ? { details: { address: s.address, website: 'https://example.com/', ...(s.open ? { openingHours: hours(...s.open) } : {}), source: { provider: 'sample', fetchedAt: new Date().toISOString() } } } : {}),
      });
    }
    await call(`/api/trips/${t.id}/days/${d.id}/route-legs/refresh`, 'POST');
  }
  return t;
}

try {
  for (let i = 0; ; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch { if (i > 100) throw new Error('The server did not start.'); await new Promise(r => setTimeout(r, 100)); } }

  await trip('Someday: the long way north', null, [[]], ['Sydney NSW', -33.8688, 151.2093]);

  const lakes = await trip('Lakes day loop', day(-21), [[
    { name: 'Lakeside café', category: 'cafe', minutes: 30, lat: -37.3830, lng: 144.1420, address: '3 Lake Street, Daylesford VIC', open: ['08:00', '15:00'] },
    { name: 'Botanical garden lookout', category: 'scenic_lookout', minutes: 40, lat: -37.3480, lng: 144.1390 },
    { name: 'Mineral springs picnic', category: 'lunch', minutes: 60, lat: -37.3270, lng: 144.1500 },
  ]], ['Melbourne VIC', -37.8136, 144.9631]);
  for (const d of (await call(`/api/trips/${lakes.id}/days`)).days)
    for (const [i, { stop }] of (await call(`/api/trips/${lakes.id}/days/${d.id}/stops`)).stops.slice(0, 2).entries())
      await call(`/api/trips/${lakes.id}/days/${d.id}/stops/${stop.id}/visited`, 'PATCH', { visited: true, visitedAt: `${day(-21)}T0${i}:15:00.000Z` });
  await call(`/api/trips/${lakes.id}/start`, 'POST', { actualStartedAt: `${day(-22)}T22:00:00.000Z`, startOdometer: 41200, odometerUnit: 'km' });
  await call(`/api/trips/${lakes.id}/complete`, 'POST', { completedAt: `${day(-21)}T07:00:00.000Z`, endOdometer: 41452 });
  const [lakesDay] = (await call(`/api/trips/${lakes.id}/days`)).days;
  for (const [category, amount, note] of [['fuel', 92.4, 'Ballarat'], ['food', 38, 'Lunch by the lake'], ['entry', 12, 'Gardens']])
    await call(`/api/trips/${lakes.id}/costs`, 'POST', { category, amount, note, dayId: lakesDay.id });

  const coast = await trip('Coast and hills weekend', day(14), [
    [
      { name: 'Surf beach walk', category: 'beach', minutes: 45, lat: -38.3328, lng: 144.3256, address: '1 Esplanade, Torquay VIC', open: ['06:00', '20:00'] },
      { name: 'Bakery stop', category: 'cafe', minutes: 30, lat: -38.4103, lng: 144.1830, address: '12 Main Road, Anglesea VIC', open: ['07:00', '16:00'] },
      { name: 'Lighthouse lookout', category: 'scenic_lookout', minutes: 40, lat: -38.4605, lng: 144.1065, address: 'Lighthouse Road, Aireys Inlet VIC', open: ['10:00', '17:00'] },
      { name: 'Lorne foreshore lunch', category: 'lunch', minutes: 60, lat: -38.5420, lng: 143.9760 },
      { name: 'Seaside cabins', category: 'accommodation', minutes: 0, lat: -38.7570, lng: 143.6700, address: '5 Great Ocean Road, Apollo Bay VIC' },
    ],
    [
      { name: 'Rainforest boardwalk', category: 'attraction', minutes: 50, lat: -38.6890, lng: 143.5600 },
      { name: 'Cape lighthouse', category: 'photography', minutes: 60, lat: -38.8550, lng: 143.5130, address: 'Lighthouse Road, Cape Otway VIC', open: ['09:00', '17:00'] },
      { name: 'Fuel in Colac', category: 'fuel', minutes: 15, lat: -38.3400, lng: 143.5850 },
      { name: 'Home', category: 'rest', minutes: 0, lat: -37.8136, lng: 144.9631 },
    ],
  ], ['Melbourne VIC', -37.8136, 144.9631]);

  for (const text of ['Check tyre pressures', 'Pack the camera charger', 'Book the cabins'])
    await call(`/api/trips/${coast.id}/checklist`, 'POST', { text });

  // Every GET the app makes, answered now by the real server.
  const fixtures: Record<string, unknown> = {};
  const keep = async (path: string) => { fixtures[path] = await call(path); return fixtures[path] as any; };
  await keep('/api/auth/me');
  const { trips } = await keep('/api/trips');
  for (const t of trips) {
    const tp = `/api/trips/${encodeURIComponent(t.id)}`;
    const { days } = await keep(`${tp}/days`);
    for (const d of days) { await keep(`${tp}/days/${encodeURIComponent(d.id)}/stops`); await keep(`${tp}/days/${encodeURIComponent(d.id)}/route-legs`); }
    for (const sub of ['lifecycle', 'checklist', 'ideas', 'revisions', 'removed-stops', 'photos', 'journal', 'costs']) await keep(`${tp}/${sub}`);
  }
  for (const path of ['/api/admin/settings', '/api/admin/users', '/api/admin/security/status', '/api/admin/tunnel', '/api/admin/env', '/api/admin/sso', '/api/admin/email', '/api/admin/garage/status', '/api/admin/ai-log']) await keep(path);

  let version = 'dev';
  try { version = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  // What's new: the releases as GitHub lists them when the demo is built, shown as running the latest tag.
  const releases = await keep('/api/releases');
  releases.current = version.replace(/^v/, '');
  releases.releases = [];
  delete releases.features; // the demo shows every button and says what it can't do (DESIGN.md: Demo)

  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'demo'), { recursive: true });
  for (const file of ['app.js', 'polyline.js', 'hours.js', 'map.js', 'styles.css', 'phone.css', 'favicon.svg']) cpSync(join(root, 'web', file), join(out, file));
  cpSync(join(root, 'web/src/admin-panels.js'), join(out, 'admin-panels.js'));
  cpSync(join(root, 'web/src/admin-panels.css'), join(out, 'admin-panels.css'));
  cpSync(join(root, 'web/demo/api.js'), join(out, 'demo/api.js'));
  writeFileSync(join(out, 'demo/data.js'), `window.TRIP_DEMO_DATA=${JSON.stringify({ version, repo: 'https://github.com/trentnbauer/trip', fixtures })};\n`);
  const html = readFileSync(join(root, 'web/index.html'), 'utf8')
    .replace('href="/styles.css"', 'href="styles.css"')
    .replace('href="/phone.css"', 'href="phone.css"')
    .replace('href="/favicon.svg"', 'href="favicon.svg"')
    .replace('href="/admin-panels.css"', 'href="admin-panels.css"')
    .replace('src="/admin-panels.js"', 'src="admin-panels.js"')
    .replace('href="/" aria-label', 'href="./" aria-label')
    .replace('<script defer src="/polyline.js"></script>', '<script defer src="demo/data.js"></script>\n  <script defer src="demo/api.js"></script>\n  <script defer src="polyline.js"></script>')
    .replace('src="/hours.js"', 'src="hours.js"')
    .replace('src="/map.js"', 'src="map.js"')
    .replace('src="/app.js"', 'src="app.js"');
  if (!html.includes('demo/api.js') || html.includes('"/app.js"') || html.includes('"/styles.css"')) throw new Error('web/index.html changed: update the demo build.');
  writeFileSync(join(out, 'index.html'), html);
  writeFileSync(join(out, '404.html'), html);
  writeFileSync(join(out, '.nojekyll'), '');
  console.log(`Demo built in ${out} (${Object.keys(fixtures).length} answers, version ${version}).`);
} finally {
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}
