// ============================================================================
// CINE POMPEIA — VERSÃO COMPATÍVEL DO VÍDEO (H.264 1080p SDR)
//
// Arquivos 4K em H.265/HEVC (muitas vezes 10-bit HDR/Dolby Vision) tocam o áudio
// mas mostram TELA PRETA em boa parte dos navegadores/PCs: o HEVC só decodifica
// com aceleração de hardware específica e, em MKV, quase nunca. Os quadros da
// barra (trickplay) aparecem porque o robô os gera com FFmpeg no servidor.
//
// O robô de vídeo compatível (.github/workflows/compat-video.yml) baixa o
// original, converte para H.264 1080p SDR (tone-mapping do HDR) com o áudio em
// português em AAC e guarda um MP4 "faststart" privado no Drive do dono. O
// player passa a tocar esse MP4 em todos os aparelhos (mesma linha do tempo).
// ============================================================================

import { isValidDriveFileId } from './media-utils.mjs';
import { verifyAudioRobotToken, AudioRobotError } from './prepared-audio.mjs';

export const COMPAT_ROBOT_AUDIENCE = 'cine-pompeia-compat-video-robot';
export const COMPAT_ROBOT_WORKFLOW_PATH = '.github/workflows/compat-video.yml';
export const COMPAT_ROBOT_WORKFLOW_FILE = 'compat-video.yml';
export const COMPAT_FOLDER_NAME = '_Vídeo compatível Cine Pompeia';
export const COMPAT_MIME = 'video/mp4';
const MAX_COMPAT_BYTES = 40 * 1024 * 1024 * 1024;

// --- Codec de vídeo ------------------------------------------------------------

/** Rótulo do codec de vídeo de uma faixa MKV (CodecID). */
export function mkvVideoCodecLabel(codecId) {
  const c = String(codecId || '').toUpperCase();
  if (c.startsWith('V_MPEG4/ISO/AVC')) return 'H.264 (AVC)';
  if (c.startsWith('V_MPEGH/ISO/HEVC')) return 'H.265 (HEVC)';
  if (c === 'V_AV1') return 'AV1';
  if (c === 'V_VP9') return 'VP9';
  if (c === 'V_VP8') return 'VP8';
  if (c.startsWith('V_MPEG4/ISO/')) return 'MPEG-4 Part 2';
  if (c.startsWith('V_MPEG2')) return 'MPEG-2';
  if (c.startsWith('V_MS/VFW')) return 'VFW (AVI)';
  return c ? c.replace(/^V_/, '') : 'desconhecido';
}

/** Codecs de vídeo a partir dos primeiros bytes do arquivo (MKV pelas faixas; MP4 pela caixa de amostra). */
export function detectVideoCodecs({ mkvTracks = null, ascii = '' } = {}) {
  if (Array.isArray(mkvTracks)) {
    const labels = mkvTracks.filter((t) => t && t.type === 1).map((t) => mkvVideoCodecLabel(t.codecId));
    if (labels.length) return [...new Set(labels)];
  }
  const head = String(ascii || '');
  if (/hvc1|hev1/.test(head)) return ['H.265 (HEVC)'];
  if (/av01/.test(head)) return ['AV1'];
  if (/vp09/.test(head)) return ['VP9'];
  if (/avc1/.test(head)) return ['H.264 (AVC)'];
  return ['H.264 (AVC)'];
}

const BROWSER_SAFE_VIDEO = new Set(['H.264 (AVC)', 'VP8', 'VP9', 'AV1']);

/** Precisa da versão compatível? (HEVC e codecs antigos não tocam de forma confiável nos navegadores.) */
export function videoNeedsCompat(videoCodecs) {
  const list = Array.isArray(videoCodecs) ? videoCodecs : [];
  return list.some((c) => c && !BROWSER_SAFE_VIDEO.has(c) && c !== 'desconhecido');
}

// --- Busca do MP4 no Drive ------------------------------------------------------

