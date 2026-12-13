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

## Webhook, release e rotas estáticas (2026-12-06)

| Método e rota | Resposta |
| --- | --- |
| POST /api/drive/webhook | Node e Worker. Exige `X-Goog-Channel-Token` igual a `GOOGLE_DRIVE_WEBHOOK_TOKEN`; caso contrário `401 {code:"invalid_channel_token"}`. Sem o secret, o webhook fica fechado. Com token válido: `{received:true,resourceState}`; o estado `sync` não dispara reconciliação. |
| POST /api/drive/watch | Node, admin. Registra o canal com o token. `webhookUrl` no corpo só é aceito se igual a `GOOGLE_DRIVE_WEBHOOK_URL` (`400 webhook_url_mismatch`). |
| GET /api/release | Worker. `{sha,branch,builtAt,source,environment}`; `sha` é `null` quando o build não informou o commit. O mesmo SHA aparece em `/api/health.releaseSha`. |

`/sw.js`, `/service-worker.js`, `/manifest.webmanifest` e `/manifest.json` respondem 404 nos dois runtimes. No Worker, `/media_cache/*` e `/posters/*` ausentes respondem 404 em vez do `index.html` da SPA.
