import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { getTargetConfig, recordMetricEntry } from './helpers/e2e-harness.mjs';

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function loginAsAdminInUi(page, password) {
  await page.goto('/filmes', { waitUntil: 'domcontentloaded' });
  await page.locator('#streamingHomeView').waitFor({ state: 'visible', timeout: 15_000 });
  const badgeText = (await page.locator('#adminAuthBtn').textContent()) || '';
  if (!badgeText.includes('Admin Ativo')) {
    await page.click('#adminAuthBtn');
    await page.locator('#adminLoginModal').waitFor({ state: 'visible', timeout: 5_000 });
    await page.fill('#adminPasswordInput', password);
    await page.click('#adminLoginSubmitBtn');
    await expect(page.locator('#adminLoginModal')).toBeHidden({ timeout: 8_000 });
  }
  await expect(page.locator('#adminAuthBtn')).toContainText('Admin Ativo');
}

async function openAdminSection(page, name) {
  await page.click(`#adminSectionNav [data-admin-section="${name}"]`);
  await expect(page.locator(`[data-admin-section-panel="${name}"]`).first()).toBeVisible();
}

async function ensureDriveManagerOpen(page) {
  const modal = page.locator('#driveManagerModal');
  if (!(await modal.isVisible())) {
    await page.click('#openDriveManagerBtn');
  }
  await expect(modal).toBeVisible();
}

