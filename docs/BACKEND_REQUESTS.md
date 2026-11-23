# Integração do frontend com mídia v1

Handoff para o Antigravity no PR #22. O [contrato da API](API_CONTRACT.md) é a referência.

1. Peça ao operador o MP4 preparado e o manifesto JSON produzido pelo script. Envie título ou identificador e os campos `size` e `audioTracks` por `POST /api/v1/media/uploads` com a sessão administrativa. Use `id`, `partSize` e `partCount` devolvidos pelo servidor.
2. Ao retomar, consulte `GET /api/v1/media/uploads/:id` e reaproveite as partes persistidas. Peça URLs em `POST /api/v1/media/uploads/:id/parts`. Envie cada Blob diretamente à URL assinada com `PUT`, sem enviar o token da aplicação. Guarde cada ETag retornado pelo R2. Em caso de expiração, solicite outra URL para a mesma parte.
3. Envie a lista `{number, etag}` ao endpoint de conclusão. Exiba sucesso após a resposta com `assetUrl`, `audioTracksUrl` e `coverUrl`. Exiba falhas do servidor e restrinja o mock ao ambiente de demonstração.
4. Leia `tracks` e `recommendedTrackIndex` de `audioTracksUrl`. Cada faixa tem `default`, `language`, `label`, `codec` e `channels`. Derive a presença de pt-BR do inventário e mantenha o idioma desconhecido quando vier `und`. A v1 entrega MP4. Em navegadores sem acesso às faixas nativas, a faixa padrão do contêiner continua funcionando. A comutação alternativa por HLS exige uma integração de entrega adicional.
5. Use `coverUrl` com `size=w185`, `w342` ou `w500`. Renderize `metadata.attribution` em Sobre ou Créditos quando estiver presente. O catálogo Drive e o relógio `serverNowMs` seguem com o contrato atual.

Para testar a interface real, use um Worker e bucket isolados, com login administrativo autorizado. O preview Git do Worker deixa o login desativado. O preview Vercel ainda encaminha os caminhos de API à produção. R2 precisa ser habilitado na conta antes de validar uma gravação.
