# Seleção de áudio — contrato v1 e evidências

Tarefa: #4, branch `codex/audio-language`, base `ef73026931f830285bd48c29c75a8325b7cf74af`.
Codex: backend, processamento e testes. Antigravity: player, PR #5, revisão inicial em `a31f30ffd3df0388034b9a258019e4ec1f411318`.
Nenhum merge ou deploy de produção é parte desta entrega. As correções precisam ser integradas e revisadas juntas.

## Causa e fluxo

O catálogo guarda o ID do Drive. O servidor Node inspeciona o original com FFprobe; o Worker usa o registry estático ou inspeção limitada de cabeçalho. O vídeo pode ser entregue por proxy, MP4 preparado, HLS ou acompanhado de áudio sidecar. O download original não passa pela correção EBML.

Evidência de 22/11/2026: FFprobe consultou o original de Moana, ID `1NforhhY8ngcAv39HhoS7wBHnwH1NdpJ6`: stream absoluto 0 = AC3 `por`, default; stream 1 = AAC `eng`; stream 2 = H264. `por` confirma português pelos metadados, não a variante brasileira nem a fala por audição. Uma cópia local do cabeçalho real, submetida à função existente `patchEbmlHeaderForUnsupportedAudio`, passou a expor somente AAC inglês e vídeo. A função mascara o TrackType AC3; os bytes originais do Drive não são alterados. Portanto existe um caminho concreto que oculta o português na entrega para o navegador.

Outros contribuintes encontrados: backend presumindo pt-BR na faixa 0/en nas demais; player iniciando índice 0; gerador salvando qualquer faixa preferida como `audio_0` sem proveniência; caches incompletos; Worker anunciando preparo bem-sucedido sem transcodificador. Não se afirma reprodução/audição do filme completo no site de produção.

## Contrato de diagnostics

- `audioTracks[].trackIndex`: ordinal original usado em `0:a:N`, estável na lista original. `streamIndex`: índice absoluto FFprobe, que inclui vídeo e legendas. Nenhum é índice de `HTMLMediaElement.audioTracks`.
- `rawLanguage`, `rawTitle`, `metadataSource: ffprobe`, `languageEvidence`: evidência que fundamenta `language`. Dados legados sem evidência recebem `und`. Nome do filme não confirma idioma por faixa. Conflitos explícitos entre tag e título recebem `und`.
- Preferência: pt-BR, pt, pt-PT; sem português, faixa compatível existente; disposição default resolve empates. Seleção manual explícita substitui preferência, mas índice inválido retorna erro, nunca faixa 0 silenciosa.
- `audioSelection.version = 1`, `preferredAudioTrackIndex`, `fallbackAudioTrackIndex`, `limitation`. A preferência não significa que a reprodução já ocorreu.
- `audioTracks[].delivery`: `sidecar` (cache completo, fonte identificada), `remux` (Node com FFmpeg), `native` (depende da correspondência no navegador) ou `unavailable`. `url`, `selectionGuaranteed` e `requiresBrowserTrackMatch` qualificam a entrega. Garantia refere-se ao mapeamento, não à disponibilidade de rede, decodificação ou audição.
- `sidecarAudioUrl` / `sidecarAudioHlsUrl` por faixa só existem com rendition completa cuja origem coincide em ordinal e índice absoluto. O gerador registra `audioRenditions`, cria diretório único e não apaga saídas anteriores. AAC é copiado; formatos incompatíveis são convertidos em derivado AAC. Original e demais faixas permanecem intactos.
- Campos globais legados de sidecar são mantidos apenas quando completos para preservar playback existente. `legacyAudioDelivery` declara idioma `und` e `selectionGuaranteed:false`. **Nunca associar esse cache à faixa 0 ou à preferida por causa do nome `audio_0`.** Caches parciais não são anunciados como completos.
- Worker `/prepare-audio`: 200 somente para rendition identificada, 409 quando precisa de processamento indisponível, 422 para faixa ausente/inválida, 400 JSON inválido. Node valida catálogo e índice; FFmpeg ausente retorna 503. Worker não implementa transcodificação dinâmica Node.

## Aplicação necessária no player (Antigravity)

1. Consumir a preferência confirmada e a entrega da faixa escolhida. Nunca inferir português de `DUBLADO` no nome nem usar posição DOM como fallback de ordinal FFprobe.
2. Usar seleção nativa somente com correspondência inequívoca de metadados expostos; sem correspondência, usar a URL de entrega verificada. Faixas com mesmo idioma exigem identificação adicional, não o primeiro match.
3. Na ausência de AudioTrackList, tentar sidecar/remux da faixa preferida mesmo quando o áudio primário é AAC compatível. Sem mecanismo disponível, explicar limitação e preservar playback atual.
4. Confirmar seleção/persistência e silenciar o áudio anterior somente após o novo carregar; restaurar estado anterior em erro. Limitar tentativas por mudança; não alternar indefinidamente entre fallback e preferência.
5. Preferência salva deve ser validada contra inventário atualizado. Testar as funções realmente executadas em `app.js`, não somente cópias do módulo de teste.