const lookupCache = new Map();
const POSITIVE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 60 * 1000;

export function forgetCompatVideo(fileId) {
  lookupCache.delete(fileId);
}

export function _resetCompatVideoCacheForTests() {
  lookupCache.clear();
}

/** Procura a versão compatível do filme no Drive. Nunca lança: sem credencial ou com erro, devolve null. */
export async function findCompatVideo(fileId, client, { now = Date.now() } = {}) {
  if (!isValidDriveFileId(fileId) || !client || client.mode === 'none' || typeof client.findAppFiles !== 'function') return null;
  const hit = lookupCache.get(fileId);
  if (hit && now - hit.at < (hit.record ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS)) return hit.record;
  try {
    const rows = await client.findAppFiles(
      "mimeType = 'video/mp4' and trashed = false and appProperties has { key='cpCompatFor' and value='" + fileId + "' }"
    );
    rows.sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
    const row = rows.find((r) => Number(r.size) > 0);
    const props = (row && row.appProperties) || {};
    const record = row ? {
      compatFileId: row.id,
      size: Number(row.size) || 0,
      width: Number(props.cpCompatW) || 0,
      height: Number(props.cpCompatH) || 0,
      durationSec: Number(props.cpCompatDur) || 0,
      sourceCodec: props.cpCompatSrcCodec || '',
      audioLanguage: props.cpCompatLang || 'pt-BR',
      hdrToneMapped: props.cpCompatHdr === '1',
      modifiedTime: row.modifiedTime || ''
    } : null;
    lookupCache.set(fileId, { at: now, record });
    return record;
  } catch (_) {
    lookupCache.set(fileId, { at: now, record: hit ? hit.record : null });
    return hit ? hit.record : null;
  }
}

export function compatVideoUrl(fileId) {
  return `/api/videos/${encodeURIComponent(fileId)}/compat.mp4`;
}

/**
 * Diagnóstico com a versão compatível pronta: o player troca para o MP4 (vídeo H.264 + português AAC)
 * no caminho que já existia para "compat.mp4" (requiresAudioFallbackOrRemux + recommendedCustomPlayerUrl).
 */
export function applyCompatVideoToDiagnostics(diag, record) {
  if (!diag || !record) return diag;
  const url = compatVideoUrl(diag.fileId);
  const label = record.audioLanguage === 'en' ? 'Inglês' : 'Português (Brasil)';
  return {
    ...diag,
    originalVideoCodecs: diag.videoCodecs,
    videoCodecs: ['H.264 (AVC)'],
    browserVideoSupported: true,
    browserAudioSupported: true,
    container: 'mp4',
    hasCompatMp4: true,
    compatMp4Url: url,
    compatDurationSec: record.durationSec || 0,
    compatComplete: true,
    compatVideo: { status: 'ready', url, width: record.width, height: record.height, size: record.size, hdrToneMapped: record.hdrToneMapped },
    recommendedCustomPlayerUrl: url,
    requiresAudioFallbackOrRemux: true,
    requiresSidecarAudio: false,
    hasSidecarAudio0: false,
    sidecarAudioUrl: null,
    sidecarAudioHlsUrl: null,
    isEbmlRemappableDual: false,
    audioCodecs: ['AAC'],
    audioTrackCount: 1,
    isDualAudio: false,
    audioTracks: [{
      trackIndex: 0, language: record.audioLanguage, languageLabel: label, languageEvidence: 'tag', codec: 'aac',
      browserSupported: true, delivery: { mode: 'native', url }
    }],
    languages: [{ code: record.audioLanguage, label }],
    audioSelection: { version: 1, preferredAudioTrackIndex: 0, reason: 'compat_video' },
    playingAudioTrackIndex: 0,
    portugueseStatus: /^pt/.test(record.audioLanguage) ? 'native' : diag.portugueseStatus,
    diagnosticReason: `Versão compatível ${record.height ? record.height + 'p ' : ''}H.264 tocando (original em ${(diag.videoCodecs || []).join(', ')}).`
  };
}

