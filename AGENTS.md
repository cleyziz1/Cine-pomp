# Cine Pompeia — Regras multiagente

## Objetivo
Manter o Cine Pompeia funcional, seguro, rápido e estável, permitindo desenvolvimento paralelo com Codex e Antigravity.

Este arquivo é a fonte comum das instruções do repositório. Antes de editar, leia `docs/MULTIAGENT_COLLABORATION.md`, inclusive os efeitos dos comandos. `GEMINI.md` e `.agents/rules/shared-collaboration.md` são adaptadores, não fontes independentes de regras. Instruções explícitas do usuário definem o escopo, respeitadas as políticas da ferramenta; reporte conflitos antes de agir.

## Colaboração
- Utilizar worktrees isoladas e branches por tarefa.
- Nunca modificar a mesma tarefa simultaneamente sem coordenação.
- Consultar o histórico Git e as alterações mais recentes antes de começar.
- Registrar decisões técnicas e mudanças de contratos entre módulos.
- Criar pull requests para revisão cruzada.
- Integrar por PR com SHA validado, CI verde, revisão cruzada e regras do GitHub satisfeitas. Nunca fazer push direto na main.
- Confira diretório, `git status --short --branch`, `git worktree list`, origin e histórico antes de editar. Consulte `git fetch --no-tags origin main` e PRs abertos; confirme a base remota sem pull/rebase sobre mudanças locais.
- Use branch por tarefa, preferencialmente `codex/<tarefa>` ou `antigravity/<tarefa>`; branches existentes `docs/`, `fix/` e `feat/` podem ser mantidas se seu responsável estiver identificado. Saia de HEAD destacado para uma branch de tarefa. Não desenvolva diretamente em main/staging.
- Declare agente responsável, objetivo, worktree, branch, arquivos, dependências e validações no chat/issue. Coordene sobreposição antes de implementar, especialmente em `server.js`, `src/worker.js`, `public/app.js` e neste arquivo.
- Não edite a worktree nem troque a branch de outro agente. Preserve alterações anteriores; não use reset destrutivo, clean, force-push, restauração indiscriminada ou stash de terceiros. Worktrees compartilham refs/objetos Git; não altere hooks/configuração compartilhada sem escopo explícito.
- Revise o diff e faça staging dos caminhos exatos da tarefa; evite `git add .`. Não inclua alterações alheias nem artefatos gerados acidentalmente.

## Responsabilidades preferenciais
- Codex: backend, API, segurança, infraestrutura, CI/CD e testes.
- Antigravity: frontend, UX, players, catálogo e funcionalidades interativas.
- Qualquer agente pode propor correções em outras áreas por meio de pull requests.
- Essas preferências não autorizam trabalho concorrente na mesma tarefa. O autor implementa e valida; o revisor verifica o commit indicado. Desacordos técnicos comuns são resolvidos por testes, contratos e evidências. O mantenedor decide escopo/risco residual e autoriza ações críticas. Não há acionamento automático comprovado entre Codex e Antigravity.

## Autonomia por risco
- **Nível A — rotineiro:** documentação, lint, testes e correções pequenas/isoladas. Inspecionar, implementar, validar, commitar e abrir/atualizar PR sem nova confirmação, dentro do escopo autorizado.
- **Nível B — moderado:** frontend/backend, integrações e arquitetura reversível. Implementação e PR autônomos; exigir CI e revisão técnica, respeitando as regras de merge. Não converter uma falha real em sucesso para avançar.
- **Nível C — crítico:** produção, credenciais, permissões, pagamentos, exclusões, migrações destrutivas e dados reais. Preparar uma proposta verificável e usar a autorização vigente. Obter aprovação específica para alterar ou girar credenciais reais ou para ações destrutivas. Não contornar autenticação, consentimento, branch protection ou simular aprovação.
- A falta de acesso a um serviço opcional bloqueia somente a operação dependente. Registrar recurso, evidência e próximo passo no PR/issue, continuar o trabalho independente e não repetir pedidos de consentimento indefinidamente.
- Commits, PRs e revisões no GitHub estão autorizados para tarefas A/B. Publicar em branch de tarefa; não fazer push direto em main/staging. Previews de branch são complementares; não promovê-los para produção nem testar fluxos que alterem dados reais sem autorização.

## Arquitetura e comandos reais
- Frontend estático em `public/`, servido pela Vercel: portal `/`, `/filmes` e `/assistir-junto`. Rewrites de API/mídia em `vercel.json`.
- Backend local: `server.js` (Express/Socket.IO, FFmpeg/FFprobe). Backend Cloudflare: `src/worker.js`, assets, crons e `WatchTogetherRoomDO` SQLite em `wrangler.jsonc`, incluindo estado do catálogo `__CATALOG_STATE__`. Lógica comum em `src/shared/`.
- A sala de filmes no Node oferece 20 poltronas A1–D5. O Worker nativo atual mantém o WebSocket de Watch Together. Consulte `docs/TESTING.md` para testes da sala de filmes.
- Integrações: Drive, TMDB (Bearer prioritário, chave v3 alternativa), fallback iTunes, HTML5/HLS, YouTube IFrame/playlist, Vimeo, Dailymotion e PeerJS/WebRTC. Preservar contratos HTTP/eventos e diferenças entre runtimes; não assumir equivalência Socket.IO/WebSocket.
- CI usa Node 22: actionlint (workflows), `npm ci`, `npm run lint`, `npm run build:vercel`, `npm test`. Não depende de token Vercel/Cloudflare. Não existe `npm run build`. O lint JS é checagem parcial de sintaxe, não auditoria de segurança. O preview Actions é opt-in manual e não é pré-requisito do job verify.
- Build e teste híbrido reescrevem `public/env-config.js`, inclusive backend e timestamp. Para preservar o estado do site ou alterações anteriores, execute em cópia temporária dos arquivos versionados, sem `.git` nem `.env`; inclua explicitamente os novos arquivos relevantes da tarefa. Não execute build/teste em paralelo na mesma cópia nem restaure esse arquivo cegamente de HEAD.
- `verify:deploy` cria/manipula salas e consulta produção por padrão; `verify:multienv` faz login administrativo e acessa produção. Exigem ambiente explicitamente selecionado e autorização compatível; não são testes locais inofensivos.
- Auditoria audiovisual e geração de áudio escrevem catálogos/metadados/mídia; não executá-las como validação documental. Consulte o guia para comandos e efeitos completos.

