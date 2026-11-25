# Relatório de busca automática de capas

Base `4abf865` da main. Os testes contra o catálogo oficial foram somente leitura.

## Dry-run público

As primeiras medições encontraram 12, 14 e 15 capas de pelo menos 400 px em amostras de 19 entradas. A rodada final removeu duplicatas das amostras. Encontrou 17 de 19 títulos distintos (89,5%). A repetição isolada de Carros 3 encontrou uma capa de 672 px do AdoroCinema, via DuckDuckGo, totalizando 18 de 19 quando se combinam as medições. Essa segunda aferição pontual não equivale a 18 acertos numa única rodada. Só a DuckDuckGo forneceu capas aprovadas nesta rodada. Google CSE ficou ausente porque não havia chave para o teste.

| Título | Fonte | Largura | Resultado |
| --- | --- | ---: | --- |
| Clube da Luta | DuckDuckGo | 500 | Retrato validado |
| F1 O Filme | DuckDuckGo | 420 | Retrato validado |
| Carros 2 JohnL | DuckDuckGo | 1000 | Retrato validado |
| Transformers O Inicio | DuckDuckGo | 1080 | Retrato validado |
| O Corcunda de Notre Dame | DuckDuckGo | 500 | Retrato validado |
| Gigantes de Aço | DuckDuckGo | 2000 | Retrato validado |
| Looney Tunes O Filme | DuckDuckGo | 1000 | Retrato validado |
| Pinóquio | — | — | Títulos homônimos de anos distintos. Precisa de revisão. |
| A Odisseia | DuckDuckGo | 947 | Retrato validado |
| Carros 3 - (Series Zoiudo) | DuckDuckGo | 672 | Encontrada na nova consulta isolada. A rodada conjunta não produziu um candidato válido. |
| Batman Morte em Família | DuckDuckGo | 780 | Retrato validado |
| Batman A Queda do Morcego - Parte 1 | DuckDuckGo | 500 | Retrato validado |
| Bambi | DuckDuckGo | 1953 | Retrato validado |
| O Espetacular Homem-Aranha | DuckDuckGo | 500 | Retrato validado |
| Moana: Um Mar de Aventuras | DuckDuckGo | 1200 | Retrato validado |
| Homem-Aranha 2 | DuckDuckGo | 440 | Retrato validado |
| Homem-Aranha 3 | DuckDuckGo | 1000 | Retrato validado |
| Homem-Aranha: Longe de Casa | DuckDuckGo | 2000 | Retrato validado |
| Homem-Aranha: Sem Volta Para Casa | DuckDuckGo | 500 | Retrato validado |

## Integração

- Node localhost, porta 3384. A inclusão de Clube da Luta disparou a fila. A primeira rodada automática publicada na API ficou pronta em 5,1 s. O Chrome exibiu o pôster no catálogo a 758 × 1066 px.
- Wrangler localhost, porta 8884. As consultas automáticas do Worker chegaram ao circuito de espera. O agente local preencheu duas fichas isoladas com imagem real e o Worker serviu o JPEG de 758 × 1066 px a partir do SQLite. O Chrome exibiu a capa no catálogo. O fluxo automático remoto permanece pendente.
- A suíte local foi executada duas vezes com 80 testes aprovados. A suíte verifica as seis estruturas de resposta dos provedores, três formatos binários, bloqueio de endereço privado, circuito, backoff e preservação de capa durante edição concorrente.
- Vercel e Cloudflare. A prévia convencional só comprova o build e o bloqueio de acesso à produção. O Worker de staging respondeu 404. Falta o teste com pasta do Drive e Worker dedicados no mesmo SHA da Vercel.

A etapa de reparo em produção ainda não ocorreu. O relatório após publicação deve indicar contagens antes/depois e falhas por fonte. A aceitação com Vercel e Cloudflare isolados permanece obrigatória antes do merge.
