# Relatório de Testes UX & E2E — Sala de Filmes (`docs/TEST_REPORT_UX.md`)

**Data:** 2026-11-24  
**Responsável:** Antigravity (`public/`, `tests/e2e/`)  
**Suíte:** Playwright (`tests/e2e/cinema-room.spec.mjs`, `tests/e2e/autoplay-blocked.spec.mjs`, `tests/e2e/cross-browser.spec.mjs`)

## 1. Matriz Critério × Ambiente (Estado Atual Pré-Merge)

| Critério | `local` (`PORT=3200`, 2 rodadas seguidas) | `cf-test` (Preview Branch / Wrangler) | `vercel-preview` (Preview PR) | `cf-prod` (Pós-merge) | `vercel-prod` (Pós-merge) |
| --- | --- | --- | --- | --- | --- |
| **AC1** (20 poltronas + 21º sala cheia) | **PASSOU** (`20/20` lugares `A1..D5`, 21º recusado) | **BLOQUEADO** (depende de PR #29 + transporte DO no Worker) | **BLOQUEADO** (depende de PR #29 + Worker de teste) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC2** (`clientId` no reload + `session_replaced`) | **PASSOU** (mesmo assento `7`/`B3`, contador `2`, 2ª aba aciona banner) | **BLOQUEADO** (depende de transporte de sala no Worker) | **BLOQUEADO** (depende de Worker de teste) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC3** (liberação após carência 20 s) | **PASSOU** (`20.134 ms` R1 / `20.105 ms` R2, 0 fantasmas) | **BLOQUEADO** (depende de transporte de sala no Worker) | **BLOQUEADO** (depende de Worker de teste) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC4** (entrantes +8s e +40s 4G/CPU 4x `< 1 s`) | **PASSOU** (tempo até tocar `1,37 s`/`1,26 s`; p95 `0,078 s`/`0,095 s`; +40s 4G `0,244 s`/`0,194 s`; autoplay bloqueado `0,065 s`/`0,095 s`) | **BLOQUEADO** (depende de transporte de sala no Worker) | **BLOQUEADO** (depende de Worker de teste) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC5** (`Sincronizar com o Anfitrião` ±30 s) | **PASSOU** (`0,075 s` R1 / `0,066 s` R2 após seek de -30 s) | **BLOQUEADO** (depende de `request_sync` no Worker) | **BLOQUEADO** (depende de Worker de teste) | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC6** (`room_notice` fade + remoção DOM + chat `textContent`) | **PASSOU** (removido em `4.394 ms` R1 / `4.367 ms` R2; Firefox `4.466 ms`; WebKit `4.416 ms`; XSS bloqueado) | EM VALIDAÇÃO NO PREVIEW | EM VALIDAÇÃO NO PREVIEW | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC7** (reações anfitrião/convidado normal + fullscreen) | **PASSOU** (`opacity > 0.1`, `position: fixed` dentro de `#screenWrapper`, pool de 30) | EM VALIDAÇÃO NO PREVIEW | EM VALIDAÇÃO NO PREVIEW | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC8** (sem PWA, `getAppManifest` vazio, 0 SW, `/sw.js` 404) | **PASSOU** (`manifestUrl: ""`, `swCount: 0`, `/sw.js -> 404`) | EM VALIDAÇÃO NO PREVIEW | EM VALIDAÇÃO NO PREVIEW | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC9** (higiene do código cliente + dissuasão na sala; ofuscação em `dist/` do Codex) | **PASSOU no front** (0 `console.*`, 0 comentários, 0 sourcemaps, 0 segredos; minificação/ofuscação em `dist/` pendente do Codex) | EM VALIDAÇÃO NO PREVIEW | EM VALIDAÇÃO NO PREVIEW | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC10** (regressão `/assistir-junto` YouTube 2 clientes) | **PASSOU** (`WT-D4G4RZ` R1 / `WT-VCAF42` R2, `2/12` sincronizados) | EM VALIDAÇÃO NO PREVIEW | EM VALIDAÇÃO NO PREVIEW | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC11** (29/29 capas 200 `image/*`, Range 206, áudio decodificado) | **PASSOU** (`29/29` capas 200, Range `206`, `audioDecodedBytes`: `31.284` R1 / `30.721` R2) | EM VALIDAÇÃO NO PREVIEW | EM VALIDAÇÃO NO PREVIEW | AGUARDANDO MERGE | AGUARDANDO MERGE |
| **AC12** (20 sockets, 0 duplicatas, p95 `< 500 ms`) | **PASSOU** (`95/95` eventos sem duplicatas, p95 `24 ms` R1 / `4 ms` R2) | **BLOQUEADO** (depende de transporte de sala no Worker) | **BLOQUEADO** (depende de Worker de teste) | AGUARDANDO MERGE | AGUARDANDO MERGE |

## 2. Ciclos de Diagnóstico e Correção Executados
1. **Ciclo 1 (Localhost `PORT=3200`)**:
   - **Falha A detectada**: `page.reload()` em `/filmes?room=TESTE-...` permanecia no catálogo quando o reload disparava antes do evento `connect` do Socket.IO (`socket.on('connect')` passava `navigateToCinema = false`).
   - **Correção A**: preservada a flag `pendingCinemaNavigation` em `activeRoomCredentials` e ativada a navegação para `cinema` ao receber o ACK de reconexão inicial.
   - **Falha B detectada**: no projeto `chrome-autoplay-blocked` (sem `--autoplay-policy=no-user-gesture-required`), o fallback mudo disparava o evento `playing` do `<video>`, que ocultava prematuramente o botão `"▶ Entrar na sessão"`.
   - **Correção B**: adicionada guarda `waitingForUserAutoplayGesture` que mantém `"▶ Entrar na sessão"` visível até o clique explícito do usuário.
2. **Ciclo 2 (Localhost `PORT=3200` — 2 rodadas completas consecutivas)**:
   - Rodada 1/2: **9/9 testes aprovados** (`Chrome`, `Chrome Autoplay Blocked`, `Firefox 159`, `WebKit 27.2 Mobile 390×844`).
   - Rodada 2/2: **9/9 testes aprovados** (zero instabilidade/flakes).
