# Relatório de gêneros

Em 26/11/2026, o catálogo público retornou 42 filmes e 15 categorias genéricas. A versão testada da API classifica com provedores públicos e só grava alterações durante mutações administrativas ou processamento em segundo plano.

## Ensaio sem gravação

Executar `node scripts/probe-genres.mjs` consulta o catálogo público e os provedores. A rodada completa em Node 26 reconheceu ao menos um gênero em 12 de 13 títulos (92,3%). Uma execução anterior em Node 22 com a mesma versão do motor resolveu 2, retornou 1 heurística para revisão e deixou 10 pendentes. A meta foi atingida em uma rodada. A disponibilidade e a estabilidade da classificação em staging ainda precisam de teste.

| Filme | Gêneros | Fonte |
| --- | --- | --- |
| Clube da Luta | Drama, Suspense | Wikidata |
| F1 O Filme | Ação | Wikidata |
| Carros 2 | Animação, Ação | Wikidata |
| Transformers O Início | Animação, Ação, Aventura | Wikidata |
| Gigantes de Aço | Ficção científica, Ação, Drama | Wikidata |
| Looney Tunes O Filme | Animação, Aventura, Ficção científica | Wikidata |
| Pinóquio | Pendente. O nome do arquivo não identifica o ano da obra. | — |
| A Odisseia | Fantasia, Aventura, Ação | Wikidata |
| O Corcunda de Notre Dame | Animação, Música, Fantasia | Wikidata |
| Robôs | Animação, Fantasia, Aventura | Wikidata |
| Super Mario Galaxy | Animação, Aventura | Wikidata |
| Máquina de Guerra | Ficção científica, Ação | Wikidata |
| Coração Selvagem | Ação, Aventura | Wikidata |

## Matriz de validação

| Ambiente | Resultado |
| --- | --- |
| Cópia local | Node 22, instalação, lint, build Vercel e 78 testes aprovados. Integração usa servidor Node em localhost e Worker com Durable Object simulado. |
| Worker staging | O endpoint `https://cine-pomp-staging.cz-santosf.workers.dev/api/health` respondeu 404. O ambiente `cloudflare-staging` não consta na lista do GitHub. |
| Vercel preview | `vercel.json` encaminha `/api/*` ao Worker de produção. A bateria que grava dados depende de um preview com destino isolado. |
| Produção (leitura) | A home, `/filmes` e health da Vercel retornaram 200. Health e catálogo do Worker retornaram 200. Home e gêneros da API continuam 404 na revisão publicada. |

A fila desta branch cobre gênero e respeita etapas anteriores marcadas como em andamento. Os PRs #40 e #41 mantêm filas próprias. Sua consolidação precisa preservar as regras de persistência, desempate e auditoria de cada etapa.

## Migração

Liberar somente após dois testes completos em cada ambiente de aceitação com dados de teste. Rodar `POST /api/admin/genres/migrate` com autenticação administrativa. O Node guarda o JSON em arquivo privado, junto ao catálogo. O Worker usa a mesma transação do Durable Object que grava a nova revisão. Repetir a chamada confirma a idempotência. Validar o catálogo em leitura, conferir que filmes bloqueados mantiveram os gêneros e preservar o backup para reversão.
