# Changelog

## 2026-11-23 · Mídia v1

- Auditoria. O cadastro atual usa links do Drive e o Worker serve a API. O log do PR #7 registra um caso real em que o áudio português em AC3 não ficou exposto após o patch EBML, enquanto AAC em inglês permaneceu disponível. Nenhum upload truncado pela Vercel foi comprovado. A causa de uma capa específica ainda precisa de reprodução.
- API v1. Upload multipart retomável de MP4, validação de partes e ETag, reprodução com Range, inventário de áudio e capas persistidas com fallback. O catálogo do Drive continua usando as rotas atuais.
- Preparação. FFmpeg local preserva faixas, gera H.264 e AAC estéreo e marca pt-BR como padrão quando identificada. HLS com áudio alternativo está disponível como saída local.
- Ativação. A API Cloudflare retornou o código 10042 e exige habilitar R2 na conta. Restam o bucket dedicado, CORS, credenciais do ambiente, consumo pela interface e prova com bucket real.
