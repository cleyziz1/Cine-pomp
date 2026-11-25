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

## Infraestrutura para capas verificadas

- `TMDB_READ_ACCESS_TOKEN` deve ser um secret do Worker. A credencial local autorizada já respondeu ao TMDB. Cadastre primeiro no ambiente de teste isolado. A ausência em produção foi confirmada pela lista de bindings. O comando `wrangler secret put` publica imediatamente a versão do Worker. Use o fluxo de versão com secret para preparar a revisão e publique após os três ambientes passarem. Introduza o valor por entrada segura ou pelo painel. [Secrets e versões do Worker](https://developers.cloudflare.com/workers/configuration/secrets/)
- O código aceita `CINE_POSTERS` como binding de um bucket R2 privado. A Cloudflare informou que o R2 está desativado na conta. Habilitação e eventual faturamento exigem autorização do mantenedor. Use buckets separados para teste e produção e nenhuma configuração pública do bucket. As rotas públicas servem apenas `posters/<hash>`. Sem binding, o TMDB ainda pode fornecer imagem com URL externa validada. No Node, use `CINE_POSTER_DIRECTORY` em diretório gravável fora dos arquivos versionados.
- Crie ou ofereça um Worker de teste dedicado com `ENVIRONMENT=test`, `CINE_COVER_TEST_DATA=1`, `RELEASE_SHA`, estado e assets sintéticos e credencial administrativa própria. Configure o preview da Vercel para esse Worker usando o procedimento do PR #37. Disponibilize uma pasta de teste do Google Drive para a aceitação de sincronização real. O Drive oficial fica fora dessas validações.
- A opção `CINE_PUBLIC_DRIVE_THUMBNAILS=1` exige armazenamento próprio e usa somente uma miniatura acessível publicamente. A miniatura fica em revisão. Com uma autorização de uso compatível com a licença, `CINE_OMDB_ARTWORK_ALLOWED=1` e `OMDB_API_KEY` habilitam o fallback. A API de pôsteres do OMDb exige patronato. A integração usa o campo de imagem da resposta de metadados e opera apenas em títulos com ano e título exatos. [OMDb](https://www.omdbapi.com/)
- A atribuição existente do TMDB no frontend e os créditos de cada fonte devem acompanhar a publicação. A Apple restringe as capas da sua API à promoção do conteúdo da loja. O fallback de iTunes para o catálogo permanece desativado. [Termos da Apple](https://performance-partners.apple.com/search-api) · [Atribuição TMDB](https://developer.themoviedb.org/docs/faq)
