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
