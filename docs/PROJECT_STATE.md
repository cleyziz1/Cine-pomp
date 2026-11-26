# Estado do projeto

Base inspecionada em 26/11/2026, main em 577ec21. A Vercel entrega a SPA estável e encaminha a API ao Worker. Node usa Express. /v2 permanece experimental.

- Antigravity integrou a limpeza visual, fileiras com fallback e filtros de gênero nos PRs #43, #45 e #46.
- Backend de gêneros e [relatório de ensaio](https://github.com/cleyziz1/Cine-pomp/pull/48) em revisão. O Worker publicado ainda devolve 404 nas novas rotas.
- [PR #37](https://github.com/cleyziz1/Cine-pomp/pull/37) tem auditoria audiovisual e isolamento. [PR #40](https://github.com/cleyziz1/Cine-pomp/pull/40) tem capas web. [PR #41](https://github.com/cleyziz1/Cine-pomp/pull/41) tem trailers.
- A fila de gêneros roda por padrão na branch #48. `CINE_GENRES_ENRICHMENT=0` pausa o processamento. `CINE_GENRES_TMDB=1` habilita fallback opcional onde houver token e TMDB ID.
- O staging retornou 404. Antes de merge, confirme a revisão dos previews, o destino dos rewrites e a pasta de teste de cada ambiente.
- Consulte [pendências](INCOMPLETE_WORK.md), [mapa](CODEMAP.md) e [Issue #28](https://github.com/cleyziz1/Cine-pomp/issues/28).
