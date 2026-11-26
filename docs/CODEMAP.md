# Codemap — Cine Pompeia

Guia rápido de localização (evite ler arquivos grandes inteiros; use `grep` + janelas ≤ 150 linhas).

## Front-end (UI ativa v1 — `public/`)
- `public/index.html` (~1450 linhas):
  - L105–460: Modal Admin (`#driveManagerModal`, `#addSingleMovieForm`, `#singleMovieGenresPicker`, `#singleMovieGenresLocked`, filtros `#mgrFilterUncategorizedBtn`, `#mgrClassifyAllGenresBtn`, listas).
  - L554–588: Modal de detalhes do filme (`#movieDetailModal`, `#detailCategoryBadge`, `#detailRatingBadge`).
  - L644–730: Portal inicial (`#entryPortalView`).
  - L733–792: Home de Filmes (`#streamingHomeView`, `#catalogCategoryBar`, `#heroBanner`, `#searchResultsSection`, `#streamingRowsContainer`).
- `public/app.js` (~9600 linhas):
  - `renderCatalogFromMoviesList`: renderiza barra de categorias, busca, hero, grade filtrada ou fileiras da Home.
  - `sanitizeDisplayTitle`, `normalizePublicGenre`, `getPrimaryGenre`, `getMovieGenresList`, `isNewReleaseMovie`, `buildLocalCatalogRows`, `buildCatalogRowsFromServer`, `formatCardSubtitle`, `getHonestMovieRating`: helpers de catálogo/gêneros/subtítulos/notas.
  - `loadDriveStreamingCatalog`: busca `/api/drive/catalog` e `/api/catalog/home` em paralelo (sem sync automático).
  - `createPosterCardHtml`, `renderStreamingRows`, `renderCategoryFilterBar`, `renderFilteredCategoryGrid`: cards, fileiras e barra de chips com teclado.
  - `applySingleMovieLiveUpdate`, `updateMovieCardInCatalogDomInPlace`: atualização ao vivo de card/fileiras sem reload.
  - `CANONICAL_MOVIE_GENRES`, `syncEditGenresUi`, `populateSingleMovieFormForEdit`, `renderManagerMoviesList`: editor multi-gênero (até 3), trava, filtro `"Sem categoria"`, `"Classificar"` e `"Classificar todos"`.
- `public/poster-renderer.js` (~320 linhas): cadeia de capas (`posterLocal` → `poster` → `backdrop` → placeholder determinístico).
- `public/style.css` (~2440 linhas): estilos gerais, barra de categorias (`.platform-hub-bar`, `.category-chip-count`, `.catalog-filtered-section`) e editor de gêneros no admin (`.admin-genre-*`).
- `public/watch-together.js` / `public/watch-together.css`: Watch Together (escopo isolado).

## Back-end & Testes
- `server.js`: runtime Node local.
- `src/worker.js`: runtime Cloudflare Worker (`workerd`) + Durable Objects.
- `tests/*.test.mjs`: suíte unitária/integração (`npm test`, 73 testes).
- `tests/e2e/categories-rows.spec.mjs`: E2E Playwright de fileiras, categorias, chips, subtítulos e admin ao vivo.
- `tests/e2e/covers-identification.spec.mjs`: E2E Playwright de capas e identificação.
