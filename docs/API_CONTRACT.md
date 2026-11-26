# Contrato administrativo do Drive

As rotas de exclusão, listagem de removidos, restauração e adição exigem Bearer administrativo no Node e no Worker. O catálogo e o estado da sincronização são rotas públicas de leitura.

| Método e rota | Resposta |
| --- | --- |
| GET /api/drive/removed | `{success:true,removedMovies:[{id,driveFileId,title,reason,removedAt,drive}]}`. Lista exclusões administrativas por ID. O snapshot de recuperação permanece interno. |
| DELETE /api/drive/movies/:id | `{success:true,removedId,drive:{status,detail}}`. Aceita ID de catálogo ou ID do Drive. Repetir uma exclusão retorna sucesso sem criar outra lápide. ID desconhecido retorna 404. |
| POST /api/drive/movies/:id/restore | `{success:true,movie,drive:{status,detail}}`. Restaura os metadados disponíveis. Para registros antigos sem snapshot, recria registro mínimo pelo ID, preservando o título. |
| POST /api/drive/movies | Adição administrativa por link. Uma adição explícita do mesmo ID revoga sua lápide. Uma colisão de ID de catálogo com outro arquivo retorna 409. |
| GET /api/drive/catalog | Leitura do catálogo, inclusive quando a consulta legada contém `refresh=1`. O POST administrativo de sincronização continua disponível. |
| GET /api/drive/sync-status | Leitura do estado da última sincronização e dos eventos recentes. Consultar esta rota nunca agenda reconciliação. |

`GET /drive_catalog.json` é o fallback público da SPA. O Node e o Worker retornam `{folders,movies}` do catálogo efetivo, sem histórico de remoção. O build da Vercel exclui a semente do diretório de publicação para que o rewrite sirva o Worker com `Cache-Control: no-store`. O build do Cloudflare preserva a semente inicial.

A Fase 1 retorna `drive.status: "skipped_no_credentials"` com detalhe indicando o comportamento apenas local do catálogo. O arquivo remoto permanece na pasta. Uma solicitação que disputa o mesmo snapshot no Worker pode retornar 409 com `code: "catalog_conflict"` e aceita repetição. Falha de persistência retorna 503. O corpo do DELETE mantém o contrato anterior de `success` e `removedId`. A Fase 1 não habilita exclusão permanente.

## Diagnóstico de credenciais

`GET /api/admin/drive/status` exige Bearer administrativo. Responde `{read, write, mode, folderAccessible, canTrashSample, detail}`. A verificação consulta apenas metadados de pasta e de um vídeo de amostra. A API não retorna tokens, e-mails ou detalhes do Google. `adminDriveWrite` em `GET /api/health` indica se rotas de escrita remota no Google estão habilitadas.

## Lixeira, fila e histórico

- Com credencial, DELETE cria a lápide e enfileira a operação antes de falar com Google. O estado retornado pode ser `trashed`, `moved`, `queued`, `failed` ou `skipped_no_credentials`. A opção `{permanent:true,confirm:"Título exato"}` exige capacidade do Google e pode resultar em `deleted_permanently`. O padrão é recuperável.
- `POST /api/drive/movies/bulk-delete` aceita até 25 IDs. Responde `{success:true,results:[{id,success,removedId,drive}...]}`; falhas individuais incluem `code`, `status` e `error`. Exclusão permanente em lote usa `confirmations`, objeto de títulos indexado pelos IDs enviados.
- Na restauração, uma operação remota concorrente retorna 409. Falha temporária devolve 202 com `drive.status: "queued"`. A lápide é removida após a restauração confirmada. Adição por link pede restauração primeiro se o arquivo foi removido fisicamente.
- `GET /api/admin/actions` devolve `{success:true,actions:[{at,action,driveFileId,title,status}]}` com até 200 eventos. Rotas de escrita gravam o resultado sem segredos.
- O Drive deve confirmar o MIME de vídeo e a pasta configurada antes de uma escrita no arquivo. Se a trava recusar a operação, a resposta indica 403 e `drive.status: "failed"`. A lápide do DELETE ou os metadados locais já salvos no PUT continuam registrados. A restauração mantém a lápide até a confirmação.

## Edição e imagem de capa

- `PUT /api/drive/movies/:id` aceita o JSON existente e devolve `{success:true,movie,drive:{status,detail}}`. Exemplo JSON com capa do TMDB e sem renomear no Drive: `{"title":"Novo título","tmdbPosterPath":"/exemplo.jpg","rename":false}`.
- Envie apenas uma fonte de imagem: `posterFile` como JPEG em `multipart/form-data`, `posterUrl` como URL HTTPS de uma origem aprovada ou `tmdbPosterPath` como caminho de imagem do TMDB. O multipart aceita os demais campos de edição em `metadata` (objeto JSON). JPEG inválido retorna 400, imagem acima de 1,5 MiB retorna 413 e download indisponível retorna 502. O campo legado `poster` continua aceitando referência de catálogo.
- Com Google habilitado a edição registra `updated` ou `failed`. Em modo `none`, a capa e os metadados continuam salvos localmente e a resposta indica `skipped_no_credentials`. A miniatura interna do Google é uma tentativa separada.
- `GET /api/drive/movies/:id/poster-local/:version.jpg` serve JPEG somente para a capa vigente de um filme presente no catálogo. A versão é o SHA-256 da imagem e compõe o ETag. Esse GET público permite que o catálogo exiba a capa.
