# Relatório de Incidente — Acesso Administrativo Indisponível em Produção (`docs/ADMIN_INCIDENT.md`)

**Data do diagnóstico:** 2026-11-25  
**Agente responsável:** Antigravity (`[antigravity] FIX-MAIN assumido: acesso admin`)  
**Severidade:** Crítica (bloqueio total de login administrativo em produção)

---

## 1. Sintoma Confirmado

Ao abrir o modal **"🔐 Acesso Administrativo"** em `https://cine-pomp.vercel.app/filmes`, digitar qualquer senha e clicar em **"Entrar como Administrador"**, a interface exibia:

> `Administração indisponível.`

Reprodução direta (1 tentativa única por endpoint, sem acionar rate-limit):
- `POST https://cine-pomp.cz-santosf.workers.dev/api/auth/login` (`{"password":"teste-invalido"}`) → **HTTP `503`** `{"error":"Administração indisponível."}` (`Access-Control-Allow-Origin: https://cine-pomp.vercel.app`).
- `POST https://cine-pomp.vercel.app/api/auth/login` (`{"password":"teste-invalido"}`) → **HTTP `503`** `{"error":"Administração indisponível."}`.
- Navegador (Playwright Chromium em `https://cine-pomp.vercel.app/filmes`): `POST /api/auth/login` retornou `503`, zero erros de CSP ou CORS no console, e `#adminLoginError` renderizou literalmente `data.error` (`"Administração indisponível."`).

---

## 2. Linha do Tempo (Fatos Verificados)

| Data / Hora | Evento / Commit / Deploy | Evidência Técnica |
| --- | --- | --- |
| **2026-11-08 22:17Z** | Criação do Worker `cine-pomp` na conta Cloudflare (`7f7808048bf7169cef207e25af01bbfb`). | API Cloudflare `GET /workers/scripts`: `id: "cine-pomp"`. |
| **2026-11-14 16:11 -03:00** | Commit `ca1acaf` (`feat: RBAC admin auth...`) introduz autenticação administrativa em `server.js` e `src/worker.js` com uma **senha padrão literal embutida no código** quando `ADMIN_PASSWORD` não estava definida no ambiente. | Por isso o login funcionava em produção mesmo sem nenhum secret configurado no Worker (`secrets: []`). |
| **2026-11-22 20:24 -03:00** | Commit `90bfd92` (`fix(release): assign deployment ownership and isolate Worker previews`, branch `codex/audit-agents-md`) remove a senha padrão literal de `server.js:195` e `src/worker.js:295-296` e adiciona `if (!getAdminPassword(env)) return jsonResponse({ error: 'Administração indisponível.' }, 503);` em `src/worker.js:1847` e `if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Administração indisponível.' });` em `server.js:268`. | `git log --all -S"Administração indisponível" --oneline` → `90bfd92`. |
| **2026-11-23 15:16Z** | Merge do **PR #15** (`Codex/vercel OIDC check`), que incluiu `90bfd92` na branch `main` e disparou publicação automática pelo Cloudflare Workers Builds sem que `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` tivessem sido provisionados como secrets no Worker `cine-pomp`. | `gh api repos/cleyziz1/Cine-pomp/commits/90bfd92/pulls` → PR #15 (`merged_at: 2026-11-23T15:16:04Z`). |
| **2026-11-24 23:54Z** | Último deploy de produção (`version 39`, `f12becaf-ec1d-4edd-94c1-223c23f84d53`) a partir do SHA `9ab2482` (`main`). | API Cloudflare `GET /workers/scripts/cine-pomp/secrets` → `[]`; bindings ativos: apenas `ASSETS`, `ENVIRONMENT` (`"production"`) e `WATCH_TOGETHER_ROOMS`. |
| **2026-11-25 08:34 -03:00** | Diagnóstico confirma `503 {"error":"Administração indisponível."}` na Vercel e no Worker, `secrets: []` na Cloudflare e ausência de `ADMIN_PASSWORD`/`ADMIN_TOKEN_SECRET` no `.env` local (que continha apenas `PORT`, `TMDB_API_KEY` e `TMDB_READ_ACCESS_TOKEN`). | Inspeção via Cloudflare API + `server.js` + `src/worker.js` + Playwright. |

---

## 3. Avaliação Ordenada das Hipóteses (H1–H7)

1. **H1 (Faltam `ADMIN_PASSWORD` e/ou `ADMIN_TOKEN_SECRET` no Worker de produção) — CONFIRMADA:**
   - `GET /accounts/.../workers/scripts/cine-pomp/secrets` retornou `[]` (nenhum secret vinculado ao script `cine-pomp`) e `GET .../settings` mostrou apenas `ASSETS`, `ENVIRONMENT` e `WATCH_TOGETHER_ROOMS`. Sem `ADMIN_PASSWORD`, `getAdminPassword(env)` retorna `""` e `src/worker.js:1847` devolve `503 {"error":"Administração indisponível."}`.
