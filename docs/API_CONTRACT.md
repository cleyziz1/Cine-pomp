# Contrato do backend Cine Pompeia

As rotas públicas e URLs de mídia existentes continuam válidas. As mudanças abaixo afetam operações administrativas e erros.

| Método e rota | Autorização e resposta |
| --- | --- |
| `POST /api/auth/login` | JSON `{"password":"<senha>"}`. 200 em caso de sucesso, 401 para senha inválida, 429 por excesso de tentativas, 503 se falta senha ou segredo independente de assinatura. |
| `POST /api/videos/:id/prepare-audio` | Bearer administrativo e filme autorizado no catálogo. 403 sem autorização, 400 para ID inválido após autenticação. O Worker só anuncia derivado pronto se o registro o indicar. |
| `POST /api/drive/webhook` | Cabeçalho `X-Goog-Channel-Token` configurado na criação do canal. 401 se ausente, inválido ou sem configuração. |
| `POST /api/drive/watch` | Bearer administrativo. Usa a URL HTTPS configurada no servidor. Sem configuração de webhook, mantém a sincronização periódica. A resposta não ecoa o token do canal. |
| `GET /api/media-placeholder.svg` | Placeholder local de capa com cache. |

No Node, a inicialização do servidor local exige `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` distintos. A plataforma de Workers injeta Secrets por evento. Se faltarem, a administração fica indisponível e a reprodução pública segue operacional.

O catálogo em `GET /api/drive/catalog` e o diagnóstico existente expõem `audioTracks`, com `trackIndex`, `language`, `codec`, `browserSupported` e `languageConfidence` (`tag`, `title` ou `unknown`). O registro pode informar `defaultAudioTrack` validado contra o inventário. `audioSelection.preferredAudioTrackIndex` prioriza pt-BR por tag, pt-BR por título, escolha manual do registro e a primeira faixa compatível, nessa ordem. Sem evidência suficiente, o idioma é `und`. A escolha manual da interface durante a reprodução continua independente.

## Mídia preparada e capas

- `mediaUrl` é opcional. Quando há um objeto MP4 autorizado no binding `MEDIA`, aponta para `/api/media/:driveFileId`. A rota aceita GET e HEAD, retorna 206 para um intervalo válido e 416 com `Content-Range: bytes */<tamanho>` quando inválido. O servidor local e o Worker sem objeto preservam o streaming do Drive.
- `posterLocal` é opcional e aponta para um asset versionado em `/posters/<id>/`. O valor existente `poster` tem precedência quando válido. A interface pode tentar em seguida `posterLocal` e por fim `/api/media-placeholder.svg`. `posterLocalVariants` pode trazer `w342`, `w500` e `backdrop`. Os caminhos versionados recebem cache imutável.
- `tmdbAttribution` contém `text` e `logoPage` para exibir em Sobre ou Créditos quando houver uso de dados ou imagens do TMDB.

O Worker combina os derivados estáticos e os registros persistidos pelo identificador do arquivo. Edições de título, capa remota e índice manual são preservadas. Capas locais associadas a outra identificação TMDB não substituem a edição persistida. O ETag do catálogo muda quando a mídia ou a arte muda.
