# Orquestração e publicação

## Incidente de publicação de 23/11/2026

O PR #15 integrou a branch de teste OIDC em `main` no commit `e08994e0d526adbc75e6f89aafd91b5811f339c7`. As duas integrações Git publicaram essa revisão. O domínio Vercel resolve para `dpl_XModoM3ztVdQFBy8gmJNJQkmKFUM` e o Worker ativo usa a versão `05aa3818-cbdb-40de-927a-2350dc883cbb`. O painel e seu motor estavam em PRs abertos, e o workflow diagnóstico substituiu o workflow principal na merge. A divergência foi comprovada pelo SHA e pelos assets servidos.

Durante a auditoria, o PR #17 do Antigravity (`151be4e`) integrou fila, seek, poltronas, reações e seleção de áudio à `main` em `2c56b32907c6098090dd170dc00ecce97750778d`. A Vercel publicou `dpl_F3WXcQmXiUQQqgHemFMfC4UAsFh2` e a Cloudflare ativou a versão `861e7259-5a1a-4ec3-b18a-aefebff92183` após o build `11f4649b-e57e-449c-a86d-0f446a9bbb24`. O painel passou a aparecer no domínio público. O workflow seguia restrito à branch de diagnóstico e os endpoints de identificação da entrega ainda faltavam.

O PR #14 foi atualizado sobre a nova main. Ele preserva o frontend, o áudio e as poltronas do #17, restaura o workflow e inclui a correção de reenvio de uma edição da fila após conflito. O deploy continua a cargo das integrações Git. O job de produção lê os domínios, aguarda até cinco minutos por propagação e falha se um dos três caminhos indicar SHA divergente. Somente smokes superados por revisões novas podem ser cancelados.

