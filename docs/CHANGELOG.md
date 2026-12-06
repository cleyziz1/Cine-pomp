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

## 2026-11-24 — Bloco 5: Sala de Filmes — 20 Poltronas, Identidade Persistente, Avisos com Fade, Sincronia de Entrante Tardio, Reações Fixas, Remoção de PWA e Suíte Playwright E2E
- **Causas raiz identificadas e corrigidas (`docs/AUDIT.md`)**:
  - **PWA instalável indevido (Tarefa 7 / AC8)**: `public/index.html` continha `<link rel="manifest">` e `public/sw.js` existia em `public/`. Removidos o link e `sw.js`, esvaziado o manifesto residual, bloqueado `beforeinstallprompt` e adicionado desregistro ativo de Service Workers + limpeza de `caches` no carregamento.
  - **Duplicação de participantes e falta de retomada no reload (Tarefa 1 / AC2)**: `mySocketId` era volátil e `ensureDefaultCinemaSession` entrava como `"Visitante"` antes da confirmação do nome, além de desistir após 2 tentativas de reconexão. Implementado `cp_client_id` (`crypto.randomUUID()`), confirmação explícita de identidade, reconexão infinita sem duplicar listeners e banner `"Você abriu a sala em outra aba"` em `session_replaced`.
  - **Poltronas travadas em 12 / 6 por fileira (Tarefa 2 / AC1)**: eliminadas todas as referências fixas a `12` e `6`/`A-B` em HTML, JS e CSS; renderização dinâmica via `room.seatLayout` (com fallback em grade por `maxSeats = 20`) e estado visual `.disconnected` durante os 20 s de carência.
  - **Poluição de avisos no histórico do chat (Tarefa 3 / AC6)**: criado `#chatNoticesLayer` separado exibindo `room_notice` com fade-in/fade-out, teto de 3 avisos simultâneos e remoção completa do DOM em `~4,4 s` (`< ttlMs + 1 s`); mensagens de chat usam exclusivamente `textContent` e ignoram `type === 'system'`.
  - **Tela preta e dessincronia em entrantes tardios (Tarefas 4 e 5 / AC4 e AC5)**: `updatePlayerMedia` descartava `room.playback` quando a mídia era a mesma e `applyPlaybackToNativeVideo` limitava `lagSec < 10` e buscava antes de `loadedmetadata`. Implementada calibração `clock_ping` (5 amostras, menor RTT), sequência estrita `loadedmetadata → seek → seeked + canplay → recalcular (> 0,5 s) → play`, botão `"▶ Entrar na sessão"` quando autoplay é recusado, recuperação de 15 s, laço de 1 s nos convidados (`< 0,25 s` histerese, `0,25..1,5 s` `playbackRate` `1 ± 0,05`, `> 1,5 s` seek direto), botão `"Sincronizar com o Anfitrião"` via `request_sync` e `host_time_heartbeat` de 2 s com `isBuffering`.
  - **Anfitrião não via reações (Tarefa 6 / AC7)**: `#screenReactionsLayer` tinha `z-index: 28` (abaixo de overlays) e era clipado por `.screen-stage` / `.screen-wrapper` (`overflow: hidden`). Convertido para camada `position: fixed` (`z-index: 94`) dentro de `#screenWrapper` (compatível com fullscreen), origem por `getBoundingClientRect` da poltrona, pool reutilizável de 30 elementos e limite de envio de 5/s.
  - **Higiene e dissuasão (Tarefa 8 / AC9)**: removidos todos os comentários, `console.*`, `placehold.co` e IDs internos do código cliente da sala de filmes; bloqueados menu de contexto (fora de inputs) e `F12`/`Ctrl+Shift+I/J/C`/`Ctrl+U` na sala de filmes.
  - **Suíte Playwright E2E (Tarefa 9)**: adicionada em `tests/e2e/` (`9/9` testes aprovados em 2 rodadas consecutivas em `PORT=3200` cobrindo Chrome, Chrome sem flag de autoplay, Firefox e WebKit mobile).
