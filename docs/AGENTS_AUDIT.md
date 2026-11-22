# Auditoria das instruções multiagente — 2026-11-22

> Registro da auditoria anterior à autorização de autonomia. O bloqueio de publicação e o limite de duas rodadas abaixo são históricos: a orientação atual em AGENTS.md e MULTIAGENT_COLLABORATION.md autoriza PRs A/B, usa três ciclos e separa CI do preview opcional. A configuração de workflow foi atualizada depois desta auditoria; ver o PR de autonomia para validação atual. Nenhuma ausência de acesso a preview deve bloquear trabalho independente.

## Escopo e estado inspecionado

Auditoria documental, sem alteração de runtime, deploy, merge, exclusão de arquivos ou credenciais. A inspeção local/remota foi concluída antes das edições.

- Origin: `https://github.com/cleyziz1/Cine-pomp.git`; branch padrão remota: `main`.
- Sessão original: `C:/Users/czsan/.codex/worktrees/7814/CINE-POMPEIA`, branch `codex/multiagent-collaboration`, HEAD `1af4b8d15027af3dcd571a0690d5fc9a710c907c`. Havia modificação em `public/env-config.js` e quatro arquivos de instrução/documentação não versionados.
- Main remoto: `ef73026931f830285bd48c29c75a8325b7cf74af`, um commit à frente da base original, acrescentando somente AGENTS.md. A branch original Codex ainda não existia no remoto na consulta inicial.
- Worktree desta auditoria: `C:/Users/czsan/.codex/worktrees/7814/CINE-POMPEIA-audit`; branch `codex/audit-agents-md`, criada sobre o main remoto. O conteúdo anterior foi preservado na worktree original. Worktrees isolam arquivos/índice, mas compartilham objetos/refs Git.
- Durante a inspeção surgiu `docs/antigravity-agents-audit`, commit `9f0154520f2fbf43e88d93bd61976a600d23479c`, também publicada no origin. Sua worktree foi apenas lida; não foi alterada, integrada ou rebaseada.

## Instruções encontradas e comparação remota

| Local | Estado no início da auditoria |
| --- | --- |
| Worktree original: AGENTS.md | Não versionado, versão detalhada da preparação anterior |
| Worktree original: GEMINI.md, `.agents/rules/shared-collaboration.md` | Não versionados; apontam para AGENTS.md e guia |
| Worktree original: `docs/MULTIAGENT_COLLABORATION.md` | Não versionado; mapa e procedimento da preparação |
| Main remoto `ef73026`: AGENTS.md | Versionado; 44 linhas, regras gerais e responsabilidades preferenciais |
| Main remoto: workflow e guia híbrido | Versionados; sem GEMINI.md ou regra Antigravity |
| Branch Antigravity `9f01545` | AGENTS.md ampliado e `.github/pull_request_template.md`; proposta paralela, ainda não integrada em main |

Buscas incluíram arquivos ocultos, AGENTS.override.md, AGENTS.md, GEMINI.md, `.agent/`, `.agents/` e `.codex/`, excluindo dependências/mídia e metadados Git. Nenhum override ou outra regra de projeto foi encontrado. Os caminhos globais usuais AGENTS/GEMINI consultados não existiam; não foi feita auditoria exaustiva de configuração privada global ou estado interno dos aplicativos.

## Achados e tratamento

