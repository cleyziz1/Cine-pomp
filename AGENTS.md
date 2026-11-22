# Cine Pompeia — Regras multiagente

## Objetivo
Manter o Cine Pompeia funcional, seguro, rápido e estável, permitindo desenvolvimento paralelo com Codex e Antigravity no mesmo repositório GitHub.

## Colaboração e sincronização
- Não há comunicação direta em tempo real entre Codex e Antigravity; toda coordenação ocorre de forma assíncrona via Git, GitHub Issues, Pull Requests e comentários de revisão.
- Utilizar Git worktrees isoladas e branches específicas por tarefa (`codex/<tipo>-<escopo>` ou `antigravity/<tipo>-<escopo>`, além de `feat/...`, `fix/...`, `docs/...`).
- Nunca modificar a mesma tarefa simultaneamente sem coordenação nem sobrescrever alterações em andamento do outro agente.
- Consultar `git fetch --all --prune`, o histórico Git recente e PRs abertos antes de começar.
- Registrar decisões técnicas e mudanças de contratos de API entre módulos.
- Criar pull requests para revisão cruzada e incorporar comentários de revisão antes do merge.
- Resolver conflitos Git preservando a lógica funcional dos dois lados e reexecutando a suíte completa de testes após o rebase/merge.
- Não fazer merge na `main` ou deploy de produção sem validação e aprovação humana.

## Responsabilidades preferenciais
- Codex: backend, API, segurança, infraestrutura, CI/CD e testes.
- Antigravity: frontend, UX, players, catálogo e funcionalidades interativas.
- Qualquer agente pode propor correções em outras áreas por meio de pull requests, respeitando contratos compartilhados.

## Arquitetura e integrações reais do Cine Pompeia
- **Frontend (Vercel)**: SPA estática em `public/` (`index.html`, `app.js`, `watch-together.js`, `style.css`, `theme-redesign.css`, `watch-together.css`, `portal.css`), com rewrite/proxy de `/api/*` configurado em `vercel.json`.
- **Backend Dual-Runtime (Cloudflare Workers + Node.js local)**:
  - Produção: `src/worker.js` + `wrangler.jsonc` com Durable Object SQLite `WatchTogetherRoomDO` (salas Watch Together e estado persistido `__CATALOG_STATE__`).
  - Local: `server.js` (Express + Socket.IO).
  - Lógica compartilhada ESM em `src/shared/` (`media-utils.mjs`, `tmdb-catalog-engine.mjs`, `audiovisual-audit.mjs`, `watch-together-providers.mjs`, `watch-together-engine.mjs`).
- **Player nativo e Playlists**: player próprio para vídeos do Google Drive (remux/sidecar AAC-LC para AC-3/DTS/MKV e sprites VTT) e `YouTubePlayerAdapter` via YouTube IFrame Player API com suporte a `VIDEO` e `PLAYLIST` sincronizados em `/assistir-junto`.
- **Catálogo, TMDB e Google Drive**: catálogo base em `drive_catalog.json` / `public/drive_catalog.json`, sincronização de pasta do Drive e identificação automática via TMDB (`TMDB_READ_ACCESS_TOKEN` Bearer prioritário e `TMDB_API_KEY` como alternativa v3) exclusivamente no backend (`/api/admin/tmdb/diagnose`, `/api/admin/movie-identification/*`).
- **Autenticação, tempo real e segurança**: RBAC Admin via token HMAC Bearer (`/api/auth/login`), WebSockets nativos no `WatchTogetherRoomDO` (Cloudflare) e Socket.IO (local).
- **Arquivos sensíveis a conflito**: `npm run build:vercel` (`scripts/prepare-vercel.js`) atualiza `public/env-config.js` (`builtAt`); não incluir alterações acidentais em `public/env-config.js` em PRs não relacionados a build/domínio.
- Preservar Vercel, Cloudflare, TMDB, Google Drive e APIs existentes.
- Validar contratos, autenticação, CORS, variáveis de ambiente e tratamento de erros.
- Nunca expor tokens ou segredos em commits, prompts, código cliente ou logs.

## Qualidade e validação
- Executar antes de abrir PR:
  - `npm run lint`
  - `npm run build:vercel`
  - `npm test`
  - `node scripts/verify-deploy-sync.mjs` (quando aplicável a contratos de deploy)
- Descrever problemas encontrados, arquivos alterados, contratos impactados e evidências reais de validação.
- Não remover código funcional sem justificativa.
- Evitar mudanças amplas e não relacionadas à tarefa.
- Documentar alterações de comportamento público.

## Fluxo
1. Criar tarefa (ou Issue) e worktree/branch isolada a partir de `origin/main`.
2. Inspecionar código, contratos de API e dependências.
3. Implementar mudança delimitada e testes compatíveis.
4. Rodar `npm run lint`, `npm run build:vercel` e `npm test`.
5. Abrir PR descrevendo contratos e evidências.
6. Solicitar revisão cruzada do outro agente no GitHub.
7. Corrigir observações de revisão.
8. Integrar somente após aprovação humana.

## Produção
- A branch `main` é protegida.
- Não executar deploy direto em produção, migrações destrutivas ou alterações de credenciais/secrets sem aprovação explícita.
- Manter plano de rollback para alterações críticas (ex.: tags de backup ou reversão de PR).
