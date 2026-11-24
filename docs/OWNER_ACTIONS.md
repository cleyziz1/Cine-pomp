# Ações Pendentes do Proprietário (Owner Actions)

**Mantenedores:** Codex & Antigravity  
**Regra:** Os agentes operam em modo 100% autônomo usando substitutos seguros quando falta credencial externa.

## 1. Autenticação do Wrangler CLI nesta máquina (`wrangler login`)
- **Diagnóstico verificado (`npx wrangler whoami`):** `You are not authenticated. Please run wrangler login.`
- **Impacto:** Impede `wrangler deploy --name cine-pomp-t-antigravity` diretamente da CLI local para criar um Worker de teste remoto separado antes do merge.
- **Passo exato (quando desejar habilitar):** Executar `npx wrangler login` no terminal desta máquina (ou configurar `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` nos Secrets do GitHub Actions).
- **Substituto ativo usado pelos agentes:** Simulação local via `wrangler dev` + previews automáticos do GitHub/Cloudflare Workers Builds nas branches de PR.

## 2. Autenticação do Vercel CLI e Vercel Deployment Protection nos Previews (`vercel login`)
- **Diagnóstico verificado (`npx vercel whoami` + Playwright em `vercel-preview`):**
  - `npx vercel whoami` -> `> Logged out. Run vercel login to log in.`
  - Acesso não autenticado ao preview `https://cine-pomp-git-antigravity-feat-filmes-2dc312-cleyziz1s-projects.vercel.app` retorna a página SSO de proteção da Vercel (`<title>Login – Vercel</title>`), bloqueando execução automatizada de Playwright contra URLs de preview `*-cleyziz1s-projects.vercel.app` sem bypass secret. (A produção pública `https://cine-pomp.vercel.app` não possui esse bloqueio.)
- **Passo exato (quando desejar habilitar):**
  1. Executar `npx vercel login` no terminal desta máquina, **ou**
  2. Configurar **Protection Bypass for Automation** (`VERCEL_AUTOMATION_BYPASS_SECRET`) / desativar *Vercel Authentication* para deployments Preview no painel do projeto `cine-pomp` na Vercel.
- **Substituto ativo usado pelos agentes:** Validação do build Vercel pelo status check `Vercel` (`SUCCESS`) no PR + testes remotos de preview na URL pública do Cloudflare Workers Builds (`https://antigravity-feat-filmes-room-20seats-sync-cine-pomp.cz-santosf.workers.dev`) + validação pós-merge em `https://cine-pomp.vercel.app`.