| Prioridade | Evidência | Tratamento nesta proposta |
| --- | --- | --- |
| Alta | Main remoto e proposta Antigravity afirmam que main é protegida; API GitHub retornou `protected: false`, ruleset main `disabled` | Afirmação corrigida; ativação de proteção permanece pendente do mantenedor |
| Alta | Workflow tem preview Vercel em PR; Workers Builds externo inclui main; status Vercel do último commit em sucesso | Publicação condicionada à verificação dos gatilhos; nenhuma suposição de que draft/documentação impede deploy |
| Alta | Defaults de senha administrativa literais em `server.js:195`, `src/worker.js:295`, `scripts/verify-multienv.mjs:10` | Valores não reproduzidos, acesso não testado. Pendência de segurança separada; não é possível atestar ausência absoluta de credenciais expostas |
| Média | Build e teste híbrido reescrevem env-config; proposta Antigravity cita build, mas não o efeito do teste | Cópia isolada e preservação explícita de alterações preexistentes |
| Média | Proposta Antigravity recomenda diagnóstico de deploy sem alvo; script usa produção por padrão e manipula salas | Distinguidos testes locais e sondagens remotas com efeitos |
| Média | Duas propostas concorrentes sobre AGENTS.md, sem fluxo de resolução de impasses | Responsabilidades, dependências, revisão por SHA e máximo de duas rodadas documentados; nenhuma mesclagem automática |
| Média | Sem `concurrency` no workflow; não há lock entre ferramentas/provedores | Responsável único por ambiente documentado; serialização técnica permanece planejada |
| Média | Workflow pós-deploy consulta variável definida apenas no passo anterior | Possível verificação pulada registrada; não alterado CI nesta auditoria |
| Média | Guia antigo promete rollback automático em aproximadamente 45 segundos e disponibilidade integral | Removidas garantias não verificadas; distinguidos Actions, Workers Builds e estado persistente |
| Baixa | Regras remotas genéricas para bugs, revisão, segurança e decisões | Acrescentados critérios de reprodução, regressão, contratos, erros/autorização e evidências |

## Cobertura das instruções após a correção

| Requisito | Regra/limite |
| --- | --- |
| Arquitetura | Frontend estático, dois runtimes, shared, mídia, catálogo e provedores identificados |
| Isolamento e simultaneidade | Worktree/branch por tarefa, declaração de dono/arquivos, comparação remota e coordenação de sobreposição |
| Preservação e bugs | Mudança delimitada, reprodução/causa, regressão relevante, sem remoção incompatível sem escopo aprovado |
| Testes | Comandos reais, efeitos de build/teste, Node CI versus local e critérios conforme o tipo de mudança |
| Revisão | Achados com cenário, impacto e localização; SHA exato; revisão de deltas; aprovação humana separada |
| Segurança de API | Autorização por recurso/ação, entradas/URLs, CORS/CSP, erros JSON, limites e casos negados |
| Credenciais | Não publicar, copiar ou alterar sem autorização; exemplos sem segredos; defaults não autorizam acesso |
| Decisões e pendências | Issue/PR/documento com responsável, dependências, critério de conclusão, transição e reversão |
| PR e merge | Revisão cruzada manual, evidências, gatilhos verificados, bloqueadores resolvidos, aprovação humana, sem auto-merge |

## O protocolo impede os oito riscos?

Ele reduz riscos por processo, mas não os impede mecanicamente. Worktrees não são locks de arquivos nem um sistema de coordenação distribuída.

| Risco | Controle documental | Controle técnico ainda necessário |
| --- | --- | --- |
| Alterações conflitantes | Dono, escopo, dependências e ordem de integração | Revisão humana/PR e resolução de conflitos |
| Sobrescrita de código | Preservar diffs, staging explícito, não editar outra worktree | Proteções GitHub; isolamento respeitado pelo operador |
| Commits em main | Proibição de desenvolvimento direto | Ruleset ativo, restrições de push e bypass |
| Deploys concorrentes | Um responsável por ambiente e SHA | Serialização em Actions e integrações externas |
| Remoção de funcionalidades | Critérios de compatibilidade e revisão | Testes relevantes e aprovação do mantenedor |
| Variáveis indevidas | Escopo explícito, nenhum segredo em cliente/log | Controle de acesso e revisão nos provedores |
| Ciclos de revisão | Duas rodadas, impasse para mantenedor | Decisão humana; não existe orquestrador instalado |
| Frontend/backend incompatíveis | Contratos, payload/eventos, revisão dos dois runtimes | Testes de integração e verificação do candidato a merge |

## Arquitetura verificada contra código

`package.json` confirma Express, Socket.IO, dotenv e binários FFmpeg/FFprobe, sem framework/bundler frontend. `public/index.html` carrega HLS.js, Socket.IO e PeerJS; app.js implementa player HTML5/HLS e WebRTC. `watch-together.js`/módulos shared implementam adaptadores YouTube (vídeo/playlist), Vimeo, Dailymotion e mídia direta.