- **Dependências do Codex**: merge do PR #29 (`server.js` 20 poltronas + `cinema-room-engine.mjs` + remoção de `manifest.webmanifest` do build script), transporte WebSocket da sala de filmes no Cloudflare Worker (`wss://<worker>/api/rooms/:roomId/ws`), preview Vercel apontando ao Worker de teste e minificação/ofuscação em `dist/`.

## 2026-11-24 — Bloco 6: Ajuste Pós-Merge em Produção (`vercel-prod` & `cf-prod`)
- **Diagnóstico pós-merge no SHA `68eba3d`**:
  - Em `https://cine-pomp.vercel.app`, `window.io("https://cine-pomp.cz-santosf.workers.dev")` disparava polling HTTP `/socket.io/?EIO=4` contra o Cloudflare Worker (que não expõe Socket.IO), gerando erro de CORS no console antes do fallback para `wss://<worker>/api/rooms/:roomId/ws` / P2P.
  - Em `/filmes`, os primeiros cards da fileira inicial usavam `loading="lazy"` abaixo do banner principal, adiando a execução da cadeia de fallback SVG (`handlePosterFallback`) até o scroll manual.
  - Em `page.reload()` no modo P2P fallback, `peerInstance` permanecia registrado alguns segundos se não destruído em `pagehide`.
- **Correções aplicadas (`public/app.js`)**:
  - Desativada instanciação de Socket.IO HTTP polling quando `backendOrigin` é `*.workers.dev` (preservando a conexão WebSocket nativa `connectWorkerRoomWebSocket` e o Socket.IO em Node/localhost).
  - Adicionado `loading="eager"` (`priority: true`) nos 8 primeiros pôsteres da 1ª fileira e listeners JS `load`/`error` em `bindPosterCardClicks` para fallback imediato para `/assets/poster-placeholder.svg`.
  - Adicionada limpeza de `peerInstance` e `roomWs` em `pagehide`.

