// ============================================================================
// CINE POMPEIA — ADAPTADORES E VALIDADOR MULTIPLATAFORMA ("ASSISTIR OUTROS CONTEÚDOS")
// • Provedores oficialmente suportados:
//   1. YouTube (IFrame Player API oficial — syncLevel: 'full')
//   2. Vimeo (Player API oficial via postMessage + oEmbed — syncLevel: 'full')
//   3. Dailymotion (Embed oficial + oEmbed — syncLevel: 'embed_only', limitação declarada)
//   4. Mídia Direta Autorizada HTML5 / HLS (.mp4, .webm, .m3u8 — syncLevel: 'full')
//   5. Lives: Twitch (canal ao vivo, VOD e clipe) e Kick (canal ao vivo) via player oficial
//      incorporado — syncLevel: 'live' (todos no ponto ao vivo; sem seek sincronizado)
// • Bloqueio estrito contra XSS, SSRF, IPs privados e detecção clara de sites DRM/não incorporáveis
// ============================================================================

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_PLAYLIST_ID_RE = /^(?!WL$|LL$)[A-Za-z0-9_-]{10,64}$/;
const VIMEO_VIDEO_ID_RE = /^\d{5,12}$/;
const DAILYMOTION_VIDEO_ID_RE = /^[A-Za-z0-9]{5,10}$/;
const TWITCH_LOGIN_RE = /^[a-z0-9_]{2,25}$/;
const TWITCH_VOD_ID_RE = /^\d{5,14}$/;
const TWITCH_CLIP_SLUG_RE = /^[A-Za-z0-9_-]{3,100}$/;
const KICK_SLUG_RE = /^[a-z0-9_-]{2,30}$/;

const ALLOWED_TWITCH_HOSTS = new Set([
  'twitch.tv',
  'www.twitch.tv',
  'm.twitch.tv',
  'go.twitch.tv',
  'player.twitch.tv',
  'clips.twitch.tv'
]);
const ALLOWED_KICK_HOSTS = new Set(['kick.com', 'www.kick.com', 'm.kick.com', 'player.kick.com']);

// Primeiros segmentos de caminho que são páginas do site, não canais
const TWITCH_RESERVED_PATHS = new Set([
  'directory', 'videos', 'settings', 'search', 'downloads', 'jobs', 'turbo', 'login', 'signup',
  'subscriptions', 'wallet', 'inventory', 'drops', 'friends', 'messages', 'popout', 'moderator',
  'prime', 'store', 'p', 'u', 'embed', 'following', 'broadcast', 'creatorcamp', 'privacy', 'terms',
  'team', 'collections', 'clip', 'clips', 'activate', 'payments', 'redeem', 'bits', 'event', 'products'
]);
const KICK_RESERVED_PATHS = new Set([
  'categories', 'category', 'browse', 'following', 'search', 'video', 'videos', 'clips', 'clip',
  'login', 'signup', 'dashboard', 'settings', 'subscriptions', 'terms-of-service', 'privacy-policy',
  'dmca-policy', 'community-guidelines', 'about', 'careers', 'contact', 'faq', 'help', 'legal',
  'creators', 'partners', 'kick-creator-incentive-program', 'popout', 'embed', 'api', 'auth'
]);

const LIVE_EMBED_CAPABILITIES = Object.freeze({
  embed: true,
  play: false,
  pause: false,
  seek: false,
  duration: false,
  currentTime: false,
  events: false,
  changeContent: true,
  sync: false,
  syncLevel: 'live',
  live: true,
  limitationNote:
    'Transmissão ao vivo: todo mundo da sala assiste à mesma live, no ponto ao vivo, pelo player oficial. Pausar, volume e qualidade ficam no player de cada pessoa.',
  errorHandling: true,
  officialEmbedOnly: true
});

const TWITCH_VOD_CAPABILITIES = Object.freeze({
  ...LIVE_EMBED_CAPABILITIES,
  syncLevel: 'embed_only',
  live: false,
  limitationNote:
    'Vídeo gravado da Twitch: a sala inteira abre o mesmo vídeo pelo player oficial, mas Play/Pause/posição não são sincronizados automaticamente.'
});

