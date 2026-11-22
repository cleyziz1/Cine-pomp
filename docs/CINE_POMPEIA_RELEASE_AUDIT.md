# Orquestração e publicação

## Mapa observado antes da correção

```mermaid
flowchart LR
  A[Worktrees Codex e Antigravity] --> G[Branches e PRs GitHub]
  G --> C[Actions: validação]
  G --> V[Vercel Git: frontend]
  G --> B[Workers Builds: preview]
  C --> AV[Actions antigo: preview Vercel opcional]
  C --> AC[Actions: staging e produção Cloudflare]
  M[Wrangler manual] --> W[Worker publicado]
  AC --> W
  V -->|rewrites API e mídia| W
```

A duplicação possível estava entre Vercel Git e o job de publicação Vercel do Actions, além das rotas manuais e do Actions para o Worker. A auditoria confirmou os caminhos e os gatilhos. Ela não atribui deploys simultâneos a pessoas com base apenas no histórico.

| Evidência | Resultado observado |
| --- | --- |
| GitHub | Main `ef73026931f830285bd48c29c75a8325b7cf74af`, API de proteção 404, ruleset main `27843113` desabilitado, sem environment nem secrets de repositório listados para Actions |
| Vercel | Preview Git Ready no PR #13. A conexão recebe 403 em `GET /v13/deployments/{idOrUrl}` para `cleyziz1s-projects`. O fetch protegido falha na fase de lookup. O provedor indicou ausência de autorização no escopo da equipe. Password Protection, Trusted Sources e regras de rede exigem inspeção autenticada |
| Cloudflare publicado | Worker `cine-pomp`, deployment `ca8aba90-e131-4bf8-8299-4b53610eeff1`, versão `6c70c823-1816-47f1-9406-eea4ab747d45`, origem Wrangler. Bindings observados `ASSETS`, `ENVIRONMENT` e `WATCH_TOGETHER_ROOMS`. O SHA publicado não constava dos metadados consultados |
| Cloudflare staging | API 404, código 10007 para `cine-pomp-staging`. O nome e o binding estavam no arquivo, o serviço persistente ainda precisa de primeira publicação |
| Cloudflare preview | Worker `cine-pomp`, build `2c7ac01b-a50d-47ae-8053-01e0325b59f7`, SHA `9f0154520f2fbf43e88d93bd61976a600d23479c`, trigger `dcb6a7d7-ee99-460f-8086-56c91a9a046e`, raiz `/`, build customizado vazio. O comando `npx wrangler preview` em Wrangler 4.166.0 terminou em falha por falta de bloco `previews`. O log também pediu configuração de Durable Objects. Não houve deployment desse build |

## Operação da nova configuração

1. **Vercel Git** publica o frontend. O Actions verifica o preview por HTTPS, com SHA de build, rotas, asset e API. Para executar, use a URL imutável do preview dessa revisão e a credencial de automação no environment `vercel-preview`, por meio de `x-vercel-protection-bypass`. O script limita o destino ao projeto, recusa redirects e inspeciona o SHA servido. Configure a credencial pelo painel oficial após validar o acesso à equipe. [Proteção de automação Vercel](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)
2. **Workers Builds** recebe o bloco `previews` com assets e namespace Durable Objects por preview, sem crons no bloco e com administração desativada. Valide o backend pelo URL do próprio Worker Preview. Os rewrites existentes do frontend Vercel continuam apontando para o Worker de produção. Seu smoke de API é uma leitura de health. Testes que escrevem sessões requerem um backend isolado. [Isolamento de recursos Cloudflare](https://developers.cloudflare.com/workers/previews/resources/)
3. **Actions** publica workers persistentes com `workflow_dispatch`, branch correspondente, job `verify` verde e environment habilitado. Configure `CLOUDFLARE_RELEASE_ENABLED=true` só no environment cujo Worker foi confiado ao Actions. Confirme no painel que o respectivo target não recebe deploy de Workers Builds. Configure `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` pelos mecanismos já autorizados. Use permissões de edição restritas ao ambiente sempre que a plataforma permitir.
4. O grupo de concorrência Cloudflare é comum a staging e produção e não cancela um deploy em andamento. A branch é reconferida antes de publicar. O SHA é associado ao deploy e exposto pelo health. Reexecução com o mesmo SHA já ativo valida o release e dispensa nova publicação. O gate revalida o ambiente antes de aceitar o resultado. Esse controle cobre o Actions e depende da exclusividade de publicação por serviço.
5. Registre a revisão prévia e nova no PR, confirme frontend e backend publicados e faça smoke de leitura em produção. Se houver regressão atribuída ao release, só o operador registrado reverte. Use a promoção/rollback do deployment Vercel ou a versão anterior ativa do Worker na Cloudflare. Valide health e rotas novamente. Rollback de código não restaura dados dos Durable Objects.
6. O login e tokens administrativos falham quando `ADMIN_PASSWORD` está ausente em Node e Worker. Antes de promover essa mudança, prepare a configuração administrativa de produção pelo processo autorizado para manter acesso legítimo. A revisão não usa autenticação real de produção.

## Issues e integração

| Issue | Classificação e responsabilidade | Evidência e condição de encerramento |
| --- | --- | --- |
| #3 | Infraestrutura, Codex | Configuração e dry run do Wrangler. Encerrar após preview responder com ambiente e binding isolados |
| #4 | Bug de áudio, Codex backend e Antigravity player | PRs #7 e #5. Recorte real confirmou a perda da faixa, integração precisa confirmar reprodução e fallback em preview |
| #6 | Dependência de #4, Codex | Proveniência do sidecar no #7. Validar clique manual e atualização de diagnóstico com cache real antes de encerrar |
| #8 | Segurança, Codex | Removido fallback, testes Node/Worker. Encerrar após validar a política publicada e confirmar acesso administrativo legítimo configurado |
| #10 | Regressão de seek e funcionalidade nova, ambos | #11 é o motor, #13 adapta UI de #12. Duas sessões locais confirmaram seek com IFrame oficial. Smoke integrado e revisão ainda são critérios de merge |

O #1 sobrepõe instruções do #2. Aproveite a revisão e alterações consensuais em um único conjunto. O PR de poltronas #9 permanece isolado. Os agentes registram revisão por SHA no GitHub e param ciclos repetidos após três tentativas sem evidência nova. Nenhuma issue foi encerrada por ter apenas um PR associado.
