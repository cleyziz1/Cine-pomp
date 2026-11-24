# Contrato de teste e listagem do cinema

## GET /api/rooms

O payload público continua um array de salas. IDs com prefixo TESTE- ficam fora da listagem. O comportamento das salas normais permanece igual. O Worker atual devolve um array vazio, pois a sala de filmes no frontend hospedado usa PeerJS como fallback.

## Protocolos verificados

A sala de filmes no Node usa o namespace padrão do Socket.IO. O Worker atual possui WebSocket para Watch Together em `/api/watch-together/rooms/:id/ws`. Esse endpoint pertence à outra experiência e segue com o contrato existente.

No Node, `join_room` aceita `clientId` UUID e responde `{success, room, mySocketId, myPublicId, resumed, serverNow}`. A identidade privada não sai na resposta nem em `room_state`. A reconexão preserva a poltrona por 20 segundos. Uma aba concorrente recebe `session_replaced` na conexão antiga. Clientes legados podem omitir `clientId` e recebem uma sessão vinculada ao socket.

`room_state` contém 20 poltronas em quatro filas A–D, `seatLayout` e `hostPublicId`. Os campos legados `socketId` e `hostSocketId` permanecem. `room_notice` é efêmero e contém `id, kind, text, ttlMs`. O histórico recebe somente `type: "user"`. Trocas de poltrona aceitam uma a cada 1,5 s e enviam até um aviso por pessoa a cada 3 s.

`clock_ping` responde `{serverNow}`. `request_sync` responde `{playback, media}`. Playback inclui tempo efetivo, `serverTimestamp` e `stateVersion`. Sem heartbeat por mais de 6 segundos, marca `stale`. Somente o anfitrião pode atualizar o heartbeat. Mídia é escolhida por ID autorizado do catálogo.
