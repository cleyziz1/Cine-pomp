# Operação do catálogo e Google Drive

## Fase 1

Excluir pelo painel retira o filme do catálogo e registra seu ID do Drive. As sincronizações automáticas e a semente ignoram esse ID. O mesmo nome em um novo arquivo continua elegível. O arquivo excluído continua no Google Drive nesta fase.

- Consulte `GET /api/drive/removed` com uma sessão administrativa.
- Restaure com `POST /api/drive/movies/<id>/restore` ou faça uma nova adição explícita por link. O histórico administrativo exposto omite os snapshots, que ficam no armazenamento do servidor.
- No Node, o JSON primário e o fallback mantêm uma revisão. O processo publica a cópia de leitura separadamente. Para testes, `CINE_CATALOG_FILE` recebe o caminho de um catálogo descartável.
- No Worker, o Durable Object rejeita uma escrita com revisão antiga. Repita a operação em um 409. Em 503, verifique o binding e o estado do Worker antes de tentar novamente.
- A leitura da SPA, inclusive `refresh=1`, não é uma operação de sincronização. Use o botão administrativo que chama o POST. A verificação em produção deve ficar em leitura.

Não use a pasta oficial durante validações que alteram o Drive. O preparo da pasta de teste e do secret está em [OWNER_ACTIONS.md](OWNER_ACTIONS.md).

## Fase 2

- Consulte `GET /api/admin/drive/status` com Bearer administrativo. `mode:none` indica que a edição e a exclusão alteram apenas o catálogo. O indicador público `adminDriveWrite` em `/api/health` mostra se existe configuração. Use o diagnóstico autenticado para verificar o acesso real à pasta.
- O Worker e o Node aceitam conta de serviço ou OAuth com refresh token. O cliente solicita o escopo `drive.file`. Esse escopo pode omitir arquivos existentes que o Google ainda não vinculou ao aplicativo. A listagem autenticada atualiza os filmes visíveis e preserva os registros dos arquivos ausentes dessa listagem.
- O DELETE registra a lápide antes de tentar a lixeira, o arquivo de removidos ou a exclusão permanente confirmada. O cron do Worker e o agendador do Node retomam falhas transitórias por até 24 h. Consulte `GET /api/admin/actions` e a lista de removidos para acompanhar o resultado.
- Envie JPEG por `posterFile`, `posterUrl` ou `tmdbPosterPath`. O Node grava em `public/posters` ou ao lado de um catálogo de teste. O Worker publica a capa por uma rota de leitura respaldada pelo Durable Object. `DRIVE_POSTER_ALLOWED_ORIGINS` admite origens HTTPS exatas de CDNs gerenciadas. O TMDB é aprovado por padrão. URLs externas preexistentes no campo legado `poster` continuam sendo referências de catálogo.
- Em caso de exclusão remota confirmada, o Node remove os derivados locais do ID e o Worker limpa seu cache de metadados e o objeto preparado se houver binding `MEDIA`. Arquivos de `public/media_cache` publicados como assets estáticos só mudam com uma nova publicação. Nenhum bucket ou purge global é necessário para testar o fluxo.
- Em produção, use apenas diagnósticos de leitura. Rode os testes de escrita com vídeo descartável na pasta isolada. Sem a conta de serviço nessa pasta, os cenários reais de lixeira, restauração e gravação de capa permanecem **NÃO TESTADOS**. O envio retomável e a substituição ficam para a Fase 3 após essa verificação.

| Ambiente | Evidência da Fase 2 |
| --- | --- |
| Localhost | Duas rodadas com Google simulado. Incluem autenticação, trava de pasta, fila, edição, capa, lote e restauração. |
| Cloudflare descartável | Dois ciclos com catálogo e Google simulados em Durable Objects isolados. Capa servida, lixeira, sincronização sem reaparecimento e restauração. |
| Vercel Preview isolado | Duas leituras pelo proxy para o Worker descartável, incluindo a resposta JPEG versionada. |
| Google Drive real | **NÃO TESTADO.** Falta a credencial vinculada à pasta isolada. |
