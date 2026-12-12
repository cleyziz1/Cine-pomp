// Lives do Kick no player próprio do Cine Pompeia (qualidade selecionável + sincronia ao segundo).
//
// O player oficial incorporado (player.kick.com) fica preso em baixa resolução ("Visit KICK for HD quality")
// e não expõe tempo nem qualidade. O stream do Kick é HLS da Amazon IVS com todas as qualidades
// (1080p60, 720p60, 480p, 360p, 160p) e EXT-X-PROGRAM-DATE-TIME (relógio absoluto de cada trecho).
//
// O navegador consegue ler a URL do stream em kick.com/api/v2/channels/<canal>/playback-url, e as
// playlists de cada qualidade e os segmentos de vídeo liberam CORS para qualquer site. Só a playlist
// principal (master) responde CORS apenas para domínios do Kick, então o servidor do Cine Pompeia lê essa
// única playlist e devolve o texto. Vídeo e playlists de qualidade continuam indo direto do Kick ao espectador.

const MASTER_HOST_RE = /^[a-z0-9]{6,20}\.[a-z0-9-]{2,30}\.playback\.live-video\.net$/i;
const MASTER_PATH_RE = /^\/api\/video\/v1\/[A-Za-z0-9._-]{8,200}\.m3u8$/;
const PLAYLIST_HOST_RE = /^[a-z0-9]{6,20}\.[a-z0-9-]{2,30}\.playlist\.live-video\.net$/i;
const PLAYLIST_PATH_RE = /^\/v1\/playlist\/[A-Za-z0-9_-]{16,2000}\.m3u8$/;
const MAX_PLAYLIST_BYTES = 256 * 1024;

function parseHttpsUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    return url;
  } catch (_) {
    return null;
  }
}

/** Aceita só a playlist principal de um canal IVS (a URL devolvida pela API do Kick). */
export function parseKickMasterUrl(raw) {
  const url = parseHttpsUrl(raw);
  if (!url) return null;
  if (!MASTER_HOST_RE.test(url.hostname) || !MASTER_PATH_RE.test(url.pathname)) return null;
  const token = url.searchParams.get('token') || '';
  if (!/^[A-Za-z0-9._-]{20,3000}$/.test(token)) return null;
  return url;
}

/** Playlist de uma qualidade (usada só se o acesso direto do navegador falhar). */
export function parseKickVariantUrl(raw) {
  const url = parseHttpsUrl(raw);
  if (!url) return null;
  if (!PLAYLIST_HOST_RE.test(url.hostname) || !PLAYLIST_PATH_RE.test(url.pathname)) return null;
  return url;
}

function absolutizePlaylist(text, baseUrl) {
  return String(text)
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // URI="..." dentro de tags (legendas, mídias alternativas)
        return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
          try {
            return `URI="${new URL(uri, baseUrl).toString()}"`;
          } catch (_) {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        return new URL(trimmed, baseUrl).toString();
      } catch (_) {
        return line;
      }
    })
    .join('\n');
}

/**
 * Busca a playlist (principal ou de qualidade) do Kick e devolve { ok, status, body }.
 * kind: 'master' | 'variant'.
 */
export async function fetchKickPlaylist(raw, kind = 'master', fetchImpl = fetch) {
  const url = kind === 'variant' ? parseKickVariantUrl(raw) : parseKickMasterUrl(raw);
  if (!url) {
    return { ok: false, status: 400, code: 'INVALID_KICK_STREAM', error: 'Endereço de stream do Kick inválido.' };
  }
  let res;
  try {
    res = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, */*' },
      redirect: 'error'
    });
  } catch (_) {
    return { ok: false, status: 502, code: 'KICK_STREAM_UNREACHABLE', error: 'Não foi possível falar com o Kick agora.' };
  }
  if (!res || !res.ok) {
    const status = res && res.status === 404 ? 404 : 502;
    return { ok: false, status, code: 'KICK_STREAM_UNAVAILABLE', error: 'O Kick não entregou esta live (ela pode ter acabado).' };
  }
  const text = await res.text();
  if (text.length > MAX_PLAYLIST_BYTES || !text.startsWith('#EXTM3U')) {
    return { ok: false, status: 502, code: 'KICK_STREAM_INVALID', error: 'Resposta inesperada do Kick.' };
  }
  return { ok: true, status: 200, body: absolutizePlaylist(text, url) };
}

export const KICK_PLAYLIST_HEADERS = {
  'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};
