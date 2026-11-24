import { test, expect } from '@playwright/test';
import {
  getTargetConfig,
  makeTestRoomId,
  joinCinemaRoomInBrowser,
  recordMetricEntry
} from './helpers/e2e-harness.mjs';

test.describe('Compatibilidade Cross-Browser (Firefox & WebKit, Desktop & Mobile)', () => {
  test('sem PWA instalável, identidade persistente no reload, poltronas, avisos com fade e reações', async ({
    page,
    browserName
  }) => {
    const { isProd } = getTargetConfig();
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const pwaCheck = await page.evaluate(async () => {
      const manifestLinks = document.querySelectorAll('link[rel="manifest"]').length;
      let swCount = 0;
      if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
        const regs = await navigator.serviceWorker.getRegistrations();
        swCount = regs.length;
      }
      return { manifestLinks, swCount };
    });
    expect(pwaCheck.manifestLinks).toBe(0);
    expect(pwaCheck.swCount).toBe(0);

    if (isProd) return;

    const roomId = makeTestRoomId(`XB${browserName.slice(0, 2)}`);
    await joinCinemaRoomInBrowser(page, { roomId, userName: `User_${browserName}`, avatar: '🦊' });

    const seatCount = await page.locator('#seatRowsContainer .cinema-seat').count();
    expect(seatCount).toBeGreaterThanOrEqual(12);

    const initialClientId = await page.evaluate(() => localStorage.getItem('cp_client_id'));
    expect(initialClientId).toMatch(/^[0-9a-f-]{36}$/i);

    const targetSeatIdx = seatCount >= 20 ? 6 : 2;
    await page.locator(`.cinema-seat[data-seat-index="${targetSeatIdx}"]`).click();
    await expect(page.locator(`.cinema-seat[data-seat-index="${targetSeatIdx}"]`)).toHaveClass(/mine/);

    const noticeLocator = page.locator('#chatNoticesLayer .room-notice-item');
    await expect(noticeLocator.first()).toBeVisible({ timeout: 5_000 });
    const noticeAppearedAt = Date.now();
    await expect(noticeLocator).toHaveCount(0, { timeout: 6_500 });
    const noticeGoneMs = Date.now() - noticeAppearedAt;
    expect(noticeGoneMs).toBeLessThanOrEqual(5_600);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#cinemaRoomView').waitFor({ state: 'visible', timeout: 15_000 });
    await expect(page.locator(`.cinema-seat[data-seat-index="${targetSeatIdx}"]`)).toHaveClass(/mine/);
    await expect(page.locator('#onlineFriendsCount')).toContainText('1 na sala');

    await page.locator('.reaction-btn[data-emoji="🔥"]').click();
    await expect(page.locator('#screenReactionsLayer .floating-reaction').first()).toBeAttached();

    recordMetricEntry('cross_browser_smoke', {
      browserName,
      seatCount,
      noticeGoneMs
    });
  });
});