test.describe('Cine Pompeia — Capas, Placeholder Determinístico, Nota Honesta e Identificação (Tarefas 1–7)', () => {
  test('Tarefas 1, 2, 3 & 7 — Cadeia posterLocal→poster→backdrop→placeholder sem loop, nota honesta, rodapé TMDB, contraste AA e capturas 390/834/1440px', async ({
    page
  }) => {
    const { isProd, target } = getTargetConfig();
    const screenshotDir = process.env.COVERS_UI_SCREENSHOT_DIR || '';

    if (isProd) {
      const resp = await page.goto('/filmes', { waitUntil: 'networkidle' });
      expect(resp?.status()).toBe(200);
      await expect(page.locator('#streamingHomeView')).toBeVisible();
      await expect(page.locator('#tmdbAttributionFooter')).toBeVisible();
      await expect(page.locator('#tmdbAttributionFooter')).toContainText('TMDB');

      const prodCheck = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#streamingRowsContainer .catalog-row:first-child .stream-card'));
        const firstSixPriority = cards.slice(0, 6).every((c) => {
          const img = c.querySelector('img.poster-img');
          return !img || (img.getAttribute('fetchpriority') === 'high' && img.getAttribute('loading') !== 'lazy');
        });
        const seventhLazy =
          cards.length < 7 ||
          (() => {
            const img = cards[6].querySelector('img.poster-img');
            return !img || img.getAttribute('loading') === 'lazy';
          })();
        const bodyTxt = document.body.innerText || '';
        return {
          cardCount: cards.length,
          firstSixPriority,
          seventhLazy,
          hasCapaIndisponivel: bodyTxt.includes('Capa indisponível')
        };
      });
      expect(prodCheck.cardCount).toBeGreaterThan(0);
      expect(prodCheck.firstSixPriority).toBe(true);
      expect(prodCheck.seventhLazy).toBe(true);
      expect(prodCheck.hasCapaIndisponivel).toBe(false);

      if (screenshotDir) {
        fs.mkdirSync(screenshotDir, { recursive: true });
        for (const vp of [
          { w: 390, h: 844 },
          { w: 834, h: 1112 },
          { w: 1440, h: 900 }
        ]) {
          await page.setViewportSize({ width: vp.w, height: vp.h });
          await page.evaluate(() => {
            const el = document.getElementById('streamingRowsContainer');
            if (el) window.scrollTo(0, Math.max(0, el.offsetTop - 110));
          });
          await page.waitForTimeout(250);
          await page.screenshot({ path: path.join(screenshotDir, `prod-${target}-${vp.w}px.png`) });
        }
      }
      recordMetricEntry('covers_prod_readonly', { target, cardCount: prodCheck.cardCount });
      return;
    }

    const requestLog = [];
    const reqCounts = new Map();

    await page.route('**/mock-covers/**', async (route) => {
      const u = new URL(route.request().url()).pathname;
      requestLog.push(u);
      reqCounts.set(u, (reqCounts.get(u) || 0) + 1);
      if (u.endsWith('-valid.png')) {
        await route.fulfill({ status: 200, contentType: 'image/png', body: VALID_1X1_PNG });
      } else if (u.endsWith('-spa-html.jpg')) {
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' });
      } else {
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
      }
    });

    const moviesFixture = [
      {
        id: 'drive_1HeroFeaturedCover00',
        driveFileId: '1HeroFeaturedCover00',
        title: 'Robô Selvagem Destaque',
        year: '2024',
        rating: '8.4',
        featured: true,
        tmdbId: 100,
        posterSource: 'tmdb_pt_br',
        category: 'Animação & Família',
        posterLocal: '/mock-covers/hero-poster-valid.png',
        backdrop: '/mock-covers/hero-backdrop-valid.png'
      },
      {
        id: 'drive_1ChainBackdropOk00001',
        driveFileId: '1ChainBackdropOk00001',
        title: ' Jornada nas Estrelas Fallback Backdrop ',
        year: '2024',
        rating: '7.6',
        tmdbId: 101,
        posterSource: 'tmdb_pt_br',
        category: 'Ficção & Fantasia',
        posterLocal: '/mock-covers/m1-local-404.jpg',
        poster: '/mock-covers/m1-poster-404.jpg',
        posterSrcSet: '/mock-covers/m1-poster-404.jpg 342w, /mock-covers/m1-poster-404.jpg 500w',
        backdrop: '/mock-covers/m1-backdrop-valid.png'
      },
      {
        id: 'drive_1BrokenToPlaceholder02',
        driveFileId: '1BrokenToPlaceholder02',
        title: 'A Odisseia Sem Capa',
        year: '2026',
        rating: null,
        category: 'Ficção & Fantasia',
        posterLocal: '/mock-covers/m2-local-404.jpg',
        poster: '/mock-covers/m2-poster-spa-html.jpg',
        backdrop: '/mock-covers/m2-backdrop-404.jpg'
      },
      {
        id: 'drive_1SyntheticRating80_003',
        driveFileId: '1SyntheticRating80_003',
        title: 'F1 O Filme Novo',
        year: '2025',
        rating: '8.0',
        identificationStatus: 'pending',
        posterSource: 'ffmpeg_frame_fallback',
        tmdbId: null,
        category: 'Ação & Aventura',
        poster: '/mock-covers/m3-spa-html.jpg',
        backdrop: '/mock-covers/m3-spa-html.jpg'
      },
      ...Array.from({ length: 5 }, (_, idx) => ({
        id: `drive_1ValidCoverExtra0000${idx + 4}`,
        driveFileId: `1ValidCoverExtra0000${idx + 4}`,
        title: `Filme Capa Real ${idx + 1}`,
        year: String(2020 + idx),
        rating: idx === 0 ? '8.0' : `7.${idx + 1}`,
        tmdbId: idx === 0 ? null : 200 + idx,
        posterSource: idx === 0 ? 'itunes_br' : 'tmdb_pt_br',
        metadataSource: idx === 0 ? 'itunes_br' : 'tmdb_pt_br',
        category: 'Ação & Aventura',
        posterLocal: `/mock-covers/extra-${idx}-valid.png`
      }))
    ];

    await page.route('**/api/drive/catalog*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ folders: [], movies: moviesFixture })
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/filmes', { waitUntil: 'networkidle' });
    await page.waitForTimeout(350);

    const cardM1 = page.locator('#streamingRowsContainer .catalog-row:first-child .stream-card[data-id="drive_1ChainBackdropOk00001"]');
    await expect(cardM1.locator('.poster-frame')).toHaveClass(/has-real-image/);
    await expect(cardM1.locator('img.poster-img')).toHaveClass(/is-backdrop-crop/);
    await expect(cardM1.locator('.stream-card-rating')).toHaveText('⭐ 7.6');

    const m1AttemptedOnCard = await cardM1.locator('img.poster-img').evaluate((el) => JSON.parse(el.dataset.attemptedUrls || '[]'));
    expect(m1AttemptedOnCard, 'Cadeia deve tentar posterLocal → poster → backdrop na ordem exata').toEqual([
      '/mock-covers/m1-local-404.jpg',
      '/mock-covers/m1-poster-404.jpg',
      '/mock-covers/m1-backdrop-valid.png'
    ]);

    const cardM2 = page.locator('#streamingRowsContainer .catalog-row:first-child .stream-card[data-id="drive_1BrokenToPlaceholder02"]');
    await expect(cardM2.locator('.poster-frame')).toHaveClass(/is-placeholder/);
    const m2AttemptedOnCard = await cardM2.locator('img.poster-img').evaluate((el) => JSON.parse(el.dataset.attemptedUrls || '[]'));
    expect(m2AttemptedOnCard, 'Cada URL quebrada no card deve ser tentada apenas uma vez na ordem exata').toEqual([
      '/mock-covers/m2-local-404.jpg',
      '/mock-covers/m2-poster-spa-html.jpg',
      '/mock-covers/m2-backdrop-404.jpg'
    ]);

    const m1DomCount = await page.locator('.stream-card[data-id="drive_1ChainBackdropOk00001"] img.poster-img').count();
    const countSnapshot = new Map(reqCounts);
    await page.waitForTimeout(400);
    for (const [urlKey, count] of reqCounts.entries()) {
      if (urlKey.startsWith('/mock-covers/m1-') || urlKey.startsWith('/mock-covers/m2-') || urlKey.startsWith('/mock-covers/m3-')) {
        expect(count, `Sem loop de requisição em ${urlKey}`).toBeLessThanOrEqual(m1DomCount);
        expect(count, `Nenhuma nova tentativa após estabilizar em ${urlKey}`).toBe(countSnapshot.get(urlKey));
      }
    }

    await expect(cardM2.locator('.poster-fallback-title')).toHaveText('A Odisseia Sem Capa');
    await expect(cardM2.locator('.poster-fallback-year')).toHaveText('2026');
    await expect(cardM2.locator('.poster-pending-badge')).toHaveText('Capa pendente');
    await expect(cardM2.locator('.stream-card-rating')).toHaveCount(0);

    const cardM3 = page.locator('#streamingRowsContainer .catalog-row:first-child .stream-card[data-id="drive_1SyntheticRating80_003"]');
    await expect(cardM3.locator('.poster-frame')).toHaveClass(/is-placeholder/);
    await expect(cardM3.locator('.stream-card-rating'), 'Nota 8.0 inventada não deve exibir estrela').toHaveCount(0);
    const cardItunes = page.locator('#streamingRowsContainer .catalog-row:first-child .stream-card[data-id="drive_1ValidCoverExtra00004"]');
    await expect(cardItunes.locator('.stream-card-rating'), 'Nota 8.0 sintética do iTunes fallback não deve exibir estrela').toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Capa indisponível');

    const a11yAndPriority = await page.evaluate(() => {
      function parseRgb(str) {
        const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [15, 23, 42];
      }
      function relLum([r, g, b]) {
        const f = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      }
      function contrast(rgb1, rgb2) {
        const l1 = relLum(rgb1);
        const l2 = relLum(rgb2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      function hexToRgb(hex) {
        const clean = hex.trim().replace('#', '');
        return [
          parseInt(clean.slice(0, 2), 16),
          parseInt(clean.slice(2, 4), 16),
          parseInt(clean.slice(4, 6), 16)
        ];
      }

      const firstRowCards = Array.from(
        document.querySelectorAll('#streamingRowsContainer .catalog-row:first-child .stream-card')
      );
      const firstSixOk = firstRowCards.slice(0, 6).every((c) => {
        const img = c.querySelector('img.poster-img');
        return img && img.getAttribute('fetchpriority') === 'high' && img.getAttribute('loading') !== 'lazy' && Boolean(img.getAttribute('alt'));
      });
      const restLazyOk = firstRowCards.slice(6).every((c) => {
        const img = c.querySelector('img.poster-img');
        return img && img.getAttribute('loading') === 'lazy';
      });

      const phCard = document.querySelector('.stream-card[data-id="drive_1BrokenToPlaceholder02"] .poster-fallback-card');
      const titleEl = phCard.querySelector('.poster-fallback-title');
      const badgeEl = phCard.querySelector('.poster-pending-badge');
      const startHex = phCard.style.getPropertyValue('--ph-start') || '#172554';
      const titleColor = parseRgb(getComputedStyle(titleEl).color);
      const badgeFg = parseRgb(getComputedStyle(badgeEl).color);
      const badgeBg = parseRgb(getComputedStyle(badgeEl).backgroundColor);

      return {
        firstSixOk,
        restLazyOk,
        titleContrastVsStart: contrast(titleColor, hexToRgb(startHex)),
        badgeContrast: contrast(badgeFg, badgeBg)
      };
    });

    expect(a11yAndPriority.firstSixOk).toBe(true);
    expect(a11yAndPriority.restLazyOk).toBe(true);
    expect(a11yAndPriority.titleContrastVsStart).toBeGreaterThanOrEqual(4.5);
    expect(a11yAndPriority.badgeContrast).toBeGreaterThanOrEqual(4.5);

    await expect(page.locator('#tmdbAttributionFooter')).toBeVisible();
    await expect(page.locator('#tmdbAttributionFooter')).toContainText('TMDB');

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      for (const vp of [
        { w: 390, h: 844 },
        { w: 834, h: 1112 },
        { w: 1440, h: 900 }
      ]) {
        await page.setViewportSize({ width: vp.w, height: vp.h });
        await page.evaluate(() => {
          const el = document.getElementById('streamingRowsContainer');
          if (el) window.scrollTo(0, Math.max(0, el.offsetTop - 110));
        });
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(screenshotDir, `catalog-covers-${target}-${vp.w}px.png`) });
      }
    }
  });

  test('Tarefas 4, 5 & 6 — Painel Capas e identificação, filtros, Reidentificar, candidato em 1 clique sem piscar, capa manual travada, Corrigir todas e auditoria honesta', async ({
    page
  }) => {
    const { isProd, target } = getTargetConfig();
    test.skip(isProd, 'Operações administrativas de escrita/identificação rodam apenas nos ambientes isolados.');

    await page.route('**/mock-covers/**', async (route) => {
      const u = new URL(route.request().url()).pathname;
      if (u.endsWith('-valid.png')) {
        await route.fulfill({ status: 200, contentType: 'image/png', body: VALID_1X1_PNG });
      } else {
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' });
      }
    });

    let catalogState = [
      {
        id: 'drive_1AdminVerified0001',
        driveFileId: '1AdminVerified0001',
        title: 'Moana Verificado',
        year: '2016',
        rating: '7.6',
        tmdbId: 501,
        posterSource: 'tmdb_pt_br',
        identificationStatus: 'auto_matched',
        posterStatus: 'verified',
        metadataStatus: 'verified',
        category: 'Animação & Família',
        posterLocal: '/mock-covers/moana-valid.png'
      },
      {
        id: 'drive_1AdminAmbiguous002',
        driveFileId: '1AdminAmbiguous002',
        title: 'Pinóquio Revisão',
        year: '2022',
        rating: null,
        identificationStatus: 'ambiguous',
        posterStatus: 'review',
        metadataStatus: 'review',
        category: 'Animação & Família',
        posterLocal: '/mock-covers/pinoquio-404.png'
      },
      {
        id: 'drive_1AdminPending00003',
        driveFileId: '1AdminPending00003',
        title: 'Bambi Pendente',
        year: '1942',
        rating: null,
        identificationStatus: 'pending',
        posterStatus: 'pending',
        metadataStatus: 'pending',
        category: 'Animação & Família',
        posterLocal: '/mock-covers/bambi-valid.png'
      },
      {
        id: 'drive_1AdminMissing00004',
        driveFileId: '1AdminMissing00004',
        title: 'Arquivo Sem Capa',
        year: '2025',
        rating: null,
        identificationStatus: 'error',
        posterStatus: 'missing',
        metadataStatus: 'unknown',
        category: 'Ação & Aventura',
        poster: ''
      }
    ];

    const buildCoversStatusPayload = () => ({
      ok: true,
      counts: {
        ok: catalogState.filter((m) => m.posterStatus === 'verified' || m.posterStatus === 'ok').length,
        pending: catalogState.filter((m) => m.posterStatus === 'pending').length,
        review: catalogState.filter((m) => m.posterStatus === 'review').length,
        missing: catalogState.filter((m) => m.posterStatus === 'missing').length
      }
    });

    const buildSummaryPayload = () => ({
      lastSyncAt: new Date().toISOString(),
      items: catalogState.map((m) => ({
        ...m,
        candidates:
          m.id === 'drive_1AdminAmbiguous002' && !m.posterLocked
            ? [
                {
                  tmdbId: 909,
                  title: 'Pinóquio de Guillermo del Toro',
                  year: '2022',
                  rating: '8.1',
                  poster: '/mock-covers/deltoro-valid.png',
                  backdrop: '/mock-covers/deltoro-valid.png',
                  overview: 'Versão em stop-motion premiada dirigida por Guillermo del Toro.'
                }
              ]
            : []
      }))
    });

    await page.route('**/api/drive/catalog*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ folders: [], movies: catalogState })
      });
    });

    await page.route('**/api/admin/covers/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildCoversStatusPayload())
      });
    });

    await page.route('**/api/admin/movie-identification/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildSummaryPayload())
      });
    });

    await page.route('**/api/admin/movies-health', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          summary: { total: catalogState.length, ready: 1, partial: 3, error: 0 },
          movies: catalogState.map((m) => ({
            id: m.id,
            driveFileId: m.driveFileId,
            title: m.title,
            year: m.year,
            metadataStatus: m.metadataStatus || 'unknown',
            posterStatus: m.posterStatus || 'unknown',
            stages: { codecs: false, thumbnails: false }
          }))
        })
      });
    });

    await page.route('**/api/admin/audiovisual-audit*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ summary: { totalRegistered: catalogState.length, totalAudited: 0 }, items: [] })
      });
    });

    await page.route('**/api/admin/movie-identification/identify/*', async (route) => {
      const id = decodeURIComponent(route.request().url().split('/').pop());
      catalogState = catalogState.map((m) =>
        m.id === id
          ? {
              ...m,
              tmdbId: 777,
              rating: '7.5',
              posterSource: 'tmdb_pt_br',
              identificationStatus: 'auto_matched',
              posterStatus: 'verified',
              metadataStatus: 'verified',
              posterLocal: '/mock-covers/reidentified-valid.png'
            }
          : m
      );
      const updated = catalogState.find((m) => m.id === id);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, movie: updated })
      });
    });

    let failNextSelectOnce = true;
    await page.route('**/api/admin/movie-identification/select/*', async (route) => {
      if (failNextSelectOnce) {
        failNextSelectOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'temporary_failure', error: ' Persistência indisponível ' })
        });
        return;
      }
      const id = decodeURIComponent(route.request().url().split('/').pop());
      const body = JSON.parse(route.request().postData() || '{}');
      catalogState = catalogState.map((m) =>
        m.id === id
          ? {
              ...m,
              title: body.title || m.title,
              year: body.year || m.year,
              poster: body.poster || m.poster,
              posterLocal: body.poster || m.posterLocal,
              rating: body.rating !== undefined ? body.rating : m.rating,
              tmdbId: body.tmdbId || m.tmdbId || 999,
              posterSource: body.posterSource || 'tmdb_manual_select',
              identificationStatus: 'manual_locked',
              posterStatus: 'verified',
              metadataStatus: 'verified',
              manualOverride: Boolean(body.manualOverride),
              posterLocked: Boolean(body.posterLocked)
            }
          : m
      );
      const updated = catalogState.find((m) => m.id === id);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, movie: updated })
      });
    });

    await page.route('**/api/admin/movie-identification/run-batch', async (route) => {
      catalogState = catalogState.map((m) =>
        m.posterLocked
          ? m
          : {
              ...m,
              tmdbId: m.tmdbId || 888,
              posterSource: 'tmdb_pt_br',
              identificationStatus: 'auto_matched',
              posterStatus: 'verified',
              metadataStatus: 'verified',
              posterLocal: '/mock-covers/batch-fixed-valid.png'
            }
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          movies: catalogState,
          job: {
            status: 'completed',
            processed: catalogState.length,
            total: catalogState.length,
            autoMatched: 3,
            ambiguous: 0,
            pending: 0,
            errors: 0,
            results: catalogState.map((m) => ({
              id: m.id,
              title: m.title,
              status: m.posterLocked ? 'locked' : 'verified',
              reasonPtBr: m.posterLocked ? 'Capa manual travada preservada' : 'Capa verificada no TMDB'
            }))
          }
        })
      });
    });

    const adminPw = process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw';
    await loginAsAdminInUi(page, adminPw);
    await page.reload({ waitUntil: 'networkidle' });

    const unrelatedCardHandle = await page
      .locator('.stream-card[data-id="drive_1AdminVerified0001"]')
      .first()
      .elementHandle();

    await ensureDriveManagerOpen(page);

    await expect(page.locator('#kpiCoversVerified')).toHaveText('1');
    await expect(page.locator('#kpiCoversPending')).toHaveText('1');
    await expect(page.locator('#kpiCoversReview')).toHaveText('1');
    await expect(page.locator('#kpiCoversMissing')).toHaveText('1');

    await openAdminSection(page, 'health');
    const unprobedAuditRow = page.locator('#adminMoviesHealthList [data-audit-movie-id="drive_1AdminMissing00004"]');
    await expect(unprobedAuditRow.locator('[data-stage="metadata"]')).toHaveText('Metadados: Desconhecido');
    await expect(unprobedAuditRow.locator('[data-stage="poster"]')).toHaveText('Capa: ✖ Sem capa');
    await expect(unprobedAuditRow.locator('[data-stage="audio"]')).toHaveText('Áudio: Desconhecido');
    await expect(unprobedAuditRow.locator('[data-stage="thumbnails"]')).toHaveText('Miniaturas: Desconhecido');

    await openAdminSection(page, 'covers');
    await page.click('.ident-filter-btn[data-ident-filter="review"]');
    await expect(page.locator('#movieIdentList [data-ident-movie-id]')).toHaveCount(1);
    const reviewRow = page.locator('#movieIdentList [data-ident-movie-id="drive_1AdminAmbiguous002"]');
    await expect(reviewRow).toContainText('⚠ revisar');
    await expect(reviewRow.locator('.inline-cand-pick-btn')).toContainText('Pinóquio de Guillermo del Toro');

    const dialogMessages = [];
    page.on('dialog', async (d) => {
      dialogMessages.push(d.message());
      await d.accept();
    });

    await reviewRow.locator('.inline-cand-pick-btn').first().click();
    await expect.poll(() => dialogMessages.length).toBe(1);
    await expect(page.locator('.stream-card[data-id="drive_1AdminAmbiguous002"]').first().locator('.stream-card-title')).toHaveText(
      'Pinóquio Revisão'
    );

    await reviewRow.locator('.inline-cand-pick-btn').first().click();

    await page.click('.ident-filter-btn[data-ident-filter="all"]');
    const updatedCard = page.locator('.stream-card[data-id="drive_1AdminAmbiguous002"]').first();
    await expect(updatedCard.locator('.stream-card-title')).toHaveText('Pinóquio de Guillermo del Toro');
    await expect(updatedCard.locator('.stream-card-rating')).toHaveText('⭐ 8.1');

    const sameUnrelatedNode = await page
      .locator('.stream-card[data-id="drive_1AdminVerified0001"]')
      .first()
      .evaluate((el, prev) => el === prev, unrelatedCardHandle);
    expect(sameUnrelatedNode, 'Escolha de candidato em 1 clique deve atualizar sem recriar/piscar outros cards').toBe(true);

    const pendingRow = page.locator('#movieIdentList [data-ident-movie-id="drive_1AdminPending00003"]');
    await pendingRow.locator('[data-ident-action="identify"]').click();
    await expect(pendingRow.locator('[data-cover-state="verified"]')).toHaveText('✔ capa verificada');

    const missingRow = page.locator('#movieIdentList [data-ident-movie-id="drive_1AdminMissing00004"]');
    await missingRow.locator('[data-ident-action="picker"]').click();
    await expect(page.locator('#tmdbPickerModal')).toBeVisible();

    await page.setInputFiles('#tmdbManualCoverUploadInput', {
      name: 'invalido.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('texto')
    });
    await expect(page.locator('#tmdbManualValidationMsg')).toContainText('Formato inválido');

    await page.setInputFiles('#tmdbManualCoverUploadInput', {
      name: 'capa-manual.png',
      mimeType: 'image/png',
      buffer: VALID_1X1_PNG
    });
    await expect(page.locator('#tmdbManualValidationMsg')).toContainText('pronta para travar');
    await page.click('#saveManualPosterBtn');
    await expect(page.locator('#tmdbPickerModal')).toBeHidden();

    await page.click('.ident-filter-btn[data-ident-filter="locked"]');
    await expect(page.locator('#movieIdentList [data-ident-movie-id="drive_1AdminMissing00004"]')).toContainText('🔒 Travada');

    await page.click('.ident-filter-btn[data-ident-filter="all"]');
    const manualPosterBeforeBatch = catalogState.find((m) => m.id === 'drive_1AdminMissing00004')?.poster;
    await page.click('#runBatchIdentifyBtn');
    await expect(page.locator('#batchIdentifyProgress')).toContainText('Correção de capas concluída');
    await expect(page.locator('#batchIdentifyItemResults')).toContainText('Capa manual travada preservada');
    expect(catalogState.find((m) => m.id === 'drive_1AdminMissing00004')?.poster).toBe(manualPosterBeforeBatch);

    const screenshotDir = process.env.COVERS_UI_SCREENSHOT_DIR || '';
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, `admin-covers-panel-${target}.png`) });
    }
  });
});
