# Project State — Cine Pompeia

Última atualização: 2026-11-26

## UI Ativa
- UI ativa em produção: **v1** (`public/index.html`, `public/app.js`, `public/style.css`, `public/poster-renderer.js`, `public/watch-together.js`).

## Entregas Recentes (Front-end — Antigravity)
- **PR #39**: Cadeia resiliente de capas, placeholder determinístico, nota honesta (`rating: null` sem estrela) e painel admin `"Capas e identificação"`.
- **PR #43**: Auditoria (`docs/CATEGORIES_UI_AUDIT.md`), remoção completa de `"Google Drive"` / `"Drive"` em textos públicos, subtítulo `ano • gênero principal` sem `Auto`/`Filme`, remoção de pontuação sobrando no fim do título.
- **PR #45**: Fileiras guiadas por `GET /api/catalog/home` com fallback local por `genres[]` (`Adicionados recentemente` 20, `Novidades` ano ≥ atual − 1, uma fileira por gênero, sem vazias, `Todos os filmes` no fim) e atualização ao vivo.
- **PR #46**: Barra dinâmica de categorias (`#catalogCategoryBar`) com `Todos`, `Novidades` e gêneros com contagem, rolagem horizontal, teclado e integração com busca.
- **PR #47**: Admin multi-gênero (18 canônicos, limite 3), `"Travar categorias"`, filtro `"Sem categoria"`, `"Classificar"` (`POST /api/admin/genres/classify/:id`) e `"Classificar todos"` (`POST /api/admin/genres/classify-all`) com atualização ao vivo.
- **PR atual (testes)**: `tests/e2e/categories-rows.spec.mjs` validado em 2 rodadas consecutivas em Node local, `workerd` local e Produção (Vercel + Workers, somente leitura).

## Dependências de Backend (Codex)
- Contrato solicitado em `docs/BACKEND_REQUESTS.md` Seção 7 (`GET /api/catalog/home`, `POST /api/admin/genres/classify/:id`, `POST /api/admin/genres/classify-all`, persistência de `genres[]`/`primaryGenre`/`genresLocked`). O front degrada graciosamente até integração do PR #44 do Codex.
