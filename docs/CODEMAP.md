# Mapa do código

| Arquivo | Responsabilidade |
| --- | --- |
| server.js | Express. saveDriveCatalog ~480, catálogo ~820, adição ~900, sync ~1220. |
| src/worker.js | Estado ~390, projeção ~1150, reconciliação ~1370, cron ~1740, catálogo ~2100, Durable Object ~3090. |
| src/shared/ | media-utils para nomes e Range, tmdb-catalog-engine para metadados, catalog-tombstones para exclusões, watch-together-engine para salas. |
| public/app.js | SPA estável. Agrupamento ~2300, cards ~2700, Admin ~4300. |
| src/frontend/ | SPA experimental em /v2. |
| scripts/prepare-vercel.js | Build da SPA e configuração pública. |
| tests/ | Testes Node e cenários Chrome. |
| PR #48 | O motor src/shared/genre-engine.mjs normaliza gêneros, consulta provedores e gera fileiras. genre-catalog.mjs implementa a fila, backup planejado e edição. Rotas Node ~839, Worker ~2119. |
