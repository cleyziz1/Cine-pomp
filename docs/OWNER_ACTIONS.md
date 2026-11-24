# Ações no painel · 2026-11-24

- Cloudflare Workers, projeto `cine-pomp`, Settings → Variables and Secrets. Configure `ADMIN_PASSWORD` e um `ADMIN_TOKEN_SECRET` aleatório e independente como Secrets no ambiente autorizado. Confirme o login após a publicação. O Worker mantém o serviço público disponível e retorna 503 no login enquanto a configuração estiver incompleta.
- Para notificações do Drive, configure `GOOGLE_DRIVE_WEBHOOK_TOKEN`, `GOOGLE_OAUTH_ACCESS_TOKEN` e `GOOGLE_DRIVE_WEBHOOK_URL` no runtime que recebe o webhook. Registre um canal novo em `POST /api/drive/watch` com sessão administrativa. Até lá o polling permanece disponível.
- Abra R2 no painel Cloudflare e habilite o serviço da conta. Crie buckets privados distintos para produção e staging. O API R2 devolveu código 10042 na auditoria anterior. Enquanto isso, o streaming permanece no Drive.

## Mídia preparada

1. Com R2 habilitado, crie os buckets. Use 'node scripts/configure-media-binding.mjs <bucket-producao> <bucket-staging>' para gerar a configuração de teste. Valide e incorpore os dois blocos MEDIA à configuração Git antes de publicar. Use buckets distintos e mantenha os previews sem gravação na produção.
2. Com AWS CLI v2 e credenciais de serviço em variáveis de ambiente, defina R2_ACCOUNT_ID e R2_BUCKET. Prepare os arquivos com 'node scripts/prepare-media.mjs pasta overrides.json'. O arquivo de overrides mapeia nomes para driveFileId e languages por índice.
3. Execute 'node scripts/upload-to-r2.mjs prepared_media/manifest.json DRIVE_FILE_ID --apply-catalog' em uma cópia coordenada. Confirme Range e reproduza as duas versões. O arquivo .r2.json ao lado do MP4 permite retomar. Preserve o arquivo original e o manifesto.
4. Para capas, use 'node scripts/prepare-posters.mjs' para auditar. Use '--apply' para escrever apenas os resultados verificados. '--inputs=caminhos.json' associa IDs a fontes locais para extrair um frame. As duas cópias do catálogo devem entrar juntas no PR.
5. GitHub → Rules → rulesets. Após a CI Verify aparecer num PR, selecione esse check para main e habilite auto-merge com as regras de revisão já adotadas. O Actions não muda políticas por conta própria.
