// ============================================================================
// CINE POMPEIA — ADAPTADORES E VALIDADOR MULTIPLATAFORMA ("ASSISTIR OUTROS CONTEÚDOS")
// • Provedores oficialmente suportados:
//   1. YouTube (IFrame Player API oficial — syncLevel: 'full')
//   2. Vimeo (Player API oficial via postMessage + oEmbed — syncLevel: 'full')
//   3. Dailymotion (Embed oficial + oEmbed — syncLevel: 'embed_only', limitação declarada)
//   4. Mídia Direta Autorizada HTML5 / HLS (.mp4, .webm, .m3u8 — syncLevel: 'full')
// • Bloqueio estrito contra XSS, SSRF, IPs privados e detecção clara de sites DRM/não incorporáveis
// ============================================================================

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_PLAYLIST_ID_RE = /^(?!WL$|LL$)[A-Za-z0-9_-]{10,64}$/;
const VIMEO_VIDEO_ID_RE = /^\d{5,12}$/;
const DAILYMOTION_VIDEO_ID_RE = /^[A-Za-z0-9]{5,10}$/;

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

const ALLOWED_VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);
const ALLOWED_DAILYMOTION_HOSTS = new Set([
  'dailymotion.com',
  'www.dailymotion.com',
  'dai.ly',
  'geo.dailymotion.com'
]);

// Plataformas conhecidas que bloqueiam incorporação externa por DRM / X-Frame-Options
const KNOWN_NON_EMBEDDABLE_HOSTS = [
  { match: 'crunchyroll.com', name: 'Crunchyroll' },
  { match: 'netflix.com', name: 'Netflix' },
  { match: 'primevideo.com', name: 'Prime Video' },
  { match: 'disneyplus.com', name: 'Disney+' },
  { match: 'max.com', name: 'Max' },
  { match: 'hbomax.com', name: 'Max' },
  { match: 'globoplay.globo.com', name: 'Globoplay' },
  { match: 'starplus.com', name: 'Star+' },
  { match: 'paramountplus.com', name: 'Paramount+' },
  { match: 'funimation.com', name: 'Funimation' },
  { match: 'hidive.com', name: 'HIDIVE' }
];

const PRIVATE_OR_LOCAL_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|.*\.local|.*\.internal)$/i;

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

