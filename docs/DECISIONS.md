# Decisões

- 2026-11-23 — Rodar a preparação com FFmpeg no computador do operador e publicar MP4 por upload multipart em uma API v1 separada. Isso preserva o catálogo Drive e evita submeter bytes ou transcodificação às funções da Vercel.
- 2026-11-23 — Reusar a autenticação, a normalização de idioma e a configuração TMDB já existentes. A API restringe URLs de capas a provedores conhecidos e mantém o bucket privado.
