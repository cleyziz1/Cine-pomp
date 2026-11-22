# Cine Pompeia — Regras multiagente

## Objetivo
Manter o Cine Pompeia funcional, seguro, rápido e estável, permitindo desenvolvimento paralelo com Codex e Antigravity.

## Colaboração
- Utilizar worktrees isoladas e branches por tarefa.
- Nunca modificar a mesma tarefa simultaneamente sem coordenação.
- Consultar o histórico Git e as alterações mais recentes antes de começar.
- Registrar decisões técnicas e mudanças de contratos entre módulos.
- Criar pull requests para revisão cruzada.
- Não fazer merge ou deploy de produção sem validação e aprovação humana.

## Responsabilidades preferenciais
- Codex: backend, API, segurança, infraestrutura, CI/CD e testes.
- Antigravity: frontend, UX, players, catálogo e funcionalidades interativas.
- Qualquer agente pode propor correções em outras áreas por meio de pull requests.

## Integrações
- Preservar Vercel, Cloudflare, TMDB, Google Drive e APIs existentes.
- Validar contratos, autenticação, CORS, variáveis de ambiente e tratamento de erros.
- Nunca expor tokens ou segredos em commits, prompts ou logs.

## Qualidade
- Executar lint, testes e build aplicáveis antes de abrir PR.
- Descrever problemas encontrados, arquivos alterados e evidências de validação.
- Não remover código funcional sem justificativa.
- Evitar mudanças amplas e não relacionadas à tarefa.
- Documentar alterações de comportamento público.

## Fluxo
1. Criar tarefa e worktree.
2. Inspecionar código e dependências.
3. Implementar mudança delimitada.
4. Rodar testes.
5. Abrir PR.
6. Solicitar revisão do outro agente.
7. Corrigir observações.
8. Integrar após aprovação.

## Produção
- A branch main é protegida.
- Não executar deploy direto, migrações destrutivas ou alterações de credenciais sem aprovação.
- Manter plano de rollback para alterações críticas.
