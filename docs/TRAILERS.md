# Trailers nos cards do Cine Pompeia

A busca ocorre em segundo plano no servidor e guarda somente a referência do YouTube. O navegador carrega o IFrame Player API após intenção de interação. A prévia no hover começa muda. O botão Trailer abre o player oficial com controles. Em telas de toque, modo de economia ou movimento reduzido, o botão fica disponível sem autoplay.

## Configuração

1. Em um projeto do [Google Cloud Console](https://console.cloud.google.com/apis/library/youtube.googleapis.com), habilite YouTube Data API v3.
2. Em Credenciais, crie uma chave e restrinja o uso à YouTube Data API v3. Configure `YOUTUBE_API_KEY` como secret do Worker. Em desenvolvimento Node, use o ambiente do servidor ou o arquivo `.env` local ignorado pelo Git.
3. `TRAILER_SOURCES` aceita uma lista separada por vírgulas. A ordem padrão é `youtube_api,youtube_html`. A primeira fonte fica indisponível até receber uma chave. A busca HTML pode ser suspensa por 403, 429 ou redirecionamento para consentimento. `tmdb_videos` é opcional e requer ID de filme e credencial TMDB.
4. O contador do projeto mostra o equivalente solicitado de 100 por busca e 1 por consulta de vídeos. O sistema também limita a 100 buscas diárias e reseta à meia-noite do Pacífico. A documentação atual do Google publica uma cota separada de 100 chamadas diárias para `search.list`. Monitoramento de cobrança vem do Google Cloud. [Cotas oficiais](https://developers.google.com/youtube/data/determine_quota_cost)

## Administração e publicação

Consulte `GET /api/admin/trailers/status` com autenticação administrativa. Use `POST /api/admin/trailers/find/:id` com `{"refresh":true}` para rever a busca de um filme. Use `POST /api/admin/movies/:id/trailer` com `{"url":"https://www.youtube.com/watch?v=<id>"}` para selecionar e travar. A seleção manual usa oEmbed, que não devolve duração. A seleção automática exige duração de 45 a 240 segundos. O player informa indisponibilidade da prévia por meio de `POST /api/trailers/report-bad`, com limite por IP.

Para o lote autorizado depois da verificação de produção, consulte as contagens e solicite `POST /api/admin/trailers/fill`. O Worker grava um backup privado no Durable Object antes de enfileirar. O Node guarda snapshots em `backups/`, ignorado pelo Git. Sincronize o preview da Vercel com um Worker dedicado por `scripts/create-isolated-preview-config.mjs`, confirme o mesmo SHA com `scripts/verify-isolated-preview.mjs` e use dados sintéticos ou uma pasta de teste.

## Repetir os testes

- `node scripts/probe-trailers.mjs --report resultados-trailers.json` consulta o catálogo público e o YouTube em modo de leitura.
- `node scripts/serve-trailer-fixture.cjs` sobe o Node com duas fichas descartáveis na porta 3390.
- `npx playwright test tests/e2e/trailer-preview.spec.mjs --repeat-each=2` executa no Chrome com respostas simuladas. Defina `TRAILER_E2E_URL` para apontar para uma instância isolada com pelo menos dois cards de teste. O teste intercepta o único POST de diagnóstico.
