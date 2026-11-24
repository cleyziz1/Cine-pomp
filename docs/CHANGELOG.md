# Changelog — Front-end Cine Pompeia (Antigravity)

## 2026-11-23 — Bloco 1: Auditoria e Handoff de Back-end
- **O que mudou**: Criados `docs/BACKEND_HANDOFF.md`, `docs/FRONTEND_REQUESTS.md` e `docs/DECISIONS.md`.
- **Auditoria do baseline**: Front-end legado em `public/` soma **564.04 KB** (HTML+JS+CSS sem minificação ou code-splitting: `app.js` 236.55 KB, `watch-together.js` 148.36 KB, 5 CSS 114.79 KB, `index.html` 63.53 KB).
- **Próximo passo**: Configurar React + Vite + Framer Motion + `hls.js` com code-splitting por rota e construir `<Poster>`, `<AudioTrackSelector>`, `<ChunkedUploadModal>` e `<SyncStatusBar>`.

## 2026-11-23 — Bloco 2: Migração React + Vite + Motion, Poster, Áudio/HLS, Upload em Partes e Sync UI
- **O que mudou**:
  - Configurado Vite 8 (`vite.config.mjs`) compilando `src/frontend/` para `public/dist/` com code-splitting por rota (`React.lazy` + `Suspense`) e `manualChunks` (`vendor-react`, `vendor-motion`, `vendor-hls`, `vendor-icons`).
  - Criados `<Poster>` (lazy, TMDB `srcSet`/`sizes`, skeleton 2:3 com 0 CLS, retry único + fallback), `<AudioTrackSelector>` (auto-seleção `pt-BR`, aviso explícito sem `pt-BR`, `hls.js` lazy, detecção de erro de decodificação/mudo), `<ChunkedUploadModal>` (envio em partes 5 MB com progresso por parte, pausar/retomar, tentar falhas + `inspectMediaFileTracks` binário MP4/MKV sem WASM) e `<SyncStatusBar>` (conectados, atraso em ms, ressincronizar, transição suave Filme ↔ YouTube).
  - Adicionada atribuição oficial do TMDB no rodapé e rota `/v2` em `vercel.json` mantendo `outputDirectory: "public"` intacto.
- **Antes / Depois do bundle**:
  - **Antes (legado `public/`)**: `564.04 kB` (JS+CSS+HTML sem minificação nem code-splitting).
  - **Depois (React + Vite em `public/dist/`)**: carga inicial de **~126.9 kB gzip** (`index.js` 2.32 kB, `index.css` 2.02 kB, `PortalPage` 1.16 kB, `vendor-react` 65.72 kB, `vendor-motion` 48.55 kB, `vendor-icons` 6.17 kB); chunks sob demanda (`CatalogPage` 1.82 kB, `WatchTogetherPage` 3.55 kB, `ChunkedUploadModal` 3.53 kB, `vendor-hls` 180.32 kB carregado apenas em streams `.m3u8`).
- **Validação**: `npm run build:vercel`, `npm run lint` e `npm test` — **67/67 testes passando**.
- **Pendências do Codex**: Implementação das rotas `/api/uploads/*` e `audioTracks` estruturado conforme `docs/FRONTEND_REQUESTS.md`.

## 2026-11-23 — Bloco 3: Correção da Build Cloudflare após PR #22 (`5b635e1`)
- **Causa raiz comprovada pelos logs do build `e367f9c8-992e-4e51-a12a-9e6434286860`**: `npm clean-install --progress=false` falhou com `code 1` em `node_modules/ffmpeg-static/install.js` (`Error: Failed to download ffmpeg b6.1.1.`, `statusCode: 500` em `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/linux-x64.LICENSE`).
- **Correção**: movidos `ffmpeg-static` e `ffprobe-static` para `optionalDependencies` em `package.json` e `package-lock.json`, protegendo Cloudflare Workers Builds e Vercel contra indisponibilidade externa de binários nativos que o Worker não utiliza.

## 2026-11-24 · Segurança do backend

