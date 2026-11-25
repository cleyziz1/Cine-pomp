# Relatório de trailers

Base `4abf865`. As consultas ao catálogo oficial antes do merge foram somente leitura. A YouTube Data API autenticada foi exercitada por fixtures. O ambiente local não tinha `YOUTUBE_API_KEY`.

## Busca real

A primeira execução encontrou 5 de 19 trailers. A segunda e a terceira encontraram 1 de 19. A origem HTML devolveu redirecionamentos `302` nas demais consultas e uma rodada suspendeu a fonte após falha de rede. As medições ficaram abaixo dos 90% solicitados. Todos os resultados aceitos nessas rodadas passaram pela validação oEmbed e tinham entre 45 e 240 segundos. Essa validação não substitui executar o player real.

| Filme | ID confirmado pelo oEmbed | Canal | Segundos | Idioma identificado |
| --- | --- | --- | ---: | --- |
| Clube da Luta | `Fs0-4NLSO2Y` | dedoninja | 151 | Original, legendado em português |
| F1 O Filme | `ZiDphkXCZsQ` | Warner Bros. Pictures Brasil | 149 | pt-BR |
| Carros 2 | `gfYN19v5How` | Capivaronator | 92 | pt-BR |
| Transformers O Início | `uJlHLc6y8CI` | SóTrailers | 162 | pt-BR |
| Gigantes de Aço | `RhEdocbdUEQ` | stopfilmeslocadora | 146 | pt-BR |
| Clube da Luta, segunda seleção | `lJ5281THeKQ` | Top Filmes | 131 | Original |

A busca sem chave não confirmou Looney Tunes O Filme, Pinóquio, A Odisseia, O Corcunda de Notre Dame, Carros 3, Batman Morte em Família, Batman A Queda do Morcego – Parte 1, Bambi, O Espetacular Homem-Aranha, Moana, Homem-Aranha 2, Homem-Aranha 3, Homem-Aranha: Longe de Casa e Homem-Aranha: Sem Volta Para Casa nas três rodadas.

## Validação por ambiente

- Node localhost na porta 3390 e Wrangler na porta 8890. A bateria de Chrome com transporte do YouTube simulado passou duas vezes em cada origem. Ela cobre ausência de requisição antes de hover, reprodução muda e parada simuladas, reaproveitamento de um iframe, economia de dados, toque e erro 150.
- Com o IFrame API real, o Chrome observou o evento PLAYING do trailer de F1 nas duas rodadas em Node e nas duas rodadas em Worker. Algumas requisições auxiliares do YouTube tiveram erro de protocolo HTTP/2 ou resposta 499. A reprodução observada continuou.
- O catálogo experimental /v2 também exibiu o trailer real de F1 no Chrome. O Worker local retornou 503 para uma tentativa de seleção manual contra o oEmbed real. A rota passou com uma resposta simulada e persistiu o bloqueio da seleção.
- O gate exige um Worker com catálogo e pasta de teste e um preview Vercel pareado no mesmo SHA. As prévias automáticas começam bloqueadas por padrão. A verificação remota e o lote oficial continuam pendentes.
