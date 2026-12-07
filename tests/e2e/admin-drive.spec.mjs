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

test.describe('Cine Pompeia — Painel Admin ↔ Google Drive (Tarefas 1–8)', () => {
  test('Auditoria & Tarefa 1 — Zero sync automático no carregamento/reload e faixa de estado do Drive clara', async ({
    page
  }) => {
    const { isProd, target } = getTargetConfig();
    const forbiddenSyncCalls = [];

    page.on('request', (req) => {
      const url = req.url();
      if (/\/api\/drive\/(sync-folder|reconcile|sync-status)(\?|$)/.test(url)) {
        forbiddenSyncCalls.push(`${req.method()} ${url}`);
      }
    });

    const resp = await page.goto('/filmes', { waitUntil: 'networkidle' });
    expect(resp?.status()).toBe(200);
    await page.reload({ waitUntil: 'networkidle' });
    expect(forbiddenSyncCalls, 'Nenhuma rota de sync deve disparar ao abrir ou recarregar a página').toEqual([]);

    if (isProd) {
      const catBefore = await (await page.request.get('/api/drive/catalog')).json();
      const countBefore = Array.isArray(catBefore.movies) ? catBefore.movies.length : 0;
      expect(countBefore).toBeGreaterThan(0);
      await page.click('#adminAuthBtn');
      await expect(page.locator('#adminLoginModal')).toBeVisible();
      const catAfter = await (await page.request.get('/api/drive/catalog')).json();
      const countAfter = Array.isArray(catAfter.movies) ? catAfter.movies.length : 0;
      expect(countAfter).toBe(countBefore);
      recordMetricEntry('admin_drive_prod_readonly', { target, forbiddenSyncCalls: 0, totalMovies: countAfter });
      return;
    }

    const adminPw = process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw';
    await loginAsAdminInUi(page, adminPw);

    await ensureDriveManagerOpen(page);
    await expect(page.locator('#adminDriveStatusBanner')).toBeVisible();
    await expect(page.locator('#adminDriveStatusText')).toContainText(
      /Somente leitura ⚠️: configurar conta de serviço \(veja docs\/ADMIN_DRIVE\.md\)|Drive: escrita liberada ✅/
    );
    await expect(page.locator('#adminDriveRunbookLink')).toHaveAttribute('href', /ADMIN_DRIVE\.md/);

    await page.route('**/api/admin/drive/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ writable: true, mode: 'read_write', docsUrl: '/docs/ADMIN_DRIVE.md' })
      });
    });
    await page.click('#refreshDriveStatusBtn');
    await expect(page.locator('#adminDriveStatusText')).toHaveText('Drive: escrita liberada ✅');

    await page.unroute('**/api/admin/drive/status');
    await page.route('**/api/admin/drive/status', async (route) => {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'insufficientFilePermissions', error: 'Bearer tok_secret_123456' })
      });
    });
    await page.click('#refreshDriveStatusBtn');
    await expect(page.locator('#adminDriveStatusText')).toContainText(
      'Sem permissão de escrita na pasta do Google Drive'
    );
    const statusTxt = (await page.locator('#adminDriveStatusText').textContent()) || '';
    expect(statusTxt).not.toContain('tok_secret_123456');

    const screenshotDir = process.env.ADMIN_UI_SCREENSHOT_DIR || '';
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.unroute('**/api/admin/drive/status');
      await page.click('#refreshDriveStatusBtn');
      await page.screenshot({ path: path.join(screenshotDir, `after-admin-panel-${target}.png`) });
    }

    expect(forbiddenSyncCalls).toEqual([]);
  });

  test('Um filme que volta à pasta reaparece após sincronizar, sem criar lápide administrativa', async ({ page }) => {
    const { isProd } = getTargetConfig();
    test.skip(isProd, 'Sincronização administrativa simulada somente em ambiente de teste.');

    await loginAsAdminInUi(page, process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw');
    await ensureDriveManagerOpen(page);
    const movie = {
      id: 'drive_sync_return_000001', driveFileId: 'sync_return_000001', title: 'Filme voltou à pasta',
      category: 'Drama', poster: '/assets/poster-placeholder.svg'
    };
    const row = page.locator(`#managerMoviesList [data-movie-id="${movie.id}"]`);
    const reportRemoved = { movies: [], removedMovies: [{ ...movie, reason: 'removed_from_synced_folder' }], removedCount: 1 };
    let present = false;
    await page.route('**/api/drive/sync-folder', (route) => route.fulfill({
      json: present ? { movies: [movie], discoveredCount: 1, addedCount: 1 } : reportRemoved
    }));
    await page.route('**/api/drive/reconcile', (route) => route.fulfill({ json: reportRemoved }));

    const sync = async () => {
      await openAdminSection(page, 'drive');
      await page.fill('#driveFolderUrlInput', 'https://drive.google.com/drive/folders/TEST_FOLDER_RETURN_00001');
      await page.click('#syncFolderSubmitBtn');
      await expect(page.locator('#syncFolderStatus')).toContainText('Pasta sincronizada');
    };
    await sync();
    await expect(row).toHaveCount(0);
    await page.click('#reconcileDriveBtn');
    await expect(page.locator('#syncFolderStatus')).toContainText('Reconciliação concluída');
    present = true;
    await sync();
    await openAdminSection(page, 'movies');
    await expect(row).toBeVisible();
    expect(await page.evaluate((id) => (localStorage.getItem('cp_admin_tombstones_v1') || '').includes(id), movie.id)).toBe(false);
  });

  test('Tarefas 2 & 4 — Exclusão segura vs definitiva com título exato, não retorna ao recarregar, toast Desfazer e aba Removidos', async ({
    page
  }) => {
    const { isProd, apiURL } = getTargetConfig();
    test.skip(isProd, 'Escrita administrativa executada apenas em ambientes de teste isolados.');

    const adminPw = process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw';
    await loginAsAdminInUi(page, adminPw);

    const token = await page.evaluate(() => localStorage.getItem('cine_pompeia_admin_token') || '');
    expect(token.length).toBeGreaterThan(10);

    const uniqueSuffix = Date.now().toString(36).slice(-6).padStart(6, '0');
    const driveId = `1TestDelE2E_${uniqueSuffix}_000000000000001`;
    const movieTitle = `Filme Exclusão E2E ${uniqueSuffix}`;

    const createRes = await page.request.post(`${apiURL}/api/drive/movies`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        title: movieTitle,
        year: '2026',
        category: 'Ficção Científica',
        poster: '/assets/poster-placeholder.svg',
        rawUrl: `https://drive.google.com/file/d/${driveId}/view`
      }
    });
    expect(createRes.status()).toBe(200);
    const createdMovie = (await createRes.json()).movie;
    expect(createdMovie?.id).toBeTruthy();

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator(`.stream-card[data-id="${createdMovie.id}"]`).first()).toBeVisible();

    await ensureDriveManagerOpen(page);

    const row = page.locator(`#managerMoviesList .addon-row-item[data-movie-id="${createdMovie.id}"]`);
    await expect(row).toBeVisible();
    await row.locator('.del-mgr-btn').click();

    const delModal = page.locator('#adminDeleteConfirmModal');
    await expect(delModal).toBeVisible();
    await expect(delModal).toContainText(
      'Remove do Cine Pompeia e envia o arquivo para a lixeira do Google Drive (recuperável por 30 dias).'
    );
    await expect(page.locator('#deleteModeTrashRadio')).toBeChecked();
    await expect(page.locator('#deleteModePermanentRadio')).toBeDisabled();
    await expect(page.locator('#confirmDeleteModalBtn')).toBeEnabled();
    await page.click('#cancelDeleteModalBtn');
    await expect(delModal).toBeHidden();

    let canDeletePermanently = false;
    await page.route('**/api/admin/drive/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ read: true, write: true, canDeletePermanently })
      });
    });
    await page.click('#refreshDriveStatusBtn');
    await expect(page.locator('#adminDriveStatusText')).toHaveText('Drive: escrita liberada ✅');

    await row.locator('.del-mgr-btn').click();
    await expect(delModal).toBeVisible();
    await expect(page.locator('#deleteModePermanentRadio')).toBeDisabled();
    await page.click('#cancelDeleteModalBtn');
    canDeletePermanently = true;
    await page.click('#refreshDriveStatusBtn');
    await expect(page.locator('#adminDriveStatusText')).toHaveText('Drive: escrita liberada ✅');
    await row.locator('.del-mgr-btn').click();
    await expect(page.locator('#deleteModePermanentRadio')).toBeEnabled();

    await page.check('#deleteModePermanentRadio');
    await expect(page.locator('#permanentDeleteConfirmWrap')).toBeVisible();
    await expect(page.locator('#confirmDeleteModalBtn')).toBeDisabled();

    await page.fill('#permanentDeleteConfirmInput', 'Título Errado');
    await expect(page.locator('#confirmDeleteModalBtn')).toBeDisabled();

    await page.fill('#permanentDeleteConfirmInput', movieTitle);
    await expect(page.locator('#confirmDeleteModalBtn')).toBeEnabled();

    await page.check('#deleteModeTrashRadio');
    await expect(page.locator('#confirmDeleteModalBtn')).toBeEnabled();
    await page.unroute('**/api/admin/drive/status');

    const screenshotDir = process.env.ADMIN_UI_SCREENSHOT_DIR || '';
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, 'after-delete-modal.png') });
    }

    await page.fill('#deleteModalReasonInput', 'Teste automatizado E2E');
    await page.click('#confirmDeleteModalBtn');

    await expect(delModal).toBeHidden();
    await expect(page.locator('#adminUndoToast')).toBeVisible();
    await expect(page.locator('#adminUndoToastText')).toContainText('Filme excluído.');
    await expect(page.locator('#adminUndoToastBtn')).toHaveText('Desfazer');
    await expect(page.locator(`.stream-card[data-id="${createdMovie.id}"]`)).toHaveCount(0);

    await page.reload({ waitUntil: 'networkidle' });
    await expect(
      page.locator(`.stream-card[data-id="${createdMovie.id}"]`),
      'Filme excluído NÃO pode voltar ao catálogo após recarregar a página'
    ).toHaveCount(0);

    await ensureDriveManagerOpen(page);
    await page.click('#adminTabRemovedBtn');
    await expect(page.locator('#adminRemovedMoviesPanel')).toBeVisible();
    const tombRow = page.locator(`#removedMoviesList .addon-row-item[data-tombstone-id="${createdMovie.id}"]`);
    await expect(tombRow).toBeVisible();
    await expect(tombRow).toContainText(movieTitle);
    await expect(tombRow).toContainText('Estado no Drive:');

    const restoreBtn = tombRow.locator('.restore-tombstone-btn');
    await expect(restoreBtn).toBeVisible();
    const restorePath = '**/api/drive/movies/' + createdMovie.id + '/restore';
    await page.route(restorePath, (route) => route.fulfill({ status: 202, json: { success: true, drive: { status: 'queued' } } }));
    const dialogMessage = new Promise((resolve) => page.once('dialog', async (dialog) => {
      await dialog.accept();
      resolve(dialog.message());
    }));
    await restoreBtn.click();
    expect(await dialogMessage).toContain('Restauração aguardando o Google Drive');
    await expect(tombRow).toBeVisible();
    await expect(page.locator(`.stream-card[data-id="${createdMovie.id}"]`)).toHaveCount(0);
    await page.unroute(restorePath);
    let additions = 0;
    await page.route('**/api/drive/movies', (route) => {
      if (route.request().method() === 'POST') additions++;
      return route.fulfill({ status: 409, json: { error: 'Adição inesperada' } });
    });
    await page.route(restorePath, (route) => route.fulfill({ status: 404, json: { error: 'Lápide não encontrada' } }));
    const missingDialog = new Promise((resolve) => page.once('dialog', async (dialog) => {
      await dialog.accept();
      resolve();
    }));
    await restoreBtn.click();
    await missingDialog;
    expect(additions).toBe(0);
    await expect(tombRow).toBeVisible();
    await page.unroute(restorePath);
    await page.unroute('**/api/drive/movies');
    await restoreBtn.click();

    await expect(page.locator(`#removedMoviesList .addon-row-item[data-tombstone-id="${createdMovie.id}"]`)).toHaveCount(0);
    await page.click('#adminTabActiveBtn');
    await expect(page.locator(`#managerMoviesList .addon-row-item[data-movie-id="${createdMovie.id}"]`)).toBeVisible();

    await page.request.delete(`${apiURL}/api/drive/movies/${encodeURIComponent(createdMovie.id)}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
  });

  test('Tarefas 3, 6 & 8 — Emblemas e filtro de áudio, seleção em massa sem piscar, falha simulada sem vazar segredo e Tentar de novo', async ({
    page
  }) => {
    const { isProd } = getTargetConfig();
    test.skip(isProd, 'Mock de exclusão em massa e falhas executa apenas em ambientes de teste.');

    const syntheticCatalog = {
      folders: [],
      movies: [
        {
          id: 'drive_1AudioOkPtBr000001',
          driveFileId: '1AudioOkPtBr000001',
          title: 'Filme Dublado PT-BR Integro',
          year: '2025',
          category: 'Ação',
          poster: '/assets/poster-placeholder.svg',
          audioCodecs: ['aac'],
          audioTracks: [{ index: 0, language: 'pt-BR', codec: 'aac', browserSupported: true, languageConfidence: 'tag' }]
        },
        {
          id: 'drive_1AudioWithSidecar06',
          driveFileId: '1AudioWithSidecar06',
          title: 'Filme com versão de áudio compatível',
          category: 'Ação',
          poster: '/assets/poster-placeholder.svg',
          audioCodecs: ['eac3'],
          audioTracks: [{ index: 0, language: 'pt-BR', codec: 'eac3', browserSupported: false }]
        },
        {
          id: 'drive_1AudioNoCompat0002',
          driveFileId: '1AudioNoCompat0002',
          title: 'Filme Codec EAC3 Puro',
          year: '2024',
          category: 'Ação',
          poster: '/assets/poster-placeholder.svg',
          audioCodecs: ['eac3'],
          audioTracks: [{ index: 0, language: 'pt-BR', codec: 'eac3', browserSupported: false, languageConfidence: 'tag' }]
        },
        {
          id: 'drive_1AudioEnOnly000003',
          driveFileId: '1AudioEnOnly000003',
          title: 'Filme Somente Ingles',
          year: '2023',
          category: 'Drama',
          poster: '/assets/poster-placeholder.svg',
          audioCodecs: ['aac'],
          audioTracks: [{ index: 0, language: 'en', codec: 'aac', browserSupported: true, languageConfidence: 'tag' }]
        },
        {
          id: 'drive_1AudioUndLang00004',
          driveFileId: '1AudioUndLang00004',
          title: 'Filme Idioma Desconhecido',
          year: '2022',
          category: 'Suspense',
          poster: '/assets/poster-placeholder.svg',
          audioCodecs: ['aac'],
          audioTracks: [{ index: 0, language: 'und', codec: 'aac', browserSupported: true, languageConfidence: 'unknown' }]
        },
        {
          id: 'drive_1AudioTruncated005',
          driveFileId: '1AudioTruncated005',
          title: 'Filme Audio Cortado Final',
          year: '2021',
          category: 'Terror',
          poster: '/assets/poster-placeholder.svg',
          backdrop: '/assets/poster-placeholder.svg',
          featured: true,
          possibleTruncatedAudio: true,
          audioCodecs: ['aac'],
          audioTracks: [{ index: 0, language: 'pt-BR', codec: 'aac', browserSupported: true, languageConfidence: 'tag' }]
        }
      ]
    };

    await page.route('**/api/drive/catalog*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(syntheticCatalog)
      });
    });

    await page.route('**/api/drive/movies/bulk-delete', async (route) => {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
    });
    await page.route('**/api/admin/movies-health', (route) => route.fulfill({
      json: { movies: [{ id: 'drive_1AudioWithSidecar06', driveFileId: '1AudioWithSidecar06', compatibleVersionAvailable: true }] }
    }));

    let failTruncatedOnce = true;
    await page.route('**/api/drive/movies/drive_*', async (route) => {
      const req = route.request();
      if (req.method() !== 'DELETE') return route.continue();
      const url = req.url();
      if (url.includes('drive_1AudioTruncated005') && failTruncatedOnce) {
        await route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 'temporary_failure',
            error: 'Falha temporária de rede Bearer secret_leak_token_99999999'
          })
        });
        return;
      }
      if (url.includes('drive_1AudioEnOnly000003')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            removedId: 'drive_1AudioEnOnly000003',
            drive: { status: 'moved_to_removed_folder', detail: 'Movido para _Removidos' }
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          drive: { status: 'trashed', detail: 'Enviado para a lixeira' }
        })
      });
    });

    const adminPw = process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw';
    await loginAsAdminInUi(page, adminPw);
    await page.evaluate(() => localStorage.removeItem('cp_admin_tombstones_v1'));
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('#heroTitle')).toHaveText('Filme Audio Cortado Final');

    await ensureDriveManagerOpen(page);
    await page.route('**/api/admin/drive/status', (route) => route.fulfill({ json: { write: true, canDeletePermanently: true } }));
    await page.click('#refreshDriveStatusBtn');
    await expect(page.locator('#adminDriveStatusText')).toHaveText('Drive: escrita liberada ✅');
    await expect(page.locator('#mgrAudioIssuesCount')).toHaveText('4');

    await expect(page.locator('#managerMoviesList')).toContainText('Sem áudio compatível');
    await expect(page.locator('#managerMoviesList')).toContainText('Áudio em inglês');
    await expect(page.locator('#managerMoviesList')).toContainText('Idioma não identificado');
    await expect(page.locator('#managerMoviesList')).toContainText('Possível áudio cortado');

    await page.click('#mgrFilterAudioIssuesBtn');
    await expect(page.locator('#managerMoviesList .addon-row-item')).toHaveCount(4);
    await expect(page.locator('#managerMoviesList')).not.toContainText('Filme Dublado PT-BR Integro');
    await expect(page.locator('#managerMoviesList')).not.toContainText('Filme com versão de áudio compatível');

    await page.check('#mgrSelectAllVisibleCheckbox');
    await expect(page.locator('#adminBulkActionBar')).toBeVisible();
    await expect(page.locator('#adminBulkSelectedCount')).toHaveText('4 selecionados');

    const healthyCardHandle = await page.locator('.stream-card[data-id="drive_1AudioOkPtBr000001"]').first().elementHandle();
    await page.click('#adminBulkDeleteBtn');
    await expect(page.locator('#adminDeleteConfirmModal')).toBeVisible();
    await expect(page.locator('#deleteModePermanentRadio')).toBeDisabled();
    await expect(page.locator('#permanentDeleteBatchHint')).toBeVisible();
    await page.click('#confirmDeleteModalBtn');

    await expect(page.locator('#adminBulkResultsPanel')).toBeVisible();
    await expect(page.locator('#adminBulkResultsPanel')).toContainText('↪ Movido para _Removidos');
    await expect(page.locator('#adminBulkResultsPanel')).toContainText('⚠ Falhou:');

    const resultsText = (await page.locator('#adminBulkResultsPanel').textContent()) || '';
    expect(resultsText).not.toContain('secret_leak_token_99999999');

    const sameHealthyNode = await page
      .locator('.stream-card[data-id="drive_1AudioOkPtBr000001"]')
      .first()
      .evaluate((el, prev) => el === prev, healthyCardHandle);
    expect(sameHealthyNode, 'Card intacto não deve ser recriado/piscar durante exclusão otimista').toBe(true);
    await expect(
      page.locator('.stream-card[data-id="drive_1AudioTruncated005"]').first(),
      'Card cuja exclusão falhou deve ser restaurado cirurgicamente no catálogo'
    ).toBeAttached();
    await expect(page.locator('#heroTitle')).toHaveText('Filme Audio Cortado Final');

    const retryBtn = page.locator('#adminBulkResultsPanel .retry-bulk-item-btn[data-movie-id="drive_1AudioTruncated005"]');
    await expect(retryBtn).toBeVisible();

    failTruncatedOnce = false;
    await retryBtn.click();
    await expect(
      page.locator('#adminBulkResultsPanel [data-result-movie-id="drive_1AudioTruncated005"]')
    ).toContainText('✔ Enviado para a lixeira');
    await expect(page.locator('#heroTitle')).toHaveText('Filme Dublado PT-BR Integro');
  });

  test('Tarefas 5 & 7 — Edição com 3 modos de capa + prévia + status Catálogo/Drive separados, e Upload retomável / Substituir arquivo', async ({
    page
  }) => {
    const { isProd, apiURL } = getTargetConfig();
    test.skip(isProd, 'Edição e upload de teste executados apenas em ambientes isolados.');

    const adminPw = process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw';
    await loginAsAdminInUi(page, adminPw);
    const token = await page.evaluate(() => localStorage.getItem('cine_pompeia_admin_token') || '');

    const uniqueSuffix = Date.now().toString(36).slice(-6).padStart(6, '0');
    const driveId = `1TestEditE2E_${uniqueSuffix}_00000000000002`;
    const createRes = await page.request.post(`${apiURL}/api/drive/movies`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        title: `Filme Edição Capa ${uniqueSuffix}`,
        year: '2025',
        category: 'Séries & Episódios',
        autoFetchCover: false,
        poster: '/assets/poster-placeholder.svg',
        rawUrl: `https://drive.google.com/file/d/${driveId}/view`
      }
    });
    expect(createRes.status()).toBe(200);
    const movie = (await createRes.json()).movie;

    await page.reload({ waitUntil: 'networkidle' });
    await ensureDriveManagerOpen(page);

    const row = page.locator(`#managerMoviesList .addon-row-item[data-movie-id="${movie.id}"]`);
    await row.locator('.edit-mgr-btn').click();

    await expect(page.locator('#renameDriveFileCheckbox')).not.toBeChecked();

    await page.click('.admin-cover-tab[data-cover-tab="upload"]');
    await page.setInputFiles('#coverFileUploadInput', {
      name: 'invalido.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('nao-e-imagem')
    });
    await expect(page.locator('#editCoverValidationMsg')).toContainText('Formato inválido. Envie JPG, PNG ou WebP.');

    await page.setInputFiles('#coverFileUploadInput', {
      name: 'capa-valida.png',
      mimeType: 'image/png',
      buffer: VALID_1X1_PNG
    });
    await expect(page.locator('#editCoverValidationMsg')).toContainText('pronta para salvar');
    await expect(page.locator('#editCoverPreviewImg')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);

    await page.click('.admin-cover-tab[data-cover-tab="url"]');
    await page.fill('#singleMoviePoster', 'ftp://url-invalida');
    await expect(page.locator('#editCoverValidationMsg')).toContainText('URL inválida');
    await page.fill('#singleMoviePoster', '/assets/poster-placeholder.svg');
    await expect(page.locator('#editCoverValidationMsg')).toContainText('Pré-visualização da URL pronta');

    await page.route('**/api/admin/movie-identification/search?*', route => route.fulfill({
      json: { candidates: [{ title: movie.title, year: '2025', poster: '/assets/poster-placeholder.svg' }] }
    }));
    await page.click('.admin-cover-tab[data-cover-tab="tmdb"]');
    await expect(page.locator('#tmdbPickerModal')).toBeVisible();
    await page.locator('#tmdbPickerSearchForm button[type=submit]').click();
    await page.locator('#tmdbPickerResults .pick-tmdb-cand-btn').first().click();
    await expect(page.locator('#tmdbPickerModal')).toBeHidden();
    await expect(page.locator('#editCoverValidationMsg')).toContainText('aplicada à pré-visualização');

    await page.fill('#singleMoviePoster', '/assets/poster-placeholder.svg');
    await page.click('#saveSingleMovieBtn');

    await expect(page.locator('#editSaveStatusRow')).toBeVisible();
    await expect(page.locator('#saveStatusCatalogBadge')).toHaveText('Salvo no catálogo ✔');
    await expect(page.locator('#saveStatusDriveBadge')).toContainText('Salvo no Drive');

    const screenshotDir = process.env.ADMIN_UI_SCREENSHOT_DIR || '';
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, 'after-edit-cover-badges.png') });
    }

    let sessions = 0;
    await page.route('**/api/admin/drive/uploads/session', async (route) => {
      sessions++;
      expect(route.request().postDataJSON().category).toBe('Séries & Episódios');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessionId: 'sess_test_1',
          uploadUrl: `${apiURL}/api/admin/drive/uploads/mock-put`,
          chunkSizeBytes: 1024
        })
      });
    });

    const sentRanges = [];
    await page.route('**/api/admin/drive/uploads/mock-put', async (route) => {
      const range = route.request().headers()['content-range'];
      sentRanges.push(range);
      if (sentRanges.length === 1 || sentRanges.length === 3) {
        await route.abort('failed');
      } else if (sentRanges.length === 2) {
        await route.fulfill({ status: 308, headers: { Range: 'bytes=0-1023' }, body: '' });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: `1ReplacedDriveFile_${uniqueSuffix}` })
        });
      }
    });

    await page.route('**/api/admin/drive/uploads/complete', async (route) => {
      const reqBody = JSON.parse(route.request().postData() || '{}');
      expect(reqBody.replaceMovieId).toBe(movie.id);
      expect(reqBody.trashOldFile).toBe(true);
      expect(reqBody.category).toBe('Séries & Episódios');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          oldFileAction: 'trashed',
          movie: {
            ...movie,
            driveFileId: `1ReplacedDriveFile_${uniqueSuffix}`,
            streamUrl: `/api/gdrive/stream/1ReplacedDriveFile_${uniqueSuffix}`
          }
        })
      });
    });

    await openAdminSection(page, 'movies');
    await row.locator('.replace-mgr-btn').click();
    await expect(page.locator('#adminUploadPanel')).toBeVisible();
    await expect(page.locator('#uploadReplaceContextBanner')).toBeVisible();
    await expect(page.locator('#uploadReplaceContextText')).toContainText('título e capa serão preservados');
    await expect(page.locator('#uploadVideoCategorySelect')).toHaveValue('Séries & Episódios');

    await page.setInputFiles('#uploadVideoFileInput', {
      name: 'novo-encode-aac.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.alloc(2048, 0x42)
    });
    await page.click('#startResumableUploadBtn');
    await expect(page.locator('#retryUploadBtn')).toBeVisible();
    await expect(page.locator('#startResumableUploadBtn')).toBeDisabled();
    await expect(page.locator('#cancelResumableUploadBtn')).toBeVisible();
    await page.locator('#adminResumableUploadForm').evaluate((form) => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await page.click('#retryUploadBtn');
    await expect(page.locator('#retryUploadBtn')).toBeVisible();
    await page.click('#retryUploadBtn');

    await expect(page.locator('#uploadStatusMessage')).toContainText(
      'Arquivo substituído com sucesso! Título e capa mantidos'
    );
    expect(sentRanges).toEqual(['bytes 0-1023/2048', 'bytes */2048', 'bytes 1024-2047/2048', 'bytes */2048']);
    expect(sessions).toBe(1);
    await expect(page.locator('#startResumableUploadBtn')).toBeEnabled();

    await page.request.delete(`${apiURL}/api/drive/movies/${encodeURIComponent(movie.id)}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
  });

  test('Envio em segundo plano — fechar o painel durante o upload, aviso flutuante e "Testar agora" ao concluir', async ({ page }) => {
    const { isProd, apiURL } = getTargetConfig();
    test.skip(isProd, 'Upload simulado apenas em ambiente de teste.');

    await loginAsAdminInUi(page, process.env.TEST_ADMIN_PASSWORD || 'test-admin-fixture-pw');
    await ensureDriveManagerOpen(page);

    const uniqueSuffix = Date.now().toString(36).slice(-6).padStart(6, '0');
    const title = `Filme Segundo Plano ${uniqueSuffix}`;
    const movie = {
      id: `drive_bg_upload_${uniqueSuffix}`,
      driveFileId: `bg_upload_${uniqueSuffix}`,
      title,
      category: 'Drama',
      poster: '/assets/poster-placeholder.svg',
      streamUrl: `/api/gdrive/stream/bg_upload_${uniqueSuffix}`
    };

    await page.route('**/api/admin/drive/uploads/session', (route) => route.fulfill({
      json: { sessionId: 'sess_bg_1', uploadUrl: `${apiURL}/api/admin/drive/uploads/mock-bg-put`, chunkSizeBytes: 1024 }
    }));
    let chunks = 0;
    let releaseLastChunk;
    const lastChunkGate = new Promise((resolve) => { releaseLastChunk = resolve; });
    await page.route('**/api/admin/drive/uploads/mock-bg-put', async (route) => {
      chunks++;
      if (chunks === 1) {
        await route.fulfill({ status: 308, headers: { Range: 'bytes=0-1023' }, body: '' });
        return;
      }
      await lastChunkGate;
      await route.fulfill({ status: 200, json: { id: movie.driveFileId } });
    });
    await page.route('**/api/admin/drive/uploads/complete', (route) => route.fulfill({ json: { success: true, movie } }));

    await openAdminSection(page, 'upload');
    await page.setInputFiles('#uploadVideoFileInput', {
      name: 'segundo-plano.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.alloc(2048, 0x41)
    });
    await page.fill('#uploadVideoTitleInput', title);
    await page.click('#startResumableUploadBtn');
    await expect(page.locator('#uploadProgressLabel')).toContainText('50%');

    // Fecha o painel no meio do envio: o aviso flutuante assume.
    await page.click('#closeDriveManagerBtn');
    await expect(page.locator('#driveManagerModal')).toBeHidden();
    const dock = page.locator('#adminUploadDock');
    await expect(dock).toBeVisible();
    await expect(page.locator('#adminUploadDockTitle')).toContainText(title);
    await expect(page.locator('#adminUploadDockText')).toContainText('50%');
    await expect(page.locator('#adminUploadDockCloseBtn')).toBeHidden();
    expect(await page.title()).toMatch(/^⬆ 50% · /);
    const shotDir = process.env.ADMIN_UI_SCREENSHOT_DIR || '';
    if (shotDir) {
      fs.mkdirSync(shotDir, { recursive: true });
      await page.screenshot({ path: path.join(shotDir, 'upload-dock-progress.png') });
    }

    // Reabre em outra seção: o envio continua e a aba mostra o progresso.
    await page.click('#openDriveManagerBtn');
    await expect(page.locator('#adminUploadSection')).toBeVisible();
    await openAdminSection(page, 'covers');
    await expect(dock).toBeVisible();
    await expect(page.locator('#adminNavUploadBadge')).toHaveText('50%');
    await page.click('#closeDriveManagerBtn');

    releaseLastChunk();
    await expect(page.locator('#adminUploadDockTitle')).toContainText('está pronto');
    await expect(page.locator('#adminUploadDockText')).toContainText('Enviado com sucesso');
    await expect(page.locator('#adminUploadDockPlayBtn')).toBeVisible();
    expect(await page.title()).not.toMatch(/^⬆/);
    if (shotDir) {
      await page.screenshot({ path: path.join(shotDir, 'upload-dock-done.png') });
      await page.click('#openDriveManagerBtn');
      await openAdminSection(page, 'movies');
      await page.screenshot({ path: path.join(shotDir, 'admin-sections-movies.png') });
      await page.click('#closeDriveManagerBtn');
    }

    await page.click('#adminUploadDockPlayBtn');
    await expect(dock).toBeHidden();
    await expect(page.locator('#driveManagerModal')).toBeHidden();
  });
});