Vercel serve public e faz rewrites para Cloudflare; api/index.js é wrapper Node excluído do envio Vercel. Worker usa assets, crons e Durable Object SQLite WatchTogetherRoomDO; o binding também atende `__CATALOG_STATE__`. Node usa Express/Socket.IO; Worker usa WebSockets nativos para salas. Não são protocolos intercambiáveis sem adaptação.

Drive fornece catálogo/mídia; TMDB usa token Bearer prioritário e chave v3 alternativa no backend; iTunes é fallback de metadados. Catálogos/registry e mídia são versionados e podem ser reescritos pelos geradores. A regra compartilhada foi conferida contra scripts, configs e handlers, não apenas README.

## Compatibilidade oficial e automação real

O formato de AGENTS.md na raiz, com regras em Markdown e seção Code Review Rules, é compatível com a [documentação oficial do Codex](https://developers.openai.com/codex/guides/agents-md/). Regras mais específicas/overrides e limites de contexto podem afetar o carregamento. O guia vinculado exige leitura pelo agente; Markdown não instala ferramentas nem muda permissões. Nesta sessão houve leitura efetiva; o carregamento automático em outra instalação requer confirmação própria.

GEMINI.md e a regra `trigger: always_on` seguem a [documentação oficial do Antigravity](https://antigravity.google/docs/rules/). Eles apontam à fonte comum. A configuração/versão instalada do Antigravity não foi testada por controle da interface. Não existe integração demonstrada que permita ao Codex acionar o Antigravity automaticamente.

Automação existente: CI Node 22, jobs de deploy do YAML e integração Workers Builds para main. Automação não comprovada/planejada: proteção ativa de main, revisão obrigatória, serialização entre provedores e acionamento cruzado de agentes. Vercel negou consulta de projeto (403, autorização da equipe necessária), portanto filtros de preview permanecem desconhecidos.

## Validação técnica e limites

- `npm run lint`: aprovado nesta auditoria, Node local 26.12.1.
- `git diff --check`: aprovado; `git fsck --connectivity-only --no-dangling`: aprovado.
- Código de runtime, testes, package/lockfile, configs Vercel/Cloudflare e workflow continuam idênticos à base `ef73026`; somente documentação/instruções foram editadas.
- Build e 49 testes já haviam passado em cópia temporária na preparação anterior sobre o mesmo código de runtime. Não foram repetidos como se validassem mudanças documentais; o commit remoto `ef73026` também apresenta check CI de lint/build/testes em sucesso. Isso não comprova funcionamento real de todos os serviços em produção.
- Varredura local por assinaturas de chaves privadas, tokens GitHub, chave Google e access key AWS em 77 arquivos textuais versionados não encontrou esses formatos; identificou defaults administrativos e fixtures. Não é scanner exaustivo, não cobre todo o histórico Git nem segredos em painéis. Os arquivos propostos foram revisados sem acrescentar valores secretos.
- A alteração preexistente de env-config e os quatro arquivos da preparação permanecem na worktree original. Nenhum dado dessa worktree foi restaurado a partir de HEAD.

## Próximas decisões e revisão pelo Antigravity

1. Revisar esta proposta junto da branch `docs/antigravity-agents-audit` (`9f01545`). Há sobreposição em AGENTS.md; combinar uma versão final antes de integrar qualquer uma. O template do Antigravity não foi duplicado/sobrescrito nesta branch.
2. Para publicar o PR sem deploy, verificar/autorizar acesso à equipe Vercel e estabelecer um caminho de revisão sem acionamento do preview do Actions. Não mudar silenciosamente integrações, publicar contando com falha de CI ou tratar draft como trava de deploy.
3. Mantenedor decidir ativação do ruleset, checks obrigatórios/revisão humana, serialização e correção do pós-deploy. Essas mudanças não foram aplicadas.
4. Abrir tarefa de segurança para remover defaults administrativos com configuração segura dos ambientes, sem reproduzir os valores em issue pública; verificar necessidade de rotação pelo responsável.

O PR deve pedir revisão manual do Antigravity sobre: precedência das instruções, preservação das regras de `9f01545`, comandos com efeitos, contratos entre runtimes e completude dos critérios de merge. O operador entrega a URL e o SHA quando a publicação estiver liberada. Nenhum merge deve ocorrer automaticamente.
