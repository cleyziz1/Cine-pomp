# Handoff — Cine Pompeia (Controles, Player Próprio e Super Sincronia)

- **Entregue na `main`:** PR #60 (`next`/`prev` + `docs/player-eventos.md`), PR #61 (barra `[⏮ Anterior] [-10s] [▶ Reproduzir/Pausar] [+10s] [⏭ Próximo] [Ressincronizar] [Tela cheia]`, Player Cine Pompeia padrão com interruptor `Player clássico`), PR #62 (unificação da barra) e Super Sincronia (este PR).
- **Eventos (`wt_command` / `POST /api/watch-together/rooms/:roomId/command`):** `play`, `pause`, `seek`, `next` (`playback_next`), `prev` (`playback_prev`), `ended`, `heartbeat`, `queue_add`, `queue_remove`, `queue_reorder`, `change_video`, `set_control_mode`, `close_room`; ping/pong via `wt_ping`/`wt_pong` (WT) e `clock_ping` (Filmes).
- **Regras da fila:** só o anfitrião navega (`403 HOST_ONLY` p/ convidados); `prev` >5s reinicia o atual em 0s, <=5s volta ao anterior; `currentQueueItemId` + `baseVersion` + trava local `navCommandInFlight` bloqueiam clique duplo e `ended` concorrente.
- **Player Cine Pompeia:** padrão ligado (`localStorage` `cine_pompeia_wt_classic_player='1'` ativa `Player clássico`), YouTube IFrame API oficial (`controls=0&modestbranding=1&rel=0&disablekb=1&iv_load_policy=3&playsinline=1`), `pointer-events: none` no iframe, clique=play/pause, duplo clique=tela cheia.
- **Parâmetros Super Sincronia (WT e Filmes):**
  - Calibração de relógio: rajada de 5 pings na conexão (menor RTT) + recalibração de 3 pings a cada `45s`.
  - Batimento leve do anfitrião: `1000ms` (WT corrige âncora no motor se drift do host >= `0.35s`; Filmes envia `playback_heartbeat`).
  - Correção suave: deadband `<= 0.25s` (solta rate em `<= 0.10s`), ajuste de velocidade `0.25s..2.0s` (`1.05`/`0.95` em `<video>`, menor passo suportado no YouTube), seek direto `> 2.0s`, barreira de pronto `<= 900ms`.
  - Indicador: mostra drift real em ms contra o relógio autoritativo; acima de `300ms` muda para `Ajustando • X ms` (nunca exibe `Sincronizado`).
- **Pendências p/ Codex:** opcionalmente adicionar um botão/telemetria agregada de drift máximo da sala no backend se quiser exibir o pior participante para o anfitrião.
