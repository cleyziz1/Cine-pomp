# Frontend Requests -> Backend (Codex)

**Data:** 2026-11-23  
**Mantenedor:** Antigravity (Front-end) -> Codex (Back-end)  
**Nota:** Enquanto as rotas abaixo não existirem em `docs/API_CONTRACT.md` e no servidor/Worker, o front-end opera com fallback automático via mocks locais em `src/frontend/mocks/apiMocks.js`.

## 1. Upload em Partes (Multipart Chunked Upload)
- **`POST /api/uploads/init`**
  - Request: `{ fileName: string, fileSize: number, mimeType: string, chunkSize: number, totalParts: number, clientTrackAudit?: { hasPtBr: boolean, tracks: Array<{ codec: string, language: string, compatible: boolean }> } }`
  - Response `201`: `{ ok: true, uploadId: string, chunkSize: number, expiresAt: string }`
- **`PUT /api/uploads/:uploadId/part/:partNumber`**
  - Request: binary body (`application/octet-stream`) + header `X-Chunk-Index`
  - Response `200`: `{ ok: true, uploadId: string, partNumber: number, etag: string, receivedBytes: number }`
- **`GET /api/uploads/:uploadId/status`**
  - Response `200`: `{ ok: true, uploadId: string, uploadedParts: number[], totalParts: number, status: 'uploading' | 'completed' | 'aborted' }`
- **`POST /api/uploads/:uploadId/complete`**
  - Request: `{ parts: Array<{ partNumber: number, etag: string }> }`
  - Response `200`: `{ ok: true, movieId: string, catalogEntry: object }`

## 2. Contrato de Faixas de Áudio e Diagnóstico no Player
- **`GET /api/movies/:id/audio-tracks`** (ou campo padronizado `audioTracks` em `/api/drive/catalog` e `/api/videos/:id/diagnostics`):
  - Esperado por item:
    ```json
    {
      "index": 0,
      "language": "pt-BR",
      "label": "Português (Brasil)",
      "codec": "aac",
      "isDefault": true,
      "compatible": true,
      "hlsUrl": "https://.../audio_0.m3u8"
    }
    ```
  - Quando não houver faixa `pt-BR` confirmada, retornar `hasPtBr: false` explicitamente para o front-end exibir o aviso `"Este filme não tem áudio em português"`.

## 3. Atribuição de Dados de Capas (TMDB)
- Confirmar no catálogo se cada capa vem do TMDB (`posterSource: 'tmdb' | 'drive' | 'custom'`) para reforçar a atribuição exigida no rodapé/sobre.

## 4. Telemetria de Sincronia da Sala

## 2026-11-24 · Contrato de áudio e capas

Preferir mediaUrl quando presente e manter o streaming do Drive como fallback. Usar audioSelection.preferredAudioTrackIndex e preservar escolhas manuais da sessão. Tratar und como idioma desconhecido. Para capas, usar poster, posterLocal e placeholderPoster. Exibir tmdbAttribution em Sobre/Créditos. Remover o fallback placehold.co da UI, que agora tem placeholder local e CSP restrita.

- Incluir `serverNowMs` em todos os snapshots `/api/watch-together/rooms/:roomId` e eventos WS/Socket.IO (já presente no motor atual) para cálculo preciso de atraso de sincronia (`ms`) na UI `#wtSyncStatusText`.

## 5. Campos de Catálogo e Admin para SPA JS Puro (`public/` — 2026-11-24)
- **`posterLocal`** (string | null) nos itens de `/api/drive/catalog`: caminho local ou CDN/R2 para a capa baixada/armazenada pelo backend. O helper `window.renderPoster()` já consome `poster → posterLocal → posterFallbackUrl → /assets/poster-placeholder.svg` com 1 tentativa por etapa.
- **`mediaUrl`** (string | null) nos itens de `/api/drive/catalog`: URL direta de streaming (ex.: R2/CDN) quando disponível; o player tenta automaticamente `mediaUrl → recommendedCustomPlayerUrl → streamUrl → /api/videos/:id/stream`.
- **`defaultAudioTrack`** (number | null) nos itens de `/api/drive/catalog` e **`PATCH /api/admin/movies/:id/audio-default`**:
  - Request: `{ defaultAudioTrack: number }`
  - Response `200`: `{ ok: true, id: string, defaultAudioTrack: number }`
  - Permite ao painel admin definir a faixa de áudio padrão por filme (já com seletor na UI e tratamento gracioso caso a rota retorne 404/501).
- **`languageConfidence`** (`'tag' | 'title' | 'confirmed' | 'inferred' | 'unknown'`) nos itens de `audioTracks` em `/api/videos/:id/diagnostics`: usado pelo seletor automático para priorizar `pt-BR` confirmado antes de `defaultAudioTrack` e exibir `"Faixa N (CODEC) — idioma não identificado"` quando `language === 'und'`.

A SPA atual já consome mediaUrl, posterLocal e a seleção recomendada. O PATCH administrativo permanece pendente. Este PR mantém a configuração do índice via catálogo e atualização local. A integração também deve validar os estados de fallback ao Drive com um objeto R2 real.