export const SUPPORTED_EXTERNAL_PROVIDERS = Object.freeze({
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    badge: 'YouTube Oficial',
    embedApi: 'youtube_iframe_api',
    capabilities: {
      embed: true,
      play: true,
      pause: true,
      seek: true,
      duration: true,
      currentTime: true,
      events: true,
      changeContent: true,
      playlist: true,
      sync: true,
      syncLevel: 'full',
      errorHandling: true,
      officialEmbedOnly: true
    },
    parseUrl(parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (!ALLOWED_YOUTUBE_HOSTS.has(host)) return null;

      let videoId = '';
      let contentType = 'video';
      const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
      const rawList = String(parsedUrl.searchParams.get('list') || '').trim();

      if (host === 'youtu.be' || host === 'www.youtu.be') {
        videoId = pathParts[0] || '';
      } else if (pathParts[0] === 'watch') {
        videoId = parsedUrl.searchParams.get('v') || '';
      } else if (pathParts[0] === 'playlist') {
        contentType = 'playlist';
      } else if (pathParts[0] === 'shorts' && pathParts[1]) {
        videoId = pathParts[1];
        contentType = 'short';
      } else if (pathParts[0] === 'embed' && pathParts[1]) {
        if (pathParts[1].toLowerCase() === 'videoseries') {
          contentType = 'playlist';
        } else {
          videoId = pathParts[1];
        }
      } else if (pathParts[0] === 'live' && pathParts[1]) {
        videoId = pathParts[1];
        contentType = 'live';
      } else if (pathParts[0] === 'v' && pathParts[1]) {
        videoId = pathParts[1];
      }

      videoId = String(videoId).trim();
      const hasValidVideoId = YOUTUBE_VIDEO_ID_RE.test(videoId);

      // Playlists pessoais privadas (WL = Watch Later, LL = Liked Videos) não são incorporáveis
      if ((rawList === 'WL' || rawList === 'LL') && !hasValidVideoId) {
        return {
          ok: false,
          code: 'PRIVATE_YOUTUBE_PLAYLIST',
          error:
            'A playlist pessoal "Assistir mais tarde" (WL) ou "Vídeos marcados com gostei" (LL) é privada da sua conta e não pode ser reproduzida em salas compartilhadas.'
        };
      }

      const startSeconds = parseTimeParamToSeconds(
        parsedUrl.searchParams.get('t') || parsedUrl.searchParams.get('start') || ''
      );

      // Prioriza modo PLAYLIST sempre que houver um identificador de playlist público/válido na URL
      if (rawList && rawList !== 'WL' && rawList !== 'LL') {
        if (!YOUTUBE_PLAYLIST_ID_RE.test(rawList)) {
          if (!hasValidVideoId) {
            return {
              ok: false,
              code: 'INVALID_YOUTUBE_PLAYLIST_ID',
              error: 'Link de playlist do YouTube reconhecido, mas o identificador da playlist é inválido ou incompleto.'
            };
          }
        } else {
          const rawIndex = Number(parsedUrl.searchParams.get('index') || 0);
          // No YouTube, ?index=1 na URL equivale ao índice 0 da IFrame Player API
          const playlistIndex =
            Number.isFinite(rawIndex) && rawIndex >= 1 ? Math.min(500, Math.floor(rawIndex) - 1) : 0;
          const initialVideoId = hasValidVideoId ? videoId : '';

          return {
            ok: true,
            provider: 'youtube',
            providerLabel: 'YouTube Playlist',
            mediaKind: 'PLAYLIST',
            contentType: 'playlist',
            playlistId: rawList,
            playlistIndex,
            initialVideoId,
            videoId: initialVideoId || rawList,
            startSeconds,
            canonicalUrl: initialVideoId
              ? `https://www.youtube.com/watch?v=${initialVideoId}&list=${rawList}`
              : `https://www.youtube.com/playlist?list=${rawList}`,
            embedUrl: `https://www.youtube.com/embed/videoseries?list=${rawList}`,
            thumbnailUrl: initialVideoId ? `https://i.ytimg.com/vi/${initialVideoId}/hqdefault.jpg` : '',
            capabilities: SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
          };
        }
      }

      if (contentType === 'playlist' && !rawList) {
        return {
          ok: false,
          code: 'INVALID_YOUTUBE_PLAYLIST_ID',
          error: 'Link de playlist do YouTube sem parâmetro list= válido.'
        };
      }

      if (!hasValidVideoId) {
        return {
          ok: false,
          code: 'INVALID_YOUTUBE_ID',
          error: 'Link do YouTube reconhecido, mas o identificador do vídeo é inválido ou incompleto.'
        };
      }

      return {
        ok: true,
        provider: 'youtube',
        providerLabel: 'YouTube',
        mediaKind: 'VIDEO',
        playlistId: '',
        playlistIndex: 0,
        videoId,
        contentType,
        startSeconds,
        canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube.com/embed/${videoId}`,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
      };
    }
  },

  vimeo: {
    id: 'vimeo',
    label: 'Vimeo',
    badge: 'Vimeo Oficial',
    embedApi: 'vimeo_player_api',
    capabilities: {
      embed: true,
      play: true,
      pause: true,
      seek: true,
      duration: true,
      currentTime: true,
      events: true,
      changeContent: true,
      sync: true,
      syncLevel: 'full',
      errorHandling: true,
      officialEmbedOnly: true
    },
    parseUrl(parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (!ALLOWED_VIMEO_HOSTS.has(host)) return null;

      const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
      let videoId = '';
      if (host === 'player.vimeo.com' && pathParts[0] === 'video' && pathParts[1]) {
        videoId = pathParts[1];
      } else {
        // Suporta vimeo.com/123456789 e vimeo.com/channels/staffpicks/123456789
        for (let i = pathParts.length - 1; i >= 0; i--) {
          if (VIMEO_VIDEO_ID_RE.test(pathParts[i])) {
            videoId = pathParts[i];
            break;
          }
        }
      }

      if (!VIMEO_VIDEO_ID_RE.test(videoId)) {
        return {
          ok: false,
          code: 'INVALID_VIMEO_ID',
          error: 'Link do Vimeo reconhecido, mas o ID numérico do vídeo não foi encontrado.'
        };
      }

      const hashMatch = (parsedUrl.hash || '').match(/t=([0-9hms]+)/i);
      const startSeconds = parseTimeParamToSeconds(
        parsedUrl.searchParams.get('t') || (hashMatch && hashMatch[1]) || ''
      );

      return {
        ok: true,
        provider: 'vimeo',
        providerLabel: 'Vimeo',
        videoId,
        contentType: 'video',
        startSeconds,
        canonicalUrl: `https://vimeo.com/${videoId}`,
        embedUrl: `https://player.vimeo.com/video/${videoId}`,
        thumbnailUrl: '',
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.vimeo.capabilities
      };
    }
  },

  dailymotion: {
    id: 'dailymotion',
    label: 'Dailymotion',
    badge: 'Dailymotion (Incorporado)',
    embedApi: 'dailymotion_iframe_embed',
    capabilities: {
      embed: true,
      play: false,
      pause: false,
      seek: false,
      duration: false,
      currentTime: false,
      events: false,
      changeContent: true,
      sync: false,
      syncLevel: 'embed_only',
      limitationNote:
        'A incorporação oficial do Dailymotion permite assistir na mesma sala e trocar de episódio juntos, mas não expõe controle remoto de Play/Pause/Seek sincronizado sem SDK parceiro.',
      errorHandling: true,
      officialEmbedOnly: true
    },
    parseUrl(parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (!ALLOWED_DAILYMOTION_HOSTS.has(host)) return null;

      const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
      let videoId = '';
      if (host === 'dai.ly' && pathParts[0]) {
        videoId = pathParts[0];
      } else if (pathParts[0] === 'video' && pathParts[1]) {
        videoId = pathParts[1].split('_')[0];
      } else if (pathParts[0] === 'embed' && pathParts[1] === 'video' && pathParts[2]) {
        videoId = pathParts[2].split('_')[0];
      } else if (parsedUrl.searchParams.get('video')) {
        videoId = parsedUrl.searchParams.get('video');
      }

      videoId = String(videoId || '').trim();
      if (!DAILYMOTION_VIDEO_ID_RE.test(videoId)) {
        return {
          ok: false,
          code: 'INVALID_DAILYMOTION_ID',
          error: 'Link do Dailymotion reconhecido, mas o identificador do vídeo é inválido.'
        };
      }

      return {
        ok: true,
        provider: 'dailymotion',
        providerLabel: 'Dailymotion',
        videoId,
        contentType: 'video',
        startSeconds: parseTimeParamToSeconds(parsedUrl.searchParams.get('start') || ''),
        canonicalUrl: `https://www.dailymotion.com/video/${videoId}`,
        embedUrl: `https://www.dailymotion.com/embed/video/${videoId}`,
        thumbnailUrl: '',
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.dailymotion.capabilities
      };
    }
  },

  direct_media: {
    id: 'direct_media',
    label: 'Vídeo Direto (HTML5/HLS)',
    badge: 'Player Nativo Pompeia',
    embedApi: 'html5_hls_native',
    capabilities: {
      embed: true,
      play: true,
      pause: true,
      seek: true,
      duration: true,
      currentTime: true,
      events: true,
      changeContent: true,
      sync: true,
      syncLevel: 'full',
      errorHandling: true,
      officialEmbedOnly: false
    },
    parseUrl(parsedUrl) {
      // Aceita apenas URLs HTTPS públicas diretas de arquivos de mídia autorizados (.mp4, .webm, .m3u8)
      if (parsedUrl.protocol !== 'https:') return null;
      const host = parsedUrl.hostname.toLowerCase();
      if (PRIVATE_OR_LOCAL_HOST_RE.test(host)) return null;
      const pathname = parsedUrl.pathname.toLowerCase();
      const isHls = pathname.endsWith('.m3u8');
      const isVideoFile = pathname.endsWith('.mp4') || pathname.endsWith('.webm');
      if (!isHls && !isVideoFile) return null;

      const cleanUrl = parsedUrl.toString();
      const baseName = decodeURIComponent(parsedUrl.pathname.split('/').filter(Boolean).pop() || 'Vídeo Direto')
        .replace(/\.(mp4|webm|m3u8)$/i, '')
        .replace(/[._-]+/g, ' ')
        .trim()
        .slice(0, 120);

      // Gera um ID estável e seguro a partir da URL sem usar dados arbitrários como HTML
      let hash = 0;
      for (let i = 0; i < cleanUrl.length; i++) {
        hash = (hash * 31 + cleanUrl.charCodeAt(i)) >>> 0;
      }

      return {
        ok: true,
        provider: 'direct_media',
        providerLabel: isHls ? 'HLS (Player Nativo)' : 'MP4/WebM (Player Nativo)',
        videoId: `direct_${hash.toString(36)}`,
        contentType: isHls ? 'hls' : 'video',
        startSeconds: parseTimeParamToSeconds(parsedUrl.searchParams.get('t') || ''),
        canonicalUrl: cleanUrl,
        embedUrl: cleanUrl,
        streamUrl: cleanUrl,
        titleHint: baseName || 'Vídeo Externo Autorizado',
        thumbnailUrl: '',
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.direct_media.capabilities
      };
    }
  }
});

