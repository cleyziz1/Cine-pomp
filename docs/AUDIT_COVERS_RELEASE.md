# Auditoria audiovisual, capas e isolamento

A base analisada foi `84988b7`. As rotas `/`, `/filmes` e `/assistir-junto` continuam na interface estável de `public/`. A interface experimental `/v2` abre as salas na interface estável e mantém o envio indisponível até integrar um backend real.

## Evidências da auditoria

| Conjunto | Antes | Depois | Evidência |
| --- | --- | --- | --- |
| 29 fichas do catálogo inicial | O registro histórico resultava em 19 aprovadas, 5 em atenção e 5 com correções propostas. | 19 aguardam análise, 5 em atenção e 5 com correções propostas. | Classificação reproduzida somente no JSON versionado. Falta reprodução autenticada da mídia real. |
| Clipe sintético de oito segundos com duas faixas AAC | O limite de 600 segundos ou 10 MB podia classificá-lo como crítico. O asset estático do Worker devolvia `200` ao receber Range. | FFprobe confirmou as faixas `por` e `eng`. FFmpeg decodificou vídeo e as duas faixas aos 10%, 25%, 33%, 50%, 75% e 90%. | No Node local, Chrome carregou a capa e avançou para os seis pontos. No Worker local, Chrome avançou para os mesmos pontos. A API e a rota estática retornaram `206` com os bytes esperados e `416` para intervalo fora do arquivo. |
| Registro ausente ou resposta temporária | Dados ausentes podiam ser tratados como falha crítica. | Aguardando análise ou falha temporária, conforme a evidência. | Casos cobertos por testes. |
| Original confirmado corrompido | O critério usado era tamanho e duração. | Erro crítico somente com falha confirmada ligada à versão. | Caso simulado. |

A ferramenta de mídia roda fora do Worker. Use `node scripts/probe-audiovisual.mjs --file <arquivo-local-autorizado> --drive-id <id>`. Defina `FFPROBE_PATH` e `FFMPEG_PATH` se os executáveis não estiverem no PATH. O resultado JSON registra codecs, idiomas e amostras decodificadas sem escrever derivados ou alterar o original. Browser, HTTP Range, HLS e sprites precisam de checagens próprias. O executor não prova se a faixa contém fala em português.

O relatório do Admin real não foi consultado. Não houve credencial de administração nem autorização para acessar mídia privada. A Odisseia, Carros, Super Mario, Robôs, Pinóquio, Minions e Monstros, Gigantes de Aço e Robô Selvagem permanecem sem validação individual na produção.

## Capas

Novos filmes sem capa manual recebem pôster local. O processamento mantém a tarefa junto da ficha e usa o identificador e os dados de versão do arquivo. Inclui espera progressiva para falhas de rede e 429. O TMDB usa a busca em português e detalhes diretos quando o identificador já é conhecido. A imagem precisa vir do CDN aprovado e responder com um MIME de imagem e tamanho aceitável. [Documentação de imagens e atribuição do TMDB](https://developer.themoviedb.org/docs/faq)

A arte da loja da Apple fica fora da seleção automática. Os termos vincularam esse uso à promoção do conteúdo na própria loja. Ainda faltam um segundo fornecedor autorizado e o fluxo de arte gerada. Nenhum provedor pago foi ativado. [Termos do iTunes Search API](https://performance-partners.apple.com/search-api)

## Publicação e mídia

Os rewrites de produção exigem o host público. Um preview comum recebe o catálogo indisponível até ter um Worker isolado. Para gerar a configuração de um artefato de teste, rode `node scripts/create-isolated-preview-config.mjs --worker <origem-de-teste> --output <diretório-de-teste>/vercel.json` e configure `CINE_ISOLATED_PREVIEW_WORKER` no build desse artefato. Rode `node scripts/verify-isolated-preview.mjs --preview <url> --worker <url> --sha <sha>` antes de qualquer teste de mutação. O verificador exige que ambos os hosts sirvam o SHA, que a API seja isolada e que os catálogos correspondam.

A migração de mídia privada permanece pendente. O plano exige inventariar originais e derivados, replicar apenas itens autorizados para uma origem privada, validar autorização e Range 206, testar todos os segmentos do HLS e retirar a exposição das rotas públicas após confirmação. Nenhum dado de Drive ou objeto armazenado foi regravado nesta etapa.

Para os derivados estáticos existentes, o Worker envia o intervalo solicitado e descarta os demais bytes durante a leitura. Quando o binding omite o tamanho, a primeira consulta mede o arquivo e reutiliza o tamanho por ETag no mesmo isolate. Isso resolve o seek dos assets atuais, com leitura adicional no primeiro acesso. Uma origem privada com Range nativo evita ler o prefixo inteiro. [Limites de Range dos assets da Cloudflare](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/#range-requests)

O rollback segue `docs/HYBRID_ARCHITECTURE.md` e o histórico de deployments nos dois provedores. Reverter código não reverte alterações feitas no estado persistente.
