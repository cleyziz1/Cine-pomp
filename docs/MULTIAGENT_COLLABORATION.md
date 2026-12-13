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
3. Use uma branch por tarefa e uma worktree por agente, preferindo `codex/` e `antigravity/`; mantenha branches existentes `docs/`, `fix/` ou `feat/` quando seu responsável estiver identificado. Para uma NOVA tarefa, após conferir a base e escolher um caminho inexistente dentro de `.worktrees/` (ignorada em `.gitignore` e `.vercelignore`, evitando espalhar pastas irmãs no diretório pai): `git worktree add .worktrees/<tarefa> -b antigravity/<tarefa> origin/main`. Abra esse novo diretório no Antigravity. Isso não transfere alterações ainda não commitadas de outra worktree. Após o merge ou encerramento da tarefa, remova a worktree com `git worktree remove .worktrees/<tarefa>` para manter o disco organizado.
4. Combine dono e escopo em chat/issue. Divida por arquivos quando possível. Se duas tarefas precisarem do mesmo módulo, sequencie a integração; não resolva conflito escolhendo um lado inteiro sem revisão.
5. Instale dependências por worktree e use portas distintas ao iniciar servidores. Não compartilhe `node_modules`, `.env` ou saídas de geração entre agentes.
6. Antes de integrar, reveja diff, resultados e estado do Git. Integre commits revisados, não cópias indiscriminadas de diretórios. Com mudanças locais prévias, não execute pull/rebase que possa misturá-las.
7. Commits/PRs/revisões A/B são autônomos quando autorizados; publicar só na branch da tarefa. Merge e produção permanecem ações separadas. A ausência de acesso ao painel Vercel não bloqueia essas operações independentes.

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

## CI/CD e responsabilidades

Verificação em Node 22 no GitHub Actions para PRs à main, push nas branches principais e disparo manual. A integração Git da Vercel é a única que publica o frontend. O job manual `smoke-vercel` verifica o preview protegido usando o secret do environment `vercel-preview` e exige que o SHA entregue em `env-config.js` corresponda ao SHA do workflow.

Cloudflare Workers Builds publica o Worker de produção a partir de main e cria previews com namespaces próprios de Durable Objects. O GitHub Actions tem um único fluxo de publicação, para o Worker de staging, depois que esse environment for habilitado. O fluxo serializa releases de staging, exige a branch certa, recusa SHA ultrapassado e consulta o SHA ativo antes de publicar. O smoke confirma a revisão entregue. Veja [o diagnóstico de publicação](CINE_POMPEIA_RELEASE_AUDIT.md).

## Aplicação pelo Codex e limites de automação

A [documentação oficial do Codex](https://developers.openai.com/codex/guides/agents-md/) descreve descoberta de `AGENTS.override.md`, depois `AGENTS.md`, por diretório, do nível do projeto até o diretório de trabalho, com instruções globais e limite padrão agregado de 32 KiB. Este AGENTS.md está abaixo desse limite. Não foi criado override ou configuração global. GEMINI.md e `.agents/rules/` não são entradas Codex padrão; o guia é lido por solicitação explícita no AGENTS.md, não por um import automático Markdown.

Nesta sessão, as instruções foram fornecidas no contexto e os arquivos foram lidos. Isso demonstra acesso e aplicação nesta tarefa, não prova o carregamento automático em toda instalação. Para verificar outro cliente, abra a raiz da worktree numa nova conversa e solicite as fontes de instrução carregadas; confirme overrides globais/projeto e caminho atual sem expor configurações secretas.

Git permite worktrees e commits; GitHub permite PRs e checks quando há ferramentas e acesso. AGENTS.md não cria proteção, revisão obrigatória, locks de arquivos, filas de deploy, comunicação entre aplicativos ou execução automática de testes. O workflow implementa somente os gatilhos que declara. O operador ainda precisa encaminhar a revisão ao Antigravity. Uma revisão de agente não é aprovação humana.

## Revisão cruzada e critérios de integração

1. Autor registra escopo, caminhos, base e dependências no chat/issue. Se já existir tarefa/PR sobre os mesmos arquivos, registrar a sobreposição e combinar sequência; não editar a branch do outro agente.
2. Autor prepara commit com arquivos explícitos, diff revisado e evidências. Conferir gatilhos conhecidos, publicar em branch de tarefa e registrar limitações de acesso. PRs autorizados não dependem de acesso administrativo ao preview. Somente ações dependentes de consentimento ou risco de produção ficam pendentes; draft não suprime deploys.
3. Quando a publicação estiver autorizada e compatível com os gatilhos, abrir PR para main com problema, solução, comportamento preservado, arquivos, validações, riscos, dependências e SHA. Auto-merge pode ser usado se as regras e todos os checks exigidos estiverem satisfeitos.
4. Autor registra pedido de revisão ao Antigravity no GitHub com URL, SHA e arquivos prioritários. O agente deve consultar PRs abertos ao iniciar sua tarefa; o operador pode encaminhar o link, mas não há acionamento automático demonstrado. Não inventar identidade GitHub de bot. Resultados retornam por comentários identificados como revisão do agente, sem simular aprovação humana.
5. Revisor aponta achados verificáveis com severidade, arquivo/linha e cenário. Autor responde com correção/evidência ou justificativa e aceita correções validadas. Resolver divergências técnicas comuns com testes/contratos sem pedir decisão humana a cada rodada. Máximo de três ciclos por problema; persistindo, registrar diagnóstico, responsável, dependências e critério de desbloqueio. Continuar tarefas independentes; não reabrir discussão resolvida sem evidência nova.
6. Pendências ficam em issue ou seção explícita do PR com responsável, dependências, critério de conclusão e status. Não descartar bloqueador como melhoria futura sem decisão humana. Mudanças de contrato incluem exemplos de payload/eventos, estados de erro e compatibilidade entre frontend, Node e Worker.
7. Antes do merge: reconferir base remota, diff final e SHA revisado; resolver conflitos preservando comportamento; verificar testes aplicáveis ao resultado final, ausência de segredos adicionados, bloqueadores encerrados, plano de reversão quando necessário e as aprovações exigidas. Confirmar consequências de publicação e registrar o SHA integrado.

O GitHub registra review, dependências, checks, merge e o SHA entregue. A integração Git da Vercel e os previews do Worker têm seus próprios estados. A concorrência do Actions cobre somente o workflow que a usa. O operador do release confere os estados dos provedores antes de iniciar publicação ou rollback.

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
