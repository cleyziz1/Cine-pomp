# Playbook

1. Leia PROJECT_STATE e a Issue #28. Para retomar, leia também o HANDOFF da tarefa.
2. Confira git status --short --branch, git worktree list e git fetch origin. Use branch e worktree próprias.
3. Registre CLAIM com escopo, arquivos e validações. Faça estágio explícito e PR pequeno. Mantenha main verde e respeite as proteções do GitHub.
4. Atualize API_CONTRACT antes das rotas. Guarde segredos no runtime, fora do Git, logs e public/. Preserve dados e credenciais oficiais.
5. Em cópia dos versionados sem .env ou .git, rode npm ci, npm run lint, npm run build:vercel e npm test. Build e suíte podem reescrever public/env-config.js.
6. Valide o mesmo SHA em localhost, Worker de teste e Vercel Preview pareada. Confira as origens, bindings, catálogo e isolamento. Produção só recebe as ações autorizadas. Scripts verify:deploy e verify:multienv podem escrever ou autenticar.
7. Antes de integrar, confira novamente a main e rode os gates exigidos. Acompanhe os deployments configurados. Em caso de regressão, consulte HYBRID_ARCHITECTURE.md.

## Economia

- Localize com rg, conte linhas e leia até 150 linhas por janela. Limite saídas, use patches pequenos e planeje em até dez tópicos.
- Rode testes afetados durante o desenvolvimento e a suíte completa antes do PR. Mire cerca de 300 linhas e oito arquivos por PR.
- Trabalho parcial fica em branch própria ou atrás de flag desligada. Se a sessão terminar antes da conclusão, faça commit WIP e preencha docs/HANDOFF_codex.md.