// --- Rotas do Worker -------------------------------------------------------------

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }
  });
}

/** GET/HEAD /api/videos/:fileId/compat.mp4 — entrega o MP4 do Drive com suporte a Range. */
export async function handleCompatVideoStream(request, fileId, { client } = {}) {
  const record = await findCompatVideo(fileId, client);
  if (!record) {
    return json({ ok: false, error: 'compat_not_ready', message: 'A versão compatível deste filme ainda não foi gerada.' }, 404,
      { 'Cache-Control': 'private, max-age=60' });
  }
  const headers = new Headers({
    'Content-Type': COMPAT_MIME,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  });
  if (request.method === 'HEAD') {
    if (record.size) headers.set('Content-Length', String(record.size));
    return new Response(null, { status: 200, headers });
  }
  const range = request.headers.get('range');
  const upstream = await client.fetchMedia(record.compatFileId, range && /^bytes=\d*-\d*$/.test(range) ? range : undefined).catch(() => null);
  if (!upstream || (!upstream.ok && upstream.status !== 206)) {
    await upstream?.body?.cancel().catch(() => {});
    if (upstream && upstream.status === 404) forgetCompatVideo(fileId);
    return json({ ok: false, error: 'compat_upstream_failed', message: 'Falha ao buscar a versão compatível no Drive.' }, 502);
  }
  for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

/**
 * POST /api/compat-robot/:fileId/upload-session  (somente o robô de vídeo compatível, via OIDC)
 * Corpo: { size, width, height, durationSec, sourceCodec, audioLanguage, hdrToneMapped }
 */
export async function handleCompatRobotUploadSession(request, fileId, { env, client, catalogFolderIds, isCatalogMovie, fetcher = fetch }) {
  try {
    await verifyAudioRobotToken(request.headers.get('authorization'), env, {
      fetcher, audience: COMPAT_ROBOT_AUDIENCE, workflow: COMPAT_ROBOT_WORKFLOW_PATH
    });
    if (!isValidDriveFileId(fileId) || !(await isCatalogMovie(fileId))) {
      throw new AudioRobotError(404, 'not_in_catalog', 'Filme não está no catálogo.');
    }
    if (!client || client.mode === 'none') throw new AudioRobotError(503, 'drive_not_configured', 'Conta do Google Drive não conectada no Worker.');
    let body;
    try { body = await request.json(); } catch (_) { body = null; }
    const size = Number(body?.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_COMPAT_BYTES) throw new AudioRobotError(400, 'invalid_size', 'Tamanho inválido.');
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? String(Math.round(Number(v))) : '');
    const lang = /^(pt-BR|pt|pt-PT|en)$/.test(String(body?.audioLanguage || '')) ? body.audioLanguage : 'pt-BR';
    const folders = [...catalogFolderIds].filter(isValidDriveFileId);
    if (!folders.length) throw new AudioRobotError(503, 'catalog_folder_missing', 'Pasta do catálogo não configurada.');
    const folder = await client.ensureChildFolder(folders[0], COMPAT_FOLDER_NAME, { cpCompatFolder: '1' });
    const props = {
      cpCompatFor: fileId,
      cpCompatW: num(body?.width),
      cpCompatH: num(body?.height),
      cpCompatDur: num(body?.durationSec),
      cpCompatSrcCodec: String(body?.sourceCodec || '').slice(0, 20),
      cpCompatLang: lang,
      cpCompatHdr: body?.hdrToneMapped ? '1' : '0'
    };
    const uploadUrl = await client.createResumableUpload({
      name: `${fileId}.compat.mp4`, mimeType: COMPAT_MIME, parents: [folder], appProperties: props, size
    });
    forgetCompatVideo(fileId);
    return json({ ok: true, uploadUrl });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return json({ ok: false, error: error?.code || 'compat_robot_error', message: error?.message || 'Falha.' }, status >= 400 && status < 600 ? status : 500);
  }
}
