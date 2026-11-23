# Operação da mídia v1

## Preparar o arquivo localmente

Instale Node.js 22 e FFmpeg com FFprobe. Execute no diretório do repositório.

```powershell
npm ci
node scripts/prepare-media.mjs entrada.mkv filme.mp4 --hls
```

O script cria `filme.mp4` e `filme.mp4.json` em um diretório existente e preserva o arquivo de entrada. Use `FFMPEG_BIN` e `FFPROBE_BIN` para indicar executáveis fora do PATH. O manifesto registra o tamanho e o inventário verificado pelo FFprobe. Use esses campos na criação do upload. A API implementa o caminho MP4. O parâmetro opcional `--hls` também gera um diretório local `filme.hls` com as rendições de áudio. A publicação dessas rendições depende de um caminho de upload e player HLS próprio.

Transcodifique no computador do operador, sem custo de computação em nuvem. Para processamento remoto, use uma fila de trabalhos e um executor FFmpeg externo, por exemplo um computador já disponível como runner autogerenciado. Dimensione tempo, memória, disco e tráfego antes de adotar uma faixa gratuita hospedada. Publicação e verificação do arquivo continuam no mesmo contrato v1.

## Configuração do Worker

| Variável | Uso |
| --- | --- |
| `MEDIA_R2_ACCOUNT_ID`, `MEDIA_R2_BUCKET` | Conta e bucket privado de mídia |
| `MEDIA_R2_ACCESS_KEY_ID`, `MEDIA_R2_SECRET_ACCESS_KEY` | Secrets S3 com leitura e escrita limitadas ao bucket de mídia |
| `MEDIA_ALLOWED_ORIGINS` | Origens adicionais separadas por vírgulas. Inclua apenas os hosts autorizados para testar |
| `ADMIN_PASSWORD` | Secret do login administrativo existente. Em preview, o login continua desativado |
| `TMDB_READ_ACCESS_TOKEN` ou `TMDB_API_KEY` | Autenticação do provedor principal |
| `OMDB_API_KEY`, `FANART_API_KEY` | Fallbacks opcionais |

Habilite R2 na conta, crie um bucket privado dedicado e configure o CORS antes do primeiro upload por navegador. Há um [modelo de CORS](../workers/r2-cors.example.json). Ajuste as origens ao ambiente, mantenha a exposição de `ETag` e preserve a política de expiração de uploads multipart incompletos. Use um bucket separado em staging. A Vercel encaminha as rotas `/api/*` para o Worker e recebe somente os pedidos JSON e respostas de controle.

Use `npm run lint`, `npm test` e `npm run build:vercel` na cópia de validação. Publique pelo PR revisado. Vercel Git e Workers Builds publicam a branch principal. Teste com um arquivo descartável em staging antes de habilitar a interface para o operador. Confira 206, `Content-Range`, ETag e a faixa recomendada. O [contrato versionado](../docs/API_CONTRACT.md) descreve a integração.

Os arquivos do Drive e os caches antigos ficam onde estão. Para migrar um título, prepare e carregue uma cópia autorizada pelo novo fluxo. O frontend precisa consumir o registro v1 para usar o upload, mostrar a capa e expor a seleção de áudio.
