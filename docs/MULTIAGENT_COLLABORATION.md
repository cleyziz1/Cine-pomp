# Colaboração entre Codex e Antigravity

## Estrutura compartilhada

`AGENTS.md` é a fonte única das regras. `GEMINI.md` e `.agents/rules/shared-collaboration.md` são entradas curtas para o Antigravity. Este documento contém o procedimento e o mapa operacional. Nenhum desses arquivos muda o runtime do site.

Conforme a [documentação oficial de regras do Antigravity](https://antigravity.google/docs/rules/), arquivos AGENTS.md/GEMINI.md na raiz são descobertos como instruções permanentes; regras em `.agents/rules/` exigem frontmatter com `trigger` válido. O adaptador usa `always_on`. A documentação também lista `.agent/rules/` como caminho legado. Não é necessário duplicar as regras nas duas pastas.

Abra a raiz da worktree no Antigravity e inicie uma nova conversa após receber estes arquivos. Peça que confirme a leitura de AGENTS.md e deste guia. A versão/configuração instalada ainda precisa dessa confirmação prática; se não carregar automaticamente, indique esses arquivos explicitamente na tarefa ou registre o adaptador como regra de workspace na interface, preservando regras existentes. Não alterar regras globais para este projeto.

## Mapa do projeto

| Área | Arquivos e função |
| --- | --- |
| Frontend | `public/index.html`, `app.js`, `watch-together.js`, CSS, assets e service worker; portal `/`, catálogo `/filmes` e `/assistir-junto`; sem framework/bundler de frontend |
| Backend local | `server.js`: Express, Socket.IO, autenticação, streaming Drive, FFmpeg/FFprobe, catálogo e salas |
| Backend Cloudflare | `src/worker.js`: API, proxy de mídia, assets, agendamentos e `WatchTogetherRoomDO`; bindings/migrações em `wrangler.jsonc` |
| Lógica comum | `src/shared/`: mídia, identificação TMDB, auditoria audiovisual, provedores e sincronização de salas |
| Compatibilidade | `api/index.js` exporta o servidor Node; está excluído do envio Vercel por `.vercelignore` |
| Dados e mídia | `drive_catalog.json`, `public/drive_catalog.json`, `public/media_cache/`; geração pode modificar muitos arquivos versionados |
| Integrações | Google Drive, TMDB, fallback iTunes, YouTube/Vimeo/Dailymotion e mídia direta; Vercel serve frontend e encaminha API/mídia para Cloudflare |
| Scripts | Preparação Vercel, verificação multiambiente/deploy, atualização de domínios, auditoria e geração de áudio |
| Testes | `tests/*.test.mjs`, runner nativo `node:test`; unidades, integrações com mocks e regressões, incluindo mídia real com FFprobe |

## Git e divisão de tarefas

1. Leia as instruções e registre `git status --short --branch`, `git remote -v`, `git worktree list` e `git rev-parse --show-toplevel --git-dir --git-common-dir`.
2. Confirme a base com `git ls-remote --symref origin HEAD` (somente consulta). Faça fetch antes de criar novas tarefas quando apropriado; não assuma que `origin/main` está atualizado.
3. Use uma branch por tarefa e uma worktree por agente, preferindo `codex/` e `antigravity/`; mantenha branches existentes `docs/`, `fix/` ou `feat/` quando seu responsável estiver identificado. Para uma NOVA tarefa, após conferir a base e escolher um caminho inexistente: `git worktree add ../CINE-POMPEIA-antigravity-tarefa -b antigravity/tarefa origin/main`. Abra esse novo diretório no Antigravity. Isso não transfere alterações ainda não commitadas de outra worktree.
4. Combine dono e escopo em chat/issue. Divida por arquivos quando possível. Se duas tarefas precisarem do mesmo módulo, sequencie a integração; não resolva conflito escolhendo um lado inteiro sem revisão.
5. Instale dependências por worktree e use portas distintas ao iniciar servidores. Não compartilhe `node_modules`, `.env` ou saídas de geração entre agentes.
6. Antes de integrar, reveja diff, resultados e estado do Git. Integre commits revisados, não cópias indiscriminadas de diretórios. Com mudanças locais prévias, não execute pull/rebase que possa misturá-las.
7. Publicação/PR/merge só quando compatíveis com a autorização do usuário e com os gatilhos de CI/CD. Nesta preparação não foram executados.

## Comandos e efeitos

| Comando | Uso e cuidado |
| --- | --- |
| `npm ci` | Instala o lockfile; em worktree nova ou cópia de validação. Inclui binários FFmpeg/FFprobe. A CI usa Node 22 |
| `npm run lint` | Verifica sintaxe com `node -c`; não faz análise de estilo nem cobre todos os arquivos |
| `npm run build:vercel` | Valida assets e gera `public/env-config.js`; não publica, mas sobrescreve esse arquivo |
| `npm test` | Suíte completa; o teste híbrido executa build e reescreve `public/env-config.js`; regressão de mídia precisa de FFprobe e dos assets |
| `node --test tests/unit.media-utils.test.mjs` | Exemplo de teste direcionado; selecione conforme a mudança |
| `npm start` / `npm run dev` | Servidor Node local; revisar efeitos de inicialização e variáveis antes de executar, pois inclui sincronização e mídia |
| `npm run verify:deploy -- --target http://localhost:3000 --strict` | Diagnóstico contra servidor já iniciado; cria/entra/comanda salas. Sem `--target`, inclui produção |
| `npm run verify:multienv` | Acessa localhost e Cloudflare por padrão, autentica admin e consulta mídia. Revisar LOCAL_URL/CLOUDFLARE_URL e autorização antes de usar |
| `node scripts/update-public-domains.mjs --dry-run --json` | Inspeção sem aplicar mudanças; `--apply` modifica configurações e requer escopo próprio |
| `node scripts/run-audiovisual-audit.mjs` | Escreve relatório e pode alterar metadados/catálogos; não usar como lint |
| `node scripts/generate-full-audio-cache.js` | Regenera áudio e pode remover arquivos de cache; fora do escopo desta preparação |
| `git diff --check` | Verifica problemas de whitespace no diff; não substitui testes |

Para preservar alterações existentes, copie os arquivos versionados para um diretório temporário novo, sem `.git`, `.env` ou arquivos ignorados; execute instalação, build e testes nessa cópia. Não use restauração de `env-config.js` a partir de HEAD, pois isso descartaria mudanças anteriores. Não execute build e teste simultaneamente na mesma cópia. Não é necessário criar testes para mudanças exclusivamente documentais.

## CI/CD encontrado

Fonte executável: `.github/workflows/ci-hybrid.yml`.

- Verificação: push em `main`/`staging`, PR direcionado a `main` e execução manual. Instala com `npm ci`, depois lint, build Vercel e testes em Node 22.
- Cloudflare staging: job previsto em push para `staging` ou execução manual para staging, condicionado ao token.
- Cloudflare produção no GitHub Actions: job previsto somente por execução manual com destino production e `environment: production`. Isso não abrange o Workers Builds externo descrito abaixo. A existência de revisão obrigatória desse environment não foi verificada.
- Vercel preview: job previsto para PR, condicionado ao token. Portanto abrir PR não é uma ação neutra sob a restrição de não deploy.
- O YAML não contém job de deploy Vercel production. Na auditoria de 2026-11-22, o status Vercel do commit `ef73026` estava em sucesso. A consulta ao projeto Vercel retornou 403 por falta de autorização do escopo; filtros de branch/preview ainda não foram confirmados.
- A API Cloudflare confirmou Workers Builds conectado a este repositório com `branch_includes: [main]`, `path_includes: [*]` e sem exclusões. Existe automação externa para main além dos jobs do Actions; o commit `ef73026` tem check Workers Builds bem-sucedido.
- GitHub retornou main com `protected: false` e ruleset main `disabled` na auditoria. Nenhuma proteção foi habilitada por estes documentos.
- Os passos de verificação pós-deploy Cloudflare consultam `env.CLOUDFLARE_API_TOKEN`, mas o token está declarado apenas no passo anterior de deploy. Há risco de essas verificações serem puladas; correção deve ser uma tarefa separada.
- O guia `HYBRID_ARCHITECTURE.md` descreve rollback automático Cloudflare após push para main. Existe gatilho externo para main, mas isso não garante restauração de dados/estado, duração ou sucesso do rollback. O guia foi corrigido para distinguir os mecanismos.

## Aplicação pelo Codex e limites de automação

A [documentação oficial do Codex](https://developers.openai.com/codex/guides/agents-md/) descreve descoberta de `AGENTS.override.md`, depois `AGENTS.md`, por diretório, do nível do projeto até o diretório de trabalho, com instruções globais e limite padrão agregado de 32 KiB. Este AGENTS.md está abaixo desse limite. Não foi criado override ou configuração global. GEMINI.md e `.agents/rules/` não são entradas Codex padrão; o guia é lido por solicitação explícita no AGENTS.md, não por um import automático Markdown.

Nesta sessão, as instruções foram fornecidas no contexto e os arquivos foram lidos. Isso demonstra acesso e aplicação nesta tarefa, não prova o carregamento automático em toda instalação. Para verificar outro cliente, abra a raiz da worktree numa nova conversa e solicite as fontes de instrução carregadas; confirme overrides globais/projeto e caminho atual sem expor configurações secretas.

Git permite worktrees e commits; GitHub permite PRs e checks quando há ferramentas e acesso. AGENTS.md não cria proteção, revisão obrigatória, locks de arquivos, filas de deploy, comunicação entre aplicativos ou execução automática de testes. O workflow implementa somente os gatilhos que declara. O operador ainda precisa encaminhar a revisão ao Antigravity. Uma revisão de agente não é aprovação humana.

## Revisão cruzada e critérios de integração

1. Autor registra escopo, caminhos, base e dependências no chat/issue. Se já existir tarefa/PR sobre os mesmos arquivos, registrar a sobreposição e combinar sequência; não editar a branch do outro agente.
2. Autor prepara commit com arquivos explícitos, diff revisado e evidências. Antes de push ou PR, verificar gatilhos de todos os provedores. Se não for possível garantir a restrição de não deploy, manter commit e descrição locais para publicação após resolver o bloqueio. Draft não suprime deploys.
3. Quando a publicação estiver autorizada e compatível com os gatilhos, abrir PR para main com problema, solução, comportamento preservado, arquivos, validações, riscos, dependências e SHA. Não habilitar auto-merge.
4. Operador entrega ao Antigravity: URL, SHA, arquivos prioritários e pedido de revisão sem implementação. Solicitar identidade GitHub de pessoa/revisor só se for preciso atribuir review; não presumir conta de bot ou acionamento automático. Resultados retornam por comentários do PR ou pelo operador, identificados como revisão do agente.
5. Revisor aponta achados verificáveis com severidade, arquivo/linha e cenário. Autor responde a cada bloqueador com correção/evidência ou justificativa. Limite de duas rodadas para o mesmo conjunto; divergências restantes são registradas e decididas pelo mantenedor. Não reabrir discussão resolvida sem nova evidência.
6. Pendências ficam em issue ou seção explícita do PR com responsável, dependências, critério de conclusão e status. Não descartar bloqueador como melhoria futura sem decisão humana. Mudanças de contrato incluem exemplos de payload/eventos, estados de erro e compatibilidade entre frontend, Node e Worker.
7. Antes do merge: reconferir base remota, diff final e SHA revisado; resolver conflitos preservando comportamento; verificar testes aplicáveis ao resultado final, ausência de segredos adicionados, bloqueadores encerrados, plano de reversão quando necessário e aprovação humana. Confirmar consequências de publicação. Merge é ação separada e não automática.

Serialização por ambiente, regras de branch e revisão obrigatória são controles técnicos recomendados, ainda não implementados. Um acordo de responsabilidade reduz conflitos; ele não impede mecanicamente dois agentes de escreverem ou publicarem simultaneamente.

## Passagem entre agentes

Use um registro por tarefa no chat/issue, evitando um arquivo de status global disputado:

```text
Tarefa / agente:
Worktree / branch / commit base:
Objetivo e arquivos sob responsabilidade:
Mudanças prévias a preservar:
Alterações entregues / commits disponíveis:
Validações e resultados (incluindo versão Node):
Dependências de outra tarefa / conflitos:
Ações remotas autorizadas / pendentes:
Próximo passo e responsável:
```

## Preparação inicial — 2026-11-22

- Origin: `https://github.com/cleyziz1/Cine-pomp.git`; HEAD remoto confirmado em `main`, commit `1af4b8d15027af3dcd571a0690d5fc9a710c907c` durante a inspeção.
- Worktree principal: `C:/Users/czsan/Videos/CINE-POMPEIA`, branch main. Worktree Codex: `C:/Users/czsan/.codex/worktrees/7814/CINE-POMPEIA`; inicialmente HEAD destacado, agora `codex/multiagent-collaboration`.
- Ambas apresentavam alteração local em `public/env-config.js`. Não foi alterada nem incluída na preparação.
- Não foram encontrados AGENTS.md, GEMINI.md ou regras `.agent`/`.agents` no projeto antes desta tarefa. Regras globais particulares do Antigravity não foram auditadas.
- Criados somente arquivos de instruções/documentação e branch local; configurações preexistentes foram preservadas.
- Pendências para decisão do mantenedor: integrar/publicar estas instruções sem disparar deploy indevido; configurar proteções de branches e revisão obrigatória; revisar gatilhos de preview e condições de pós-deploy em tarefa separada. Nenhuma dessas configurações remotas foi alterada.

### Validação executada

- `npm run lint`: aprovado na worktree.
- `npm ci --no-audit --no-fund`, `npm run build:vercel` e `npm test`: concluídos na cópia temporária dos arquivos versionados; 49 testes aprovados, zero falhas ou skips.
- Ambiente local: Node `26.12.1`, npm `11.20.0`; não equivale a uma execução da CI em Node 22. O npm informou script de instalação de ffmpeg-static não aprovado, e Node emitiu aviso de detecção de módulo ESM do Worker; nenhum impediu esta suíte. Transcodificação real via FFmpeg não foi validada.
- `git diff --check`: aprovado. SHA-256 de `public/env-config.js` idêntico antes/depois: `39AD399EE95C20BE7D52E5EA3835BD04DC70F682EE18F03C472131AFB00A77AD`.
- Cópia mantida, sem exclusão: `C:/Users/czsan/AppData/Local/Temp/cine-pompeia-validation-b5e4a73278c14de3907e9844d6aa54a6`. Não contém `.env` nem metadados Git.
- Nenhum deploy, push, PR, merge, alteração de credenciais ou exclusão de arquivos foi realizado. Validações remotas `verify:deploy` e `verify:multienv` não foram executadas.