## 2026-11-25 — Bloco 7: Correção Urgente e Blindagem do Acesso Administrativo em Produção
- **Causa raiz (`docs/ADMIN_INCIDENT.md`)**: O commit `90bfd92` (integrado via PR #15 em `2026-11-23`) removeu a senha padrão embutida e ativou falha fechada (`HTTP 503 "Administração indisponível."`) antes de os secrets `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` existirem no Worker `cine-pomp` (`secrets: []`).
- **Correções e Prevenção (`docs/ADMIN.md`)**:
  - Provisionados `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` como `secret_text` no Worker de produção `cine-pomp` via API Cloudflare.
  - Exigência explícita de `ADMIN_PASSWORD` e `ADMIN_TOKEN_SECRET` nos dois runtimes (`src/worker.js` e `server.js`), expondo `adminConfigured: true|false` em `GET /api/health` e padronizando respostas: `401` (`"Senha incorreta."` no login e `401` em rotas admin sem token), `429` (`"Muitas tentativas. Aguarde e tente de novo."`), `503` (`code: "admin_not_configured"`, `"Administração não configurada no servidor."`) e tratamento de erro de rede/`5xx` no front (`"Não foi possível falar com o servidor."`).
  - Removidas referências à antiga senha padrão das fixtures de teste.
  - Adicionados `"keep_vars": true` em `wrangler.jsonc`, script de pré-voo `scripts/preflight-secrets.mjs`, gerador local `scripts/setup-admin.mjs` (`npm run setup:admin`), workflows `.github/workflows/ci.yml` e `.github/workflows/deploy.yml`, e testes automatizados completos nos dois runtimes (`tests/integration.release-admin.test.mjs`).

## 2026-11-25 · Admin e Google Drive, Fase 1

O catálogo aplicava descobertas antigas após uma exclusão e o Worker recompunha o estado pela semente. A exclusão agora grava uma lápide por ID, inclusive no histórico legado normalizado. O Durable Object usa revisão de snapshot. O fallback da SPA também lê o catálogo efetivo. A lista administrativa e a restauração estão em API_CONTRACT.md. A escrita no Google Drive depende da próxima fase e de teste em pasta isolada.

O smoke pós-merge confirmou que a Vercel dava precedência ao arquivo estático sobre o rewrite de `/drive_catalog.json`. O comando de build da Vercel agora move a semente para fora da saída publicada. O caminho permanece disponível via Worker e o build do Cloudflare continua incluindo a semente.

## 2026-11-25 — Bloco 8: Painel Administrativo ↔ Google Drive (Tarefas 1–8, Lápides, Exclusão em Massa, 3 Modos de Capa, Filtro de Áudio e Upload Retomável)
- **Auditoria e eliminação de auto-sync no front (`docs/ADMIN_UI_AUDIT.md`, `public/app.js`)**:
  - Removidos o polling de `GET /api/drive/sync-status`, a consulta automática em `openDriveManager()` e o fallback `scanDriveFolderClientSide`. A rota de status também deixou de agendar sincronização no Worker. O agendamento do servidor continua independente das leituras do painel.
- **Novos fluxos administrativos na UI padrão (`public/index.html`, `public/style.css`, `public/app.js`)**:
  - **Tarefa 1 (Estado do Drive)**: faixa superior `#adminDriveStatusBanner` via `GET /api/admin/drive/status` exibindo `"Drive: escrita liberada ✅"`, `"Somente leitura ⚠️: configurar conta de serviço (veja docs/ADMIN_DRIVE.md)"` ou erro claro sem alarmismo com link público para `docs/ADMIN_DRIVE.md`.
  - **Tarefa 2 (Modal de exclusão claro)**: modal `#adminDeleteConfirmModal` com opção padrão segura na lixeira (`"Remove do Cine Pompeia e envia o arquivo para a lixeira do Google Drive (recuperável por 30 dias)."`) e seção vermelha separada `"Excluir definitivamente do Drive"` desabilitada em modo somente leitura e bloqueada até digitar o título exato do filme quando a escrita está liberada.
  - **Tarefa 3 (Seleção e exclusão em massa)**: checkboxes por filme, `"Selecionar visíveis"`, barra fixa `#adminBulkActionBar` com `"Excluir selecionados"`, remoção otimista no DOM sem piscar a grade inteira (atualizando o banner herói se necessário), rollback completo de card e lista se recusado, retry automático em `409 catalog_conflict` e painel de resultado por item (`"✔ Enviado para a lixeira"`, `"↪ Movido para _Removidos"`, `"⏳ Tentando de novo"`, `"⚠ Falhou: <motivo>"` + botão `"Tentar de novo"`).
  - **Tarefa 4 (Aba Removidos e Desfazer)**: aba `"Removidos"` reconciliando lápides autoritativas via `GET /api/drive/removed` (data, motivo personalizado preservado, estado no Drive e botão `"↩ Restaurar"` via `POST /api/drive/movies/:id/restore`) + toast de 10 s `"Filme excluído. Desfazer"`.
  - **Tarefa 5 (Edição completa e 3 modos de capa)**: indicadores independentes `"Salvo no catálogo ✔"` e `"Salvo no Drive ✔ / ⏳ / ⚠"`, 3 abas de capa (upload validado por MIME `JPG/PNG/WebP` e `≤ 5 MB` com suporte nativo a `posterFile` multipart na Fase 2, URL colada e seletor de candidatos TMDB / cena extraída), pré-visualização ao vivo antes de salvar, reposicionamento imediato de categoria e checkbox `"Renomear o arquivo no Drive"` desmarcado por padrão.
  - **Tarefa 6 (Apoio à decisão de áudio)**: emblemas por filme (`"Sem áudio compatível"`, `"Áudio em inglês"`, `"Idioma não identificado"`, `"Possível áudio cortado"`) combináveis com o filtro `"Com problema de áudio"` e com a seleção em massa.
  - **Tarefa 7 (Fase 3 — Envio retomável e Substituição)**: aba `"Enviar / Substituir Arquivo"` e botão `"🔄 Substituir"` com detecção de feature para `/api/admin/drive/uploads/session` + `PUT` em blocos (`308`/`200`) + sondagem de `Range` antes de pausar/retomar/tentar de novo + `/api/admin/drive/uploads/complete` mantendo título e capa.
  - **Tarefa 8 (Erros traduzidos e higiene de segredos)**: tradução de todos os códigos HTTP/Drive para português claro e sanitização de tokens/chaves/IDs sensíveis na camada cliente.
- **Revisão e regressões**: exclusão definitiva exige capacidade explícita, um único filme e confirmação do título. Uma exclusão recusada repõe os cards e o destaque. Uma restauração pendente preserva a lápide. O upload consulta o progresso confirmado antes de reenviar blocos após uma interrupção. O Playwright cobre esses fluxos em ambientes de teste, com mutações de produção excluídas da bateria.
- **Sincronização e catálogo**: saídas da pasta relatadas por sincronização ou reconciliação ficam no resultado da execução, sem criar lápides administrativas. Um filme pode voltar ao catálogo quando retorna à pasta.
- **Filtro de áudio**: uma versão compatível informada pelo diagnóstico ou disponível nos arquivos preparados evita um falso aviso de áudio incompatível nas faixas originais.
- **Sessões e restauração**: o painel permite um envio por vez e bloqueia outra criação durante a transferência, a pausa e a recuperação. Uma restauração recusada conserva a lápide e exibe o erro do servidor.

## 2026-11-25 — Bloco 9: Capas Verificadas, Placeholder Determinístico, Nota Honesta e Painel de Identificação (Tarefas 1–7 + Playwright E2E)
- **Auditoria em produção (`docs/COVERS_UI_AUDIT.md`)**:
  - Dos **38 filmes** publicados em `https://cine-pomp.vercel.app`, **12 filmes** (`F1 O Filme`, `Carros 2 JohnL`, `A Odisseia`, `Pinóquio`, `Transformers O Inicio`, `O Corcunda de Notre Dame`, `Looney Tunes`, `Gigantes de Aço`, `Carros 3`, `Batman Morte em Família`, `Batman A Queda do Morcego`, `Bambi`) estavam com `identificationStatus: "pending"`, `posterSource: "ffmpeg_frame_fallback"`, `rating: "8.0"` inventada e `poster: "/media_cache/<id>/poster_fallback.jpg"` respondendo **`HTTP 200 text/html`** (fallback SPA de `wrangler.jsonc`), disparando `onerror` duplo e exibindo o SVG genérico `"Capa indisponível"`.
- **Antes / Depois no Front-end (`public/poster-renderer.js`, `public/assets/poster-placeholder.svg`, `public/index.html`, `public/style.css`, `public/app.js`)**:
  - **Tarefa 1 (Cadeia de imagem sem loop e LCP)**: ordem exata **`posterLocal → poster → backdrop (recortado 2:3) → placeholder`** com guarda `data-handled-error-step` (uma tentativa por etapa, zero loop e eliminação do listener `error` duplicado em `bindPosterCardClicks`), `fetchpriority="high"` sem `loading="lazy"` nos 6 primeiros cards da primeira fileira, `loading="lazy"` nos demais, `aspect-ratio: 2 / 3` (`342×513`, 0 CLS) e `srcset` responsivo do TMDB/servidor.
  - **Tarefa 2 (Placeholder rico determinístico)**: substituído o SVG genérico `"Capa indisponível"` por card gradiente determinístico derivado do hash FNV-1a do título do filme, exibindo monograma, **título**, **ano** e selo discreto **`"Capa pendente"`** com contraste WCAG AAA (`> 10:1`).
  - **Tarefa 3 (Nota honesta)**: removidos os valores fixos `8.5` do HTML (`#heroRating`, `#detailRatingBadge`) e implementada `getHonestMovieRating()` que oculta estrela e número quando `rating` é `null`/vazio ou nota sintética `"8.0"` de ficha não identificada.
  - **Tarefa 4 (Painel `"Capas e identificação"`)**: KPIs (`✔ Capas OK`, `⏳ Pendentes`, `⚠ Para revisar`, `✖ Sem capa`), filtros por estado (`Todos`, `Capas OK`, `Pendentes`, `Para revisar`, `Sem capa`, `Travadas`) compatíveis com `GET /api/admin/covers/status` + `/api/admin/movie-identification/summary`, origem (`TMDB`, `Drive`, `Manual`) e motivo em português, botão `"🔄 Reidentificar"`, escolha de candidato TMDB em **1 clique** direto na linha, capa manual validada (`JPG/PNG/WebP ≤ 5 MB` ou URL com prévia ao vivo e trava `🔒 Travada`) e `"✨ Corrigir todas as capas"` com progresso, fila `202` e resultado por item.
  - **Tarefa 5 (Auditoria honesta)**: substituído `"OK"` genérico por emblemas explícitos por etapa (`Metadados`, `Capa`, `Áudio`, `Miniaturas`) exibindo **`"Desconhecido"`** quando não há evidência real medida.
  - **Tarefa 6 (Atualização ao vivo sem piscar)**: `applySingleMovieLiveUpdate()` e `applyCatalogSyncedPayload()` atualizam `.stream-card` cirurgicamente no DOM (`sameNode === true` nos demais cards) após ações admin ou evento `catalog_synced`.
  - **Tarefa 7 (Atribuição TMDB e acessibilidade)**: rodapé `#tmdbAttributionFooter` com marca oficial do TMDB, `alt` descritivo com o título do filme em todos os cards e contraste AA/AAA validado via Playwright.
- **Evidências visuais capturadas (`390px`, `834px`, `1440px` e painel Admin)**:
  - `390px` (mobile): grade responsiva 2 colunas preservando proporção `2:3` sem deslocamento de layout, exibindo capas reais com nota verificada ao lado de placeholders determinísticos sem estrela falsa.
  - `834px` (tablet) e `1440px` (desktop): fileira principal com os 6 primeiros pôsteres prioritários (`fetchpriority="high"`), recorte central `2:3` de `backdrop`, gradientes determinísticos com título/ano/`"Capa pendente"` e rodapé TMDB visível.
  - Painel Admin (`Capas e identificação`): contadores exclusivos, filtros por estado, faixa de candidatos em 1 clique, selo `🔒 Travada` e auditoria por etapa com `"Desconhecido"` para itens não sondados.

## 2026-11-26 — Bloco 10 (PR 1): Auditoria, Remoção de "Google Drive" Público e Subtítulos/Notas/Títulos Limpos
- **O que mudou**:
  - Criada auditoria concisa em `docs/CATEGORIES_UI_AUDIT.md` e registrado contrato de categorias em `docs/BACKEND_REQUESTS.md` (Seção 7).
  - Removidas todas as menções públicas a `"Google Drive"` / `"Drive"` em `public/index.html` (`#detailCategoryBadge`) e `public/app.js` (título da fileira recente → `"Adicionados recentemente"`, fallback de categoria, busca, estado vazio, detalhe e erros do player). Menções técnicas permanecem restritas ao painel admin.
  - Subtítulo dos cards e modal de detalhes agora usa `ano • gênero principal` (`primaryGenre` → `genres[0]` → `category`), ocultando defensivamente valores técnicos (`Auto`, `Filme`, `Google Drive`) e exibindo só o ano quando não há gênero; sem estrela quando `rating` é nulo/não verificado; pontuação sobrando no fim do título removida na exibição (`sanitizeDisplayTitle`).

## 2026-11-26 — Bloco 10 (PR 2): Fileiras Guiadas por Dados (`GET /api/catalog/home`) com Fallback Local por Gêneros
- **O que mudou**:
  - `loadDriveStreamingCatalog` agora consulta `GET /api/catalog/home` em paralelo com `/api/drive/catalog` (sem sync automático) e renderiza exatamente os títulos recebidos em `rows[]`, omitindo fileiras vazias.
  - Fallback local quando `/api/catalog/home` não existir: `Adicionados recentemente` (últimos 20 por `addedAt`), `Novidades` (ano ≥ ano atual − 1), uma fileira por gênero a partir de `genres[]` (com fallback para `category` limpa; filme aparece em todas as fileiras de seus gêneros; fileiras vazias omitidas) e `Todos os filmes` ao final.
  - Atualização ao vivo (`applySingleMovieLiveUpdate`) invalida cache de fileiras e reposiciona o card automaticamente quando `genres`, `primaryGenre`, `category` ou `year` mudam.

## 2026-11-26 — Bloco 10 (PR 3): Barra de Categorias com Chips, Contagem, Teclado e Integração com Busca
- **O que mudou**:
  - Barra `#catalogCategoryBar` no topo da área de filmes agora é gerada dinamicamente com `Todos`, `Novidades` (quando houver) e os gêneros presentes no catálogo com contagem por chip.
  - Suporte a rolagem horizontal suave, navegação por teclado (`ArrowLeft`, `ArrowRight`, `Home`, `End`, `Enter`, `Space` com `role="tablist"`/`role="tab"`/`aria-selected`), filtro em grade (`.catalog-filtered-section`) e integração direta com `globalSearchInput` sem disparar recarregamento nem sync.

## 2026-11-26 — Bloco 10 (PR 4): Controles de Gênero no Admin e Atualização Ao Vivo
- **O que mudou**:
  - Editor de filme no painel Admin agora traz seleção múltipla da lista canônica de 18 gêneros (limite de 3) e opção `"Travar categorias"` (`genresLocked`), salvando `genres`, `primaryGenre` e `genresLocked` e reposicionando o card ao vivo sem recarregar a página.
  - Lista administrativa ganhou filtro `"Sem categoria"` com contador, botão individual `"Classificar"` (`POST /api/admin/genres/classify/:id`) e botão em lote `"Classificar todos"` (`POST /api/admin/genres/classify-all`) com progresso e resultado.

## 2026-11-26 — Bloco 10 (PR 5): Suíte Playwright nos 3 Ambientes, Relatório, PROJECT_STATE e CODEMAP
- **O que mudou**:
  - Adicionada suíte Playwright `tests/e2e/categories-rows.spec.mjs` cobrindo ausência de `"Google Drive"`/`"Auto"`/`"Filme"` na área pública, fileiras via `GET /api/catalog/home` e fallback local multi-gênero, chips com contagem e teclado, busca integrada, subtítulo/nota nula/pontuação, e admin ao vivo.
  - Publicados `docs/TEST_REPORT_CATEGORIES_UI.md`, `docs/PROJECT_STATE.md` e `docs/CODEMAP.md`.
  - **Validação (2 rodadas consecutivas por ambiente)**: Node local **2/2 PASS x2**, `workerd` local **2/2 PASS x2**, Produção Vercel somente leitura **1/1 PASS x2**, Produção Workers somente leitura **1/1 PASS x2**.

## 2026-12-06 — Revisão das entregas do Codex e do Antigravity (lacunas de segurança e infraestrutura)
- **Webhook do Drive (PR #25 nunca integrado)**: `POST /api/drive/webhook` exige `X-Goog-Channel-Token` igual a `GOOGLE_DRIVE_WEBHOOK_TOKEN` (fail-closed) no Node e agora também existe no Worker, onde antes respondia 404. `POST /api/drive/watch` envia o token ao Google e só aceita a URL HTTPS configurada no servidor.
- **Rate limit de login**: o Node deixou de confiar em `X-Forwarded-For` (só com `TRUST_PROXY`), e o Worker usa apenas `cf-connecting-ip`. Trocar o cabeçalho não zera mais o limite.
- **Socket.IO (Node)**: `cors: '*'` substituído por verificação de origem (mesma origem, localhost e `ALLOWED_ORIGINS`).
- **PWA e mídias ausentes (BACKEND_REQUESTS §1 e §6)**: `public/manifest.webmanifest` removido; `/sw.js`, `/manifest.webmanifest`, `/manifest.json`, `/media_cache/*` e `/posters/*` ausentes respondem 404 no Worker em vez do `index.html` da SPA com 200.
- **SHA do deploy (PR #14)**: `wrangler.jsonc` roda `scripts/write-worker-release.mjs` no build, que grava `WORKERS_CI_COMMIT_SHA`; `/api/health.releaseSha` e o novo `GET /api/release` passam a informar o commit publicado.
- **Validação**: `npm run lint`, `npm run build:vercel`, `npm test` (105/105) e `wrangler deploy --dry-run` com SHA simulado. Regressões em `tests/integration.security-static.test.mjs`.
