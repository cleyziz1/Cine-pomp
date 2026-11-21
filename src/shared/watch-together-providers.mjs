// ============================================================================
// CINE POMPEIA — ADAPTADORES E VALIDADOR DE PROVEDORES EXTERNOS ("ASSISTIR OUTROS CONTEÚDOS")
// • Lista estrita de provedores permitidos (iniciando pelo YouTube oficial)
// • Proteção contra XSS, injeção de URL e SSRF (nunca requisita URL arbitrária do usuário)
// • Arquitetura extensível para novos provedores com embed oficial autorizado
// ============================================================================

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com'
]);

/**
 * Converte parâmetros de tempo do YouTube (ex: "90", "1m30s", "1h2m3s") em segundos inteiros.
 */
export function parseTimeParamToSeconds(raw) {
  if (!raw) return 0;
  const str = String(raw).trim().toLowerCase();
  if (/^\d+$/.test(str)) {
    const secs = Number(str);
    return Number.isFinite(secs) && secs >= 0 ? Math.min(secs, 86400) : 0;
  }
  const match = str.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!match || (!match[1] && !match[2] && !match[3])) return 0;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0);
  const s = Number(match[3] || 0);
  const total = h * 3600 + m * 60 + s;
  return Number.isFinite(total) && total >= 0 ? Math.min(total, 86400) : 0;
}

/**
 * Definição declarativa dos provedores suportados oficialmente.
 */