/**
 * Valida uma URL externa fornecida pelo usuário contra a lista estrita de provedores suportados.
 * Protege contra XSS, SSRF, IPs privados e identifica plataformas DRM não incorporáveis.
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
      error: 'Link vazio ou muito extenso. Cole um endereço válido.'
    };
  }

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

  if (parsedUrl.username || parsedUrl.password) {
    return {
      ok: false,
      code: 'UNSAFE_URL_CREDENTIALS',
      error: 'Links contendo credenciais embutidas não são permitidos.'
    };
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (PRIVATE_OR_LOCAL_HOST_RE.test(host)) {
    return {
      ok: false,
      code: 'PRIVATE_HOST_BLOCKED',
      error: 'Endereços locais ou redes internas não são permitidos por segurança.'
    };
  }

  // Detecta explicitamente serviços com DRM / bloqueio de incorporação externa
  for (const blocked of KNOWN_NON_EMBEDDABLE_HOSTS) {
    if (host === blocked.match || host.endsWith(`.${blocked.match}`)) {
      return {
        ok: false,
        code: 'PROVIDER_EMBED_RESTRICTED',
        providerName: blocked.name,
        error: `${blocked.name} protege seus vídeos com DRM e bloqueia incorporação em outros sites. Por respeito às restrições do provedor, utilize links de plataformas que autorizam embed oficial (YouTube, Vimeo, Dailymotion) ou arquivos diretos autorizados (.mp4, .webm, .m3u8).`
      };
    }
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
      'Provedor não compatível com reprodução incorporada autorizada. Aceitamos YouTube (vídeos, youtu.be, Shorts e Lives), Vimeo, Dailymotion e links HTTPS diretos autorizados (.mp4, .webm, .m3u8).'
  };
}

/**
 * Consulta metadados e disponibilidade de incorporação usando exclusivamente endpoints
 * oficiais oEmbed construídos a partir de IDs validados (nunca faz fetch para hosts arbitrários).
 */
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseYouTubeDurationText(text) {
  const parts = String(text || '').trim().split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export async function resolveYouTubePlaylistItems(playlistId, fetchImpl = globalThis.fetch, options = {}) {
  const cleanListId = String(playlistId || '').trim();
  if (!YOUTUBE_PLAYLIST_ID_RE.test(cleanListId) || typeof fetchImpl !== 'function') {
    return { ok: false, items: [], playlistTitle: '', author: '', unavailableCount: 0 };
  }
  const timeoutMs = Number(options.timeoutMs) || 4500;
  const fetchWithTimeout = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'application/xml,text/html,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8'
        }
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const itemsById = new Map();
  let playlistTitle = '';
  let playlistAuthor = '';
  let unavailableCount = 0;

  // 1. Tenta página HTML pública da playlist (suporta >15 itens e duração)
  try {
    const htmlUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(cleanListId)}`;
    const htmlRes = await fetchWithTimeout(htmlUrl);
    if (htmlRes && htmlRes.ok && typeof htmlRes.text === 'function') {
      const html = await htmlRes.text();
      if (html && html.includes('playlistVideoRenderer')) {
        const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
        if (titleMatch && titleMatch[1]) {
          playlistTitle = decodeXmlEntities(titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, '')).trim().slice(0, 180);
        }
        const rendererRe = /"playlistVideoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"([\s\S]{0,1800}?)"index":\{"simpleText":"(\d+)"\}/g;
        let match;
        while ((match = rendererRe.exec(html)) !== null && itemsById.size < 100) {
          const videoId = match[1];
          const chunk = match[2] || '';
          const titleM = chunk.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"\}/);
          const authorM = chunk.match(/"shortBylineText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/);
          const durSecM = chunk.match(/"lengthSeconds":"(\d+)"/);
          const durTextM = chunk.match(/"lengthText":\{[^}]*"simpleText":"([0-9:]+)"/);
          let title = '';
          let author = '';
          try {
            if (titleM && titleM[1]) title = JSON.parse(`"${titleM[1]}"`);
          } catch (_) {
            if (titleM && titleM[1]) title = titleM[1];
          }
          try {
            if (authorM && authorM[1]) author = JSON.parse(`"${authorM[1]}"`);
          } catch (_) {
            if (authorM && authorM[1]) author = authorM[1];
          }
          const durationSec = durSecM
            ? Number(durSecM[1]) || 0
            : durTextM
            ? parseYouTubeDurationText(durTextM[1])
            : 0;
          if (/^\[(Private|Deleted) video\]$/i.test(title) || /^\[(Vídeo privado|Vídeo excluído)\]$/i.test(title)) {
            unavailableCount += 1;
            continue;
          }
          if (!itemsById.has(videoId)) {
            itemsById.set(videoId, {
              index: itemsById.size,
              videoId,
              title: String(title || '').trim().slice(0, 180),
              author: String(author || '').trim().slice(0, 120),
              durationSec,
              thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
            });
          }
        }
      }
    }
  } catch (_) {}

  // 2. Fallback / complemento via feed Atom oficial (feeds/videos.xml)
  if (itemsById.size === 0) {
    try {
      const feedUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(cleanListId)}`;
      const feedRes = await fetchWithTimeout(feedUrl);
      if (feedRes && feedRes.ok && typeof feedRes.text === 'function') {
        const xml = await feedRes.text();
        if (xml && xml.includes('<entry>')) {
          if (!playlistTitle) {
            const feedTitleM = xml.match(/<feed[\s\S]*?<title>([^<]+)<\/title>/);
            if (feedTitleM && feedTitleM[1]) {
              playlistTitle = decodeXmlEntities(feedTitleM[1]).trim().slice(0, 180);
            }
          }
          const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
          let entryMatch;
          while ((entryMatch = entryRe.exec(xml)) !== null && itemsById.size < 100) {
            const entry = entryMatch[1];
            const vidM = entry.match(/<yt:videoId>([A-Za-z0-9_-]{11})<\/yt:videoId>/);
            if (!vidM) continue;
            const videoId = vidM[1];
            const tM = entry.match(/<title>([^<]*)<\/title>/);
            const aM = entry.match(/<author>[\s\S]*?<name>([^<]*)<\/name>/);
            const title = tM ? decodeXmlEntities(tM[1]).trim().slice(0, 180) : '';
            const author = aM ? decodeXmlEntities(aM[1]).trim().slice(0, 120) : '';
            if (!playlistAuthor && author) playlistAuthor = author;
            if (!itemsById.has(videoId)) {
              itemsById.set(videoId, {
                index: itemsById.size,
                videoId,
                title,
                author,
                durationSec: 0,
                thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
              });
            }
          }
        }
      }
    } catch (_) {}
  }

  const items = Array.from(itemsById.values());
  return {
    ok: items.length > 0,
    items,
    playlistTitle,
    author: playlistAuthor,
    unavailableCount
  };
}

