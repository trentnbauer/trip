import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage();
    await page.addInitScript(value => localStorage.setItem('trip-theme', value), theme);
    await page.goto('http://127.0.0.1:3184');
    await page.waitForSelector('#settings-button');
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    await page.locator('#settings-button').evaluate(el => el.click());
    await page.waitForSelector('#admin-open');
    await page.locator('#admin-open').evaluate(el => el.click());
    await page.waitForSelector('#admin-nav [data-section="security"]');
    await page.locator('#admin-nav [data-section="security"]').evaluate(el => el.click());
    await page.getByText('No protection sidecar is enabled.', { exact: true }).waitFor();
    assert.match(await page.locator('#admin-body').innerText(), /Intrusion prevention/);
    await page.close();
  }
  console.log('ok: Admin security tab renders in light and dark themes');
} finally {
  await browser.close();
}