A identificação de build é pública em `/release.json` na Vercel e em `/api/release` no Worker. Os campos são provedor, ambiente, SHA, ID de build, data e versão do pacote. O job compara o SHA por acesso direto aos dois provedores e pelo rewrite da Vercel para o Worker. Depois verifica que `/assistir-junto` serve o painel. [Variáveis de build da Vercel](https://vercel.com/docs/environment-variables/system-environment-variables) · [Build customizado do Wrangler](https://developers.cloudflare.com/workers/wrangler/custom-builds/)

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
| Vercel | Preview Git Ready no PR #13. Antes de autorizar a equipe `cleyziz1s-projects`, o conector recebia 403 no lookup e clientes sem sessão recebiam 302 para `vercel.com`. A inspeção autenticada confirmou Vercel Authentication com exceção de custom domains, Password Protection desabilitada e sem endereços IP permitidos configurados |
| Cloudflare publicado | Worker `cine-pomp`, deployment `ca8aba90-e131-4bf8-8299-4b53610eeff1`, versão `6c70c823-1816-47f1-9406-eea4ab747d45`, origem Wrangler. O build Workers Builds `172c2cb5-241f-430b-b76c-2b0babfed853` rodou `npx wrangler deploy` para `main` em `ef73026` e registrou esse mesmo ID de versão. Bindings observados `ASSETS`, `ENVIRONMENT` e `WATCH_TOGETHER_ROOMS`. O SHA publicado não constava dos metadados consultados |
| Cloudflare staging | API 404, código 10007 para `cine-pomp-staging`. O nome e o binding estavam no arquivo, o serviço persistente ainda precisa de primeira publicação |
| Cloudflare preview | Worker `cine-pomp`, build `2c7ac01b-a50d-47ae-8053-01e0325b59f7`, SHA `9f0154520f2fbf43e88d93bd61976a600d23479c`, trigger `dcb6a7d7-ee99-460f-8086-56c91a9a046e`, raiz `/`, build customizado vazio. O comando `npx wrangler preview` em Wrangler 4.166.0 terminou em falha por falta de bloco `previews`. O log também pediu configuração de Durable Objects. Não houve deployment desse build |

## Operação da nova configuração

1. **Vercel Git** publica o frontend. O Actions verifica o preview por HTTPS, com SHA de build, rotas, asset e API. Para executar, abra o workflow da branch `main` com `target_env=smoke-vercel`, a URL imutável copiada do deployment e o SHA completo em `preview_sha`. O job `vercel-preview` solicita um token OIDC temporário ao GitHub e envia `x-vercel-trusted-oidc-idp-token`. A regra Vercel exige audiência do projeto, repositório, environment e o workflow em `main`, com destino apenas `preview`. O script limita o destino, recusa redirects e inspeciona ambiente e SHA servidos. [Trusted Sources da Vercel](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/trusted-sources)
2. **Workers Builds** recebe o bloco `previews` com assets e namespace Durable Objects por preview, sem crons no bloco e com administração desativada. Valide o backend pelo URL do próprio Worker Preview. Os rewrites existentes do frontend Vercel continuam apontando para o Worker de produção. Seu smoke de API é uma leitura de health. Testes que escrevem sessões requerem um backend isolado. [Isolamento de recursos Cloudflare](https://developers.cloudflare.com/workers/previews/resources/)
3. **Workers Builds** também é o único publicador do Worker de produção, pelo gatilho de main confirmado nos logs. A publicação de produção ocorre como consequência da integração aprovada no GitHub. Correlacione o SHA do check com a versão ativa no painel. Use os estados do build Git e da versão ativa para evitar reexecuções manuais da mesma revisão.
4. **Actions** publica somente o Worker de staging, em `workflow_dispatch` da branch staging, após verify e com o environment staging habilitado. Configure `CLOUDFLARE_RELEASE_ENABLED=true` e credenciais autorizadas desse environment. O grupo de concorrência não cancela um deploy em execução. O job reconfirma a branch e o SHA antes de publicar. Uma repetição com o SHA já ativo executa apenas o smoke. Git/Vercel e Workers Builds têm agendamento próprio.
5. Registre a revisão prévia e nova no PR, confirme frontend e backend publicados e faça smoke de leitura em produção. Se houver regressão atribuída ao release, só o operador registrado reverte. Use a promoção/rollback do deployment Vercel ou a versão anterior ativa do Worker na Cloudflare. Valide health e rotas novamente. Rollback de código não restaura dados dos Durable Objects.
6. O login e tokens administrativos falham quando `ADMIN_PASSWORD` está ausente em Node e Worker. A política já está na main e o Worker não tem o segredo administrativo configurado. Restaure o acesso administrativo autorizado pelo processo de credenciais da equipe. A revisão não usa autenticação real de produção.

## Issues e integração

| Issue | Classificação e responsabilidade | Evidência e condição de encerramento |
| --- | --- | --- |
| #3 | Infraestrutura, Codex | Build de preview e teste real comprovam isolamento no PR #2. Encerrar quando a configuração estiver integrada à base compartilhada |
| #4 | Bug de áudio, Codex backend e Antigravity player | PRs #7 e #5. Recorte real confirmou a perda da faixa, integração precisa confirmar reprodução e fallback em preview |
| #6 | Dependência de #4, Codex | Proveniência do sidecar no #7. Validar clique manual e atualização de diagnóstico com cache real antes de encerrar |
| #8 | Segurança, Codex | Removido fallback, testes Node/Worker. Encerrar após validar a política publicada e confirmar acesso administrativo legítimo configurado |
| #10 | Regressão de seek e funcionalidade nova, ambos | #11 é o motor, #13 adapta UI de #12. Duas sessões locais confirmaram seek com IFrame oficial. Smoke integrado e revisão ainda são critérios de merge |

O #1 sobrepõe instruções do #2. Aproveite a revisão e alterações consensuais em um único conjunto. O PR de poltronas #9 permanece isolado. Os agentes registram revisão por SHA no GitHub e param ciclos repetidos após três tentativas sem evidência nova. Nenhuma issue foi encerrada por ter apenas um PR associado.


## Preview isolado validado

O build `eb9f5d70-abd9-4625-9c34-24b0f4e1d2b3`, revisão `90bfd92158e16e604dca1d9dc6a77eec87f868b7`, executou Wrangler 4.166.0 com sucesso. O log registrou [o deployment imutável](https://51ae632e-cine-pomp.cz-santosf.workers.dev). Health retornou 200, ambiente preview e Durable Objects ativos. A rota de salas e o JavaScript responderam 200. O login do preview retornou 503. Criei e consultei uma sala descartável no preview, confirmei 404 para o mesmo ID em produção por GET e encerrei a sala só no preview.

O PR #14 combina pipeline e fila compartilhada. Seu [Worker Preview](https://f762d963-cine-pomp.cz-santosf.workers.dev), build `88c553b4-a8c5-4acd-9907-1761f1976f65`, passou seek e fila com dois WebSockets independentes. O destinatário recebeu 80 → 85 s em 188 ms nesse teste. Duas adições preservaram a reprodução, dois términos avançaram uma vez e o ID de sala não existia em produção.

Após a concessão oficial de equipe, a consulta Vercel identificou [o preview imutável](https://cine-pomp-3m04gvnq0-cleyziz1s-projects.vercel.app) em estado READY, SHA `6f7f7c6c2996b3719ff283c39279bdae145f3d38`. O fetch autenticado retornou 200 em `/assistir-junto`, `/filmes`, `/env-config.js`, `/watch-together.js` e `/api/health`. O asset de configuração confirmou o SHA do PR #14. O health por rewrite confirmou que a API do preview frontend ainda aponta para produção. O smoke da Vercel usa apenas leitura. A execução [45084603050](https://github.com/cleyziz1/Cine-pomp/actions/runs/45084603050) testou o job OIDC em uma branch temporariamente autorizada. A mesma URL retornou 302 sem identidade e passou com OIDC, incluindo a verificação do SHA. A regra temporária foi removida após o teste. O disparo recorrente a partir de main fica disponível quando o workflow deste PR for integrado. Na Vercel, o alias de produção resolve para o deployment `dpl_EynfzeoapudCRWsS292NwD9yG8JG` de `ef73026`, também associado à versão do Worker atualmente em produção.
