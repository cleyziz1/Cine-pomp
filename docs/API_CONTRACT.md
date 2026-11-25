# Contrato administrativo do Drive

Todos os caminhos desta tabela exigem Bearer administrativo no Node e no Worker.

| Método e rota | Resposta |
| --- | --- |
| GET /api/drive/removed | `{success:true,removedMovies:[{id,driveFileId,title,reason,removedAt,drive}]}`. Lista exclusões administrativas por ID. O snapshot de recuperação permanece interno. |
| DELETE /api/drive/movies/:id | `{success:true,removedId,drive:{status,detail}}`. Aceita ID de catálogo ou ID do Drive. Repetir uma exclusão retorna sucesso sem criar outra lápide. ID desconhecido retorna 404. |
| POST /api/drive/movies/:id/restore | `{success:true,movie,drive:{status,detail}}`. Restaura os metadados disponíveis. Para registros antigos sem snapshot, recria registro mínimo pelo ID, preservando o título. |
| POST /api/drive/movies | Adição administrativa por link. Uma adição explícita do mesmo ID revoga sua lápide. Uma colisão de ID de catálogo com outro arquivo retorna 409. |
| GET /api/drive/catalog | Leitura do catálogo, inclusive quando a consulta legada contém `refresh=1`. O POST administrativo de sincronização continua disponível. |

`GET /drive_catalog.json` é o fallback público da SPA. O Node e o Worker retornam `{folders,movies}` do catálogo efetivo, sem histórico de remoção. A Vercel encaminha o caminho ao Worker para evitar exposição de um snapshot defasado durante falhas parciais.

A Fase 1 retorna `drive.status: "skipped_no_credentials"` com detalhe indicando o comportamento apenas local do catálogo. O arquivo remoto permanece na pasta. Uma solicitação que disputa o mesmo snapshot no Worker pode retornar 409 com `code: "catalog_conflict"` e aceita repetição. Falha de persistência retorna 503. O corpo do DELETE mantém o contrato anterior de `success` e `removedId`. A Fase 1 não habilita exclusão permanente.

## Diagnóstico de credenciais

`GET /api/admin/drive/status` exige Bearer administrativo. Responde `{read, write, mode, folderAccessible, canTrashSample, detail}`. A verificação consulta apenas metadados de pasta e de um vídeo de amostra. A API não retorna tokens, e-mails ou detalhes do Google. `adminDriveWrite` em `GET /api/health` indica se rotas de escrita remota no Google estão habilitadas.

## Lixeira, fila e histórico

- Com credencial, DELETE cria a lápide e enfileira a operação antes de falar com Google. O estado retornado pode ser `trashed`, `moved`, `queued`, `failed` ou `skipped_no_credentials`. A opção `{permanent:true,confirm:"Título exato"}` exige capacidade do Google e pode resultar em `deleted_permanently`. O padrão é recuperável.
- `POST /api/drive/movies/bulk-delete` aceita até 25 IDs. Responde `{success:true,results:[{id,success,removedId,drive}...]}`; falhas individuais incluem `code`, `status` e `error`. Exclusão permanente em lote usa `confirmations`, objeto de títulos indexado pelos IDs enviados.
- Na restauração, uma operação remota concorrente retorna 409. Falha temporária devolve 202 com `drive.status: "queued"`. A lápide é removida após a restauração confirmada. Adição por link pede restauração primeiro se o arquivo foi removido fisicamente.
- `GET /api/admin/actions` devolve `{success:true,actions:[{at,action,driveFileId,title,status}]}` com até 200 eventos. Rotas de escrita gravam o resultado sem segredos.
