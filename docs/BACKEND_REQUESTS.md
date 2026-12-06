# Pedidos do Front-end (Antigravity) -> Back-end / CI (Codex)

**Data:** 2026-11-24  
**Escopo:** Sala de Filmes (20 poltronas, identidade persistente, sincronia, avisos, remoção de PWA e E2E).

## 1. Remoção completa de `manifest.webmanifest` (Tarefa 7 / AC8) — ✅ atendido em 2026-12-06
- `public/index.html` já removeu `<link rel="manifest">` e `public/sw.js` foi removido, além de desregistro ativo de SW + limpeza de `caches` em `public/app.js`.
- Para permitir excluir `public/manifest.webmanifest` do disco e responder **HTTP 404** em `/manifest.webmanifest` e `/manifest.json` sem quebrar build/testes:
  1. Remover `'manifest.webmanifest'` de `requiredFiles` em `scripts/prepare-vercel.js:27`.
  2. Remover/atualizar `assert.equal(fs.existsSync(path.join(ROOT, 'public', 'manifest.webmanifest')), true)` em `tests/regression.streaming-5.0.test.mjs:574`.
  3. Garantir `404` explícito para `/sw.js`, `/manifest.webmanifest`, `/manifest.json` e rotas ausentes em `/media_cache/*` e `/posters/*` em `server.js` e principalmente em `src/worker.js` (pois `wrangler.jsonc` usa `"not_found_handling": "single-page-application"`, fazendo `GET /sw.js` e `/media_cache/1CRYwyIIbYagl2OoLmnDXCpF3o-HwNPRG/poster_fallback.jpg` retornarem `200 text/html` no Worker preview em vez de `404`).

## 2. Contrato de Tempo Real da Sala de Filmes (`server.js` + `src/worker.js`)
- O front-end em `public/app.js` já implementa com detecção de feature e degradação graciosa:
  - `join_room` enviando `{ roomId, roomName, password, userName, avatar, preferredSeat, clientId }` e lendo `{ success, room, mySocketId, myPublicId, resumed, serverNow }`.
  - `room_state` com `maxSeats = 20`, `seatLayout.rows`, `seats` com `{ publicId, name, avatar, seatIndex, connected, socketId }`, `hostPublicId` e `playback.stateVersion`.
  - `room_notice` `{ id, kind, text, ttlMs }` (ignorando `chat_message` com `type === 'system'`).
  - `clock_ping` -> ACK `{ serverNow }`, `request_sync` -> ACK `{ playback, media }`, `host_time_heartbeat` `{ currentTime, status, playbackRate, isBuffering }` e evento `session_replaced`.
  - Na Cloudflare Worker (`src/worker.js`) + Vercel Preview: como rewrites da Vercel não fazem proxy de WebSocket, expor endpoint WebSocket da sala de filmes (ex.: `wss://<worker>/api/rooms/:roomId/ws` ou informar a URL em `window.__CINE_ENV__.backendOrigin`) e permitir sobrescrever `CLOUDFLARE_BACKEND_URL` nos previews da Vercel para apontar ao Worker de teste em vez de produção.

## 3. Job de CI para Playwright E2E (`tests/e2e/`) (Tarefa 9)
- Adicionar job de CI executando a suíte Playwright em `tests/e2e/` contra `server.js` local (`PORT=3100` ou `3200`) com vídeo curto gerado via `ffmpeg-static`.

## 4. Atualização de asserção legada em `tests/unit.cinema-reactions-seats.test.mjs`
- `tests/unit.cinema-reactions-seats.test.mjs:17-18` verifica regexes antigas de rate-limit; `public/app.js` mantém compatibilidade com o teste unitário atual enquanto aplica o teto de `5 reações/s` exigido na Tarefa 6. Quando conveniente, alinhar o teste unitário ao novo contrato de `5/s`.

---

## 5. Contrato Admin ↔ Google Drive (Exclusão com Lápides, Edição, Restauração e Upload Retomável)
O front-end em `public/app.js` já implementa detecção de feature para os endpoints abaixo (degradando graciosamente quando ainda não publicados):

1. **Consulta de status sem reconciliação**:
   - `GET /api/drive/sync-status` relata o estado sem agendar sincronização. O painel atualiza o catálogo quando o administrador aciona explicitamente o POST.
2. **Estado de escrita do Drive (`GET /api/admin/drive/status`)**:
   - O painel aceita `write` do contrato da Fase 2 e `writable` legado. Para liberar exclusão definitiva individual, o servidor precisa anunciar `canDeletePermanently: true` além da escrita. O backend ainda deve validar pasta, MIME, título e permissão de exclusão do arquivo selecionado.
3. **Exclusão individual e em massa com lápides (`DELETE /api/drive/movies/:id` e `POST /api/drive/movies/bulk-delete`)**:
   - Aceitar corpo JSON `{ mode: "trash" | "permanent", reason?: string, confirmTitle?: string }` (e em massa `{ ids: string[], mode, reason, confirmTitle }`).
   - Alinhado ao PR #33 (`docs/API_CONTRACT.md`): suporta `{ success: true, removedId, drive: { status, detail } }` (incluindo `skipped_no_credentials`, `trashed`, `moved_to_removed_folder`, `deleted_permanently`) e faz retry automático em `409` (`code: "catalog_conflict"`).
