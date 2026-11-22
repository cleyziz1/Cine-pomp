# Seek e fila em Assistir Junto

O projeto usa o mesmo motor autoritativo no Node com Socket.IO, no Worker e no Durable Object. O comando chega pelo transporte já conectado ou por `POST /api/watch-together/rooms/:roomId/command`. Cada conexão recebe o snapshot completo em `wt_state` ou no resultado de entrada. O Node mantém o estado em memória. O Durable Object armazena fila, identidade do item, versões e IDs recentes junto do registro da sala.

## Contrato

- Todos os comandos incluem `participantId`, `participantToken` e um `eventId` único. Reenvie o mesmo ID se não houver confirmação. Socket.IO usa confirmação com timeout e pode reenviar via HTTP.
- `play`, `pause` e `seek` recebem `currentTime` em segundos, `currentQueueItemId` e `baseVersion`. O servidor define o timestamp e incrementa o `version` geral e o `lastPlaybackVersion`. Em conflitos de reprodução a primeira atualização aceita prevalece até o cliente receber o snapshot novo. Comandos obsoletos devolvem `staleIgnored` e o estado atual.
- `queue_add` recebe `url`. Qualquer participante autenticado pode contribuir. O servidor anexa em ordem de aceitação e mantém posição, status e timestamp da reprodução atual. O vídeo de uma sala já encerrada por término pode avançar quando um controlador adicionar item. O teto é de 200 itens futuros.
- `queue_remove` recebe `queueItemId` e `queueVersion`. `queue_reorder` também recebe `toIndex` (índice de destino a partir de 0). Ambos exigem permissão de controle e devolvem 409 com snapshot se a fila mudou. Apenas itens futuros podem ser editados.
- `ended` e `playback_next` identificam o item atual por `currentQueueItemId`. O motor consome um item por transição. O segundo término para o item anterior fica obsoleto, ainda que tenha outro ID de evento. `playback_failed` usa o mesmo mecanismo e exige um erro permanente do YouTube (2, 100, 101 ou 150). Erro transitório, buffering e bloqueio de autoplay deixam o item atual disponível.
- O snapshot expõe `queue`, `queueVersion`, `currentQueueItemId`, `media.videoId`, `playback.basePositionSec`, `playback.status`, `playback.playbackRate`, `playback.serverTimestampMs`, `playback.updatedBy`, `serverNowMs` e `lastPlaybackAction`. Cada item futuro tem `id`, `media` e `addedBy`. Atualização exclusiva da fila não reinicializa o player.

## Player e importação

O seek pelos controles externos já tinha suporte no motor. O iframe podia saltar sem sair de `playing`, situação que o handler original não emitia como comando. O player agora amostra o relógio a cada 500 ms e compara a variação com o progresso esperado. Ignora anúncios, efeitos de seek remoto e amostras antigas. Mudanças confirmadas são aplicadas com `seekTo` e não são reenviadas pelo receptor. Os controles externos continuam sendo a opção previsível para ajustes curtos. O navegador pode desacelerar a amostragem em aba inativa. A política de autoplay existente pode exigir interação do usuário. Consulte a [IFrame Player API](https://developers.google.com/youtube/iframe_api_reference).

O formulário existente coloca links do YouTube na fila. Links de outros provedores continuam sujeitos à permissão de troca de mídia. A fila aceita watch, youtu.be, Shorts e Live. Links com `list` passam pelo endpoint oficial [playlistItems.list](https://developers.google.com/youtube/v3/docs/playlistItems/list), com ordenação pela posição, paginação e credencial apenas no servidor. A variável opcional `YOUTUBE_DATA_API_KEY` precisa estar autorizada no ambiente para importar a playlist. Sem ela a API responde 503 e mantém a fila. Vídeos privados identificados na listagem são filtrados. Restrições de incorporação descobertas durante o playback são informadas pelo IFrame.

## Verificação e colaboração

Issue #10. Codex mantém o motor, os transportes e a ligação mínima com o player. Antigravity revisa o contrato e assume a próxima etapa de interface. O teste em dois contextos Edge usa a página real e Socket.IO local com IFrame simulado. Cobriu 1:20 → 1:25 e retrocesso, pause/play, contribuições simultâneas, três itens sem recarga, término concorrente e reconexão. O teste do Durable Object cobre restauração da fila e deduplicação com armazenamento simulado. Testes unitários cobrem autorização, ordenação e rejeição de comandos antigos, remoção, reordenação e a política para erro permanente.