## Integrações
- Preservar Vercel, Cloudflare, TMDB, Google Drive e APIs existentes.
- Validar contratos, autenticação, CORS, variáveis de ambiente e tratamento de erros.
- Nunca expor tokens ou segredos em commits, prompts ou logs.
- Valide autorização por recurso/ação, entradas, URLs externas, erros JSON, CORS, limites e estados de sala ao alterar APIs. Teste casos negados e não apenas o caminho feliz. Não afrouxe autenticação, CSP ou allowlists para fazer testes passarem.
- Não copie `.env` entre worktrees, publique segredos em `public/` nem altere credenciais/secrets sem autorização. Documente variáveis só por nome/placeholder. Defaults de autenticação encontrados no código são dívida de segurança, não credenciais autorizadas para acessar ambientes reais.

## Qualidade
- Executar lint, testes e build aplicáveis antes de abrir PR.
- Descrever problemas encontrados, arquivos alterados e evidências de validação.
- Não remover código funcional sem justificativa.
- Evitar mudanças amplas e não relacionadas à tarefa.
- Documentar alterações de comportamento público.
- Para bugs, registrar reprodução, comportamento esperado, causa e validação. Adicionar regressão quando ela protege comportamento relevante; não criar testes que apenas repetem documentação.
- Preservar funcionalidades e contratos; remoção ou mudança incompatível exige escopo aprovado e plano de transição. Registrar decisões, alternativas, impacto nos dois runtimes e reversão em issue/PR ou documento da tarefa.
- Após resolver conflitos, rever o resultado combinado e repetir validações afetadas. Para mudança de runtime/contrato, executar lint, build e suíte completa; para documentação, validar diff/referências e declarar testes não repetidos ou evidências anteriores sem apresentá-las como novas.

## Code Review Rules
- Priorizar defeitos reproduzíveis, regressões, falhas de autorização/validação, divergências frontend/backend, vazamento de segredos e efeitos de deploy. Apontar arquivo/linha, cenário, impacto e correção sugerida; distinguir bloqueadores de sugestões.
- Conferir rotas SPA, HTTP Range/mídia e contratos de salas quando afetados; verificar evidências de testes e mudanças acidentais em catálogos/env-config. Não aprovar apenas com lint verde.
- Revisar o SHA exato do PR. Novo commit exige reavaliar o delta e bloqueadores anteriores. Não considerar revisão de agente equivalente a aprovação humana ou check obrigatório do GitHub.

## Fluxo
1. Criar tarefa e worktree.
2. Inspecionar código e dependências.
3. Implementar mudança delimitada.
4. Rodar testes.
5. Abrir PR.
6. Solicitar revisão do outro agente.
7. Corrigir observações.
8. Integrar via auto-merge quando a revisão cruzada e as verificações passarem. Sem retorno em 20 minutos, registrar na issue e seguir apenas com todas as verificações verdes.

O fluxo detalhado e os critérios de merge estão em `docs/MULTIAGENT_COLLABORATION.md`. Antes de push/PR, conferir gatilhos conhecidos e publicar em branch de tarefa, sem promover produção. Falta de acesso ao painel de preview não bloqueia CI independente, commits ou PRs autorizados. Registrar a limitação; draft não suprime integrações externas. Se a tarefa proibir também previews, resolver esse requisito específico antes da publicação. Não desabilitar CI ou usar skip-ci para ocultar falhas.

Publicar solicitação de revisão ao Antigravity no PR com SHA, escopo, dependências e perguntas verificáveis; o agente ou operador precisa abrir essa tarefa. Não inventar identidade GitHub do aplicativo nem declarar acionamento automático sem teste do mecanismo. Aceitar correções tecnicamente validadas; resolver divergências comuns com evidências. Máximo de três ciclos automáticos para o mesmo problema; persistindo, registrar diagnóstico, responsável e critério de desbloqueio e continuar tarefas independentes. Mudança de escopo abre tarefa separada.

## Produção
- Main/staging devem receber mudanças revisadas. Proteção efetiva depende dos rulesets/checks configurados no GitHub; não é criada por este arquivo. Na auditoria de 2026-11-22, main retornou `protected: false` e o ruleset main estava desativado; reconferir antes de integrar.
- Não executar deploy direto, migrações destrutivas ou alterações de credenciais sem aprovação.
- Manter plano de rollback para alterações críticas.
- Confirme CI, revisão, ambiente, SHA e smoke aplicável antes de integrar ou iniciar uma publicação autorizada.
- Vercel Git publica o frontend. Workers Builds publica produção e previews do Worker. O Actions publica somente o Worker de staging quando seu environment está habilitado. Consulte o estado ativo antes de publicar, registre ambiente e SHA e coordene rollback pela mesma trilha.
- Estas regras orientam os agentes; não são locks, permissões de sistema ou proteção de branch. Ferramentas disponíveis, sandbox e autorização do usuário determinam quais ações podem ser executadas.