4. **Listagem de lápides e Restauração (`GET /api/drive/removed` e `POST /api/drive/movies/:id/restore`)**:
   - Alinhado ao PR #33: consome `GET /api/drive/removed` → `{ success: true, removedMovies: [...] }` (com fallback para `/api/admin/drive/removed`) e `POST /api/drive/movies/:id/restore` → `{ success: true, movie, drive: { status, detail } }`. Em `202 queued`, a lápide permanece até confirmação.
5. **Edição com reflexo opcional no Drive (`PUT /api/drive/movies/:id`)**:
   - Aceitar `renameDriveFile: boolean` (falso por padrão) e imagem de capa (`poster` URL ou `posterDataUrl` WebP/JPEG `≤ 5 MB`).
   - Retornar `{ success: true, catalogSaved: true, driveSync: { attempted: boolean, status: "saved" | "skipped" | "read_only" | "failed", error?: string }, movie }`.
6. **Fase 3 — Upload Retomável Direto ao Drive e Substituição de Arquivo (`POST /api/admin/drive/uploads/session` e `POST /api/admin/drive/uploads/complete`)**:
   - `POST /api/admin/drive/uploads/session` com `{ fileName, mimeType, sizeBytes, title, year, category, replaceMovieId?: string, trashOldFile?: boolean }` → retorna `{ sessionId, uploadUrl, chunkSizeBytes }`.
   - `POST /api/admin/drive/uploads/complete` com `{ sessionId, driveFileId?, replaceMovieId?, trashOldFile? }` → atualiza catálogo (mantendo título e capa na substituição e enviando o arquivo antigo para a lixeira) e retorna `{ success: true, movie, oldFileAction: "trashed" }`.

---

## 6. Contrato de Capas, Nota Honesta e Painel "Capas e identificação" (Detecção de Feature)

O front-end (`public/poster-renderer.js` e `public/app.js`) já consome os campos abaixo com degradação graciosa caso ainda não publicados no servidor:

1. **Catálogo público (`GET /api/drive/catalog` e `GET /drive_catalog.json`)**:
   - Enviar `rating: null` (em vez de `"8.0"`) para fichas sem nota confirmada no TMDB ou manual.
   - Enviar `posterLocal` (quando houver derivado/JPEG local verificado), `poster` (TMDB/manual), `backdrop`, `posterSizes` / `posterSrcSet` opcional, `posterStatus` (`"verified" | "pending" | "review" | "missing"`), `metadataStatus` (`"verified" | "pending" | "review" | "unknown"`) e `posterLocked: boolean`.
   - Retornar `404` explícito (e não `200 text/html` da SPA) para `/media_cache/*` e `/posters/*` ausentes no Worker.
2. **Painel Admin `"Capas e identificação"` (`GET /api/admin/covers/status`)**:
   - Resposta esperada:
     `{ summary: { verified, pending, review, missing, locked, total }, activeJob?: { status, processed, total, results?: [{ id, title, status, reason }] }, items: [{ id, driveFileId, title, year, poster, posterLocal, backdrop, posterStatus: "verified" | "pending" | "review" | "missing", posterOrigin: "tmdb" | "drive" | "manual" | "none", reasonPtBr: string, posterLocked: boolean, candidates?: [{ tmdbId, title, year, poster, backdrop, overview, rating, confidence }] }] }`.
   - Enquanto `GET /api/admin/covers/status` retornar `404`, o front combina automaticamente `GET /api/admin/movie-identification/summary` com `GET /api/admin/movies-health` e o estado real de carregamento das miniaturas.
3. **Auditoria honesta (`GET /api/admin/movies-health`)**:
   - Incluir `metadataStatus`, `posterStatus`, `audioStatus` e `thumbnailsStatus` (`"verified" | "pending" | "review" | "missing" | "unknown"`), nunca retornando `"OK"`/`"Pronto"` sem evidência verificada.

---

## 7. Fileiras por Categoria/Gênero e Classificação no Admin (Detecção de Feature)

O front-end (`public/app.js`) está sendo atualizado para consumir os contratos abaixo com fallback local gracioso caso ainda não estejam publicados:

1. **Fileiras da Home (`GET /api/catalog/home`)**:
   - Resposta esperada: `{ rows: [{ id, title, kind, movieIds }] }` (ex.: `"Adicionados recentemente"`, `"Novidades"`, `"Ação"`, `"Comédia"`, ..., `"Todos os filmes"`).
   - Enquanto retornar `404` ou ausente, o front agrupa localmente por `genres[]` (e fallback `category`) com a mesma regra (últimos 20 por `addedAt`, Novidades = ano ≥ ano atual − 1, uma fileira por gênero sem vazias, e `"Todos os filmes"` ao final).
2. **Persistência de Gêneros no Catálogo (`PUT /api/drive/movies/:id`)**:
   - Aceitar `genres: string[]` (até 3 gêneros canônicos), `primaryGenre: string`, `genresLocked: boolean` e manter `category` compatível.
3. **Classificação Automática de Gêneros (`POST /api/admin/genres/classify/:id` e `POST /api/admin/genres/classify-all`)**:
   - Individual (`/:id`): retorna `{ success: true, movie }` (ou `{ genres, primaryGenre }`) respeitando `genresLocked`.
   - Em lote (`/classify-all`): retorna resumo de progresso/resultado (`{ success, processed, updated, skipped, failed, movies? }` ou job assíncrono).
