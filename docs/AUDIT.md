# Auditoria da Sala de Filmes — Etapa 0 (Front-end)

**Data:** 2026-11-24  
**Agente:** Antigravity (`public/`, `tests/e2e/`)  
**Base auditada:** `origin/main` (`f64002b`)

## 1. Tratamento atual de `join_room` e `room_state`
- **Sem `clientId` persistente:** `mySocketId` é iniciado com ID aleatório volátil (`'user_' + Math.random()...` em `public/app.js:29`); `join_room` (`public/app.js:948` e `5438`) não envia `clientId` (`crypto.randomUUID()`) e não lê `myPublicId`, `resumed` nem `serverNow` do ACK.
- **Entrada prematura antes de confirmação:** `switchMainView('catalog')` (`public/app.js:1083`) chama `ensureDefaultCinemaSession()`, emitindo `join_room` em `SALA-POMPEIA` com nome `"Visitante"` antes de o usuário confirmar apelido/entrada.
- **Reconexão quebrada e sem `session_replaced`:** `window.io({ reconnectionAttempts: 2, timeout: 1500 })` (`public/app.js:17-20`) desiste após 2 tentativas e um timer de `900 ms` (`public/app.js:941`) força fallback para `startServerlessP2PRoom` (sala local isolada). Não há handler de `connect` para re-emitir `join_room` na reconexão nem listener de `session_replaced`.
- **`applyRoomState` incompleto para entrantes tardios:** `applyRoomState` (`public/app.js:5533-5572`) usa fallback externo quebrado `placehold.co` em `currentMoviePoster` (`public/app.js:5541`) e chama `updatePlayerMedia(state.media, state.playback)`, que retorna cedo quando `signature === lastLoadedMediaSignature` (`public/app.js:4444`), descartando `state.playback` em snapshots `room_state` subsequentes.

## 2. Como o cliente aplica `playback_sync` e `playback_heartbeat` hoje (medição pré-alteração)
- **`playback_sync` (`public/app.js:1233-1241`):** ignora `data.serverTimestamp` do servidor (sobrescrevendo com `Date.now()` local sem `clockOffset`), ignora `stateVersion` e aplica `applyPlaybackToNativeVideo` inclusive no próprio anfitrião.
- **`playback_heartbeat` (`public/app.js:1242-1254`):** não descarta pacotes com mais de `6 s` de idade, não verifica `stateVersion` e calcula `drift = Math.abs(nativeVideo.currentTime - data.currentTime)` sem avançar `(nowServer() - serverTimestamp)`.
- **`applyPlaybackToNativeVideo` (`public/app.js:4687-4721`):**
  - Usa `Date.now()` local sem calibração `clock_ping` e limita `lagSec < 10` (`linha 4694`), zerando a compensação de tempo se o filme iniciou há mais de 10 s.
  - Atribui `nativeVideo.currentTime = targetTime` imediatamente mesmo antes de `loadedmetadata` (`readyState === 0`), causando falha silenciosa de seek no entrante tardio.
  - Não possui laço contínuo de `1 s` nos convidados, nem histerese `< 0,25 s`, nem ajuste proporcional de `playbackRate` (`1 ± 0,05`) entre `0,25 s` e `1,5 s`.
- **`host_time_heartbeat` (`public/app.js:5588-5604`):** envia apenas quando `!nativeVideo.paused`, não informa `isBuffering` e não valida se há mídia efetivamente carregada na aba (`readyState >= 1`).
- **Botão `#resyncMeBtn` (`public/app.js:5708-5711`):** reaplica apenas o `roomState.playback` local antigo, sem emitir `request_sync` ao servidor nem mostrar estado `"Sincronizando…"` / `"Sincronizado"` e atraso em segundos.

## 3. Ocorrências de `12` poltronas e `6` lugares por fileira (`A`/`B`) fixos
- `public/index.html`: `linha 50` (`12 POLTRONAS`), `linha 437` (`1/12`), `linha 565` (`até 12 amigos`), `linha 623` (`todos os 12 amigos`), `linhas 835-859` (`Plateia da Sala (12 Poltronas Numeradas)` + containers fixos `#seatRowA` / `#seatRowB`).
- `public/app.js`: `linha 896` (`num < 12`), `linhas 1276, 1283, 1331` (`idx < 12` e `idx < 6 ? A : B`), `linhas 1371, 1380, 1382, 1393, 1487` (`Array(12)`, `maxSeats: 12`, `A/B`), `linhas 5469, 5505-5506` (`seats.slice(0, 6)` e `seats.slice(6, 12)`), `linha 5807` (`seatIndex % 6`).
- `public/style.css`: `linha 1250` (`/* 12 Poltronas */`) e `linha 1272` (`grid-template-columns: repeat(6, minmax(84px, 115px))`).

## 4. Handler de `seat_reaction` (causa raiz do anfitrião não ver direito)
- `spawnFloatingReaction` (`public/app.js:5804-5813`) + `#screenReactionsLayer` (`public/index.html:810`, `public/style.css:1190-1212`):
  1. `z-index: 28` fica abaixo dos banners/overlays do player (`#nativeAudioDiagBanner` `29`, `#nativeErrorBanner` `30`, `#unmuteSyncBanner` `40`, `#nativeSourcesDrawer`).
  2. `position: absolute` preso ao `.screen-stage` (`overflow: hidden` em `public/theme-redesign.css:680`) e coluna calculada por `seatIndex % 6` em vez de `position: fixed` com `getBoundingClientRect()` real da poltrona (`.cinema-seat`).
  3. Uso de `innerHTML` sem pool/reaproveitamento de 30 elementos e rate-limit antigo (`320 ms` / `6 em 4 s` em vez de `5/s`).

## 5. Manifest PWA e Service Worker
- `public/index.html:16`: `<link rel="manifest" href="/manifest.webmanifest" />` expõe o manifesto ao navegador e habilita o ícone/prompt de instalação PWA no Chrome.
- `public/sw.js` e `public/manifest.webmanifest` presentes em `public/` (`scripts/prepare-vercel.js:27` e `tests/regression.streaming-5.0.test.mjs:574` ainda exigem `public/manifest.webmanifest` no disco — remoção solicitada ao Codex em `docs/BACKEND_REQUESTS.md`).
- `public/app.js:3-10`: desregistra service workers, mas ainda não limpa `caches.keys()`.