export const YOUTUBE_LIVE_CAPABILITIES = LIVE_EMBED_CAPABILITIES;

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
        startSeconds: contentType === 'live' ? 0 : startSeconds,
        canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube.com/embed/${videoId}`,
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        capabilities:
          contentType === 'live' ? LIVE_EMBED_CAPABILITIES : SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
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

  twitch: {
    id: 'twitch',
    label: 'Twitch',
    badge: 'Twitch (Player Oficial)',
    embedApi: 'twitch_iframe_embed',
    capabilities: LIVE_EMBED_CAPABILITIES,
    parseUrl(parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (!ALLOWED_TWITCH_HOSTS.has(host)) return null;
      const parts = parsedUrl.pathname.split('/').filter(Boolean);
      const invalid = (error) => ({ ok: false, code: 'INVALID_TWITCH_LINK', error });

      let kind = '';
      let id = '';
      if (host === 'player.twitch.tv') {
        const channel = String(parsedUrl.searchParams.get('channel') || '').trim().toLowerCase();
        const video = String(parsedUrl.searchParams.get('video') || '').trim().replace(/^v/i, '');
        if (channel) { kind = 'live'; id = channel; }
        else if (video) { kind = 'vod'; id = video; }
      } else if (host === 'clips.twitch.tv') {
        const slug = parts[0] === 'embed' ? String(parsedUrl.searchParams.get('clip') || '') : parts[0] || '';
        kind = 'clip';
        id = slug.trim();
      } else if (parts[0] === 'videos' && parts[1]) {
        kind = 'vod';
        id = parts[1].replace(/^v/i, '');
      } else if (parts[0] && parts[1] === 'clip' && parts[2]) {
        kind = 'clip';
        id = parts[2];
      } else if (parts[0] && !TWITCH_RESERVED_PATHS.has(parts[0].toLowerCase())) {
        kind = 'live';
        id = parts[0].toLowerCase();
      }

      if (kind === 'live') {
        if (!TWITCH_LOGIN_RE.test(id)) return invalid('Link da Twitch reconhecido, mas o nome do canal é inválido.');
        return {
          ok: true,
          provider: 'twitch',
          providerLabel: 'Twitch',
          videoId: id,
          contentType: 'live',
          startSeconds: 0,
          canonicalUrl: `https://www.twitch.tv/${id}`,
          embedUrl: `https://player.twitch.tv/?channel=${id}`,
          titleHint: `Live de ${id} na Twitch`,
          thumbnailUrl: `https://static-cdn.jtvnw.net/previews-ttv/live_user_${id}-640x360.jpg`,
          capabilities: LIVE_EMBED_CAPABILITIES
        };
      }
      if (kind === 'vod') {
        if (!TWITCH_VOD_ID_RE.test(id)) return invalid('Link de vídeo da Twitch reconhecido, mas o identificador é inválido.');
        return {
          ok: true,
          provider: 'twitch',
          providerLabel: 'Twitch',
          videoId: id,
          contentType: 'vod',
          startSeconds: 0,
          canonicalUrl: `https://www.twitch.tv/videos/${id}`,
          embedUrl: `https://player.twitch.tv/?video=v${id}`,
          titleHint: `Vídeo da Twitch (${id})`,
          thumbnailUrl: '',
          capabilities: TWITCH_VOD_CAPABILITIES
        };
      }
      if (kind === 'clip') {
        if (!TWITCH_CLIP_SLUG_RE.test(id)) return invalid('Link de clipe da Twitch reconhecido, mas o identificador é inválido.');
        return {
          ok: true,
          provider: 'twitch',
          providerLabel: 'Twitch',
          videoId: id,
          contentType: 'clip',
          startSeconds: 0,
          canonicalUrl: `https://clips.twitch.tv/${id}`,
          embedUrl: `https://clips.twitch.tv/embed?clip=${id}`,
          titleHint: 'Clipe da Twitch',
          thumbnailUrl: '',
          capabilities: TWITCH_VOD_CAPABILITIES
        };
      }
      return invalid('Cole o link do canal da Twitch (ex.: twitch.tv/nomedocanal), de um vídeo ou de um clipe.');
    }
  },

  kick: {
    id: 'kick',
    label: 'Kick',
    badge: 'Kick (Player Oficial)',
    embedApi: 'kick_iframe_embed',
    capabilities: LIVE_EMBED_CAPABILITIES,
    parseUrl(parsedUrl) {
      const host = parsedUrl.hostname.toLowerCase();
      if (!ALLOWED_KICK_HOSTS.has(host)) return null;
      const parts = parsedUrl.pathname.split('/').filter(Boolean);
      const slug = String(parts[0] || '').toLowerCase();
      if (!slug || KICK_RESERVED_PATHS.has(slug) || !KICK_SLUG_RE.test(slug)) {
        return {
          ok: false,
          code: 'INVALID_KICK_LINK',
          error: 'Cole o link do canal do Kick (ex.: kick.com/nomedocanal).'
        };
      }
      if (host !== 'player.kick.com' && parts.length > 1 && parts[1] !== 'chatroom' && parts[1] !== 'about') {
        return {
          ok: false,
          code: 'KICK_LIVE_ONLY',
          error: 'Por enquanto só dá para assistir lives do Kick. Cole o link do canal (ex.: kick.com/nomedocanal).'
        };
      }
      return {
        ok: true,
        provider: 'kick',
        providerLabel: 'Kick',
        videoId: slug,
        contentType: 'live',
        startSeconds: 0,
        canonicalUrl: `https://kick.com/${slug}`,
        embedUrl: `https://player.kick.com/${slug}`,
        titleHint: `Live de ${slug} no Kick`,
        thumbnailUrl: '',
        capabilities: LIVE_EMBED_CAPABILITIES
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
      'Provedor não compatível com reprodução incorporada autorizada. Aceitamos YouTube (vídeos, youtu.be, Shorts e Lives), lives da Twitch e do Kick, Vimeo, Dailymotion e links HTTPS diretos autorizados (.mp4, .webm, .m3u8).'
  };
}

/**
 * Consulta metadados e disponibilidade de incorporação usando exclusivamente endpoints
 * oficiais oEmbed construídos a partir de IDs validados (nunca faz fetch para hosts arbitrários).
 */
export async function resolveYouTubeQueueLink(parsed, { youtubeApiKey, fetchImpl = globalThis.fetch } = {}) {
  const failure = (status, code, error) => ({ ok: false, status, code, error });
  if (!parsed?.ok || parsed.provider !== 'youtube') {
    return failure(400, parsed?.code || 'YOUTUBE_LINK_REQUIRED', parsed?.error || 'Informe um link válido do YouTube.');
  }
  const toVideo = (id, title, startSeconds = 0) => ({
    ...parseAndValidateExternalUrl(`https://www.youtube.com/watch?v=${id}`),
    title: String(title || 'Vídeo do YouTube').slice(0, 180),
    startSeconds
  });
  if (parsed.mediaKind !== 'PLAYLIST') {
    return { ok: true, items: [{ ...toVideo(parsed.videoId, null, parsed.startSeconds), contentType: parsed.contentType }] };
  }
  if (!youtubeApiKey) {
    return failure(503, 'YOUTUBE_IMPORT_UNCONFIGURED', 'A importação de playlists exige a configuração da API do YouTube no servidor.');
  }
  const items = [];
  let pageToken = '';
  try {
    for (let page = 0; page < 4; page += 1) {
      const endpoint = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
      endpoint.search = new URLSearchParams({
        part: 'snippet,contentDetails,status', playlistId: parsed.playlistId, maxResults: '50'
      });
      if (pageToken) endpoint.searchParams.set('pageToken', pageToken);
      const response = await fetchImpl(endpoint, {
        headers: { 'X-Goog-Api-Key': youtubeApiKey }, signal: AbortSignal.timeout(6000), redirect: 'manual'
      });
      if (!response.ok) {
        if (response.status === 404) return failure(422, 'YOUTUBE_PLAYLIST_UNAVAILABLE', 'Playlist privada, removida ou indisponível.');
        return failure(502, 'YOUTUBE_IMPORT_FAILED', 'A API do YouTube recusou a importação.');
      }
      const data = await response.json();
      if (!Array.isArray(data.items)) throw new Error('Invalid playlist response');
      for (const item of data.items) {
        const videoId = item.contentDetails?.videoId;
        if (item.status?.privacyStatus === 'private' || !YOUTUBE_VIDEO_ID_RE.test(videoId || '')) continue;
        items.push({ position: item.snippet?.position, media: toVideo(videoId, item.snippet?.title) });
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
  } catch {
    return failure(502, 'YOUTUBE_IMPORT_FAILED', 'Não foi possível consultar a playlist no YouTube.');
  }
  if (pageToken) return failure(422, 'YOUTUBE_IMPORT_LIMIT', 'A playlist excede o limite de 200 itens.');
  if (!items.length) return failure(422, 'YOUTUBE_PLAYLIST_EMPTY', 'A playlist não contém vídeos acessíveis.');
  items.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  return { ok: true, items: items.map(item => item.media) };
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

      const displayTitle =
        initialVideoTitle ||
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
          playlistTotalItems: 0,
          playlistItems: [],
          initialVideoId: parsedMedia.initialVideoId || '',
          videoId: parsedMedia.initialVideoId || parsedMedia.playlistId,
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
            capabilities: parsedMedia.capabilities || SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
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
        capabilities: parsedMedia.capabilities || SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities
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

  if (parsedMedia.provider === 'twitch' || parsedMedia.provider === 'kick') {
    // Sem oEmbed público para canais ao vivo: o ID já foi validado por regex estrita e o
    // player oficial mostra "offline" se o canal não estiver transmitindo.
    return {
      ok: true,
      embeddable: true,
      verifiedVia: 'live_channel_format_validated',
      media: {
        provider: parsedMedia.provider,
        providerLabel: parsedMedia.providerLabel,
        videoId: parsedMedia.videoId,
        contentType: parsedMedia.contentType,
        canonicalUrl: parsedMedia.canonicalUrl,
        embedUrl: parsedMedia.embedUrl,
        startSeconds: 0,
        title: parsedMedia.titleHint,
        author: parsedMedia.contentType === 'live' ? parsedMedia.videoId : parsedMedia.providerLabel,
        thumbnailUrl: parsedMedia.thumbnailUrl || '',
        capabilities: parsedMedia.capabilities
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
