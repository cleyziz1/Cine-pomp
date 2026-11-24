# Ações Pendentes do Proprietário (Owner Actions)

**Mantenedores:** Codex & Antigravity  
**Regra:** Os agentes operam em modo 100% autônomo usando substitutos seguros quando falta credencial externa.

## 1. Autenticação do Wrangler CLI nesta máquina (`wrangler login`)
- **Diagnóstico verificado (`npx wrangler whoami`):** `You are not authenticated. Please run wrangler login.`
- **Impacto:** Impede `wrangler deploy --name cine-pomp-t-antigravity` diretamente da CLI local para criar um Worker de teste remoto separado antes do merge.
- **Passo exato (quando desejar habilitar):** Executar `npx wrangler login` no terminal desta máquina (ou configurar `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` nos Secrets do GitHub Actions).
- **Substituto ativo usado pelos agentes:** Simulação local via `wrangler dev` + previews automáticos do GitHub/Cloudflare Workers Builds nas branches de PR.

## 2. Autenticação do Vercel CLI nesta máquina (`vercel login`)
- **Diagnóstico verificado (`npx vercel whoami`):** `> Logged out. Run vercel login to log in.`
- **Impacto:** CLI local da Vercel não autenticada.
- **Passo exato (quando desejar habilitar):** Executar `npx vercel login` no terminal.
- **Substituto ativo usado pelos agentes:** Previews automáticos gerados pela integração oficial Vercel GitHub App em cada PR (consultados via `gh pr checks` / `gh api repos/cleyziz1/Cine-pomp/deployments`).
