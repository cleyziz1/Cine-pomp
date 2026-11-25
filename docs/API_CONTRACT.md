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
- Novos filmes sem capa verificada têm `poster: ""`, `posterFallbackUrl: "/assets/poster-placeholder.svg"`, `rating: null` e `overview: ""`. O catálogo expõe `posterStatus` (`missing`, `pending`, `review`, `ok`), `posterCheckedAt` e `posterLocal` (rota própria ou `null`). O fallback visual permanece disponível para o frontend atual. Capas manuais são preservadas durante a fila automática.
- `GET /api/health` inclui `tmdbConfigured: true|false`. Ele indica presença de chave ou token no runtime. `GET /api/admin/tmdb/diagnose` continua sendo a checagem autenticada da chamada ao fornecedor.
- `GET /api/admin/covers/status` retorna `{"ok":true,"counts":{"ok":0,"pending":1,"review":0,"missing":0}}`. As quatro contagens são exclusivas. A rota exige autenticação de administrador.
- As rotas administrativas `POST /api/admin/movie-identification/identify/:movieId` e `POST /api/admin/movie-identification/run-batch` preservam o envelope anterior. Na rota em lote, `{"dryRun":true}` devolve `{ok:true,dryRun:true,total,movies:[{id,title,posterStatus}]}` sem gravar e identifica os candidatos elegíveis ao reparo. Em produção no Worker, a execução do lote requer armazenamento R2 configurado para guardar um snapshot privado dos metadados selecionados antes de gravar. Sem o armazenamento, responde `503` com `code: "cover_backup_unavailable"`.
- `GET|HEAD /api/posters/:digest` serve imagens armazenadas por hash SHA-256 quando o armazenamento próprio está disponível. O cache é público e imutável. Um identificador desconhecido retorna 404.
- Em `GET /api/admin/movies-health` e `GET /api/admin/audiovisual-audit`, `posterStatus` e `metadataStatus` descrevem a evidência registrada. Sem informação de codec, os campos descritivos retornam `Desconhecido`. Os campos booleanos de saúde só marcam sucesso com evidência.
- A atribuição do TMDB deve aparecer na área de créditos. O texto em português e a origem são expostos como `metadataAttribution` quando a ficha usa TMDB.
- A seleção manual mantém os campos de edição e o bloqueio da ficha. Uma capa manual nova ou alterada permanece em revisão até existir uma verificação da própria imagem. O lote automático pula fichas editadas ou bloqueadas.
- No Worker, lotes com mais de dois candidatos retornam `202` com `{ok:true,started:true,queued}` depois de persistir a fila. O cron continua o processamento em unidades limitadas. O Admin acompanha o resultado em `/api/admin/covers/status`.
