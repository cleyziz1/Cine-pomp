# Cine Pompeia
Leia primeiro [PROJECT_STATE](docs/PROJECT_STATE.md) e o [playbook](docs/AGENT_PLAYBOOK.md). Para retomar, leia o handoff e a Issue.

- Use worktree própria e branch codex/<tarefa> ou antigravity/<tarefa>. Confira Git e mudanças locais antes de editar.
- Registre CLAIM na [Issue #28](https://github.com/cleyziz1/Cine-pomp/issues/28). Coordene alterações sobrepostas em server.js, src/worker.js e public/app.js.
- Preserve trabalho de terceiros. Use staging explícito. Evite force push, reescrita de histórico e mudanças em worktrees alheias.
- Mantenha segredos fora do Git, logs e public/. Use dados de teste isolados.
- Atualize o contrato antes de mudar APIs. Respeite o escopo, os gates de teste e as autorizações de publicação.
