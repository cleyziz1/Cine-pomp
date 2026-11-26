# Auditoria de Categorias, Fileiras e Textos Públicos (UI)

Escopo: `public/app.js` (8442 linhas) e `public/index.html` (1326 linhas) na UI ativa (`v1`).

## 1. Montagem e agrupamento de fileiras
- `public/app.js:2244-2315` (`renderCatalogFromMoviesList`): filtra `moviesList` por `category` (igualdade simples com `m.category`) e `query`, monta manualmente o array `rows` (`recent_drive` com 10 itens + `catMap` por `m.category`) e chama `renderStreamingRows(rows)`.
- `public/app.js:2814-2855` (`renderStreamingRows`): renderiza `.catalog-row` com `.row-title` e chama `createPosterCardHtml`. Não consome `GET /api/catalog/home`, não gera fileira `Novidades`, não distribui filmes por múltiplos `genres[]` e não exibe `Todos os filmes` ao final.
- `public/app.js:2489-2560` (`loadDriveStreamingCatalog`): carrega `/api/drive/catalog` sem disparo automático de sync.

## 2. Origem dos títulos de fileira
- `public/app.js:2298`: hardcoded `'☁️ Adicionados Recentemente no Seu Google Drive'`.
- `public/app.js:2306`: fallback `m.category || 'Filmes no Google Drive'`.
- `public/app.js:2311`: prefixa `🎬 ${cName}` (gerando `🎬 Auto` quando `m.category === 'Auto'`).

## 3. Montagem do subtítulo do card (`ano • categoria`)
- `public/app.js:2717` (`.card-hover-sub`) e `2727-2729` (`.stream-card-year`): `${item.year || 'HD'} • ${item.category || 'Filme'}`.
- `public/app.js:4394` (`updateMovieCardInCatalogDomInPlace`): `${movie.year || 'HD'} • ${movie.category || 'Filme'}`.
- Não filtra valores técnicos (`Auto`, `Filme`, `Google Drive`), não prioriza `primaryGenre`/`genres[0]` e não remove pontuação sobrando no fim do título.

## 4. Ocorrências de "Google Drive" / "Drive" em texto público (remover)
- `public/index.html:560`: `#detailCategoryBadge` com texto inicial `GOOGLE DRIVE HD`.
- `public/app.js:2266,2270`: título/estado vazio da busca (`Resultados no seu Drive...`, `...catálogo do Drive`).
- `public/app.js:2298,2306`: títulos/fallback de fileiras (`...Seu Google Drive`, `Filmes no Google Drive`).
- `public/app.js:2819-2821`: estado vazio do catálogo (`Seu Catálogo do Google Drive...`).
- `public/app.js:5764,5827`: fallback de categoria no modal de detalhes (`GOOGLE DRIVE HD`) e projeção (`Google Drive`).
- `public/app.js:8224,8226`: mensagens de erro do player citando `Google Drive` / `Drive`.

## 5. Ocorrências restritas ao Admin (manter)
- `public/index.html:108,134,136,145,157,159,205,232,475,493,627,810` e handlers admin em `public/app.js:2948,4060-5752` (todas dentro de modais/botões `.admin-only`).
