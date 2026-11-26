# Relatório de Testes — Fileiras por Categoria/Gênero (Front-end)

Data: 2026-11-26  
Suíte Playwright: `tests/e2e/categories-rows.spec.mjs` (projeto `chrome`, 2 rodadas consecutivas por ambiente).  
PRs integrados na `main`: **#43** (auditoria + remoção de "Google Drive" público + subtítulos/títulos/nota), **#45** (fileiras `GET /api/catalog/home` + fallback local), **#46** (barra de categorias com chips, contagem, teclado e busca), **#47** (admin multi-gênero até 3, trava, Sem categoria, Classificar/Classificar todos e atualização ao vivo).

## Matriz de Resultados (3 Ambientes × 2 Rodadas)

| Ambiente | Origem / Runtime | Escopo | Rodada 1 | Rodada 2 |
| --- | --- | --- | --- | --- |
| 1. Local Node | `http://127.0.0.1:3205` (`server.js` isolado) | Público + `/api/catalog/home` + Admin escrita/ao vivo | **2/2 PASS** (13.9s) | **2/2 PASS** (11.8s) |
| 2. Local Worker (`workerd`) | `http://127.0.0.1:8791` (`wrangler dev --local`) | Público + `/api/catalog/home` + Admin escrita/ao vivo | **2/2 PASS** | **2/2 PASS** (14.1s) |
| 3a. Produção (Vercel) | `https://cine-pomp.vercel.app` | Somente leitura (público) | **1/1 PASS** (15.4s, escrita pulada) | **1/1 PASS** (9.8s, escrita pulada) |
| 3b. Produção (Cloudflare Workers) | `https://cine-pomp.cz-santosf.workers.dev` | Somente leitura (público) | **1/1 PASS** (9.6s, escrita pulada) | **1/1 PASS** (10.9s, escrita pulada) |

## Cenários Validados
1. **Zero vazamento público**: nenhuma ocorrência de `"Google Drive"`, `"Auto"` ou `"• Filme"` na Home, fileiras, cards, detalhe ou resultados de busca; menções técnicas preservadas apenas no painel admin.
2. **Fileiras e fallback**: `GET /api/catalog/home` renderiza exatamente os títulos recebidos omitindo fileiras vazias; no fallback local (`404`), filme multi-gênero (`Ação`, `Aventura`) aparece nas duas fileiras, em `"Adicionados recentemente"`, em `"Novidades"` (ano ≥ atual − 1) e em `"Todos os filmes"` ao final; fileiras vazias não aparecem.
3. **Subtítulo, título e nota**: `"ano • gênero principal"` ou só o ano quando sem gênero; pontuação sobrando no fim do título removida na exibição; sem estrela (`⭐`) quando `rating` é `null`.
4. **Barra de categorias e busca**: chips `Todos`, `Novidades` e gêneros com contagem, rolagem horizontal, navegação por teclado (`Home`/`ArrowLeft`/`ArrowRight`/`End`/`Enter`), filtro em grade e integração com `#globalSearchInput`.
5. **Admin ao vivo**: seleção múltipla dos 18 gêneros canônicos com limite de 3 (4º desabilitado), checkbox `"Travar categorias"`, filtro `"Sem categoria"`, botões `"Classificar"` e `"Classificar todos"` com progresso/resultado e movimentação do card entre fileiras sem recarregar a página.
6. **Sem sync automático**: zero chamadas `POST /api/drive/sync*` no carregamento da página.
