# Seek e fila em Assistir Junto

## Sessão e presença

- O painel e o contador usam o mesmo conjunto de `participantId` ativos. Um apelido pode pertencer a várias pessoas. Abas do mesmo navegador e perfil compartilham a sessão da sala. Perfis e navegadores independentes recebem identidades distintas. A ação explícita de sair encerra a participação compartilhada.
- Sessões autenticadas ficam no navegador, separadas por sala, para permitir refresh e múltiplas abas. Refresh e reconexão usam `participantId` e `participantToken` já emitidos. O primeiro POST de entrada aceita uma `joinKey` aleatória de 32 bytes para repetir uma solicitação cuja resposta se perdeu. Ela fica fora dos snapshots públicos. Credenciais inválidas devolvem 403 `INVALID_SESSION` sem criar um participante novo.
- A última conexão fechada marca a sessão como reconectando. Após 45 segundos sem atividade autenticada, a pessoa sai do contador e da lista quando a sala for consultada ou receber um heartbeat. O convidado pode usar sua sessão por até 30 minutos, sujeito à capacidade disponível. O lugar do anfitrião fica reservado. Um socket sem heartbeat também expira.
- O Durable Object restaura sessões do seu próprio armazenamento. O servidor Node local mantém sessões em memória. Após reiniciar o processo local, crie uma sala nova. O backend rejeita snapshots enviados pelo navegador como fonte para recriar identidades e permissões.

## Troca de vídeo

- O cliente usa a versão da sala e o ID do item atual para descartar eventos antigos. Entre vídeos individuais do YouTube, preserva o iframe e espera o vídeo correto ficar pronto antes de aplicar a posição compartilhada. Durante a transição, eventos do player não geram play ou pause para a sala.
- Se o iframe não responder, o cliente tenta remontá-lo. A tela de erro permite recarregar o player da mesma sala. O controle Tela cheia funciona quando o navegador oferece a Fullscreen API. Se o navegador encerrar tela cheia ao trocar o iframe, use o controle novamente.

## Playlist canônica do YouTube

- Criar sala e usar Reproduzir agora resolvem a playlist pelo backend. O item corrente e cada item futuro são vídeos individuais. `sourcePlaylistId` identifica a origem sem ativar a playlist nativa do iframe. A abertura respeita o vídeo ou índice inicial do link quando disponível. Reproduzir agora coloca os sucessores antes dos itens de outras origens.
- Adicionar à fila resolve a lista completa, preserva o vídeo em reprodução e agrupa solicitações simultâneas da mesma playlist. Enquanto a origem estiver no item atual ou na fila, outra adição da mesma playlist mantém a sequência existente. Cada ocorrência de um vídeo dentro da playlist continua com seu próprio ID.
- O backend consulta páginas da API oficial, ordena por posição e ignora entradas privadas ou sem ID de vídeo válido. A lista importada é um snapshot. Reimporte para aplicar mudanças feitas no YouTube. Falhas definitivas de incorporação podem avançar a fila quando o anfitrião identifica o vídeo atual. Falhas locais de HTML5, origem ou autoplay mantêm a posição da sala disponível para recuperação.
- O servidor exige `YOUTUBE_DATA_API_KEY` para playlists. Se estiver ausente, responde 503 `YOUTUBE_IMPORT_UNCONFIGURED`, sem criar uma sequência a partir do navegador. Links de vídeo individual continuam disponíveis. Para salas abertas no formato antigo, o cliente mostra um aviso para escolher outro vídeo ou reimportar o link.

[API oficial de itens da playlist](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/list) · [Estados e erros do player](https://developers.google.com/youtube/iframe_api_reference)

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

Dois contextos Edge também tocaram o vídeo M7lc1UVf-VE com o IFrame oficial. O primeiro teste de retrocesso revelou uma transição para buffering que impedia publicar o salto. O observador passou a manter a última amostra válida durante buffering. Ao repetir, 80,11 → 85 s chegou em 511 ms e 86,89 → 70 s em 486 ms. Cada salto produziu uma única versão de reprodução. As leituras instantâneas dos dois players ficaram iguais na resolução de 0,01 s exibida no diagnóstico. Esses dois pontos medem o teste em localhost e variam com o navegador e a conexão.
