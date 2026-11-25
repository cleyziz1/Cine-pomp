# Pedidos do Front-end (Antigravity) -> Back-end / CI (Codex)

**Data:** 2026-11-24  
**Escopo:** Sala de Filmes (20 poltronas, identidade persistente, sincronia, avisos, remoção de PWA e E2E).

## 1. Remoção completa de `manifest.webmanifest` (Tarefa 7 / AC8)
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

1. **Não disparar reconciliação em `GET`**:
   - Remover o gatilho `reconcileDriveFolderWorker(..., { trigger: 'status_poll' })` de `GET /api/drive/sync-status` em `src/worker.js:2174-2179` (no front já removemos o polling automático de 60 s). Nenhum `GET` deve reimportar itens excluídos.
2. **Estado de escrita do Drive (`GET /api/admin/drive/status`)**:
   - Resposta esperada: `{ ok: true, mode: "read_write" | "read_only", writable: boolean, serviceAccountConfigured: boolean, folderAccessible: boolean, docsUrl: "docs/ADMIN_DRIVE.md", error?: string, code?: string }`.
3. **Exclusão individual e em massa com lápides (`DELETE /api/drive/movies/:id` e `POST /api/drive/movies/bulk-delete`)**:
   - Aceitar corpo JSON `{ mode: "trash" | "permanent", reason?: string, confirmTitle?: string }` (e em massa `{ ids: string[], mode, reason, confirmTitle }`).
   - Alinhado ao PR #33 (`docs/API_CONTRACT.md`): suporta `{ success: true, removedId, drive: { status, detail } }` (incluindo `skipped_no_credentials`, `trashed`, `moved_to_removed_folder`, `deleted_permanently`) e faz retry automático em `409` (`code: "catalog_conflict"`).
4. **Listagem de lápides e Restauração (`GET /api/drive/removed` e `POST /api/drive/movies/:id/restore`)**:
   - Alinhado ao PR #33: consome `GET /api/drive/removed` → `{ success: true, removedMovies: [...] }` (com fallback para `/api/admin/drive/removed`) e `POST /api/drive/movies/:id/restore` → `{ success: true, movie, drive: { status, detail } }` (com fallback por link em `POST /api/drive/movies` se `404`).
5. **Edição com reflexo opcional no Drive (`PUT /api/drive/movies/:id`)**:
   - Aceitar `renameDriveFile: boolean` (falso por padrão) e imagem de capa (`poster` URL ou `posterDataUrl` WebP/JPEG `≤ 5 MB`).
   - Retornar `{ success: true, catalogSaved: true, driveSync: { attempted: boolean, status: "saved" | "skipped" | "read_only" | "failed", error?: string }, movie }`.
6. **Fase 3 — Upload Retomável Direto ao Drive e Substituição de Arquivo (`POST /api/admin/drive/uploads/session` e `POST /api/admin/drive/uploads/complete`)**:
   - `POST /api/admin/drive/uploads/session` com `{ fileName, mimeType, sizeBytes, title, year, category, replaceMovieId?: string, trashOldFile?: boolean }` → retorna `{ sessionId, uploadUrl, chunkSizeBytes }`.
   - `POST /api/admin/drive/uploads/complete` com `{ sessionId, driveFileId?, replaceMovieId?, trashOldFile? }` → atualiza catálogo (mantendo título e capa na substituição e enviando o arquivo antigo para a lixeira) e retorna `{ success: true, movie, oldFileAction: "trashed" }`.
