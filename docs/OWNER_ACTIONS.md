# Ações no painel · 2026-11-24

- Cloudflare Workers, projeto `cine-pomp`, Settings → Variables and Secrets. Configure `ADMIN_PASSWORD` e um `ADMIN_TOKEN_SECRET` aleatório e independente como Secrets no ambiente autorizado. Confirme o login após a publicação. O Worker mantém o serviço público disponível e retorna 503 no login enquanto a configuração estiver incompleta.
- Para notificações do Drive, configure `GOOGLE_DRIVE_WEBHOOK_TOKEN`, `GOOGLE_OAUTH_ACCESS_TOKEN` e `GOOGLE_DRIVE_WEBHOOK_URL` no runtime que recebe o webhook. Registre um canal novo em `POST /api/drive/watch` com sessão administrativa. Até lá o polling permanece disponível.
- Abra R2 no painel Cloudflare e habilite o serviço da conta. Crie buckets privados distintos para produção e staging. O API R2 devolveu código 10042 na auditoria anterior. Enquanto isso, o streaming permanece no Drive.
