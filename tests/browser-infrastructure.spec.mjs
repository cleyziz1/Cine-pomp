import { test, expect } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3100';
test.use({ channel: 'chrome', baseURL });
test('o portal e as duas SPAs abrem no Chrome', async ({ page }) => {
  for (const path of ['/', '/filmes', '/assistir-junto']) {
    const response = await page.goto(path, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBe(200);
    await expect(page.locator('body')).toBeVisible();
  }
});
