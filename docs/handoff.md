# Handoff — Cine Pompeia (Tela Cheia HUD, Menu ⋯ e Sincronia Estável)

- **Entregue na `main`:** PRs #60–#63 + este PR (`v9.4.0`): overlay HUD em tela cheia (100% vídeo, auto-hide 3s com fade+translateY, cursor oculto, botão sair discreto `✕`, barra fina 2px na base), 3 grupos de controles (esq: volume; centro: `⏮ -10s ▶/⏸ +10s ⏭`; dir: `🔄 👑 ⛶ ⋯` com Adicionar/Trocar, Sair e Encerrar sala com confirmação inline) e correções definitivas de sincronia.
- **Causas encontradas na sincronia:**
  1. `handleLocalPlayerStateChange` retransmitia `paused` interno do YouTube (buffering/seekTo/foco) como `pause` para toda a sala (`isManualHostPause` burlava `remoteGuard`). **Fix:** no Player Cine Pompeia, eventos internos do iframe nunca emitem play/pause; no modo clássico respeita `remoteGuard` + janela pós-buffering (`2500ms`).
  2. `observeYouTubeSeek` rodava no Player Cine Pompeia e convertia saltos de buffering em `seek` remoto. **Fix:** desativado fora do modo clássico.
  3. Seeks repetidos (>2s) sem cooldown geravam loop de buffering e picos de 1000–1800ms. **Fix:** cooldown de `5000ms` entre seeks duros + ajuste de velocidade no intervalo.
  4. Indicador usava amostra crua instantânea. **Fix:** mediana das últimas 5 amostras (ignora buffering/arraste); verde `<300ms`, amarelo `300–800ms` (`Ajustando`), vermelho só se `>800ms` por `>3000ms`.
- **Parâmetros atuais:** rajada 5 pings + recalibração `45s`; batimento host `1000ms`; deadband `<=0,25s` (solta rate `<=0,10s`); nudge `0,25–2,0s`; hard seek `>2,0s` (cooldown `5s`); barreira pronto `<=500ms`; debounce play/pause `300ms`; auto-hide tela cheia `3000ms`.
- **Eventos (`wt_command` / REST):** `play`, `pause`, `seek`, `next`/`playback_next`, `prev`/`playback_prev`, `ended`, `heartbeat`, `queue_add`, `queue_remove`, `queue_reorder`, `change_video`, `set_control_mode`, `close_room`, `wt_ping`/`wt_pong`.
- **Pendências p/ Codex:** opcionalmente expor telemetria agregada de drift por participante no backend e cobrir o menu `⋯` + cooldown 5s em teste unitário dedicado.
