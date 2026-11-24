import { test, expect } from '@playwright/test';
import {
  getTargetConfig,
  makeTestRoomId,
  installLocalMediaInterceptor,
  joinCinemaRoomInBrowser,
  inspectVideoPlayback,
  recordMetricEntry
} from './helpers/e2e-harness.mjs';

test.describe('Autoplay bloqueado — botão Entrar na sessão', () => {
  test('exibe Entrar na sessão quando autoplay com áudio é bloqueado e inicia no tempo correto após clique', async ({
    browser
  }) => {
    const { isProd } = getTargetConfig();
    test.skip(isProd, 'Teste interativo de sala com 2 clientes reservado a ambientes de teste');

    const roomId = makeTestRoomId('AUTO');
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();
    await installLocalMediaInterceptor(hostContext, 65);
    await installLocalMediaInterceptor(guestContext, 65);

    const hostPage = await hostContext.newPage();
    await joinCinemaRoomInBrowser(hostPage, { roomId, userName: 'HostAuto', avatar: '🎬' });

    await hostPage.waitForFunction(() => {
      const v = document.getElementById('nativeVideo');
      return v && v.readyState >= 2;
    });
    await hostPage.click('#nativePlayPauseBtn');
    await hostPage.waitForTimeout(3500);

    const guestPage = await guestContext.newPage();
    await guestPage.addInitScript(() => {
      let blockedOnce = false;
      const origPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...args) {
        if (!blockedOnce && !this.muted && this.id === 'nativeVideo') {
          blockedOnce = true;
          return Promise.reject(new DOMException('Autoplay blocked by browser policy', 'NotAllowedError'));
        }
        return origPlay.apply(this, args);
      };
    });

    await joinCinemaRoomInBrowser(guestPage, { roomId, userName: 'GuestAuto', avatar: '🍿' });

    const joinBtn = guestPage.locator('#joinSessionPlayBtn');
    await expect(joinBtn).toBeVisible({ timeout: 12_000 });
    await expect(joinBtn).toContainText('Entrar na sessão');

    await joinBtn.click();
    await expect(guestPage.locator('#joinSessionAutoplayOverlay')).toBeHidden({ timeout: 5_000 });

    await guestPage.waitForTimeout(1500);
    const [hostVideo, guestVideo] = await Promise.all([
      inspectVideoPlayback(hostPage),
      inspectVideoPlayback(guestPage)
    ]);

    const diffSec = Math.abs(guestVideo.currentTime - hostVideo.currentTime);
    recordMetricEntry('autoplay_blocked_entry', {
      roomId,
      diffSec: Number(diffSec.toFixed(3)),
      guestMuted: guestVideo.muted,
      guestReadyState: guestVideo.readyState
    });

    expect(guestVideo.paused).toBe(false);
    expect(guestVideo.muted).toBe(false);
    expect(guestVideo.readyState).toBeGreaterThanOrEqual(3);
    expect(guestVideo.videoWidth).toBeGreaterThan(0);
    expect(diffSec).toBeLessThan(1.0);

    await hostContext.close();
    await guestContext.close();
  });
});