export const SUPPORTED_EXTERNAL_PROVIDERS = Object.freeze({
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    badge: 'YouTube Oficial',
    embedApi: 'youtube_iframe_api',
    capabilities: {
      play: true,
      pause: true,
      seek: true,
      volume: true,
      playbackRate: true,
      officialEmbedOnly: true
    },
    parseUrl(parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (!ALLOWED_YOUTUBE_HOSTS.has(host)) return null;

      let videoId = '';
      let contentType = 'video';
      const pathParts = parsedUrl.pathname.split('/').filter(Boolean);

      if (host === 'youtu.be' || host === 'www.youtu.be') {
        videoId = pathParts[0] || '';
      } else if (pathParts[0] === 'watch') {
        videoId = parsedUrl.searchParams.get('v') || '';
      } else if (pathParts[0] === 'shorts' && pathParts[1]) {
        videoId = pathParts[1];
        contentType = 'short';
      } else if (pathParts[0] === 'embed' && pathParts[1]) {
        videoId = pathParts[1];
      } else if (pathParts[0] === 'live' && pathParts[1]) {
        videoId = pathParts[1];
        contentType = 'live';
      } else if (pathParts[0] === 'v' && pathParts[1]) {
        videoId = pathParts[1];
      }

      videoId = String(videoId).trim();
      if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) {
        return {
          ok: false,
          code: 'INVALID_YOUTUBE_ID',
          error: 'Link do YouTube reconhecido, mas o identificador do vídeo é inválido ou incompleto.'
        };
      }

      const startSeconds = parseTimeParamToSeconds(
        parsedUrl.searchParams.get('t') || parsedUrl.searchParams.get('start') || ''
      );

      return {
        ok: true,
        provider: 'youtube',
        providerLabel: 'YouTube',
        videoId,
        contentType,
        startSeconds,
        canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube.com/embed/${videoId}`,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
      };
    }
  }
});

/**
 * Valida uma URL externa fornecida pelo usuário contra a lista estrita de provedores suportados.
 * Protege contra javascript:, data:, file:, IPs privados e URLs maliciosas.
 */
export function parseAndValidateExternalUrl(rawInput) {
  if (typeof rawInput !== 'string') {
    return {
      ok: false,
      code: 'EMPTY_URL',
      error: 'Informe o link de um vídeo para iniciar a sessão.'
    };
  }

  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048) {
    return {
      ok: false,
      code: 'INVALID_LENGTH',
      error: 'Link vazio ou muito extenso. Cole um endereço válido do YouTube.'
    };
  }

  // Bloqueia explicitamente esquemas perigosos antes de tentar normalizar
  if (/^(javascript|data|vbscript|file|blob|about):/i.test(trimmed)) {
    return {
      ok: false,
      code: 'UNSAFE_SCHEME',
      error: 'Esquema de URL não permitido por segurança.'
    };
  }

  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsedUrl;
  try {
    parsedUrl = new URL(normalized);
  } catch (_) {
    return {
      ok: false,
      code: 'MALFORMED_URL',
      error: 'Não foi possível interpretar este link. Verifique se o endereço está completo.'
    };
  }

  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return {
      ok: false,
      code: 'UNSAFE_PROTOCOL',
      error: 'Apenas links HTTP/HTTPS de provedores suportados são permitidos.'
    };
  }

  // Bloqueia credenciais embutidas na URL (user:pass@host)
  if (parsedUrl.username || parsedUrl.password) {
    return {
      ok: false,
      code: 'UNSAFE_URL_CREDENTIALS',
      error: 'Links contendo credenciais embutidas não são permitidos.'
    };
  }

  for (const providerDef of Object.values(SUPPORTED_EXTERNAL_PROVIDERS)) {
    const result = providerDef.parseUrl(parsedUrl);
    if (result !== null) {
      return result;
    }
  }

  return {
    ok: false,
    code: 'UNSUPPORTED_PROVIDER',
    error:
      'Provedor ainda não suportado. No momento, "Assistir outros conteúdos" aceita links oficiais do YouTube (vídeos, links curtos youtu.be, Shorts e Lives incorporáveis).'
  };
}

/**
 * Consulta metadados e disponibilidade de incorporação usando exclusivamente o endpoint
 * oficial oEmbed do provedor com URL canônica construída a partir do ID já validado.
 * Nunca faz requisições para URLs arbitrárias digitadas pelo usuário.
 */
export async function verifyExternalMediaEmbed(parsedMedia, fetchImpl = globalThis.fetch) {
  if (!parsedMedia || !parsedMedia.ok) {
    return {
      ok: false,
      embeddable: false,
      code: (parsedMedia && parsedMedia.code) || 'INVALID_MEDIA',
      error: (parsedMedia && parsedMedia.error) || 'Mídia inválida.'
    };
  }

  if (parsedMedia.provider === 'youtube') {
    const safeCanonical = `https://www.youtube.com/watch?v=${encodeURIComponent(parsedMedia.videoId)}`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(safeCanonical)}&format=json`;

    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
      let res;
      try {
        res = await fetchImpl(oembedUrl, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller ? controller.signal : undefined
        });
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          embeddable: false,
          code: 'EMBED_DISABLED',
          error: 'O criador deste vídeo desativou a incorporação externa no YouTube.'
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          embeddable: false,
          code: 'VIDEO_NOT_FOUND',
          error: 'Vídeo não encontrado, privado ou removido no YouTube.'
        };
      }
      if (res.ok) {
        const meta = await res.json();
        return {
          ok: true,
          embeddable: true,
          verifiedVia: 'youtube_oembed',
          media: {
            provider: 'youtube',
            providerLabel: 'YouTube',
            videoId: parsedMedia.videoId,
            contentType: parsedMedia.contentType || 'video',
            canonicalUrl: parsedMedia.canonicalUrl,
            embedUrl: parsedMedia.embedUrl,
            startSeconds: parsedMedia.startSeconds || 0,
            title: String(meta.title || `Vídeo do YouTube (${parsedMedia.videoId})`).slice(0, 180),
            author: String(meta.author_name || 'YouTube').slice(0, 120),
            thumbnailUrl:
              typeof meta.thumbnail_url === 'string' && /^https:\/\/i\.ytimg\.com\//.test(meta.thumbnail_url)
                ? meta.thumbnail_url
                : parsedMedia.thumbnailUrl
          }
        };
      }
    } catch (_) {
      // Se o oEmbed falhar temporariamente por rede, permite tentar carregar via IFrame API oficial
      // que validará definitivamente no navegador (códigos 100/101/150)
    }

    return {
      ok: true,
      embeddable: true,
      verifiedVia: 'format_validated_client_check',
      media: {
        provider: 'youtube',
        providerLabel: 'YouTube',
        videoId: parsedMedia.videoId,
        contentType: parsedMedia.contentType || 'video',
        canonicalUrl: parsedMedia.canonicalUrl,
        embedUrl: parsedMedia.embedUrl,
        startSeconds: parsedMedia.startSeconds || 0,
        title: `Vídeo do YouTube (${parsedMedia.videoId})`,
        author: 'YouTube',
        thumbnailUrl: parsedMedia.thumbnailUrl
      }
    };
  }

  return {
    ok: false,
    embeddable: false,
    code: 'UNSUPPORTED_PROVIDER',
    error: 'Provedor não suportado.'
  };
}
