# Runbook de Administração — Cine Pompeia (`docs/ADMIN.md`)

Este guia descreve como configurar, rotacionar e verificar a autenticação administrativa do Cine Pompeia sem expor segredos em código, logs ou commits.

---

## 1. Variáveis Obrigatórias de Administração

Ambos os runtimes (`server.js` local e `src/worker.js` na Cloudflare) operam em modo **fail-closed** (falha fechada) e exigem **ambas** as variáveis preenchidas:

| Nome | Finalidade | Formato Recomendado |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Senha digitada no modal **"🔐 Acesso Administrativo"** | Senha aleatória forte (`≥ 24` caracteres) |
| `ADMIN_TOKEN_SECRET` | Chave HMAC-SHA256 que assina os tokens Bearer de sessão | String hexadecimal aleatória de `64` caracteres (`32 bytes`) |

> **Regra inegociável:** Nunca defina `ADMIN_PASSWORD` ou `ADMIN_TOKEN_SECRET` dentro de `wrangler.jsonc`, `vercel.json`, código-fonte, commits, PRs ou Issues. Em ambientes `ENVIRONMENT="preview"`, o login administrativo permanece desativado intencionalmente.

---

## 2. Por Que Usar `Secrets` (e Não `Vars` Comuns) na Cloudflare

1. **Criptografia e ocultação:** `Secrets` (`secret_text`) são criptografados em repouso na Cloudflare e seus valores nunca aparecem no painel nem em `wrangler secret list` (apenas os nomes).
2. **Sobrevivência entre deploys:** `Secrets` persistem entre deploys do Cloudflare Workers Builds e do Wrangler CLI. Variáveis comuns criadas só no painel podem ser sobrescritas quando `keep_vars` não está ativo — por defesa em profundidade, `wrangler.jsonc` também declara `"keep_vars": true`.

---

## 3. Como Definir ou Trocar a Senha em Produção (Cloudflare Worker)

Autentique o Wrangler na máquina caso necessário (`npx wrangler login`) e execute:

```bash
# 1. Definir ou rotacionar a senha do administrador (digite/cole no prompt interativo; nunca passe na linha de comando)
npx wrangler secret put ADMIN_PASSWORD --name cine-pomp

# 2. Definir ou rotacionar o segredo de assinatura dos tokens (64 caracteres hexadecimais)
npx wrangler secret put ADMIN_TOKEN_SECRET --name cine-pomp
```

> Ao rotacionar `ADMIN_TOKEN_SECRET`, todos os tokens administrativos emitidos anteriormente são invalidados imediatamente.

Para verificar que os nomes estão registrados antes de qualquer deploy manual:

```bash
npm run preflight:secrets
```

---

## 4. Como Configurar o Ambiente Local (`.env`)

Para gerar automaticamente `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` fortes no arquivo `.env` local (ignorado pelo Git) sem imprimir valores no terminal:

```bash
npm run setup:admin
```

Para forçar a rotação dos valores locais em `.env`:

```bash
node scripts/setup-admin.mjs --rotate
```

---

## 5. Como Verificar se a Administração Está Configurada (`/api/health`)

Consulte o endpoint público de saúde (retorna **apenas o booleano** `adminConfigured`, nunca valores):

```bash
curl -s https://cine-pomp.vercel.app/api/health
curl -s https://cine-pomp.cz-santosf.workers.dev/api/health
```

Resposta esperada em produção saudável:
- `"ok": true`
- `"environment": "production"`
- `"adminConfigured": true`

---

## 6. Significado de Cada Mensagem na Tela de Login Administrativo

| Status HTTP | Código (`code`) | Mensagem exibida no Front-end | Significado e Ação |
| --- | --- | --- | --- |
| `401` | `invalid_credentials` | `Senha incorreta.` | Servidor está configurado (`adminConfigured: true`), mas a senha informada não confere com `ADMIN_PASSWORD`. |
| `429` | `rate_limited` | `Muitas tentativas. Aguarde e tente de novo.` | Mais de 8 tentativas malsucedidas no mesmo IP na janela de 15 minutos (`Retry-After` retornado no cabeçalho). |
| `503` | `admin_not_configured` | `Administração não configurada no servidor.` | Falta `ADMIN_PASSWORD` e/ou `ADMIN_TOKEN_SECRET` no servidor (ou ambiente é `preview`). Provisione via `wrangler secret put` ou `npm run setup:admin`. |
| Rede / `5xx` | — | `Não foi possível falar com o servidor.` | Falha de conectividade, DNS, CORS ou erro inesperado de gateway (`5xx`). |
| `401` (rotas `/api/admin/*`) | `unauthorized` | — | Requisição administrativa sem cabeçalho `Authorization: Bearer <token>`, com token expirado ou revogado em `/api/auth/logout`. |

---

## 7. Regra de Deploy de Produção

- **Nunca publique o Worker de produção (`cine-pomp`) a partir de uma branch ou worktree fora da `main`.**
- Deploys de produção ocorrem automaticamente via **Cloudflare Workers Builds** e **Vercel Git** após merge revisado na `main` (ou via workflow `.github/workflows/deploy.yml`, que bloqueia branches diferentes de `refs/heads/main` e executa `scripts/preflight-secrets.mjs`).
- Para testes isolados em Workers remotos, utilize sempre um nome dedicado (`--name cine-pomp-t-<agente>`) com credenciais próprias de teste e remova o Worker temporário ao encerrar.

## Trailers do catálogo

As rotas abaixo exigem a sessão administrativa. A Vercel encaminha as chamadas ao Worker. Configure `YOUTUBE_API_KEY` no ambiente do servidor Node e como secret do Worker que processa o catálogo.

| POST | Corpo JSON | Resultado |
| --- | --- | --- |
| `/api/admin/trailers/lookup` | `{"title":"Avatar","year":2009}` | Retorna `trailerYoutubeId` e `trailerCheckedAt` do filme. HTTP 202 indica busca pendente. |
| `/api/admin/trailers/find/:id` | `{"refresh":true}` | Busca novamente, inclusive após seleção manual. |
| `/api/admin/movies/:id/trailer` | `{"youtubeId":"<ID do vídeo>"}` | Verifica o vídeo e fixa a seleção. |

A lista pública inclui `poster`, `backdrop` e `trailerYoutubeId`. Quando o ID é nulo, o card e o modal exibem a imagem. A data ISO `trailerCheckedAt` registra a última consulta concluída.
