import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

// Toolbar tools sit in the Plan, Memories and Share menus: open the menu, then pick the tool.
const openTool = async (page, id) => {
  await page.locator('#' + id).evaluate(el => { const toggle = el.closest('.tool-menu')?.querySelector('.menu-toggle'); if (toggle?.getAttribute('aria-expanded') !== 'true') toggle?.click(); });
  await page.locator('#' + id).click();
};

const baseUrl = (process.env.TRIP_DEMO_URL || 'https://trentnbauer.github.io/trip/').replace(/\/$/, '') + '/';
const output = 'docs/screenshots';
mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ headless: true });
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

} finally {
  await browser.close();
}
