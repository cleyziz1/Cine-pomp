# Laboratório de sincronia de filmes

O laboratório usa Chromium e um contexto Playwright isolado por pessoa. Cada execução cria uma sala descartável. O player e a contagem são lidos pelo navegador, sem modificar o código do site. Use apenas ambientes que você tem autorização para testar.

## Preparação

A partir da raiz do repositório, com Node.js 22:

```powershell
npm ci --prefix tests/sync-lab
npm --prefix tests/sync-lab exec -- playwright install chromium
```

## Um comando por ensaio

```powershell
npm --prefix tests/sync-lab run test:sync -- --url=http://127.0.0.1:3000 --bots=4 --minutes=5 --fixture
npm --prefix tests/sync-lab run test:sync -- --url=https://cine-pomp.vercel.app --bots=4 --minutes=5
npm --prefix tests/sync-lab run test:sync -- --url=https://cine-pomp.cz-santosf.workers.dev --bots=4 --minutes=5
npm --prefix tests/sync-lab run test:sync -- --url=http://127.0.0.1:3000 --bots=10 --minutes=5 --fixture
```

Para rodar localhost, inicie o servidor do projeto separadamente. A opção `--fixture` precisa do FFmpeg e serve mídia sintética apenas aos bots. Sem essa opção, o laboratório usa a mídia real do catálogo. Use `--movie=drive_ID` para escolher um cartão do catálogo ou deixe a sala carregar o filme inicial. `--backend=https://...` seleciona um Worker explícito para uma prévia Vercel.

Para medir cinco minutos contínuos de filme real com quatro bots em rede normal e limite de 0,3 s, passe `--bots=4 --minutes=5 --continuous`. O modo completo também exercita uma entrada tardia, recarga, duas abas, fechamento, dez segundos offline, seeks e pausas. `--normal-network` desliga a limitação de banda mantendo os cenários. A duração representa a janela de medição após o início da reprodução.

## Como ler o resultado

O processo sai com código 1 se houver falhas. Os relatórios HTML e JSON ficam em `tests/sync-lab/reports/`. O modo completo mede a diferença para o anfitrião em regime normal, cobra desvio inferior a 0,3 s em até cinco segundos depois dos eventos e registra o indicador que o player mostrou. Para compensar a coleta, as posições de players em reprodução são projetadas para o instante da leitura mais recente usando a velocidade de cada player. O tempo de ida e volta da consulta fica registrado no JSON. Quadros decodificados e dimensões do vídeo são a evidência de que a entrada tardia saiu do estado sem vídeo.

A contagem divergente é registrada inclusive nos 1,5 s de propagação de uma entrada ou saída. Divergências fora dessa janela falham. O relatório compara a média absoluta do primeiro e do último minuto em regime normal, com tolerância de crescimento de 0,05 s para ruído da medição. A coluna de tempo fora de sincronia conta amostras acima do limite de 0,3 s, aproximadamente uma por segundo. O laboratório não enumera participantes de salas reais. Use as salas descartáveis para reprodução dos testes de presença.

## Rede e origem realistas

- `--bitrate=3M` gera a mídia sintética em 640x360 com taxa constante, parecida com um filme do Drive.
- `--origin-latency=600` serve a mídia de uma origem HTTP local com primeiro byte atrasado e respostas de até 8 MB, como o proxy do Worker. Assim a limitação de banda do Chromium também vale para o vídeo.
- `--profiles=normal,10mbps,5mbps,4mbps` define a internet de cada bot, em ordem.
- `--host-map=cine.test` com `--url=http://cine.test:8787` aponta o nome para 127.0.0.1 e usa o Worker local (`npx wrangler dev --port 8787`, com `ALLOWED_ORIGINS=http://cine.test:8787` em `.dev.vars`), que é o mesmo transporte de produção (Durable Object).
- `SYNC_DEBUG=1` mostra no terminal os eventos da barreira de prontidão de cada bot.

O relatório agora traz o tempo até a sala alinhar depois de cada play/seek e a quantidade de travadas por bot. Os seeks e o play usam os botões reais do anfitrião.

## Sala "Assistir junto" (outros conteúdos)

`node wt-run.mjs --url=http://cine.test:8787 --host-map=cine.test --bots=20 --minutes=3` cria uma sala de outros conteúdos com um vídeo direto (MP4 sintético servido aos bots num endereço HTTPS fictício), coloca 20 pessoas com internet `normal,10mbps,5mbps,4mbps`, dá play, testa entrada tardia, +10 s, -10 s, pausa e play pelos botões do anfitrião e mede a diferença de cada um para o anfitrião a cada segundo. Falha se alguém passar de 0,3 s em regime normal. O resumo (mediana, p95, p99, máximo e diferença entre o mais adiantado e o mais atrasado) fica no terminal e em `reports/wt-*.json`. O YouTube não é alcançável do ambiente de teste; o relógio da sala e a correção de desvio são os mesmos, só o player muda.

## Sincronia de lives (aba Lives)

`node live-run.mjs --url=http://cine.test:8787 --host-map=cine.test --bots=20 --provider=twitch` (ou `kick` / `youtube`) cria uma sala de live, coloca as pessoas com o convite rotativo e aperta os botões reais "📡 Sincronizar live" e "⏱ Tempo real". Twitch, Kick e YouTube não são alcançáveis do ambiente de teste, então os players são simulados: Twitch/Kick avisam a hora em que o player recarregou; o YouTube ao vivo usa uma API IFrame falsa com o mesmo relógio de transmissão e um atraso diferente (2 a 12 s) para cada pessoa, com 250 ms de buffer após cada seek. Mede: diferença entre as recargas (Twitch/Kick, limite 400 ms), diferença de posição na live (YouTube, limite 0,5 s), recuperação de quem travou, a sala seguindo o anfitrião e a entrada tardia. Relatório em `reports/live-*.json`.
