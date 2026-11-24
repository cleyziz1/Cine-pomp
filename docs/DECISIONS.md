# Architectural Decisions Log (Antigravity Front-end)

- 2026-11-23 | Migrar front-end para React + Vite + Framer Motion em `src/frontend/` compilando para `public/dist/` | Mantém `vercel.json` `outputDirectory: "public"` intacto para não quebrar nenhum dos 63 testes existentes nem o pipeline híbrido Vercel/Cloudflare, enquanto entrega a nova SPA React + Motion com code-splitting por rota.
- 2026-11-23 | Usar parser binário leve próprio (`src/frontend/utils/mediaTrackInspector.js`, <4 KB) para inspecionar faixas MP4/MKV no navegador antes do upload | Evita adicionar ~5 MB de WASM (`mediainfo.js`) ao bundle, mantendo carregamento instantâneo e detectando codecs incompatíveis (AC-3/E-AC-3/DTS) e ausência de `pt-BR` via `File.slice()`.
- 2026-11-23 | Envolver toda a aplicação React em `<MotionConfig reducedMotion="user">` e usar apenas `transform`/`opacity` | Garante respeito automático a `prefers-reduced-motion` e zero reflow/CLS.
- 2026-11-23 | Fornecer mocks locais em `src/frontend/mocks/apiMocks.js` para `/api/uploads/*` com fallback automático caso o backend retorne 404/501 | Permite testar e usar a UI de upload em partes imediatamente sem editar o back-end nem bloquear esperando o Codex.
- 2026-11-23 | Mover `ffmpeg-static` e `ffprobe-static` para `optionalDependencies` em `package.json` | O Cloudflare Workers Builds falhou em `5b635e1` (`e367f9c8-992e-4e51-a12a-9e6434286860`) porque `ffmpeg-static/install.js` recebeu HTTP 500 do GitHub Releases durante `npm clean-install`; o Worker nunca usa `ffmpeg-static`, e `server.js` já trata ausência com `try/catch`.

- 2026-11-24 — Manter o streaming do Drive até obter buckets R2 reais. O binding MEDIA é opt-in e o empacotamento preserva os derivados legados com referências ativas.
- 2026-11-24 — Usar verificação de contrato local e somente leitura no Actions para evitar salas de teste em produção e flutuações de provedores externos.
