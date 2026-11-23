# Contrato de API de mídia

As rotas existentes de Drive, catálogo e Assistir Junto mantêm seus contratos. Os novos endpoints usam `/api/v1/media` e convivem com o catálogo do Drive. O Worker serve a API, inclusive pelo rewrite Vercel. O navegador envia os bytes direto ao R2.

## Upload administrativo

As requisições abaixo exigem `Authorization: Bearer <token-admin>`, emitido por `POST /api/auth/login`. Envie apenas JSON com `Content-Type: application/json`.

| Método e rota | Corpo | Resposta |
| --- | --- | --- |
| `POST /uploads` | `{"size":9437184,"title":"Exemplo","year":2024,"tmdbId":123,"imdbId":"tt1234567","audioTracks":[{"codec":"aac","channels":2,"language":"pt-BR","label":"Português (Brasil)","default":true}]}` | 201, `{"id":"<uuid>","partSize":8388608,"partCount":2}` |
| `GET /uploads/:id` | — | 200, `{"id":"<uuid>","partSize":8388608,"partCount":2,"parts":[{"number":1,"size":8388608,"etag":"\"…\""}]}`, ou o registro finalizado |
| `POST /uploads/:id/parts` | `{"numbers":[1,2]}` | 200, `{"expiresIn":600,"parts":[{"number":1,"url":"<url-assinada>"}]}` |
| `POST /uploads/:id/complete` | `{"parts":[{"number":1,"etag":"\"…\""},{"number":2,"etag":"\"…\""}]}` | 200, registro finalizado |

Os caminhos da tabela são relativos a `/api/v1/media`. Informe `title` com `year` opcional ou um identificador `tmdbId` ou `imdbId`. Informe também o tamanho e as faixas do MP4 preparado pelo script. Há até 32 números por pedido de assinatura. Use `PUT` com o bloco exato na URL retornada, sem enviar o token da aplicação ao R2. Reserve o ID do upload para retomada. As partes têm 8 MiB, exceto a última. O limite é de 10.000 partes. Compare as partes gravadas antes de reenviar. A finalização compara número, tamanho e ETag de cada parte com o R2. Uma verificação HEAD confirma o tamanho e o ETag do objeto final. ETag multipart é um identificador opaco, independente de hash SHA-256.

O registro retornado ao administrador inclui `id`, `size`, `etag`, `assetUrl`, `coverUrl`, `audioTracksUrl` e `metadata`. Um upload incompleto nunca aparece como mídia pronta. As URLs de leitura incluem um identificador aleatório separado do ID administrativo. Compartilhe essas URLs como acesso não listado. O bucket permanece privado.

## Leitura

| Método e rota | Resposta |
| --- | --- |
| `GET /movies/:key/audio-tracks` | 200, `{"tracks":[{"index":0,"codec":"aac","channels":2,"language":"pt-BR","label":"Português (Brasil)","default":true}],"recommendedTrackIndex":0}` |
| `GET, HEAD /movies/:key/file` | MP4 com `Content-Type: video/mp4`, `Accept-Ranges: bytes` e `ETag`. GET com um Range válido retorna 206 e `Content-Range`. Intervalo inválido retorna 416. |
| `GET, HEAD /movies/:key/cover?size=w342` | Capa com ETag e cache. TMDB fornece w185, w342 e w500. Nos demais provedores o original é usado. Responde 304 para um ETag correspondente. |

O objeto `metadata` contém `title`, `year`, `overview`, `source`, `posterSource` e `attribution`. Quando houver dados ou imagem do TMDB, renderize o texto e o logo oficial em Sobre ou Créditos. Exemplo de atribuição `{"provider":"TMDB","text":"This product uses the TMDB API but is not endorsed or certified by TMDB.","logoPage":"https://www.themoviedb.org/about/logos-attribution"}`.

As respostas de erro usam `{"error":{"code":"PART_MISMATCH","message":"…"}}`. Códigos HTTP previstos incluem 400 para entrada inválida, 403 para falta de autorização, 404 para recurso desconhecido, 409 para partes incoerentes, 413 para JSON acima de 256 KiB (1 MiB na finalização), 415 para tipo de corpo inválido, 416 para Range inválido, 502 para falha do storage e 503 para configuração ausente. Origens cruzadas devem estar autorizadas no Worker e no CORS do R2.
