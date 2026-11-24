# Relatório de Testes UX & E2E — Sala de Filmes (`docs/TEST_REPORT_UX.md`)

**Data:** 2026-11-24  
**Responsável:** Antigravity (`public/`, `tests/e2e/`)  
**Suíte:** Playwright (`tests/e2e/cinema-room.spec.mjs`, `tests/e2e/autoplay-blocked.spec.mjs`, `tests/e2e/cross-browser.spec.mjs`)

## 1. Matriz Critério × Ambiente (Estado Atual Pré-Merge)

| Critério | `local` (`PORT=3200`, 2 rodadas seguidas) | `cf-test` (`antigravity-...workers.dev`, 2 rodadas) | `vercel-preview` (`*-cleyziz1s-projects.vercel.app`, 2 rodadas) | `cf-prod` (Pós-merge) | `vercel-prod` (Pós-merge) |
| --- | --- | --- | --- | --- | --- |
| **AC1** (20 poltronas + 21º sala cheia) | **PASSOU** (`20/20` lugares `A1..D5`, 21º recusado; UI 20 lugares tbm validada em Firefox/WebKit no `cf-test`) | **BLOQUEADO** multi-cliente (aguarda transporte WS `/api/rooms/:roomId/ws` em `src/worker.js`, PR #29) | **BLOQUEADO** (Vercel Deployment Protection SSO `Login – Vercel` sem `vercel login` local) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC2** (`clientId` no reload + `session_replaced`) | **PASSOU** (mesmo assento `7`/`B3`, contador `2`, 2ª aba aciona banner) | **PASSOU** persistência local/reload em Firefox e WebKit (`cp_client_id` UUID + poltrona `B2`); `session_replaced` multi-aba aguarda WS no Worker | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC3** (liberação após carência 20 s) | **PASSOU** (`20.134 ms` R1 / `20.105 ms` R2, 0 fantasmas) | **BLOQUEADO** (depende de transporte WS da sala de filmes em `src/worker.js`) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC4** (entrantes +8s e +40s 4G/CPU 4x `< 1 s`) | **PASSOU** (tempo até tocar `1,37 s`/`1,26 s`; p95 `0,078 s`/`0,095 s`; +40s 4G `0,244 s`/`0,194 s`; autoplay bloqueado `0,065 s`/`0,095 s`) | **BLOQUEADO** (depende de transporte WS da sala de filmes em `src/worker.js`) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC5** (`Sincronizar com o Anfitrião` ±30 s) | **PASSOU** (`0,075 s` R1 / `0,066 s` R2 após seek de -30 s) | **BLOQUEADO** (depende de `request_sync` via WS em `src/worker.js`) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC6** (`room_notice` fade + remoção DOM + chat `textContent`) | **PASSOU** (removido em `4.394 ms` R1 / `4.367 ms` R2; Firefox `4.466 ms`; WebKit `4.416 ms`; XSS bloqueado) | **PASSOU** no front (`Firefox`: removido em `4.477 ms`, `WebKit` mobile: `4.455 ms`) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC7** (reações anfitrião/convidado normal + fullscreen) | **PASSOU** (`opacity > 0.1`, `position: fixed` dentro de `#screenWrapper`, pool de 30) | **PASSOU** renderização local (`Firefox` e `WebKit`); broadcast multi-cliente aguarda WS no Worker | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC8** (sem PWA, `getAppManifest` vazio, 0 SW, `/sw.js` 404) | **PASSOU** (`manifestUrl: ""`, `swCount: 0`, `/sw.js -> 404`) | **BLOQUEADO em `/sw.js` 404** (`manifestLinks: 0`, `swCount: 0`, `getAppManifest` vazio, porém `wrangler.jsonc` SPA fallback devolve `200 text/html` em `/sw.js`; pedido registrado em `docs/BACKEND_REQUESTS.md`) | **BLOQUEADO** (página `Login – Vercel` injeta `<link rel="manifest">` da própria Vercel) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC9** (higiene do código cliente + dissuasão na sala; ofuscação em `dist/` do Codex) | **PASSOU no front** (0 `console.*`, 0 comentários, 0 sourcemaps, 0 segredos; minificação/ofuscação em `dist/` pendente do Codex) | **PASSOU no front** (bundle limpo servido pelo Worker preview; minificação em `dist/` pendente do Codex) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC10** (regressão `/assistir-junto` YouTube 2 clientes) | **PASSOU** (`WT-D4G4RZ` R1 / `WT-VCAF42` R2, `2/12` sincronizados) | **PASSOU** 2 rodadas seguidas (`WT-6TMBK2` R1 e `WT-B2V3P9` R2, `2/12` sincronizados via Durable Object) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC11** (29/29 capas 200 `image/*`, Range 206, áudio decodificado) | **PASSOU** (`29/29` capas 200, Range `206`, `audioDecodedBytes`: `31.284` R1 / `30.721` R2) | **BLOQUEADO no catálogo bruto** (`1CRYwyIIbYagl2OoLmnDXCpF3o-HwNPRG` aponta para `/media_cache/.../poster_fallback.jpg` ausente que cai no SPA `200 text/html` até merge do PR #27 do Codex; UI resolve via `poster-renderer.js`) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC12** (20 sockets, 0 duplicatas, p95 `< 500 ms`) | **PASSOU** (`95/95` eventos sem duplicatas, p95 `24 ms` R1 / `4 ms` R2) | **BLOQUEADO** (depende de transporte WS da sala de filmes em `src/worker.js`) | **BLOQUEADO** (Vercel SSO `Login – Vercel`) | AGUARDANDO MERGE | AGUARDANDO MERGE |

## 2. Ciclos de Diagnóstico e Correção Executados
1. **Ciclo 1 (Localhost `PORT=3200`)**:
   - **Falha A detectada**: `page.reload()` em `/filmes?room=TESTE-...` permanecia no catálogo quando o reload disparava antes do evento `connect` do Socket.IO (`socket.on('connect')` passava `navigateToCinema = false`).
   - **Correção A**: preservada a flag `pendingCinemaNavigation` em `activeRoomCredentials` e ativada a navegação para `cinema` ao receber o ACK de reconexão inicial.
   - **Falha B detectada**: no projeto `chrome-autoplay-blocked` (sem `--autoplay-policy=no-user-gesture-required`), o fallback mudo disparava o evento `playing` do `<video>`, que ocultava prematuramente o botão `"▶ Entrar na sessão"`.
   - **Correção B**: adicionada guarda `waitingForUserAutoplayGesture` que mantém `"▶ Entrar na sessão"` visível até o clique explícito do usuário.
2. **Ciclo 2 (Localhost `PORT=3200` — 2 rodadas completas consecutivas)**:
   - Rodada 1/2: **9/9 testes aprovados** (`Chrome`, `Chrome Autoplay Blocked`, `Firefox 159`, `WebKit 27.2 Mobile 390×844`).
   - Rodada 2/2: **9/9 testes aprovados** (zero instabilidade/flakes).
3. **Ciclo 3 (Previews Remotos `cf-test` e `vercel-preview` — 2 rodadas cada)**:
   - `cf-test` (`https://antigravity-feat-filmes-room-20seats-sync-cine-pomp.cz-santosf.workers.dev`):
     - **Aprovados em 2 rodadas**: `AC10` Watch Together (`WT-6TMBK2` e `WT-B2V3P9`, `2/12` sincronizados) e `Cross-Browser` (`Firefox` e `WebKit` mobile 390×844: 0 manifest/0 SW, 20 poltronas, `cp_client_id` UUID no reload, `room_notice` removido do DOM em `4.477 ms` / `4.455 ms`, reações flutuantes).
     - **Achados de back-end/infra documentados em `docs/BACKEND_REQUESTS.md`**: `wrangler.jsonc` usa `"not_found_handling": "single-page-application"`, então `GET /sw.js` e o fallback ausente `/media_cache/1CRYwyIIbYagl2OoLmnDXCpF3o-HwNPRG/poster_fallback.jpg` devolvem `200 text/html` até `src/worker.js` responder `404` explícito (e até o merge do PR #27 do Codex corrigir o catálogo); salas multi-cliente aguardam o endpoint WS `/api/rooms/:roomId/ws` em `src/worker.js` (PR #29).
   - `vercel-preview` (`https://cine-pomp-git-antigravity-feat-filmes-2dc312-cleyziz1s-projects.vercel.app`):
     - **Bloqueio externo documentado em `docs/OWNER_ACTIONS.md`**: URLs de preview `*-cleyziz1s-projects.vercel.app` têm *Vercel Deployment Protection* ativo (`<title>Login – Vercel</title>`) e o `vercel` CLI local está deslogado (`npx vercel whoami -> Logged out`). Build validado via check `Vercel: SUCCESS` no PR #30.
