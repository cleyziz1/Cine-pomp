import { test, expect } from '@playwright/test';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
  getTargetConfig,
  makeTestRoomId,
  installLocalMediaInterceptor,
  joinCinemaRoomInBrowser,
  inspectVideoPlayback,
  percentile,
  recordMetricEntry
} from './helpers/e2e-harness.mjs';

const require = createRequire(import.meta.url);
const { io: ioClient } = require('socket.io-client');

test.describe('Cine Pompeia — Sala de Filmes & Aceite Completo (AC1–AC12)', () => {
  test('AC8 & AC9 — Sem PWA instalável (CDP getAppManifest vazio, zero SW) e higiene/dissuasão do bundle cliente', async ({
    context,
    page
  }) => {
    const { baseURL } = getTargetConfig();
    const downloadedAssets = [];
    let beforeInstallFired = false;

    await page.addInitScript(() => {
      window.__beforeInstallFired = false;
      window.addEventListener('beforeinstallprompt', () => {
        window.__beforeInstallFired = true;
      });
    });

    page.on('response', async (res) => {
      const url = res.url();
      if (!url.startsWith(baseURL)) return;
      if (/\.(js|css|html|map)(\?|$)/i.test(url) && !url.includes('watch-together.js') && !url.includes('env-config.js')) {
        try {
          const body = await res.text();
          downloadedAssets.push({ url, status: res.status(), body });
        } catch (_) {}
      }
    });

    const resp = await page.goto('/', { waitUntil: 'networkidle' });
    expect(resp?.status()).toBe(200);

    const cdp = await context.newCDPSession(page);
    const appManifest = await cdp.send('Page.getAppManifest');
    expect(appManifest.url || '').toBe('');
    expect(Boolean(appManifest.data)).toBe(false);

    const swAndDom = await page.evaluate(async () => {
      const manifestLinks = document.querySelectorAll('link[rel="manifest"]').length;
      const swRegs =
        'serviceWorker' in navigator && navigator.serviceWorker.getRegistrations
          ? await navigator.serviceWorker.getRegistrations()
          : [];
      return {
        manifestLinks,
        swCount: swRegs.length,
        beforeInstall: Boolean(window.__beforeInstallFired)
      };
    });
    beforeInstallFired = swAndDom.beforeInstall;
    expect(swAndDom.manifestLinks).toBe(0);
    expect(swAndDom.swCount).toBe(0);
    expect(beforeInstallFired).toBe(false);

    const swRes = await page.request.get(`${baseURL}/sw.js`);
    expect(swRes.status()).toBe(404);

    expect(downloadedAssets.length).toBeGreaterThanOrEqual(3);
    for (const asset of downloadedAssets) {
      expect(asset.body).not.toMatch(/sourceMappingURL\s*=/);
      expect(asset.body).not.toContain('185iFV7I5x107sxJDTVbSxA9F0pY3GtTr');
      expect(asset.body).not.toMatch(/ADMIN_PASSWORD|TMDB_API_KEY|TMDB_READ_ACCESS_TOKEN/);
      if (asset.url.includes('/app.js') || asset.url.includes('/poster-renderer.js')) {
        expect(asset.body).not.toMatch(/\bconsole\.(log|debug|info|warn)\s*\(/);
        expect(asset.body).not.toMatch(/^\s*\/\//m);
        expect(asset.body).not.toMatch(/\/\*[\s\S]*?\*\//);
      }
    }

    const { isProd } = getTargetConfig();
    if (!isProd) {
      const roomId = makeTestRoomId('AC9');
      await joinCinemaRoomInBrowser(page, { roomId, userName: 'InspectorCheck', avatar: '🕶️' });
      const deterrence = await page.evaluate(() => {
        const roomEl = document.getElementById('cinemaRoomView');
        const chatInput = document.getElementById('chatInput');
        const evRoom = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        roomEl.dispatchEvent(evRoom);
        const evInput = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        chatInput.dispatchEvent(evInput);
        const evF12 = new KeyboardEvent('keydown', { key: 'F12', bubbles: true, cancelable: true });
        document.dispatchEvent(evF12);
        return {
          roomContextPrevented: evRoom.defaultPrevented,
          inputContextPrevented: evInput.defaultPrevented,
          f12Prevented: evF12.defaultPrevented
        };
      });
      expect(deterrence.roomContextPrevented).toBe(true);
      expect(deterrence.inputContextPrevented).toBe(false);
      expect(deterrence.f12Prevented).toBe(true);
    }

    recordMetricEntry('ac8_ac9_pwa_and_bundle', {
      checkedAssets: downloadedAssets.length,
      manifestUrl: appManifest.url || '',
      swCount: swAndDom.swCount
    });
  });

  test('AC11 — Regressão de mídia: capas do catálogo HTTP 200 image/*, Range 206 funcional e áudio decodificado', async ({
    browser
  }) => {
    const { apiURL, target } = getTargetConfig();
    const context = await browser.newContext();
    await installLocalMediaInterceptor(context, 65);
    const page = await context.newPage();

    const catRes = await page.request.get(`${apiURL}/api/drive/catalog`);
    expect(catRes.status()).toBe(200);
    const catalogJson = await catRes.json();
    const movies = Array.isArray(catalogJson) ? catalogJson : catalogJson.movies || [];
    expect(movies.length).toBeGreaterThan(0);

    let postersChecked = 0;
    let postersOk200 = 0;
    for (const m of movies.slice(0, 29)) {
      const posterUrl = m.poster || m.posterUrl || m.posterLocal;
      if (!posterUrl) continue;
      postersChecked += 1;
      const fullUrl = posterUrl.startsWith('http') ? posterUrl : `${apiURL}${posterUrl}`;
      const pRes = await page.request.get(fullUrl);
      const cType = (pRes.headers()['content-type'] || '').toLowerCase();
      expect(pRes.status(), `Poster falhou: ${fullUrl}`).toBe(200);
      expect(cType, `Content-Type inválido em ${fullUrl}: ${cType}`).toMatch(/^image\//);
      postersOk200 += 1;
    }

    const sortedByDuration = [...movies]
      .filter((m) => m.driveFileId || m.streamUrl)
      .sort((a, b) => (Number(a.duration) || 99999) - (Number(b.duration) || 99999));
    const sampleMovie = sortedByDuration[0];
    const streamPath = sampleMovie.mediaUrl || sampleMovie.streamUrl || `/api/videos/${sampleMovie.driveFileId}/stream`;
    const fullStreamUrl = streamPath.startsWith('http') ? streamPath : `${apiURL}${streamPath}`;

    if (target === 'local') {
      await page.goto('/filmes', { waitUntil: 'domcontentloaded' });
      const rangeCheck = await page.evaluate(async (u) => {
        const r = await fetch(u, { headers: { Range: 'bytes=0-65535' } });
        const buf = await r.arrayBuffer();
        return {
          status: r.status,
          contentRange: r.headers.get('content-range') || '',
          bytes: buf.byteLength
        };
      }, streamPath);
      expect(rangeCheck.status).toBe(206);
      expect(rangeCheck.contentRange).toMatch(/^bytes 0-\d+\/\d+/);
      expect(rangeCheck.bytes).toBeGreaterThan(0);
    } else {
      const rRes = await page.request.get(fullStreamUrl, {
        headers: { Range: 'bytes=0-65535' }
      });
      expect(rRes.status()).toBe(206);
      expect(rRes.headers()['content-range'] || '').toMatch(/^bytes 0-\d+\/\d+/);
    }

    const roomId = makeTestRoomId('AC11');
    await joinCinemaRoomInBrowser(page, { roomId, userName: 'AudioVerifier', avatar: '🎧' });
    await page.waitForFunction(() => {
      const v = document.getElementById('nativeVideo');
      return v && v.readyState >= 2;
    }, { timeout: 25_000 });
    await page.click('#nativePlayPauseBtn');
    await page.waitForTimeout(2200);

    const vState = await inspectVideoPlayback(page);
    expect(vState.errorCode).toBe(0);
    expect(vState.paused).toBe(false);
    expect(vState.muted).toBe(false);
    expect(vState.volume).toBeGreaterThan(0);
    expect(vState.currentTime).toBeGreaterThan(0.5);
    if (vState.audioDecodedBytes !== null) {
      expect(vState.audioDecodedBytes).toBeGreaterThan(0);
    }

    recordMetricEntry('ac11_media_regression', {
      postersChecked,
      postersOk200,
      audioDecodedBytes: vState.audioDecodedBytes,
      currentTime: Number(vState.currentTime.toFixed(2))
    });

    await context.close();
  });

  test('AC1, AC3 & AC12 — 20 poltronas, 21º recebe sala cheia, latência p95 < 500 ms sem duplicatas e liberação após carência (20 s)', async ({
    browser
  }) => {
    const { isProd, wsURL } = getTargetConfig();
    test.skip(isProd, 'Teste de carga com 21 clientes proibido em produção');

    const roomId = makeTestRoomId('AC1');
    const hostContext = await browser.newContext();
    await installLocalMediaInterceptor(hostContext, 65);
    const hostPage = await hostContext.newPage();

    await joinCinemaRoomInBrowser(hostPage, { roomId, userName: 'Host20', avatar: '👑' });

    const renderedSeats = await hostPage.locator('#seatRowsContainer .cinema-seat').count();
    const seatLabels = await hostPage.locator('#seatRowsContainer .cinema-seat .seat-number-tag').allTextContents();
    expect(renderedSeats).toBe(20);
    expect(seatLabels[0]).toBe('A1');
    expect(seatLabels[19]).toBe('D5');

    const extraClients = [];
    try {
      for (let i = 2; i <= 20; i++) {
        const clientId = crypto.randomUUID();
        const sock = ioClient(wsURL, { transports: ['websocket'], forceNew: true });
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(`Timeout conectando cliente ${i}`)), 8000);
          sock.once('connect', () => {
            sock.emit(
              'join_room',
              { roomId, roomName: roomId, userName: `Guest_${i}`, avatar: '🍿', clientId },
              (ack) => {
                clearTimeout(t);
                if (!ack || !ack.success) reject(new Error(ack?.error || `Falha join_${i}`));
                else resolve(ack);
              }
            );
          });
        });
        extraClients.push({ sock, clientId });
      }

      await expect(hostPage.locator('#seatCountBadge')).toContainText('20/20', { timeout: 8_000 });
      await expect(hostPage.locator('#seatRowsContainer .cinema-seat.occupied')).toHaveCount(19);
      await expect(hostPage.locator('#seatRowsContainer .cinema-seat.mine')).toHaveCount(1);

      const sock21 = ioClient(wsURL, { transports: ['websocket'], forceNew: true });
      const ack21 = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Timeout cliente 21')), 8000);
        sock21.once('connect', () => {
          sock21.emit(
            'join_room',
            { roomId, roomName: roomId, userName: 'Overflow21', avatar: '👽', clientId: crypto.randomUUID() },
            (ack) => {
              clearTimeout(t);
              resolve(ack);
            }
          );
        });
      });
      sock21.disconnect();
      expect(Boolean(ack21 && ack21.error)).toBe(true);
      expect(String(ack21.error).toLowerCase()).toMatch(/lotada|cheia|ocupadas/);

      const latenciesMs = [];
      let receivedEvents = 0;
      const seenPerClient = extraClients.map(() => []);
      extraClients.forEach((c, idx) => {
        c.sock.on('chat_message', (msg) => {
          if (msg && msg.text && msg.text.startsWith('PING_LAT_')) {
            const sentAt = Number(msg.text.split('_')[2]);
            latenciesMs.push(Date.now() - sentAt);
            seenPerClient[idx].push(msg.id);
            receivedEvents += 1;
          }
        });
      });

      for (let b = 0; b < 5; b++) {
        extraClients[b].sock.emit('send_chat', { text: `PING_LAT_${Date.now()}_${b}` });
        await hostPage.waitForTimeout(550);
      }
      await hostPage.waitForTimeout(600);

      for (const seen of seenPerClient) {
        expect(new Set(seen).size).toBe(seen.length);
      }
      const p95LatMs = percentile(latenciesMs, 95);
      expect(latenciesMs.length).toBe(5 * 19);
      expect(p95LatMs).toBeLessThan(500);

      const leaver = extraClients.pop();
      const disconnectStartedAt = Date.now();
      leaver.sock.disconnect();

      await expect(hostPage.locator('#seatRowsContainer .cinema-seat.disconnected')).toHaveCount(1, {
        timeout: 4_000
      });
      await expect(hostPage.locator('#seatCountBadge')).toContainText('19/20', { timeout: 24_000 });
      const graceReleaseMs = Date.now() - disconnectStartedAt;
      expect(graceReleaseMs).toBeGreaterThanOrEqual(18_500);
      expect(graceReleaseMs).toBeLessThan(24_000);

      recordMetricEntry('ac1_ac3_ac12_seats_grace_latency', {
        roomId,
        renderedSeats,
        receivedEvents,
        p95LatencyMs: p95LatMs,
        graceReleaseMs
      });
    } finally {
      for (const c of extraClients) {
        try { c.sock.disconnect(); } catch (_) {}
      }
      await hostContext.close();
    }
  });

  test('AC2 & AC6 — Recarregar mantém poltrona/contador, 2ª aba recebe session_replaced, e avisos somem do DOM com chat seguro', async ({
    browser
  }) => {
    const { isProd } = getTargetConfig();
    test.skip(isProd, 'Teste interativo multi-sessão reservado a ambientes de teste');

    const roomId = makeTestRoomId('AC2');
    const hostCtx = await browser.newContext();
    const guestCtx = await browser.newContext();
    await installLocalMediaInterceptor(hostCtx, 65);
    await installLocalMediaInterceptor(guestCtx, 65);

    const hostPage = await hostCtx.newPage();
    const guestPage = await guestCtx.newPage();

    await joinCinemaRoomInBrowser(hostPage, { roomId, userName: 'Anfitriao', avatar: '👑' });
    await joinCinemaRoomInBrowser(guestPage, { roomId, userName: 'ConvidadoPersist', avatar: '🦊' });

    await expect(hostPage.locator('#onlineFriendsCount')).toContainText('2 na sala');

    await guestPage.locator('.cinema-seat[data-seat-index="7"]').click();
    await expect(guestPage.locator('.cinema-seat[data-seat-index="7"]')).toHaveClass(/mine/);

    const hostNotices = hostPage.locator('#chatNoticesLayer .room-notice-item');
    await expect(hostNotices.first()).toBeVisible({ timeout: 4_000 });
    const noticeT0 = Date.now();
    await expect(hostNotices).toHaveCount(0, { timeout: 5_200 });
    const noticeDomRemovedMs = Date.now() - noticeT0;
    expect(noticeDomRemovedMs).toBeLessThanOrEqual(5_000);
    await expect(hostPage.locator('#chatMessages .chat-msg')).toHaveCount(0);

    const xssProbe = '<img src=x onerror="window.__xssTriggered=true">Olá pessoal!';
    await guestPage.fill('#chatInput', xssProbe);
    await guestPage.click('#chatForm button[type="submit"]');
    await expect(hostPage.locator('#chatMessages .chat-msg-body').first()).toHaveText(xssProbe);
    const xssFired = await hostPage.evaluate(() => Boolean(window.__xssTriggered));
    expect(xssFired).toBe(false);

    await guestPage.reload({ waitUntil: 'domcontentloaded' });
    await guestPage.locator('#cinemaRoomView').waitFor({ state: 'visible', timeout: 15_000 });
    await expect(guestPage.locator('.cinema-seat[data-seat-index="7"]')).toHaveClass(/mine/);
    await expect(hostPage.locator('#onlineFriendsCount')).toContainText('2 na sala');

    const guestTab2 = await guestCtx.newPage();
    await guestTab2.goto(`/filmes?room=${encodeURIComponent(roomId)}`, { waitUntil: 'domcontentloaded' });
    await guestTab2.locator('#cinemaRoomView').waitFor({ state: 'visible', timeout: 15_000 });

    await expect(guestPage.locator('#sessionReplacedBanner')).toBeVisible({ timeout: 6_000 });
    await expect(guestPage.locator('#sessionReplacedText')).toHaveText('Você abriu a sala em outra aba');
    await expect(hostPage.locator('#onlineFriendsCount')).toContainText('2 na sala');

    recordMetricEntry('ac2_ac6_identity_and_notices', {
      roomId,
      noticeDomRemovedMs
    });

    await hostCtx.close();
    await guestCtx.close();
  });

  test('AC4, AC5 & AC7 — Entrantes tardios (+8s e +40s sob 4G/CPU 4x), sincronia < 1s, botão Sincronizar 30s e reações (normal + fullscreen)', async ({
    browser
  }) => {
    const { isProd } = getTargetConfig();
    test.skip(isProd, 'Teste interativo multi-navegador reservado a ambientes de teste');

    const roomId = makeTestRoomId('AC4');
    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const guest8Ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const guest40Ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });

    await installLocalMediaInterceptor(hostCtx, 65);
    await installLocalMediaInterceptor(guest8Ctx, 65);
    await installLocalMediaInterceptor(guest40Ctx, 65);

    const hostPage = await hostCtx.newPage();
    await joinCinemaRoomInBrowser(hostPage, { roomId, userName: 'HostSync', avatar: '🎬' });
    await hostPage.waitForFunction(() => {
      const v = document.getElementById('nativeVideo');
      return v && v.readyState >= 3;
    });

    const hostMovieTitle = (await hostPage.locator('#currentMovieHeading').textContent())?.trim() || '';
    expect(hostMovieTitle.length).toBeGreaterThan(0);

    await hostPage.click('#nativePlayPauseBtn');
    await hostPage.waitForTimeout(8000);

    const guest8Page = await guest8Ctx.newPage();
    const join8StartMs = Date.now();
    await joinCinemaRoomInBrowser(guest8Page, { roomId, userName: 'Guest8s', avatar: '🍿' });

    await expect(guest8Page.locator('#currentMovieHeading')).toHaveText(hostMovieTitle);
    await expect(guest8Page.locator('#roomNowPlayingBanner')).toContainText(hostMovieTitle);

    await guest8Page.waitForFunction(() => {
      const v = document.getElementById('nativeVideo');
      return v && v.readyState >= 3 && v.videoWidth > 0 && !v.paused && v.currentTime > 4;
    }, { timeout: 10_000 });
    const timeToPlay8sSec = (Date.now() - join8StartMs) / 1000;

    await guest8Page.waitForTimeout(2000);
    const syncSamples = [];
    for (let s = 0; s < 5; s++) {
      const [hV, gV] = await Promise.all([inspectVideoPlayback(hostPage), inspectVideoPlayback(guest8Page)]);
      syncSamples.push(Math.abs(gV.currentTime - hV.currentTime));
      expect(gV.readyState).toBeGreaterThanOrEqual(3);
      expect(gV.videoWidth).toBeGreaterThan(0);
      expect(gV.nonBlackPixels).toBeGreaterThan(0);
      await guest8Page.waitForTimeout(1000);
    }
    const p95Sync8s = percentile(syncSamples, 95);
    expect(p95Sync8s).toBeLessThan(1.0);

    await hostPage.evaluate(() => {
      const v = document.getElementById('nativeVideo');
      v.currentTime = 40;
    });
    await hostPage.waitForTimeout(900);

    const guest40Page = await guest40Ctx.newPage();
    const cdp40 = await guest40Ctx.newCDPSession(guest40Page);
    await cdp40.send('Network.enable');
    await cdp40.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: Math.floor((4 * 1024 * 1024) / 8),
      uploadThroughput: Math.floor((3 * 1024 * 1024) / 8)
    });
    await cdp40.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    await joinCinemaRoomInBrowser(guest40Page, { roomId, userName: 'Guest40s4G', avatar: '📱' });
    await guest40Page.waitForFunction(() => {
      const v = document.getElementById('nativeVideo');
      return v && v.readyState >= 3 && v.videoWidth > 0 && !v.paused && v.currentTime >= 38;
    }, { timeout: 12_000 });
    await guest40Page.waitForTimeout(2000);

    const [hostAt40, guestAt40] = await Promise.all([
      inspectVideoPlayback(hostPage),
      inspectVideoPlayback(guest40Page)
    ]);
    const diff40s = Math.abs(guestAt40.currentTime - hostAt40.currentTime);
    expect(guestAt40.nonBlackPixels).toBeGreaterThan(0);
    expect(diff40s).toBeLessThan(1.0);

    await guest8Page.evaluate(() => {
      const v = document.getElementById('nativeVideo');
      v.currentTime = Math.max(2, v.currentTime - 30);
    });
    await guest8Page.waitForTimeout(250);
    await guest8Page.click('#resyncMeBtn');
    await expect(guest8Page.locator('#syncModeIndicator')).toContainText('Sincronizado', { timeout: 6_000 });
    await guest8Page.waitForTimeout(600);

    const [hostAfterResync, guestAfterResync] = await Promise.all([
      inspectVideoPlayback(hostPage),
      inspectVideoPlayback(guest8Page)
    ]);
    const resyncDiffBehind = Math.abs(guestAfterResync.currentTime - hostAfterResync.currentTime);
    expect(resyncDiffBehind).toBeLessThan(1.0);

    await guest8Page.locator('.reaction-btn[data-emoji="😂"]').click();
    await expect
      .poll(async () => {
        return hostPage.evaluate(() => {
          const items = Array.from(document.querySelectorAll('#screenReactionsLayer .floating-reaction'));
          return items.some((el) => {
            const st = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return Number(st.opacity) > 0.1 && r.width > 0 && r.top > 0 && r.top < window.innerHeight;
          });
        });
      }, { timeout: 4_000 })
      .toBe(true);

    await hostPage.locator('.reaction-btn[data-emoji="❤️"]').click();
    const layerInsideFullscreenRoot = await hostPage.evaluate(() => {
      const wrapper = document.getElementById('screenWrapper');
      const layer = document.getElementById('screenReactionsLayer');
      const st = window.getComputedStyle(layer);
      return {
        insideWrapper: Boolean(wrapper && layer && wrapper.contains(layer)),
        position: st.position,
        pointerEvents: st.pointerEvents
      };
    });
    expect(layerInsideFullscreenRoot.insideWrapper).toBe(true);
    expect(layerInsideFullscreenRoot.position).toBe('fixed');
    expect(layerInsideFullscreenRoot.pointerEvents).toBe('none');

    recordMetricEntry('ac4_ac5_ac7_sync_and_reactions', {
      roomId,
      timeToPlay8sSec: Number(timeToPlay8sSec.toFixed(2)),
      p95Sync8sSec: Number(p95Sync8s.toFixed(3)),
      diff40s4gSec: Number(diff40s.toFixed(3)),
      resyncDiffBehindSec: Number(resyncDiffBehind.toFixed(3))
    });

    await hostCtx.close();
    await guest8Ctx.close();
    await guest40Ctx.close();
  });

  test('AC10 — Regressão Watch Together (/assistir-junto continua intacto com sala YouTube e 2 clientes)', async ({
    browser
  }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    const resp = await pageA.goto('/assistir-junto', { waitUntil: 'domcontentloaded' });
    expect(resp?.status()).toBe(200);
    await expect(pageA.locator('#watchTogetherView')).toBeVisible();

    await pageA.fill('#wtUrlInput', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    await pageA.click('#wtSubmitBtn');

    await pageA.waitForURL(/\/assistir-junto\/WT-[A-Z0-9-]+/i, { timeout: 15_000 });
    const wtUrl = pageA.url();
    await expect(pageA.locator('#wtSyncStatusText')).toContainText('Sincronizado', { timeout: 10_000 });

    await pageB.goto(wtUrl, { waitUntil: 'domcontentloaded' });
    const guestPrompt = pageB.locator('#wtGuestPrompt');
    if (await guestPrompt.isVisible({ timeout: 3_500 }).catch(() => false)) {
      await pageB.fill('#wtGuestNameInput', 'ConvidadoWT');
      await pageB.click('#wtGuestJoinForm button[type="submit"]');
    }
    await expect(pageB.locator('#wtSyncStatusText')).toContainText('Sincronizado', { timeout: 10_000 });
    await expect(pageA.locator('#wtParticipantsCount')).toContainText('2', { timeout: 8_000 });

    recordMetricEntry('ac10_watch_together_regression', { wtUrl, ok: true });

    await ctxA.close();
    await ctxB.close();
  });
});
