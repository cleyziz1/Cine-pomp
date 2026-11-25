# Operação do catálogo e Google Drive

## Fase 1

Excluir pelo painel retira o filme do catálogo e registra seu ID do Drive. As sincronizações automáticas e a semente ignoram esse ID. O mesmo nome em um novo arquivo continua elegível. O arquivo excluído continua no Google Drive nesta fase.

- Consulte `GET /api/drive/removed` com uma sessão administrativa.
- Restaure com `POST /api/drive/movies/<id>/restore` ou faça uma nova adição explícita por link. O histórico administrativo exposto omite os snapshots, que ficam no armazenamento do servidor.
- No Node, o JSON primário e o fallback mantêm uma revisão. O processo publica a cópia de leitura separadamente. Para testes, `CINE_CATALOG_FILE` recebe o caminho de um catálogo descartável.
- No Worker, o Durable Object rejeita uma escrita com revisão antiga. Repita a operação em um 409. Em 503, verifique o binding e o estado do Worker antes de tentar novamente.
- A leitura da SPA, inclusive `refresh=1`, não é uma operação de sincronização. Use o botão administrativo que chama o POST. A verificação em produção deve ficar em leitura.

Não use a pasta oficial durante validações que alteram o Drive. O preparo da pasta de teste e do secret está em [OWNER_ACTIONS.md](OWNER_ACTIONS.md).
