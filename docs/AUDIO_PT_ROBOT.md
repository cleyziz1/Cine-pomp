# Áudio em português automático

## Problema
Filmes DUAL brasileiros quase sempre trazem o português em AC-3/E-AC-3 (Dolby) e o inglês em AAC.
O Chrome não decodifica AC-3/E-AC-3 e só ativa a primeira faixa de áudio que consegue tocar, então o
site acabava tocando o inglês. Arquivos com PT em AAC na segunda posição também tocavam inglês.

## Solução (duas camadas)
1. **Worker / server.js, sem conversão** (`src/shared/mkv-tracks.mjs`): lê o elemento Tracks do MKV/WebM,
   identifica idioma (tag + nome da faixa; tag ausente não vira inglês) e, quando o PT é tocável
   (AAC/Opus/Vorbis/MP3/FLAC), esconde as outras faixas de áudio no cabeçalho (1 byte por faixa, sem mudar
   offsets de Range). Validado no Chromium: MKV com EN 880 Hz + PT 440 Hz passa a tocar 440 Hz.
   O diagnóstico (`/api/videos/:id/diagnostics`) agora traz as faixas reais e `portugueseStatus`
   (`native`, `needs_conversion`, `prepared`, `absent`, `unknown`).
2. **Robô de áudio** (`.github/workflows/audio-pt.yml` + `scripts/audio-robot.mjs`): a cada 30 min
   procura filmes cujo PT o navegador não toca (ou PT fora de ordem em MP4), baixa o arquivo do Drive,
   extrai o PT para AAC estéreo 192k (cópia sem perda se já for AAC) e envia um `.m4a` privado para a
   subpasta `_Áudio Cine Pompeia` do catálogo no Drive. O Worker encontra o arquivo por
   `appProperties.cpAudioFor` e o entrega em `/api/videos/:id/audio-pt.m4a`; o player usa o modo
   sidecar já existente (vídeo mudo + áudio sincronizado).

## Segurança
- O robô não usa segredos: o Worker valida o token OIDC do GitHub Actions (assinatura RS256, audiência
  `cine-pompeia-audio-robot`, repositório, `refs/heads/main` e o arquivo exato do workflow).
- O `.m4a` fica no Drive do dono, não no repositório público.
- Requisito: o Worker precisa de credencial de escrita no Drive com cota (OAuth do dono, conectado pelo
  painel admin). Sem ela, o robô registra aviso e o player mostra "áudio em português sendo preparado".

## Operação
- Rodar manualmente: Actions → "Robô de áudio em português" → Run workflow (opcional: ID do arquivo).
- Reverter um filme: apagar o `.m4a` dele na pasta `_Áudio Cine Pompeia` (o site volta ao áudio original
  em até 10 min).

## Disparo imediato (sem esperar o agendamento)

O agendamento do GitHub (`schedule`) atrasa ou pula execuções: em 2026-12-06/07 ele rodou só 2 vezes em 20 horas, e um filme enviado pelo admin ficou em inglês. Por isso o Worker também chama o robô na hora:

- logo depois de um envio ou troca de arquivo pelo admin (`/api/admin/drive/uploads/complete`);
- quando alguém abre um filme com `portugueseStatus: needs_conversion` (`/api/videos/:id/diagnostics`).

Os disparos são limitados (o mesmo filme no máximo a cada 20 min, qualquer disparo a cada 2 min) e não passam `file_id`, porque o workflow só guarda uma execução pendente.

Requer o segredo **`GITHUB_ROBOT_TOKEN`** nas variáveis de runtime do Worker (Cloudflare → Workers → cine-pomp → Settings → Variables and Secrets): token *fine-grained* do GitHub com acesso só a este repositório e permissão **Actions: Read and write**. Sem ele, o robô continua só no agendamento. O diagnóstico informa `audioRobot.autoTrigger`.

No player, enquanto o português está em conversão, a página confere a cada minuto e troca para o áudio em português sozinha quando ele fica pronto. Escolher a faixa em português antes disso mostra o aviso em vez de não fazer nada.
