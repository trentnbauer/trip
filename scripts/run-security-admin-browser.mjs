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
    await page.click('#settings-button');
    await page.waitForSelector('#admin-open');
    await page.click('#admin-open');
    await page.waitForSelector('#admin-nav [data-section="security"]');
    await page.click('#admin-nav [data-section="security"]');
    await page.getByText('No protection sidecar is enabled.', { exact: true }).waitFor();
    assert.match(await page.locator('#admin-body').innerText(), /Intrusion prevention/);
    await page.close();
  }
  console.log('ok: Admin security tab renders in light and dark themes');
} finally {
  await browser.close();
}
