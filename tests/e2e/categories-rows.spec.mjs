import { test, expect } from '@playwright/test';
import { getTargetConfig, recordMetricEntry } from './helpers/e2e-harness.mjs';

async function openAdminSection(page, name) {
  await page.click(`#adminSectionNav [data-admin-section="${name}"]`);
  await expect(page.locator(`[data-admin-section-panel="${name}"]`).first()).toBeVisible();
}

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

function buildTestMovies() {
  const now = Date.now();
  const currentYear = new Date().getFullYear();
  return [
    {
      id: 'cat_test_action_adv',
      driveFileId: 'drive_cat_action_adv_001',
      title: 'Missão Relâmpago.',
      year: String(currentYear),
      category: 'Ação',
      primaryGenre: 'Ação',
      genres: ['Ação', 'Aventura'],
      rating: null,
      addedAt: now - 1000,
      overview: 'Filme de teste em Ação e Aventura sem nota.',
      poster: '/assets/poster-placeholder.svg',
      backdrop: '/assets/poster-placeholder.svg'
    },
    {
      id: 'cat_test_comedy_old',
      driveFileId: 'drive_cat_comedy_002',
      title: 'Risos Clássicos -',
      year: '2018',
      category: 'Comédia',
      primaryGenre: 'Comédia',
      genres: ['Comédia'],
      rating: '7.4',
      tmdbId: 991002,
      addedAt: now - 31 * 86400_000,
      overview: 'Comédia clássica fora de Novidades.',
      poster: '/assets/poster-placeholder.svg',
      backdrop: '/assets/poster-placeholder.svg'
    },
    {
      id: 'cat_test_uncategorized',
      driveFileId: 'drive_cat_uncat_003',
      title: 'Mistério Sem Gênero,',
      year: '2021',
      category: 'Auto',
      genres: [],
      rating: null,
      addedAt: now - 9000,
      overview: 'Filme com categoria técnica Auto que não deve vazar na UI pública.',
      poster: '/assets/poster-placeholder.svg',
      backdrop: '/assets/poster-placeholder.svg'
    }
  ];
}

