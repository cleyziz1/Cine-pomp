# Relatório de ambientes · 2026-11-24

Base da frente `f64002b`. Os testes de aceitação exercitam o código do PR. `cf-sim` indica `wrangler dev` em loopback com Durable Object local. A simulação é evidência adicional e não equivale ao Worker remoto. O preview Vercel isolado e as produções ainda não foram testados.

| Critério | Localhost | Cloudflare teste | Vercel preview | Cloudflare prod | Vercel prod |
| --- | --- | --- | --- | --- | --- |
| AC1 · 20 poltronas | PASSOU · 20/20, 21º recusado e rótulos A1–D5 em duas rodadas | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC2 · recarga e aba duplicada | PASSOU · mesmo ID público e poltrona, 2 participantes e `session_replaced` | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC3 · carência | PASSOU · 20.005 e 20.007 ms, 1 aviso de saída | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC4 · entrada tardia/vídeo | NÃO TESTADO integral · backend passou com diferença de 0 ms no estado; reprodução pendente | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC5 · sincronização com atraso | NÃO TESTADO · suíte de navegador pendente | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC6 · avisos efêmeros | PASSOU no servidor · 0 avisos no histórico, 1 aviso de poltrona a cada janela; DOM não testado | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC7 · reações visuais | NÃO TESTADO · há medição do transporte para 12 | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC8 · sem PWA | FALHOU · manifest no HTML, `manifest.webmanifest` e `sw.js` em 200 | BLOQUEADO · cf-sim reproduz | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC9 · bundle | FALHOU · bundle-base ainda legível, 9 arquivos servidos sem sinais de segredo/mapa em duas rodadas | BLOQUEADO · cf-sim inspecionou 9 arquivos | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC10 · Watch Together | NÃO TESTADO integral · smoke Chrome das três rotas e regressão existente do motor; faltam dois clientes no navegador | BLOQUEADO | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC11 · mídia | NÃO TESTADO integral · 29/29 capas 200 imagem, Range 206; reprodução com áudio pendente | BLOQUEADO · cf-sim: 29/29 capas e Range 206 | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| AC12 · tempo real | PASSOU · 400/400 eventos, p95 9,7 e 6,8 ms, zero duplicatas | BLOQUEADO · cf-sim: Socket.IO voltou 200 HTML sem upgrade | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| Ocultar TESTE- | PASSOU · 0 visíveis em ambas as rodadas | BLOQUEADO · cf-sim não tem sala de filmes no Worker | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |
| Saúde e cabeçalhos | FALHOU · saúde 200/v5, CSP ausente, CORS sem autorização e cache max-age=0 | BLOQUEADO · cf-sim: saúde/CORS aprovados, CSP/cache falharam | BLOQUEADO | NÃO TESTADO | NÃO TESTADO |

## Medições de streaming

`npm run test:stream -- --target=local --readers=20` e o mesmo teste em `cf-test` com `E2E_SIMULATE=1`. O primeiro candidato pelo tamanho declarado foi Moana. O catálogo dizia 1.048.576 bytes. Um Range de 1 byte informou um total real de 1.992.794.821 bytes. A ferramenta usou o total do servidor para amostrar 20 posições do início ao fim.

| Alvo | Respostas válidas | Bytes recebidos | TTFB p95 |
| --- | --- | --- | --- |
| Node local, Drive | 20/20 HTTP 206 | 1.310.720 | 2.184,0 ms |
| Worker local simulado, Drive | 20/20 HTTP 206 | 1.310.720 | 1.217,8 ms |
| Node local, fixture MP4 versionada | 20/20 HTTP 206 | 1.310.720 | 38,9 ms |

Nenhuma página de cota na amostra. Os testes mediram o transporte e não a decodificação de vídeo/áudio.

## Diagnóstico e correções

- O navegador em Vercel tenta Socket.IO na própria origem. No Worker, esse caminho respondeu HTML sem upgrade. A SPA possui fallback PeerJS. O WebSocket nativo do Durable Object pertence a Watch Together e não prova transporte da sala de filmes.
- Na linha de base, o Node admitiu 12/20 clientes, mudou a poltrona na aba duplicada, liberou a vaga imediatamente e gravou cinco avisos no histórico. Após as correções locais, as duas rodadas passaram nos critérios de servidor listados na matriz. O suporte da sala de filmes no Worker ainda precisa de um adaptador e integração com a SPA.
- A proteção de build para Preview Vercel passou a rejeitar rewrites de produção. A preparação de preview dedicado reescreve API e mídia para o Worker isolado e permite mostrar o mesmo destino no frontend.
- `wrangler whoami` e `vercel whoami` retornaram sem autenticação. O Worker autenticado não foi publicado. A alternativa de conta Cloudflare descartável aceita 1.000 assets de até 5 MiB. A build medida tem 1.259 assets e um MP4 de 10.011.701 bytes. A simulação e o dry-run foram executados sem excluir esses arquivos do candidato.
- O PR fica sem auto-merge enquanto a bateria estiver vermelha. Sem merge nesta rodada, não houve verificação pós-merge, publicação ou tag de produção.