Segredo de assinatura separado da senha, IP de rate limit confiável por runtime, allowlist Socket.IO, preparação de áudio restrita ao catálogo, token no webhook do Drive e CSP com destinos explícitos. O Node exige configuração na inicialização. O Worker fecha a administração e mantém as rotas públicas enquanto faltarem secrets. Veja AUDIT.md e OWNER_ACTIONS.md.

## 2026-11-24 · Idioma, preparo, capas e CI

A seleção de áudio respeita tags, evidência do título, índice manual e compatibilidade. O Worker rejeita Range incongruente. O preparo de mídia gera MP4 e manifesto local. O upload retomável, a rota com binding MEDIA opcional, capas locais versionadas e a CI de contrato isolada estão disponíveis neste candidato. A inspeção atual não mostrou truncamento da Vercel. A ativação R2 e o consumo da interface ainda dependem do ambiente e da integração.

## 2026-11-24 — Bloco 4: Melhorias na SPA JS Puro (`public/`) — Capas, Áudio, Performance, Watch Together e Admin
- **O que mudou**:
  - **Auditoria (`docs/FRONTEND_AUDIT.md`)**: mapeados tamanhos dos arquivos em `public/`, 3 scripts bloqueantes no `<head>` (`hls.js`, `socket.io`, `peerjs`) e fallbacks quebrados para `placehold.co`.
  - **Capas resilientes (`public/poster-renderer.js`, `public/assets/poster-placeholder.svg`, `public/app.js`, `public/style.css`, `public/index.html`)**: helper `window.renderPoster()` com cadeia única `poster (TMDB srcset w185/w342/w500) → posterLocal → posterFallbackUrl → /assets/poster-placeholder.svg`, `loading="lazy"`, `decoding="async"`, `width="342" height="513"`, skeleton 2:3 (0 CLS) e rodapé oficial de atribuição TMDB.
  - **Áudio e recuperação no player (`public/app.js`)**: priorização `pt-BR` com `languageConfidence` → `defaultAudioTrack` do catálogo → `pt-BR`/`pt` → primeira faixa compatível; rótulo `"Faixa N (CODEC) — idioma não identificado"` para `und`; aviso explícito quando todas as faixas são incompatíveis sem fallback; cadeia de stream `mediaUrl → recommendedCustomPlayerUrl → streamUrl → /api/videos/:id/stream`; detecção de `stalled`/`waiting` repetidos e erro de decodificação com botões `"Tentar outra faixa"` e `"Recarregar"`.
  - **Performance & CSS (`public/index.html`, `public/style.css`, `public/poster-renderer.js`)**: `defer` nos 6 scripts (3 → 0 scripts bloqueantes no `<head>`), `content-visibility: auto; contain-intrinsic-size: 0 320px` nas fileiras, `@media (prefers-reduced-motion: reduce)` e `window.runViewTransition()`.
  - **Watch Together UI (`public/watch-together.js`)**: exibição do atraso estimado de sincronia (`~X ms`) em `#wtSyncStatusText` junto ao status conectado/reconectando (zero alteração de protocolo ou endpoints).
  - **Painel Admin (`public/app.js`, `public/style.css`)**: visualização de status de capa (`Capa OK`/`Fallback`), resumo de faixas de áudio e seletor de faixa padrão via `PATCH /api/admin/movies/:id/audio-default` (com fallback gracioso).
- **Antes / Depois (`public/` core SPA)**:
  - **Scripts bloqueantes no `<head>`**: `3` → `0` (`hls.js`, `socket.io`, `peerjs` agora com `defer`).
  - **Requisições externas de placeholder (`placehold.co`)**: eliminadas (`0`, substituídas por `/assets/poster-placeholder.svg` de `1.59 KB`).
  - **Peso total dos assets core da SPA**: `564.04 KB` → `583.00 KB` (+18.96 KB para `poster-renderer.js`, placeholder SVG, recuperação de áudio, telemetria de atraso e controles admin).
- **Pendências do Codex**: campos opcionais `posterLocal`, `mediaUrl`, `defaultAudioTrack`, `languageConfidence` e rota `PATCH /api/admin/movies/:id/audio-default` registrados em `docs/FRONTEND_REQUESTS.md`.
