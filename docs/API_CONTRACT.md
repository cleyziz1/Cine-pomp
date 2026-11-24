# Contrato de teste e listagem do cinema

## GET /api/rooms

O payload público continua um array de salas. IDs com prefixo TESTE- ficam fora da listagem. O comportamento das salas normais permanece igual. O Worker atual devolve um array vazio, pois a sala de filmes no frontend hospedado usa PeerJS como fallback.

## Protocolos verificados

A sala de filmes no Node usa o namespace padrão do Socket.IO. O Worker atual possui WebSocket para Watch Together em `/api/watch-together/rooms/:id/ws`. Esse endpoint pertence à outra experiência e segue com o contrato existente.

A verificação de aceitação espera `join_room` com `clientId`, confirmação `resumed` e `myPublicId`, poltronas com IDs públicos e aviso `room_notice`. Esses requisitos estão no roteiro de teste e não representam campos já servidos nesta versão.
