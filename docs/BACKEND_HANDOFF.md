# Backend Handoff — Antigravity -> Codex

**Data:** 2026-11-23  
**Objetivo:** Registrar todos os arquivos e responsabilidades de back-end anteriormente criados ou alterados pelo Antigravity para que o Codex assuma integralmente a manutenção do servidor, Worker, APIs e persistência. A partir desta data, o Antigravity edita exclusivamente o front-end (`/src/frontend`, estilos, componentes, hooks, mocks e docs de contrato).

## Arquivos de Back-end / Shared entregues ao Codex

| Arquivo | O que foi implementado anteriormente pelo Antigravity | Estado atual |
| :--- | :--- | :--- |
| `server.js` | Rotas Express do catálogo Drive, streaming HTTP 206, Socket.IO `/watch-together` e salas de cinema. | Estável em `main` (`ae2c046`); testes passando. |
| `src/worker.js` | Cloudflare Worker + `WatchTogetherRoomDO` (Durable Objects com SQLite), CORS allowlist, `/api/health`, `/api/watch-together/*`, `/api/drive/catalog`, `/api/admin/tmdb/*`. | Estável em `main` (`ae2c046`); `Workers Builds` verde. |
| `src/shared/watch-together-engine.mjs` | Motor autoritativo de salas (`WatchTogetherManager`), reconciliação de participantes por `clientSessionId`, `pruneStaleParticipants`, fila compartilhada e controle de versão. | Estável em `main` (`ae2c046`); integrado com PRs do Codex. |
| `src/shared/watch-together-providers.mjs` | Parser/validador de URLs YouTube/Vimeo/Dailymotion/MP4/HLS, oEmbed e resolução de playlists. | Estável em `main` (`ae2c046`). |
| `src/shared/tmdb-catalog-engine.mjs` | Normalização de títulos, autenticação Bearer `TMDB_READ_ACCESS_TOKEN`, busca de capas `pt-BR` com retry 429 e diagnóstico `/api/admin/tmdb/diagnose`. | Estável em `main` (`ae2c046`). |
| `src/shared/audiovisual-audit.mjs` | Fila de auditoria audiovisual de catálogo (idempotência, backoff, DLQ) e validação de thumbnails temporais. | Estável em `main` (`ae2c046`). |
| `src/shared/media-utils.mjs` | Parse de `Range` HTTP 206, patch EBML de cabeçalho para faixas AC-3/E-AC-3 e utilitários de segurança. | Estável em `main` (`ae2c046`). |
| `src/shared/audio-track-utils.mjs` | Helpers puros de priorização de faixa `pt-BR` e validação contra inventário (também reutilizável no front-end). | Estável em `main` (`ae2c046`). |

## Observações para o Codex
- Nenhuma credencial ou segredo foi commitado; `TMDB_READ_ACCESS_TOKEN` e `ADMIN_PASSWORD` devem permanecer exclusivamente em variáveis de ambiente / Secrets da Cloudflare e Vercel.
- A suíte atual possui **63 testes** (`npm test`) passando em `main`.
