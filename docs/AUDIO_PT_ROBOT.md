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
