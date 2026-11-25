# Relatório de Testes — Capas, Placeholder Determinístico, Nota Honesta e Painel de Identificação

## Escopo Validado (Tarefas 1 a 7)
- **Tarefa 1**: Cadeia de imagem `posterLocal → poster → backdrop (recortado 2:3) → placeholder`, exatamente 1 tentativa por etapa em `onerror` sem loop, `fetchpriority="high"` sem `loading="lazy"` nos 6 primeiros cards da fileira inicial, `loading="lazy"` nos demais, `aspect-ratio: 2 / 3` (`342×513`, 0 CLS) e `srcset` quando disponível.
- **Tarefa 2**: Placeholder rico com gradiente determinístico derivado do título, exibindo título, ano e selo discreto `"Capa pendente"` (zero ocorrências de `"Capa indisponível"`).
- **Tarefa 3**: Nota honesta — ocultação completa de estrela e número quando `rating` é `null`/vazio ou `"8.0"` sintético não verificado; zero `8.0`/`8.5` fixos no front-end.
- **Tarefa 4**: Painel administrativo `"Capas e identificação"` consumindo `GET /api/admin/covers/status` + `GET /api/admin/movie-identification/summary`, KPIs exclusivos, filtros (`all`, `verified`, `pending`, `review`, `missing`, `locked`), `"🔄 Reidentificar"`, candidato em 1 clique atualizando o card ao vivo sem recriar outros cards (`sameUnrelatedNode === true`), upload/URL manual validado (`JPG/PNG/WebP ≤ 5 MB`) com prévia e trava `posterLocked: true` preservada em `"✨ Corrigir todas as capas"`.
- **Tarefa 5**: Auditoria honesta em `#adminMoviesHealthList` exibindo selos por etapa (`Metadados`, `Capa`, `Áudio`, `Miniaturas`) com `"Desconhecido"` quando não há sondagem real.
- **Tarefa 6**: Atualização cirúrgica ao vivo via `catalog_synced` e pós-seleção sem recarregar a página nem piscar cards não afetados.
- **Tarefa 7**: Atribuição oficial do TMDB visível em `#tmdbAttributionFooter`, `alt` com título em todas as imagens e contraste WCAG AA/AAA (`≥ 4.5:1` exigido; `> 10:1` medido) nos textos e selo do placeholder.

---

## Resultados por Ambiente

### 1. Lint, Higiene do Bundle Cliente, Testes Unitários/Integração e Build Vercel
| Verificação | Comando | Resultado |
| --- | --- | --- |
| Sintaxe / Lint | `npm run lint` | **PASS** |
| Higiene do cliente (`public/app.js`, `public/poster-renderer.js`) | `0 console.(log\|debug\|info\|warn)`, `0` comentários `//` ou `/* */` | **PASS** |
| Testes automatizados Node + Worker | `npm test` | **73/73 PASS** |
| Build de produção Vercel | `npm run build:vercel` | **PASS** (`built in 5.86s`) |

### 2. Ambiente Local Node Isolado (`http://127.0.0.1:3200`, `CINE_CATALOG_FILE` isolado)
| Suíte Playwright | Rodada 1 | Rodada 2 | Detalhes |
| --- | --- | --- | --- |
| `tests/e2e/covers-identification.spec.mjs` | **2/2 PASS** (`14.5s`) | **2/2 PASS** (`12.8s`) | Ordem `posterLocal→poster→backdrop`, 0 loops, placeholder com título/ano/`Capa pendente`, nota honesta, contraste AA, capturas `390px`/`834px`/`1440px`, painel Admin completo, 1-clique sem piscar, trava manual e auditoria `Desconhecido`. |
| `tests/e2e/admin-drive.spec.mjs` (regressão) | **5/5 PASS** (`30.0s`) | — | Zero sync automático no carregamento, exclusão segura/definitiva, aba Removidos, filtro de áudio e upload retomável intactos. |
| `tests/e2e/cinema-room.spec.mjs -g "AC8"` (Socket.IO) | **1/1 PASS** (`7.1s`) | — | Sem PWA instalável, zero Service Worker e higiene/dissuasão do bundle cliente confirmadas. |

### 3. Ambiente Cloudflare Worker Local Isolado (`workerd` via `wrangler dev --local` em `http://127.0.0.1:8789`)
| Suíte Playwright | Rodada 1 | Rodada 2 | Detalhes |
| --- | --- | --- | --- |
| `tests/e2e/covers-identification.spec.mjs` | **2/2 PASS** (`12.1s`) | **2/2 PASS** (`14.6s`) | Mesma bateria completa aprovada em 2 rodadas consecutivas sobre o runtime `workerd` + Durable Object isolado + capturas `390px`/`834px`/`1440px`. |

### 4. Produção (`https://cine-pomp.vercel.app` e `https://cine-pomp.cz-santosf.workers.dev` — Somente Leitura)
- **Auditoria pré-mudança**: documentada integralmente em `docs/COVERS_UI_AUDIT.md` (38 filmes inspecionados em modo somente leitura; 26 capas TMDB `200 image/jpeg` e 12 caminhos `/media_cache/<id>/poster_fallback.jpg` `200 text/html` + nota sintética `8.0`).
- **Validação pós-merge (2 rodadas consecutivas somente leitura + capturas `390px`, `834px`, `1440px`)**: executada imediatamente após o deploy de `main` na Vercel e no Cloudflare Workers via `E2E_TARGET=vercel-prod` e `E2E_TARGET=cf-prod` (nenhuma ação de escrita, exclusão ou sincronização em produção).
