# Auditoria de mídia e segurança · 2026-11-24

Base Git `f6c0ac5`. A Vercel serve `public/` e encaminha `/api/*` e `/media_cache/*` ao Worker. `/v2` contém a interface paralela introduzida pelo #22. O Worker usa `ASSETS`; FFmpeg só roda localmente.

## Capa e Range em produção

```text
curl -I https://cine-pomp.vercel.app/media_cache/1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6/poster_fallback.jpg
curl -I https://cine-pomp.cz-santosf.workers.dev/media_cache/1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6/poster_fallback.jpg
→ 200, image/jpeg, public, max-age=0, must-revalidate (ambos)

GET /api/gdrive/stream/1AayQ_w6esYnD4tUK2Fl32aORrXNjt06j
Range: bytes=0-1048575
→ ambos os hosts retornaram 206, video/mp4, Content-Range: bytes 0-1048575/2438411852
→ Content-Length: 1048576; bytes recebidos: 1048576
→ SHA-256: 95cde4557633ea82a4402e4d8d6dd05b7dde22b500f3f58db8e06883c0893121
```

O GET foi medido por `fetch` e SHA-256 do corpo efetivamente recebido. A janela testada atravessou o rewrite sem perda. O teste cobre o primeiro MiB de um filme.

## Inventário de áudio

`node -e "for (const f of require('./drive_catalog.json').movies) console.log(f.title, f.audioCodecs)"` listou 29 registros. Oito têm apenas AC-3/E-AC-3 no inventário versionado.

- O Espetacular Homem-Aranha
- Homem-Aranha: Sem Volta Para Casa
- Carros 2
- Harry Potter e o Prisioneiro de Azkaban
- Chicago P.D.: Distrito 21
- Uma Sexta-Feira Mais Louca Ainda
- Máquina de Guerra
- Capitão América Guerra Civil

Esses campos são dados de catálogo. O Worker consulta o registro de derivados e pode devolver mídia compatível já preparada. Ele não transcodifica áudio em tempo real e seu POST de preparação anunciava sucesso mesmo quando a disponibilidade do derivado não estava confirmada.

## Assets e segurança

`wrangler.jsonc` usa `assets.directory=./public`. Sem exclusão em `public/.assetsignore`, os arquivos versionados de `public/media_cache` podem entrar nos assets do Worker. `.vercelignore` exclui esse diretório da Vercel. O Worker também lê `/media_cache/registry.json` e metadados via ASSETS. Excluir toda a pasta sem migrar capas e derivados quebra referências ativas.

O fallback literal de senha já havia sido removido. A assinatura ainda era derivada da senha sem segredo separado. O servidor local aceitava o primeiro IP de `X-Forwarded-For`; o Worker fazia o mesmo quando faltava o IP Cloudflare. O webhook local não validava o token do canal. A rota de preparação não exigia admin nem associação ao catálogo.
