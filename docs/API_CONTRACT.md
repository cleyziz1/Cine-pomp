# Contrato administrativo do Drive

Todos os caminhos desta tabela exigem Bearer administrativo no Node e no Worker.

| Método e rota | Resposta |
| --- | --- |
| GET /api/drive/removed | `{success:true,removedMovies:[{id,driveFileId,title,reason,removedAt,drive}]}`. Lista exclusões administrativas por ID. O snapshot de recuperação permanece interno. |
| DELETE /api/drive/movies/:id | `{success:true,removedId,drive:{status,detail}}`. Aceita ID de catálogo ou ID do Drive. Repetir uma exclusão retorna sucesso sem criar outra lápide. ID desconhecido retorna 404. |
| POST /api/drive/movies/:id/restore | `{success:true,movie,drive:{status,detail}}`. Restaura os metadados disponíveis. Para registros antigos sem snapshot, recria registro mínimo pelo ID, preservando o título. |
| POST /api/drive/movies | Adição administrativa por link. Uma adição explícita do mesmo ID revoga sua lápide. Uma colisão de ID de catálogo com outro arquivo retorna 409. |
| GET /api/drive/catalog | Leitura do catálogo, inclusive quando a consulta legada contém `refresh=1`. O POST administrativo de sincronização continua disponível. |

`GET /drive_catalog.json` é o fallback público da SPA. O Node e o Worker retornam `{folders,movies}` do catálogo efetivo, sem histórico de remoção. O build da Vercel exclui a semente do diretório de publicação para que o rewrite sirva o Worker com `Cache-Control: no-store`. O build do Cloudflare preserva a semente inicial.

A Fase 1 retorna `drive.status: "skipped_no_credentials"` com detalhe indicando o comportamento apenas local do catálogo. O arquivo remoto permanece na pasta. Uma solicitação que disputa o mesmo snapshot no Worker pode retornar 409 com `code: "catalog_conflict"` e aceita repetição. Falha de persistência retorna 503. O corpo do DELETE mantém o contrato anterior de `success` e `removedId`. A Fase 1 não habilita exclusão permanente.

## Auditoria e sincronização

- O Admin recebe `reason`, `nextAction` e `evidenceAt` em cada item de `GET /api/admin/audiovisual-audit`. Pontos não medidos têm `audioOk: null`. Tamanho e duração do registro, por si sós, não são confirmação de acesso ou de reprodução.
- A sincronização retorna `confirmedEmpty` quando o Drive confirma pasta sem vídeos. A resposta preserva o catálogo para evitar remoção em massa. HTML, paginação incompleta e erros de listagem nunca autorizam exclusões por ausência.
- `GET /api/drive/sync-status` relata o estado atual sem disparar sincronização.
- Novos filmes sem capa manual usam `/assets/poster-placeholder.svg`. A ficha inclui `coverJob` enquanto a identificação está pendente. A versão da tarefa acompanha o arquivo, e uma falha transitória pode resultar em nova tentativa. A aplicação de uma capa depende de confiança, origem HTTPS e inspeção da resposta da imagem.
