# Auditoria de Front-end — Cine Pompeia (JS Puro em `public/`)

**Data:** 2026-11-24  
**Base auditada:** `origin/main` (`f6c0ac5`)

## 1. Tamanho dos Arquivos em `public/`
| Arquivo | Tamanho (KB) | Função |
| :--- | :---: | :--- |
| `public/app.js` | 236.55 KB | SPA principal: portal, catálogo Drive/TMDB, player HTML5/HLS, áudio `pt-BR`, plateia, reações, admin |
| `public/watch-together.js` | 148.36 KB | Salas Watch Together (`/assistir-junto`): YouTube IFrame API, fila compartilhada, WebSocket/Socket.IO, fullscreen, toasts |
| `public/index.html` | 63.53 KB | Markup completo das views (Portal, Catálogo, Sala Cinema, Watch Together, Modais e Admin) |
| `public/style.css` | 46.09 KB | Estilos globais, catálogo, player cinema, poltronas, modais e animações |
| `public/watch-together.css` | 33.15 KB | Estilos do Watch Together, fila lateral, fullscreen e toasts |
| `public/theme-redesign.css` | 23.18 KB | Sobrescritas visuais e tema cinematográfico |
| `public/portal.css` | 9.55 KB | Estilos do portal inicial (`/`) |
| `public/design-tokens.css` | 2.82 KB | Variáveis CSS (cores, tipografia, raios) |
| `public/sw.js` | 0.50 KB | Service Worker mínimo |
| `public/env-config.js` | 0.32 KB | Gerado em build (`prepare-vercel.js`) |
| **Total bruto (`public/` HTML+JS+CSS)** | **564.04 KB** | **10 arquivos** |

## 2. Scripts de Terceiros e Impacto na Renderização
Em `public/index.html` (linhas 25–28):
- `/env-config.js?v=6.1.0` — inline/síncrono (0.32 KB, define `window.__CINE_POMPEIA_ENV__`).
- `https://cdn.jsdelivr.net/npm/hls.js@latest` — **BLOQUEIA RENDERIZAÇÃO** (sem `defer`, ~500 KB, carregado mesmo no portal `/` e em `/assistir-junto` sem necessidade imediata).
- `https://cdn.socket.io/4.8.1/socket.io.min.js` — **BLOQUEIA RENDERIZAÇÃO** (sem `defer`, usado apenas em localhost).
- `https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js` — **BLOQUEIA RENDERIZAÇÃO** (sem `defer`, usado apenas em salas P2P).
- `public/watch-together.js` e `public/app.js` no fim do `<body>` — sem `defer`.
- Fontes Google (`Cinzel`, `Inter`, `Plus Jakarta Sans`): já possuem `preconnect` e `display=swap`.

## 3. Como `app.js` Carrega e Renderiza Capas
- `createPosterCardHtml(item)` (linha 1834): gera HTML de card usando `item.poster` com fallback inline `buildDefaultPompeiaPosterSvg(title)` via `onerror`, mas sem cadeia estruturada (`poster → posterLocal → posterFallbackUrl → SVG local em public/assets/`), sem `srcset` responsivo (`w185`/`w342`/`w500`), sem skeleton/blur-up unificado em todos os pontos (cards, destaque, busca, modal de detalhes e sala) e sem atribuição do TMDB no rodapé.

## 4. Como o Player Escolhe a Faixa de Áudio
- `selectPreferredAudioTrackIndex()` (linha 3592), `normalizeAudioLangCode()` (linha 3572), `formatAudioTrackDisplayLabel()` (linha 3654), `getSavedAudioTrackForMovie()` / `saveAudioTrackForMovie()` (linhas 3678–3705), `applyNativeAudioTrackSelection()` (linha 3714) e `attachCompatSidecarAudio()` (linha 3751).
- Já prioriza `pt-BR` e persiste escolha em `localStorage`, porém precisa reforçar:
  - Prioridade explícita: `pt-BR` com `languageConfidence` `tag`/`title` > `defaultAudioTrack` do catálogo > primeira faixa compatível (`browserSupported !== false`).
  - Rótulo honesto `"Faixa N (CODEC) — idioma não identificado"` para `und`/`unknown`.
  - Aviso claro `"Este filme não tem áudio compatível com seu navegador"` quando não houver alternativa compatível.
  - Detecção de áudio ausente / `stalled`/`waiting` repetido / erro de decodificação com botões `"Tentar outra faixa"` e `"Recarregar"`.
  - Uso de `mediaUrl` quando disponível no catálogo e fallback multi-endpoint antes de falhar.

## 5. Sincronia e YouTube (`watch-together.js`)
- `YouTubePlayerAdapter` (linhas 342–795): carrega IFrame API sob demanda, controla `loadVideoById`, `cueVideoById`, `seek`, volume e fullscreen.
- Sincronia: `applyAuthoritativeRoomState`, `startSyncLoops`, `connectRealtimeTransport` (WebSocket nativo em produção/Cloudflare Durable Object, Socket.IO em localhost, polling HTTP fallback).
- Melhorias de UI (Tarefa 4): exibir estimativa explícita de atraso de sincronia (`ms`) na topbar da sala junto ao status conectado/reconectando e ao botão `"Ressincronizar"`.
