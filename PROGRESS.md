# PROGRESS — Cine Pompeia (branch antigravity/fix-reactions-hover)

- Item 0 — Auditoria: [feito] (3 e 4a/4b/4c/4e já entregues pelos PRs #51, #52, #53, #55)
- Item 1 — Reações sobre o vídeo: [feito] (overlay absoluto no #screenWrapper; fullscreen no wrapper)
- Item 2 — Fade/carrossel no hover: [feito] (prévia trocava a capa pelo backdrop 16:9 com fade e ciclava 3 quadros do YouTube; agora usa a própria capa, sem fade)
- Item 3 — Áudio dessincronizado: [feito] (PR #55: tolerância 1,5 s, sidecar sem seeks excessivos; Range já suportado)
- Item 4 — TMDB + trailers: [feito] a/b/c/e (PRs #51–#53); 4d [feito] (prévia 400 ms, um por vez, desmonta ao sair)
- Item 5 — Hover rápido: [feito] (sem layout forçado no pointerover da prévia, observer filtrado, sem backdrop-filter herdado no selo de nota)
- Item 6 — Otimizações: [feito] (cache-bust v9.1.0, hls.js fixado em @1; srcset w185/w342/w500, lazy/async, content-visibility e ETag do catálogo já existiam)
- Item 7 — Varredura final: [pendente]