2. **H2 (Um `wrangler deploy` apagou variáveis que só existiam no painel) — DESCARTADA COMO CAUSA PRIMÁRIA, MAS RISCO PREVENTIVO CONFIRMADO:**
   - A forense Git comprova que antes de `90bfd92` a autenticação funcionava devido ao fallback literal no código-fonte, não por variáveis no painel. Entretanto, `wrangler.jsonc` não possuía `"keep_vars": true`, o que apagaria variáveis `plain_text` criadas manualmente no painel em futuros deploys (razão pela qual segredos devem ser sempre `secret_text` + `keep_vars: true`).
3. **H3 (O código mudou: fallback removido e login passou a falhar fechado antes do provisionamento dos segredos) — CONFIRMADA:**
   - O commit `90bfd92` (integrado via PR #15 em `2026-11-23T15:16:04Z`) endureceu corretamente `server.js` e `src/worker.js` para falhar fechado (`503`) sem senha padrão embutida, porém os secrets `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` ainda não haviam sido provisionados no Worker `cine-pomp`. Observação adicional: diferentemente da premissa inicial, `server.js:195` e `server.js:268` na `main` atual **também** já não têm fallback e contêm a mesma string `"Administração indisponível."`.
4. **H4 (Worker publicado da branch/worktree errada ou com outro nome/ambiente) — DESCARTADA:**
   - Só existe um script de produção na conta (`cine-pomp`), idêntico ao destino em `vercel.json` (`https://cine-pomp.cz-santosf.workers.dev/api/:path*`), rodando a versão 39 publicada a partir da `main` (`environment: "production"`).
5. **H5 (Rewrite Vercel→Worker quebrado, CSP, CORS ou domínio mudado) — DESCARTADA:**
   - O rewrite `/api/:path*` entregou a requisição ao Worker e devolveu `503` com `Access-Control-Allow-Origin: https://cine-pomp.vercel.app` sem nenhum bloqueio de CSP ou erro de rede.
6. **H6 (Front mudou endpoint/campo ou tratamento de resposta) — PARCIAL (UX DE MENSAGENS):**
   - `public/app.js:811-832` continuou enviando `POST /api/auth/login` com `{ password }`, mas exibia diretamente `data.error` (`"Administração indisponível."`) para `503` e mensagem crua de exceção para falhas de rede, sem diferenciar explicitamente `401`, `429`, `503 admin_not_configured` e falha de comunicação/`5xx`.
7. **H7 (Rate limit por IP) — DESCARTADA:**
   - A checagem de configuração ocorre antes de `checkLoginRateLimit(clientIp)` e retornou `503` (não `429`) na primeira tentativa.

---

## 4. Causa Raiz Consolidada

Combinação direta de **H3 + H1**: o commit `90bfd92` (integrado na `main` pelo PR #15 em `2026-11-23`) removeu a senha padrão embutida e ativou falha fechada (`HTTP 503 "Administração indisponível."`) em `src/worker.js` e `server.js` antes de os segredos `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` serem provisionados no Worker de produção `cine-pomp` (`secrets: []`). Adicionalmente, a senha padrão anterior ficou registrada no histórico Git (commits anteriores a `90bfd92` e fixtures de teste) e não deve ser reutilizada.

---

## 5. Plano de Ação e Prevenção Aplicado

1. **Provisionamento imediato de segredos (`secret_text`)** no Worker `cine-pomp` (`ADMIN_PASSWORD` aleatória forte ≥ 24 caracteres e `ADMIN_TOKEN_SECRET` de 64 hex) via API oficial da Cloudflare autenticada, sem gravar valores em disco, logs, commits, PRs ou Issues.
2. **Padronização de contrato e mensagens claras** em `src/worker.js`, `server.js` e `public/app.js`:
   - Exigência explícita de `ADMIN_PASSWORD` **e** `ADMIN_TOKEN_SECRET` (`503` `{ error: "Administração não configurada no servidor.", code: "admin_not_configured" }`).
   - `401` → `"Senha incorreta."` no login e `401` em rotas administrativas sem token válido; `429` → `"Muitas tentativas. Aguarde e tente de novo."`; erro de rede/`5xx` → `"Não foi possível falar com o servidor."`.
   - `GET /api/health` expondo `adminConfigured: true|false` (apenas booleano).
   - Remoção do literal histórico das fixtures de teste.
3. **Prevenção permanente**: `keep_vars: true` em `wrangler.jsonc`, script `scripts/preflight-secrets.mjs` integrado ao fluxo de deploy, comando local `npm run setup:admin`, suíte automatizada nos dois runtimes em CI e runbook em `docs/ADMIN.md`.
