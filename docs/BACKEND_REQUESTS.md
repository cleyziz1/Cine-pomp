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
