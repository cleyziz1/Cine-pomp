# Ações Pendentes do Proprietário (Owner Actions)

**Mantenedores:** Codex & Antigravity  
**Regra:** Os agentes operam em modo 100% autônomo usando substitutos seguros quando falta credencial externa.

## 1. Autenticação do Wrangler CLI nesta máquina (`wrangler login`) e Chave TMDB opcional no Worker
- **Diagnóstico verificado (`npx wrangler whoami`):** `You are not authenticated. Please run wrangler login.`
- **Substituto ativo usado no incidente Admin (`2026-11-25`):** Conexão oficial autenticada da API Cloudflare (MCP) provisionou diretamente os secrets obrigatórios `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` (`secret_text`) no Worker de produção `cine-pomp`.
- **Passos opcionais para o proprietário (quando desejar):**
  1. Executar `npx wrangler login` no terminal local para usar `npm run preflight:secrets` e `wrangler secret put` diretamente via CLI.
  2. Caso deseje habilitar busca/lote automático do TMDB diretamente na borda do Worker (além do servidor local), cadastrar o token de leitura do TMDB como secret no Worker:
     `npx wrangler secret put TMDB_READ_ACCESS_TOKEN --name cine-pomp`

## 2. Autenticação do Vercel CLI e Vercel Deployment Protection nos Previews (`vercel login`)
- **Diagnóstico verificado (`npx vercel whoami` + Playwright em `vercel-preview`):**
  - `npx vercel whoami` -> `> Logged out. Run vercel login to log in.`
  - Acesso não autenticado ao preview `https://cine-pomp-git-antigravity-feat-filmes-2dc312-cleyziz1s-projects.vercel.app` retorna a página SSO de proteção da Vercel (`<title>Login – Vercel</title>`), bloqueando execução automatizada de Playwright contra URLs de preview `*-cleyziz1s-projects.vercel.app` sem bypass secret. (A produção pública `https://cine-pomp.vercel.app` não possui esse bloqueio.)
- **Passo exato (quando desejar habilitar):**
  1. Executar `npx vercel login` no terminal desta máquina, **ou**
  2. Configurar **Protection Bypass for Automation** (`VERCEL_AUTOMATION_BYPASS_SECRET`) / desativar *Vercel Authentication* para deployments Preview no painel do projeto `cine-pomp` na Vercel.
- **Substituto ativo usado pelos agentes:** Validação do build Vercel pelo status check `Vercel` (`SUCCESS`) no PR + testes remotos de preview na URL pública do Cloudflare Workers Builds (`https://antigravity-feat-filmes-room-20seats-sync-cine-pomp.cz-santosf.workers.dev`) + validação pós-merge em `https://cine-pomp.vercel.app`.

## 3. Pasta isolada e identidade do Drive

1. No Google Cloud Console, habilite Google Drive API e crie uma conta de serviço específica para o Cine Pompeia, sem delegação de domínio.
2. Crie **Cine Pompeia — TESTE**, compartilhe apenas essa pasta com o e-mail da conta como Editor e coloque um vídeo descartável. A identidade do ambiente de teste precisa ficar fora da pasta oficial.
3. Cadastre o JSON como `GOOGLE_SERVICE_ACCOUNT_JSON` no ambiente de teste do Worker com `wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON --name <worker-de-teste>`. Use entrada protegida e nunca inclua o conteúdo no terminal compartilhado, no Git ou em logs.
4. No Node, defina o mesmo secret no `.env` local ignorado pelo Git. Configure `GOOGLE_DRIVE_FOLDER_ID` com o ID da pasta de teste. Valide capacidade e lixeira antes de habilitar escrita em qualquer ambiente.

A exclusão e a restauração no catálogo funcionam na Fase 1 sem configurar o Google. A escrita remota ainda requer liberação da Fase 2 e verificação na pasta isolada.

## 4. Webhook push do Google Drive (opcional, 2026-12-06)

Desde a revisão das entregas de 2026-12-06, `POST /api/drive/webhook` só aceita notificações com o token do canal (`X-Goog-Channel-Token`), no Node e no Worker. Sem o segredo configurado, o webhook responde 401 e o catálogo continua sincronizando pelo cron de 15 minutos, como já acontece hoje.

Para ativar o push (não é obrigatório):
1. Gere um valor aleatório longo e cadastre como secret: `npx wrangler secret put GOOGLE_DRIVE_WEBHOOK_TOKEN --name cine-pomp`.
2. Cadastre `GOOGLE_DRIVE_WEBHOOK_URL` com a URL HTTPS exata terminando em `/api/drive/webhook`.
3. Registre o canal pelo painel ou por `POST /api/drive/watch` no Node. O servidor envia o token ao Google; a URL vinda do corpo da requisição só é aceita se for igual à configurada.
