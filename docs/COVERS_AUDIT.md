# Auditoria de capas

## Produção antes da correção

Consulta de leitura em 25/11/2026 ao catálogo do Worker. De 38 filmes, 12 tinham `metadataSource: pending_review`, `identificationStatus: pending`, `posterSource: ffmpeg_frame_fallback`, `needsReview: true`, zero candidatos e nota `8.0`. As doze URLs de poster responderam `200 text/html` tanto em HEAD quanto em GET. O retorno era uma página, insuficiente para exibir a capa.

| Título limpo pelo parser | Ano extraído | Candidatos | Resposta da capa |
| --- | --- | ---: | --- |
| F1 O Filme | 2025 | 0 | 200 HTML |
| Carros 2 | 2011 | 0 | 200 HTML |
| A Odisseia | 2026 | 0 | 200 HTML |
| Pinóquio | desconhecido | 0 | 200 HTML |
| Transformers O Inicio | 2024 | 0 | 200 HTML |
| O Corcunda de Notre Dame | 1996 | 0 | 200 HTML |
| Looney Tunes O Filme O Dia Que a Terra Explodiu | 2024 | 0 | 200 HTML |
| Gigantes de Aço | 2011 | 0 | 200 HTML |
| Carros 3 | desconhecido | 0 | 200 HTML |
| Batman Morte em Família | 2020 | 0 | 200 HTML |
| Batman A Queda do Morcego - Parte 1 | 2026 | 0 | 200 HTML |
| Bambi | 1942 | 0 | 200 HTML |

A rota administrativa de diagnóstico exigiu autenticação e respondeu 401. A API de configurações do Worker confirmou a ausência dos bindings `TMDB_READ_ACCESS_TOKEN`, `TMDB_API_KEY` e `CINE_POSTERS`, incluindo ausência dos dois nomes na lista de secrets. O token local retornou 200 no TMDB em consulta direta. O código publicado só consulta o TMDB quando reconhece configuração válida. O Worker também tratava caminho não vazio e codec inferido como disponibilidade.

## Evidência com dados isolados

- Node local em `http://127.0.0.1:3379` e Wrangler local em `http://127.0.0.1:8879`. Cada ambiente recebeu duas fichas sintéticas com nomes de release de Carros 2. O TMDB real identificou a obra 49013 e as quatro capas ficaram disponíveis em 2,4–3,3 segundos. O Node serviu a cópia do diretório efêmero e o Worker serviu a cópia de um bucket R2 simulado localmente. `/api/health` confirmou TMDB configurado, o Admin rejeitou chamadas anônimas e o relatório manteve áudio desconhecido. As fichas de teste usaram IDs sintéticos. Não houve upload para o Drive oficial.
- A suite verifica MIME, assinatura de arquivo, tamanho e redirecionamento, falha transitória, uma ambiguidade TMDB, travas manuais e os nomes reais do quadro acima. O OMDb autenticado não foi exercitado contra o serviço externo.
- Reproduza em ambientes isolados com `node scripts/verify-covers.mjs --url <origem-de-teste> --sha <sha-completo>` e o segredo de login de teste disponível em `CINE_TEST_ADMIN_PASSWORD`. O script faz duas rodadas e para se a API remota não declarar a revisão e o isolamento esperados.

## Próximas fases da publicação

O Worker de staging configurado não existe na conta. A API da Cloudflare informou que R2 está desativado na conta. Configure armazenamento isolado e o preview pareado antes de validar o PR na Vercel e na Cloudflare. O preview convencional bloqueia a rota de produção por padrão. Consulte [OWNER_ACTIONS.md](OWNER_ACTIONS.md) para o provisionamento. Um segundo catálogo real requer pasta de teste do Drive.

Depois da aceitação e publicação, confirme o SHA e `tmdbConfigured` no health. Use `{"dryRun":true}` no lote e revise os candidatos elegíveis. O lote no Worker de produção exige R2 e guarda o snapshot antes do processamento no prefixo privado `backups/covers/`. Acompanhe as contagens, registre o antes/depois neste documento e entregue ao Admin as fichas ainda ambíguas. O cron processa a fila em unidades limitadas. A coluna após reparo de produção ainda não existe porque o procedimento não foi executado.