test.describe('Cine Pompeia — Fileiras por Categoria/Gênero, Chips e Admin', () => {
  test('Público: zero texto Google Drive/Auto/Filme, fileiras por gênero, chips, busca e detalhe', async ({ page }) => {
    const { isProd, target } = getTargetConfig();

    if (isProd) {
      const syncRequests = [];
      page.on('request', (req) => {
        if (req.url().includes('/api/drive/sync') && req.method() === 'POST') {
          syncRequests.push(req.url());
        }
      });

      const resp = await page.goto('/filmes', { waitUntil: 'domcontentloaded' });
      expect(resp?.status()).toBe(200);
      await expect(page.locator('#streamingHomeView')).toBeVisible();
      await expect(page.locator('#catalogCategoryBar .platform-pill').first()).toBeVisible();
      await expect(page.locator('#streamingRowsContainer .stream-card').first()).toBeVisible({ timeout: 20_000 });

      const audit = await page.evaluate(() => {
        const homeEl = document.getElementById('streamingHomeView');
        const publicText = homeEl ? homeEl.innerText : '';
        const rowTitles = Array.from(document.querySelectorAll('#streamingRowsContainer .row-title')).map((el) =>
          (el.textContent || '').trim()
        );
        const subtitles = Array.from(document.querySelectorAll('#streamingRowsContainer .stream-card-year')).map((el) =>
          (el.textContent || '').trim()
        );
        const chipLabels = Array.from(document.querySelectorAll('#catalogCategoryBar .platform-pill')).map((el) =>
          (el.textContent || '').trim()
        );
        return {
          hasGoogleDrive: /google\s*drive/i.test(publicText),
          hasAutoRowOrSub:
            rowTitles.some((t) => /^auto$/i.test(t) || /google\s*drive/i.test(t)) ||
            subtitles.some((s) => /•\s*(auto|filme|google\s*drive)\b/i.test(s) || /^auto$/i.test(s)),
          rowTitles,
          subtitlesCount: subtitles.length,
          chipLabels
        };
      });

      expect(audit.hasGoogleDrive).toBe(false);
      expect(audit.hasAutoRowOrSub).toBe(false);
      expect(audit.chipLabels.length).toBeGreaterThan(0);
      expect(syncRequests).toHaveLength(0);

      recordMetricEntry('categories_prod_readonly', {
        target,
        rows: audit.rowTitles.length,
        chips: audit.chipLabels.length
      });
      return;
    }

    const movies = buildTestMovies();
    const syncCalls = [];

    await page.route('**/api/drive/sync-folder**', (route) => {
      syncCalls.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
    });

    await page.route('**/api/drive/catalog**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ folders: [], movies })
      })
    );

    await page.route('**/api/catalog/home**', (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) })
    );

    await page.goto('/filmes', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#streamingHomeView')).toBeVisible();
    await expect(page.locator('#streamingRowsContainer .stream-card').first()).toBeVisible({ timeout: 20_000 });

    const rowTitles = await page.locator('#streamingRowsContainer .row-title').allTextContents();
    expect(rowTitles[0]).toBe('Novidades');
    expect(rowTitles).toContain('Adicionados recentemente');
    expect(rowTitles).toContain('Outros');
    expect(rowTitles).toContain('Novidades');
    expect(rowTitles).toContain('Ação');
    expect(rowTitles).toContain('Aventura');
    expect(rowTitles).toContain('Comédia');
    expect(rowTitles).not.toContain('Terror');
    expect(rowTitles).not.toContain('Auto');
    expect(rowTitles[rowTitles.length - 1]).toBe('Todos os filmes');

    // Multi-genre movie appears in both Ação and Aventura, plus Adicionados recentemente and Novidades
    await expect(page.locator('.catalog-row[data-row-id="genre_ação"] .stream-card[data-id="cat_test_action_adv"]')).toHaveCount(1);
    await expect(page.locator('.catalog-row[data-row-id="genre_aventura"] .stream-card[data-id="cat_test_action_adv"]')).toHaveCount(1);
    await expect(page.locator('.catalog-row[data-row-id="recent"] .stream-card[data-id="cat_test_action_adv"]')).toHaveCount(1);
    await expect(page.locator('.catalog-row[data-row-id="novidades"] .stream-card[data-id="cat_test_action_adv"]')).toHaveCount(1);
    await expect(page.locator('.catalog-row[data-row-id="novidades"] .stream-card[data-id="cat_test_comedy_old"]')).toHaveCount(0);

    // Card title sanitization, subtitle formatting, and null rating (no star)
    const actionCard = page.locator('.catalog-row[data-row-id="recent"] .stream-card[data-id="cat_test_action_adv"]');
    await expect(actionCard.locator('.stream-card-title')).toHaveText('Missão Relâmpago');
    await expect(actionCard.locator('.stream-card-year')).toHaveText(`${new Date().getFullYear()} • Ação`);
    await expect(actionCard.locator('.stream-card-rating')).toHaveCount(0);

    const uncatCard = page.locator('.catalog-row[data-row-id="recent"] .stream-card[data-id="cat_test_uncategorized"]');
    await expect(uncatCard.locator('.stream-card-title')).toHaveText('Mistério Sem Gênero');
    await expect(uncatCard.locator('.stream-card-year')).toHaveText('2021');
    await expect(uncatCard.locator('.stream-card-rating')).toHaveCount(0);

    // No Google Drive, Auto, or • Filme anywhere in public home view
    const publicText = await page.locator('#streamingHomeView').innerText();
    expect(publicText).not.toMatch(/google\s*drive/i);
    expect(publicText).not.toMatch(/•\s*(auto|filme)\b/i);

    // Detail modal check: no Google Drive badge, clean title, no star for null rating
    await uncatCard.click();
    await expect(page.locator('#movieDetailModal')).toBeVisible();
    await expect(page.locator('#detailTitle')).toHaveText('Mistério Sem Gênero');
    await expect(page.locator('#detailCategoryBadge')).toBeHidden();
    await expect(page.locator('#detailRatingBadge')).toBeHidden();
    const detailText = await page.locator('#movieDetailModal').innerText();
    expect(detailText).not.toMatch(/google\s*drive/i);
    await page.click('#closeDetailModal');

    // Category chips with counts, keyboard navigation, grid filtering, and search integration
    const chips = page.locator('#catalogCategoryBar .platform-pill');
    await expect(chips.first()).toContainText('Todos');
    await expect(chips.first()).toContainText('3');
    const actionChip = page.locator('#catalogCategoryBar .platform-pill[data-category="Ação"]');
    await expect(actionChip).toContainText('1');
    await actionChip.click();
    await expect(page.locator('.catalog-filtered-section')).toBeVisible();
    await expect(page.locator('.catalog-filtered-section .stream-card')).toHaveCount(1);

    // Keyboard nav on category bar
    await actionChip.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(page.locator('#catalogCategoryBar .platform-pill[data-category="all"]')).toHaveAttribute('aria-selected', 'true');

    // Search integration with category filter
    await page.locator('#catalogCategoryBar .platform-pill[data-category="Comédia"]').click();
    await page.fill('#globalSearchInput', 'Missão');
    await page.waitForTimeout(300);
    await expect(page.locator('#searchResultsSection')).toBeVisible();
    const searchText = await page.locator('#searchResultsSection').innerText();
    expect(searchText).not.toMatch(/google\s*drive|seu drive/i);
    await expect(page.locator('#searchResultsGrid .stream-card')).toHaveCount(0);

    await page.locator('#catalogCategoryBar .platform-pill[data-category="Ação"]').click();
    await expect(page.locator('#searchResultsGrid .stream-card[data-id="cat_test_action_adv"]')).toHaveCount(1);
    await page.click('#backToHomeRowsBtn');
    expect(syncCalls).toHaveLength(0);
  });

  test('Data-driven /api/catalog/home + Admin: gêneros (máx 3), trava, Sem categoria, Classificar e atualização ao vivo', async ({
    page
  }) => {
    const { isProd } = getTargetConfig();
    const adminPassword = process.env.E2E_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || 'e2e-admin-pass-2026';
    test.skip(isProd, 'Teste de escrita/admin não roda em produção.');

    const movies = buildTestMovies();

    await page.route('**/api/drive/catalog**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ folders: [], movies }) })
    );

    await page.route('**/api/catalog/home**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rows: [
            { id: 'srv_recent', title: 'Adicionados recentemente', kind: 'recent', movieIds: movies.map((m) => m.id) },
            { id: 'srv_empty', title: 'Faroeste', kind: 'genre', movieIds: [] },
            { id: 'srv_action', title: 'Ação', kind: 'genre', movieIds: ['cat_test_action_adv'] }
          ]
        })
      })
    );

    await page.route('**/api/drive/movies/*', async (route) => {
      if (route.request().method() === 'PUT') {
        const body = JSON.parse(route.request().postData() || '{}');
        const id = decodeURIComponent(route.request().url().split('/api/drive/movies/')[1].split('?')[0]);
        const targetMovie = movies.find((m) => m.id === id);
        if (targetMovie) {
          Object.assign(targetMovie, {
            title: body.title || targetMovie.title,
            category: body.category || targetMovie.category,
            genres: Array.isArray(body.genres) ? body.genres : targetMovie.genres,
            primaryGenre: body.primaryGenre || (Array.isArray(body.genres) ? body.genres[0] : ''),
            genresLocked: Boolean(body.genresLocked)
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, catalogSaved: true, driveSync: { status: 'saved' }, movie: targetMovie })
        });
      }
      return route.continue();
    });

    await page.route('**/api/admin/genres/classify/cat_test_comedy_old', (route) => {
      const targetMovie = movies.find((m) => m.id === 'cat_test_comedy_old');
      targetMovie.genres = ['Comédia', 'Família'];
      targetMovie.primaryGenre = 'Comédia';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, movie: targetMovie })
      });
    });

    await page.route('**/api/admin/genres/classify-all', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, total: 3, updated: 1, skipped: 2, failed: 0, movies })
      })
    );

    await loginAsAdminInUi(page, adminPassword);

    // Verify /api/catalog/home exact rows and empty row suppression
    const initialRowTitles = await page.locator('#streamingRowsContainer .row-title').allTextContents();
    expect(initialRowTitles).toEqual(['Adicionados recentemente', 'Ação']);
    expect(initialRowTitles).not.toContain('Faroeste');

    // Open Admin Drive Manager
    await page.click('#openDriveManagerBtn');
    await expect(page.locator('#driveManagerModal')).toBeVisible();

    // Filter "Sem categoria"
    await expect(page.locator('#mgrUncategorizedCount')).toHaveText('1');
    await page.click('#mgrFilterUncategorizedBtn');
    await expect(page.locator('#managerMoviesList .addon-row-item')).toHaveCount(1);
    await expect(page.locator('#managerMoviesList .addon-row-item').first()).toHaveAttribute('data-movie-id', 'cat_test_uncategorized');

    // Edit uncategorized movie: pick 3 genres (4th disabled), lock genres, save
    await page.click('#managerMoviesList .edit-mgr-btn[data-id="cat_test_uncategorized"]');
    await page.click('#singleMovieGenresPicker .admin-genre-chip[data-genre="Terror"]');
    await page.click('#singleMovieGenresPicker .admin-genre-chip[data-genre="Suspense"]');
    await page.click('#singleMovieGenresPicker .admin-genre-chip[data-genre="Mistério"]');
    await expect(page.locator('#singleMovieGenresCount')).toHaveText('3/3 selecionados');
    await expect(page.locator('#singleMovieGenresPicker .admin-genre-chip[data-genre="Drama"]')).toBeDisabled();
    await page.check('#singleMovieGenresLocked');
    await page.click('#saveSingleMovieBtn');

    // Live update without reload: uncategorized count drops to 0 and card moves to Terror row!
    await expect(page.locator('#mgrUncategorizedCount')).toHaveText('0');
    await openAdminSection(page, 'movies');
    await page.click('#mgrFilterAllBtn');

    // Test individual Classify and Classify All
    await page.click('#managerMoviesList .classify-mgr-btn[data-id="cat_test_comedy_old"]');
    await expect(page.locator('#mgrClassifyAllStatus')).toContainText('Classificado');
    await page.click('#mgrClassifyAllGenresBtn');
    await expect(page.locator('#mgrClassifyAllStatus')).toContainText('Classificação concluída');

    // Close modal and verify live row movement without page reload
    await page.click('#closeDriveManagerBtn');
    await expect(page.locator('.catalog-row[data-row-id="genre_terror"] .stream-card[data-id="cat_test_uncategorized"]')).toHaveCount(1);
    await expect(page.locator('.catalog-row[data-row-id="genre_família"] .stream-card[data-id="cat_test_comedy_old"]')).toHaveCount(1);
    await expect(
      page.locator('.catalog-row[data-row-id="genre_terror"] .stream-card[data-id="cat_test_uncategorized"] .stream-card-year')
    ).toHaveText('2021 • Terror');
  });
});