export async function verifyExternalMediaEmbed(parsedMedia, fetchImpl = globalThis.fetch) {
  if (!parsedMedia || !parsedMedia.ok) {
    return {
      ok: false,
      embeddable: false,
      code: (parsedMedia && parsedMedia.code) || 'INVALID_MEDIA',
      error: (parsedMedia && parsedMedia.error) || 'Mídia inválida.'
    };
  }

  const fetchWithTimeout = async (url, timeoutMs = 6000) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      return await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller ? controller.signal : undefined
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  if (parsedMedia.provider === 'youtube') {
    const isPlaylist = parsedMedia.mediaKind === 'PLAYLIST' && Boolean(parsedMedia.playlistId);

    if (isPlaylist) {
      const safePlaylistCanonical = `https://www.youtube.com/playlist?list=${encodeURIComponent(parsedMedia.playlistId)}`;
      const playlistOembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(safePlaylistCanonical)}&format=json`;
      let playlistTitle = '';
      let author = 'YouTube';
      let thumbnailUrl = parsedMedia.thumbnailUrl || '';
      let verifiedVia = 'format_validated_client_check';

      try {
        const res = await fetchWithTimeout(playlistOembedUrl);
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            embeddable: false,
            code: 'PLAYLIST_EMBED_DISABLED',
            error: 'Esta playlist do YouTube é privada ou não permite incorporação externa.'
          };
        }
        if (res.status === 404 && !parsedMedia.initialVideoId) {
          return {
            ok: false,
            embeddable: false,
            code: 'PLAYLIST_NOT_FOUND',
            error: 'Playlist não encontrada, privada, vazia ou removida no YouTube.'
          };
        }
        if (res.ok) {
          const meta = await res.json();
          playlistTitle = String(meta.title || '').trim().slice(0, 180);
          author = String(meta.author_name || 'YouTube').trim().slice(0, 120);
          if (typeof meta.thumbnail_url === 'string' && /^https:\/\/i\.ytimg\.com\//.test(meta.thumbnail_url)) {
            thumbnailUrl = meta.thumbnail_url;
          }
          verifiedVia = 'youtube_playlist_oembed';
        }
      } catch (_) {}

      let initialVideoTitle = '';
      if (parsedMedia.initialVideoId && YOUTUBE_VIDEO_ID_RE.test(parsedMedia.initialVideoId)) {
        const safeVideoCanonical = `https://www.youtube.com/watch?v=${encodeURIComponent(parsedMedia.initialVideoId)}`;
        const videoOembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(safeVideoCanonical)}&format=json`;
        try {
          const vRes = await fetchWithTimeout(videoOembedUrl);
          if (vRes.ok) {
            const vMeta = await vRes.json();
            initialVideoTitle = String(vMeta.title || '').trim().slice(0, 180);
            if (!author || author === 'YouTube') {
              author = String(vMeta.author_name || 'YouTube').trim().slice(0, 120);
            }
            if (!thumbnailUrl && typeof vMeta.thumbnail_url === 'string' && /^https:\/\/i\.ytimg\.com\//.test(vMeta.thumbnail_url)) {
              thumbnailUrl = vMeta.thumbnail_url;
            }
          }
        } catch (_) {}
      }

      const resolvedFeed = await resolveYouTubePlaylistItems(parsedMedia.playlistId, fetchImpl, { timeoutMs: 4000 });
      const resolvedItems = Array.isArray(resolvedFeed.items) ? resolvedFeed.items : [];
      if (!playlistTitle && resolvedFeed.playlistTitle) {
        playlistTitle = resolvedFeed.playlistTitle;
      }
      if ((!author || author === 'YouTube') && resolvedFeed.author) {
        author = resolvedFeed.author;
      }
      const firstResolved = resolvedItems[Number(parsedMedia.playlistIndex) || 0] || resolvedItems[0] || null;
      const effectiveInitialVideoId =
        parsedMedia.initialVideoId ||
        (firstResolved && firstResolved.videoId) ||
        '';
      if (!thumbnailUrl && firstResolved && firstResolved.thumbnailUrl) {
        thumbnailUrl = firstResolved.thumbnailUrl;
      }

      const displayTitle =
        initialVideoTitle ||
        (firstResolved && firstResolved.title) ||
        playlistTitle ||
        `Playlist do YouTube (${parsedMedia.playlistId})`;

      return {
        ok: true,
        embeddable: true,
        verifiedVia,
        media: {
          provider: 'youtube',
          providerLabel: 'YouTube Playlist',
          mediaKind: 'PLAYLIST',
          contentType: 'playlist',
          playlistId: parsedMedia.playlistId,
          playlistTitle: playlistTitle || '',
          playlistIndex: Number(parsedMedia.playlistIndex) || 0,
          playlistTotalItems: resolvedItems.length,
          playlistItems: resolvedItems,
          unavailableCount: resolvedFeed.unavailableCount || 0,
          initialVideoId: effectiveInitialVideoId,
          videoId: effectiveInitialVideoId || parsedMedia.playlistId,
          canonicalUrl: parsedMedia.canonicalUrl,
          embedUrl: parsedMedia.embedUrl,
          startSeconds: parsedMedia.startSeconds || 0,
          title: displayTitle,
          author,
          thumbnailUrl,
          capabilities: SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
        }
      };
    }

    const safeCanonical = `https://www.youtube.com/watch?v=${encodeURIComponent(parsedMedia.videoId)}`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(safeCanonical)}&format=json`;
    try {
      const res = await fetchWithTimeout(oembedUrl);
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
            mediaKind: 'VIDEO',
            playlistId: '',
            playlistTitle: '',
            playlistIndex: 0,
            playlistTotalItems: 0,
            playlistItems: [],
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
                : parsedMedia.thumbnailUrl,
            capabilities: SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
          }
        };
      }
    } catch (_) {}

    return {
      ok: true,
      embeddable: true,
      verifiedVia: 'format_validated_client_check',
      media: {
        provider: 'youtube',
        providerLabel: 'YouTube',
        mediaKind: 'VIDEO',
        playlistId: '',
        playlistTitle: '',
        playlistIndex: 0,
        playlistTotalItems: 0,
        playlistItems: [],
        videoId: parsedMedia.videoId,
        contentType: parsedMedia.contentType || 'video',
        canonicalUrl: parsedMedia.canonicalUrl,
        embedUrl: parsedMedia.embedUrl,
        startSeconds: parsedMedia.startSeconds || 0,
        title: `Vídeo do YouTube (${parsedMedia.videoId})`,
        author: 'YouTube',
        thumbnailUrl: parsedMedia.thumbnailUrl,
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
      }
    };
  }

  if (parsedMedia.provider === 'vimeo') {
    const safeCanonical = `https://vimeo.com/${encodeURIComponent(parsedMedia.videoId)}`;
    const oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(safeCanonical)}`;
    try {
      const res = await fetchWithTimeout(oembedUrl);
      if (res.status === 403) {
        return {
          ok: false,
          embeddable: false,
          code: 'EMBED_DISABLED',
          error: 'Este vídeo do Vimeo possui restrição de domínio ou privacidade para incorporação.'
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          embeddable: false,
          code: 'VIDEO_NOT_FOUND',
          error: 'Vídeo não encontrado ou privado no Vimeo.'
        };
      }
      if (res.ok) {
        const meta = await res.json();
        return {
          ok: true,
          embeddable: true,
          verifiedVia: 'vimeo_oembed',
          media: {
            provider: 'vimeo',
            providerLabel: 'Vimeo',
            videoId: parsedMedia.videoId,
            contentType: 'video',
            canonicalUrl: parsedMedia.canonicalUrl,
            embedUrl: parsedMedia.embedUrl,
            startSeconds: parsedMedia.startSeconds || 0,
            durationSec: Number(meta.duration) || 0,
            title: String(meta.title || `Vídeo do Vimeo (${parsedMedia.videoId})`).slice(0, 180),
            author: String(meta.author_name || 'Vimeo').slice(0, 120),
            thumbnailUrl:
              typeof meta.thumbnail_url === 'string' && /^https:\/\/i\.vimeocdn\.com\//.test(meta.thumbnail_url)
                ? meta.thumbnail_url
                : '',
            capabilities: SUPPORTED_EXTERNAL_PROVIDERS.vimeo.capabilities
          }
        };
      }
    } catch (_) {}

    return {
      ok: true,
      embeddable: true,
      verifiedVia: 'format_validated_client_check',
      media: {
        provider: 'vimeo',
        providerLabel: 'Vimeo',
        videoId: parsedMedia.videoId,
        contentType: 'video',
        canonicalUrl: parsedMedia.canonicalUrl,
        embedUrl: parsedMedia.embedUrl,
        startSeconds: parsedMedia.startSeconds || 0,
        title: `Vídeo do Vimeo (${parsedMedia.videoId})`,
        author: 'Vimeo',
        thumbnailUrl: '',
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.vimeo.capabilities
      }
    };
  }

  if (parsedMedia.provider === 'dailymotion') {
    const safeCanonical = `https://www.dailymotion.com/video/${encodeURIComponent(parsedMedia.videoId)}`;
    const oembedUrl = `https://www.dailymotion.com/services/oembed?url=${encodeURIComponent(safeCanonical)}&format=json`;
    try {
      const res = await fetchWithTimeout(oembedUrl);
      if (res.status === 403 || res.status === 404) {
        return {
          ok: false,
          embeddable: false,
          code: 'VIDEO_NOT_FOUND',
          error: 'Vídeo não encontrado ou sem permissão de incorporação no Dailymotion.'
        };
      }
      if (res.ok) {
        const meta = await res.json();
        return {
          ok: true,
          embeddable: true,
          verifiedVia: 'dailymotion_oembed',
          media: {
            provider: 'dailymotion',
            providerLabel: 'Dailymotion',
            videoId: parsedMedia.videoId,
            contentType: 'video',
            canonicalUrl: parsedMedia.canonicalUrl,
            embedUrl: parsedMedia.embedUrl,
            startSeconds: parsedMedia.startSeconds || 0,
            title: String(meta.title || `Vídeo do Dailymotion (${parsedMedia.videoId})`).slice(0, 180),
            author: String(meta.author_name || 'Dailymotion').slice(0, 120),
            thumbnailUrl:
              typeof meta.thumbnail_url === 'string' && /^https:\/\//.test(meta.thumbnail_url)
                ? meta.thumbnail_url
                : '',
            capabilities: SUPPORTED_EXTERNAL_PROVIDERS.dailymotion.capabilities
          }
        };
      }
    } catch (_) {}

    return {
      ok: true,
      embeddable: true,
      verifiedVia: 'format_validated_client_check',
      media: {
        provider: 'dailymotion',
        providerLabel: 'Dailymotion',
        videoId: parsedMedia.videoId,
        contentType: 'video',
        canonicalUrl: parsedMedia.canonicalUrl,
        embedUrl: parsedMedia.embedUrl,
        startSeconds: parsedMedia.startSeconds || 0,
        title: `Vídeo do Dailymotion (${parsedMedia.videoId})`,
        author: 'Dailymotion',
        thumbnailUrl: '',
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.dailymotion.capabilities
      }
    };
  }

  if (parsedMedia.provider === 'direct_media') {
    // Nunca faz proxy/SSRF da URL arbitrária no servidor; validação final de reprodução ocorre no <video>/HLS.js do navegador
    return {
      ok: true,
      embeddable: true,
      verifiedVia: 'direct_media_url_validated',
      media: {
        provider: 'direct_media',
        providerLabel: parsedMedia.providerLabel,
        videoId: parsedMedia.videoId,
        contentType: parsedMedia.contentType || 'video',
        canonicalUrl: parsedMedia.canonicalUrl,
        embedUrl: parsedMedia.embedUrl,
        streamUrl: parsedMedia.streamUrl,
        startSeconds: parsedMedia.startSeconds || 0,
        title: parsedMedia.titleHint || 'Vídeo Direto Autorizado',
        author: new URL(parsedMedia.canonicalUrl).hostname,
        thumbnailUrl: '',
        capabilities: SUPPORTED_EXTERNAL_PROVIDERS.direct_media.capabilities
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
