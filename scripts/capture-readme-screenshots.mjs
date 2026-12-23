import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { OsrmRoutingProvider } from '../server/providers/osrm-routing.ts';

// Toolbar tools sit in the Plan, Memories and Share menus: open the menu, then pick the tool.
const openTool = async (page, id) => {
  await page.locator('#' + id).evaluate(el => { const toggle = el.closest('.tool-menu')?.querySelector('.menu-toggle'); if (toggle?.getAttribute('aria-expanded') !== 'true') toggle?.click(); });
  await page.locator('#' + id).click();
};

const baseUrl = (process.env.TRIP_DEMO_URL || 'https://trentnbauer.github.io/trip/').replace(/\/$/, '') + '/';
const output = 'docs/screenshots';
mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ headless: true });
const router = new OsrmRoutingProvider({ baseUrl: process.env.OSRM_BASE_URL || 'https://router.project-osrm.org' });

async function captureDriving() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['geolocation'] });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('console', message => { if (message.type() === 'log') console.log(message.text()); });
  await page.exposeFunction('askRouter', ({ from, to }) => router.route(from, to, { avoidTolls: false, roadSurface: 'any' }));
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => state.trips.length && state.days.length);
  await page.evaluate(() => selectTrip(state.trips.find(trip => trip.name === 'Coast and hills weekend').id));
  await page.waitForFunction(() => state.trip?.name === 'Coast and hills weekend' && state.days.every(day => state.stops.has(day.id)));
  // 350 m before the first turn onto a named road, on the first drive that has one.
  const position = await page.evaluate(async () => {
    const answer = window.tripDemo.fetch;
    window.tripDemo.fetch = async (path, options) => path === '/api/providers/route' ? Response.json(await askRouter(JSON.parse(options.body))) : answer(path, options);
    const stops = state.days.flatMap(day => state.stops.get(day.id)).map(entry => entry.stop);
    for (let next = 1; next < stops.length; next++) {
      const { data } = await askRouter({ from: stops[next - 1].location, to: stops[next].location });
      const points = decodeTripPolyline(data.geometry), steps = stepsOnRoute(data.steps, points);
      console.log(`${stops[next].name}: ${steps.map(step => `${step.type} ${step.modifier ?? ''} ${step.name} @${Math.round(along(points, 0, step.idx))}`).join(' | ')}`);
      const turn = steps.find(step => step.type === 'turn' && step.name && along(points, 0, step.idx) >= 350);
      if (!turn || next < stops.length - 1) continue; // TEMP
      stops.slice(0, next).forEach(stop => drive.skipped.add(stop.id));
      let at = turn.idx;
      while (at > 0 && along(points, at, turn.idx) < 350) at--;
      return { latitude: points[at][0], longitude: points[at][1] };
    }
    throw new Error('no drive has a turn to show');
  });
  await context.setGeolocation({ ...position, accuracy: 5 });
  // The demo's notes about what it can't do (record a drive, look up unsealed roads) aren't what an installed Trip shows.
  await page.addStyleTag({ content: '#drive-record,#drive-roads-note{display:none!important}' });
  for (const [name, mode, light] of [['driving', 'nav', 'light'], ['driving-dark', 'nav', 'dark'], ['driving-compass', 'compass', 'light']]) {
    await page.evaluate(([mode, light]) => { savePref('driveMode', mode); savePref('driveLight', light); return openDrive(); }, [mode, light]);
    await page.waitForFunction(() => drive.route?.source === 'live');
    await page.waitForTimeout(2500); // the map turns to face the road, and the colours fade
    await page.waitForFunction(() => drive.map.gl.loaded() && drive.map.gl.areTilesLoaded()).catch(() => console.warn(`${name}: the map was still loading`));
    await page.waitForTimeout(400);
    await sharp(await page.screenshot({ caret: 'hide' })).webp({ quality: 75, effort: 5 }).toFile(`${output}/${name}.webp`);
    await page.evaluate(() => closeDrive());
  }
  await context.close();
}
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(20_000);
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('#trip-switch');
  await page.waitForFunction(() => {
    const heading = document.querySelector('#trip-heading')?.textContent?.trim() || '';
    return heading.length > 0 && heading !== 'Your trips';
  });
  await page.waitForSelector('#trip-menu', { state: 'attached' });
  await page.waitForTimeout(900);

  const capture = async (name) => {
    // The map fades in as its tiles arrive.
    await page.waitForFunction(() => state.map?.gl.loaded() && state.map.gl.areTilesLoaded(), null, { timeout: 15_000 }).catch(() => console.warn(`${name}: the map was still loading`));
    await page.waitForTimeout(400);
    const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    await sharp(png).resize({ width: 1200, withoutEnlargement: true }).webp({ quality: 70, effort: 5 })
      .toFile(`${output}/${name}.webp`);
  };
  const selectTrip = async (name) => {
    await page.locator('#trip-switch').click();
    const item = page.locator('#trip-menu [data-trip]').filter({ hasText: name }).first();
    await item.waitFor({ state: 'visible' });
    await item.click();
    await page.waitForFunction(expected => document.querySelector('#trip-heading')?.textContent?.trim() === expected, name);
    await page.waitForTimeout(700);
  };
  const closeDrawer = async () => {
    if (await page.locator('#drawer').isVisible()) await page.locator('#close-drawer').click();
  };

  // Trip overview: show the trip menu over a populated sample itinerary.
  await selectTrip('Coast and hills weekend');
  await page.locator('#trip-switch').click();
  await page.locator('#trip-menu [data-trip]').first().waitFor({ state: 'visible' });
  await capture('dashboard');
  await page.locator('#trip-switch').click();
  await page.waitForSelector('article.stop-card');
  await capture('planner');

  // Stop details drawer.
  await page.locator('article.stop-card').first().click();
  await page.locator('#drawer').waitFor({ state: 'visible' });
  await capture('stop-details');
  await closeDrawer();

  // The two most-used planner drawers, also useful for the issue #111 review.
  await openTool(page, 'export-button');
  await page.waitForFunction(() => document.querySelector('#drawer-title')?.textContent === 'Export itinerary');
  await capture('export-drawer');
  await closeDrawer();

  await openTool(page, 'checklist-button');
  await page.waitForFunction(() => document.querySelector('#drawer-title')?.textContent === 'Checklist');
  await capture('checklist-drawer');
  await closeDrawer();

  // Dark theme and a narrow phone viewport for visual review.
  await page.locator('#theme-button').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await capture('planner-dark');
  await openTool(page, 'export-button');
  await page.waitForFunction(() => document.querySelector('#drawer-title')?.textContent === 'Export itinerary');
  await capture('export-drawer-dark');
  await closeDrawer();
  await openTool(page, 'checklist-button');
  await page.waitForFunction(() => document.querySelector('#drawer-title')?.textContent === 'Checklist');
  await capture('checklist-drawer-dark');
  await closeDrawer();
  await page.locator('#theme-button').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await capture('planner-mobile');
  await page.setViewportSize({ width: 1440, height: 960 });

  // A seeded, completed trip in the demo.
  await selectTrip('Lakes day loop');
  await openTool(page, 'journal-button');
  await page.waitForFunction(() => document.querySelector('#drawer-title')?.textContent === 'Journal');
  await capture('finished-trip');

  // Driving mode on a phone. The demo has no routing server, so the road and its turns are asked for here, the way
  // Trip's own server does. When that server can't be reached, the last driving pictures are kept.
  await captureDriving().catch(error => console.warn(`Driving mode was not captured: ${error.message}`));

} finally {
  await browser.close();
}
