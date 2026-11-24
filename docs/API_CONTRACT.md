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