Esses pontos foram publicados na revisão do PR #5. Não há acionamento automático comprovado do Antigravity. A versão inicial desse PR ainda não satisfaz o contrato; testes unitários verdes isoladamente não autorizam integração.

## Validação e limites

- `npm run lint`, `npm run build:vercel`, `npm test` em cópia temporária sem `.env`/`.git`; 57 testes aprovados, zero skips, Node 26.12.1 local. CI utiliza Node 22, a verificar no PR.
- Testes novos cobrem pt-BR, pt, en, desconhecido/conflitante, prioridade, escolha manual, ordinais com vídeo/legenda, cache incompleto/incorreto, disponibilidade Worker/Node e respostas de erro.
- FFmpeg real criou MKV e MP4 com áudio inglês 440 Hz e português 880 Hz, além de legenda. Derivados preferencial e manual mantiveram hashes dos pacotes AAC; SHA-256 dos originais permaneceu igual e as duas faixas originais continuaram presentes.
- Edge 158.0.4370.33 reproduziu quatro derivados (MKV/MP4, preferencial/manual), readyState 4; análise WebAudio mediu 878,91 Hz e 439,45 Hz respectivamente. `audioTracks` não estava exposto. São sinais sintéticos identificados por metadados, não fala portuguesa nem teste integral da UI.
- Evidência local mantida em `%TEMP%/cine-audio-validation-mNLRDR/browser-audio-evidence.json`; amostras em `%TEMP%/cine-audio-fixture-ioBIJ8`. Nenhum arquivo de mídia/cache real foi regenerado.
- Metadados incorretos sem contradição detectável não podem ser corrigidos automaticamente sem audição/inspeção. Caches FFprobe/registry ainda dependem de atualização quando o arquivo Drive muda sob o mesmo ID; não há garantia de versão remota neste contrato. Exigir reprobe e novo derivado antes de migrar cache legado.
- A geração de cache real exige procedimento operacional separado, validação de duração e escuta, armazenamento e publicação revisados. Não execute `generate-full-audio-cache.js` como lint; inclusive `--audit-only` escreve registros. O comando com IDs gera mídia e atualiza registries.
- Preview Cloudflare possui falha de infraestrutura já registrada em #3; não mascarar o check. Não alterar credenciais/proteções/produção para contornar.

## Reprodução dos testes locais

Em cópia isolada: `npm ci`, `npm run lint`, `npm run build:vercel`, `npm test`. Se npm bloquear o script de instalação do FFmpeg, disponibilizar binário aprovado via `CINE_TEST_FFMPEG`; o teste de mídia registra skip explicitamente quando ausente. O teste de mídia informa o diretório temporário gerado e não o remove. Não executar a aplicação completa apenas para testar: sua inicialização pode sincronizar catálogo e gerar mídia.

## Inventário e transmissão dos filmes

`node scripts/audit-audio-catalog.mjs [catálogo.json] [registry.json] [diretório-de-probes]` gera JSON na saída padrão. Lê apenas metadados locais e separa disponibilidade da entrega indicada pelo registry. Cada linha registra o ID técnico, as faixas, codec, idioma, disposição padrão quando conhecida e a origem da evidência. `not-tested` significa que a disponibilidade ou a reprodução ainda precisa ser verificada. Um cabeçalho ausente não equivale a arquivo indisponível nem a ausência de áudio.

O snapshot versionado contém 29 IDs únicos, todos com FFprobe armazenado disponível na máquina (15 MKV, 9 MP4, 4 WebM e 1 AVI). Há 7 títulos com pt-BR e 12 com português sem pt-BR identificado, 4 somente estrangeiros, 6 com idioma insuficiente, 15 com múltiplas faixas e nenhum probe sem áudio. Cinco têm risco de fallback estrangeiro e cinco não têm uma entrega compatível indicada. Essas últimas categorias são estimativas de compatibilidade, não uma contagem de sessões reportadas.

Em produção, a Vercel e o Worker responderam HTTP 206 e `Accept-Ranges: bytes` para três amostras de MKV. A resposta informou `video/mp4` para bytes Matroska, comportamento de compatibilidade preexistente que exige teste no player antes de mudança. Um recorte de até 256 KiB de cada modo do Worker foi inspecionado com FFprobe. Moana expõe AC3 `por` e AAC `eng` em `raw=1` e apenas AAC `eng` no stream normal. O título `1RVUVf05FlyvnRHW9YiowePQrJfw5IFod` expõe três áudios AC3/EAC3 no bruto e zero após a máscara, sem cache completo. Guerra Civil também perde os dois EAC3 no stream normal, mas o registry indica sidecar legado completo. O FFmpeg produziu um trecho AAC `por` de aproximadamente 1 segundo do recorte bruto do segundo caso. O teste não gera árvore de cache nem modifica o original.

O frontend legado mantém o fallback de sidecar completo para vídeos com áudio original incompatível. O catálogo por faixa continua exigindo proveniência. A migração dos títulos sem entrega no Worker precisa de derivados completos, revisão de capacidade e teste de sincronização do player em preview.
