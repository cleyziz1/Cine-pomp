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
- Incluir `serverNowMs` em todos os snapshots `/api/watch-together/rooms/:roomId` e eventos WS/Socket.IO (já presente no motor atual) para cálculo preciso de atraso de sincronia (`ms`) na UI `<SyncStatusBar>`.

## 2026-11-24 · Contrato de áudio e capas

Preferir mediaUrl quando presente e manter o streaming do Drive como fallback. Usar audioSelection.preferredAudioTrackIndex e preservar escolhas manuais da sessão. Tratar und como idioma desconhecido. Para capas, usar poster, posterLocal e placeholderPoster. Exibir tmdbAttribution em Sobre/Créditos. Remover o fallback placehold.co da UI, que agora tem placeholder local e CSP restrita.
