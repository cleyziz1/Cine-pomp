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

## Trailers nos cards

O catálogo inclui `trailer: {youtubeId,durationSec,language,start,end}` para um trailer selecionado. O card continua funcional quando o campo estiver ausente. Fila, candidatos e origem ficam nas rotas administrativas. `GET /api/health` inclui `trailerFinder: {enabled,sources,quotaUsedToday}`.

- `POST /api/admin/trailers/find/:id` enfileira a busca e retorna 202. Aceita `{"refresh":true}` para reavaliar trailers automáticos. Um trailer manual bloqueado retorna 409.
- `POST /api/admin/trailers/fill` guarda um backup privado e retorna `{ok:true,queued}` com 202.
- `POST /api/admin/movies/:id/trailer` aceita `{"youtubeId":"<id>"}` ou `{"url":"https://www.youtube.com/watch?v=<id>"}`. Valida o vídeo no YouTube e bloqueia a seleção manual. Um vídeo inválido retorna 422.
- `GET /api/admin/trailers/status` retorna contagens, cota e fichas com estado e candidatos. As quatro rotas acima exigem autenticação administrativa.
- `POST /api/trailers/report-bad` aceita `{"movieId":"<id>"}`, retorna 202 e sinaliza revalidação limitada por origem da requisição. O trailer atual continua no catálogo até existir substituto. A rota não altera trailers bloqueados.
