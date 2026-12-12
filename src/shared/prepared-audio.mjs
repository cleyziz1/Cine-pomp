// ============================================================================
// CINE POMPEIA — ÁUDIO EM PORTUGUÊS PREPARADO PELO ROBÔ (ESM puro)
//
// Filmes DUAL costumam trazer o português em AC-3/E-AC-3 (Dolby), que o Chrome
// não decodifica. O robô (.github/workflows/audio-pt.yml) converte essa faixa
// para AAC estéreo e grava um .m4a privado no Google Drive do dono, numa
// subpasta do catálogo. Este módulo:
//   - autentica o robô pelo token OIDC do GitHub Actions (sem segredo compartilhado);
//   - abre a sessão de upload resumable no Drive;
//   - encontra o .m4a de um filme (appProperties.cpAudioFor) e o entrega com Range.
// ============================================================================

import { isValidDriveFileId } from './media-utils.mjs';

export const AUDIO_ROBOT_AUDIENCE = 'cine-pompeia-audio-robot';
export const AUDIO_ROBOT_WORKFLOW = '.github/workflows/audio-pt.yml';
export const AUDIO_FOLDER_NAME = '_Áudio Cine Pompeia';
const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const GITHUB_JWKS = GITHUB_ISSUER + '/.well-known/jwks';
const DEFAULT_REPOSITORY = 'cleyziz1/Cine-pomp';
const MAX_AUDIO_BYTES = 1024 * 1024 * 1024; // 1 GiB é muito acima de qualquer AAC estéreo de filme.

export class AudioRobotError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

function b64urlToBytes(text) {
  const padded = String(text).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(text).length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(text) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(text)));
}

let jwksCache = null;
async function githubJwks(fetcher, now) {
  if (jwksCache && now - jwksCache.at < 60 * 60 * 1000) return jwksCache.keys;
  const res = await fetcher(GITHUB_JWKS, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new AudioRobotError(503, 'oidc_jwks_unavailable', 'Chaves do GitHub indisponíveis.');
  const data = await res.json();
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  jwksCache = { at: now, keys };
  return keys;
}

export function _resetJwksCacheForTests() {
  jwksCache = null;
}

/**
 * Valida o token OIDC do GitHub Actions: assinatura RS256, emissor, audiência,
 * validade, repositório, branch main e o arquivo exato do workflow do robô.
 */
export async function verifyAudioRobotToken(authorizationHeader, env = {}, {
  fetcher = fetch, now = Date.now(), audience = AUDIO_ROBOT_AUDIENCE, workflow = AUDIO_ROBOT_WORKFLOW
} = {}) {
  const match = /^Bearer\s+([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(authorizationHeader || '').trim());
  if (!match) throw new AudioRobotError(401, 'oidc_missing', 'Token do robô ausente.');
  let header;
  let claims;
  try {
    header = b64urlJson(match[1]);
    claims = b64urlJson(match[2]);
  } catch (_) {
    throw new AudioRobotError(401, 'oidc_malformed', 'Token do robô inválido.');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new AudioRobotError(401, 'oidc_alg', 'Token do robô inválido.');
  const jwk = (await githubJwks(fetcher, now)).find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) throw new AudioRobotError(401, 'oidc_unknown_key', 'Token do robô inválido.');
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(match[3]),
    new TextEncoder().encode(match[1] + '.' + match[2]));
  if (!ok) throw new AudioRobotError(401, 'oidc_signature', 'Token do robô inválido.');

  const seconds = Math.floor(now / 1000);
  const repository = String(env.AUDIO_ROBOT_REPOSITORY || DEFAULT_REPOSITORY);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const expectedWorkflow = `${repository}/${workflow}@refs/heads/main`;
  const problems = [];
  if (claims.iss !== GITHUB_ISSUER) problems.push('iss');
  if (!aud.includes(audience)) problems.push('aud');
  if (!(Number(claims.exp) > seconds)) problems.push('exp');
  if (Number(claims.nbf) && Number(claims.nbf) > seconds + 60) problems.push('nbf');
  if (String(claims.repository || '').toLowerCase() !== repository.toLowerCase()) problems.push('repository');
  if (claims.ref !== 'refs/heads/main') problems.push('ref');
  if (String(claims.workflow_ref || '').toLowerCase() !== expectedWorkflow.toLowerCase()) problems.push('workflow');
  if (problems.length) throw new AudioRobotError(403, 'oidc_claims', 'Token do robô não autorizado: ' + problems.join(', '));
  return claims;
}

// --- Busca do .m4a pronto ----------------------------------------------------

const lookupCache = new Map();
const POSITIVE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 2 * 60 * 1000;

export function forgetPreparedAudio(fileId) {
  lookupCache.delete(fileId);
}

function toRecord(row) {
  const props = row.appProperties || {};
  return {
    audioFileId: row.id,
    language: props.cpAudioLang || 'pt-BR',
    sourceAudioIndex: Number.isFinite(Number(props.cpAudioSrcIdx)) ? Number(props.cpAudioSrcIdx) : null,
    sourceCodec: props.cpAudioSrcCodec || null,
    durationSec: Number(props.cpAudioDur) || 0,
    size: Number(row.size) || 0,
    preparedAt: row.modifiedTime || null
  };
}

/** Procura o .m4a do filme no Drive. Nunca lança: sem credencial ou com erro, devolve null. */
export async function findPreparedAudio(fileId, client, { now = Date.now() } = {}) {
  if (!isValidDriveFileId(fileId) || !client || client.mode === 'none' || typeof client.findAppFiles !== 'function') return null;
  const hit = lookupCache.get(fileId);
  if (hit && now - hit.at < (hit.record ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS)) return hit.record;
  try {
    const rows = await client.findAppFiles(
      "mimeType = 'audio/mp4' and trashed = false and appProperties has { key='cpAudioFor' and value='" + fileId + "' }"
    );
    rows.sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
    const record = rows[0] && Number(rows[0].size) > 0 ? toRecord(rows[0]) : null;
    lookupCache.set(fileId, { at: now, record });
    return record;
  } catch (_) {
    lookupCache.set(fileId, { at: now, record: hit ? hit.record : null });
    return hit ? hit.record : null;
  }
}

export function preparedAudioUrl(fileId) {
  return `/api/videos/${encodeURIComponent(fileId)}/audio-pt.m4a`;
}

/**
 * Acrescenta ao diagnóstico a faixa em português pronta, no formato que o player já entende
 * (sidecar: vídeo mudo + <audio> sincronizado).
 */
export function applyPreparedAudioToDiagnostics(diag, record) {
  if (!diag || !record) return diag;
  const url = preparedAudioUrl(diag.fileId);
  const tracks = Array.isArray(diag.audioTracks) ? diag.audioTracks.map((t) => ({ ...t })) : [];
  const isPt = (t) => /^pt/i.test(String(t.language || '')) || /^por$/i.test(String(t.language || ''));
  let idx = Number.isInteger(record.sourceAudioIndex)
    ? tracks.findIndex((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === record.sourceAudioIndex)
    : -1;
  if (idx < 0) idx = tracks.findIndex(isPt);
  if (idx < 0) {
    tracks.unshift({ trackIndex: 0, language: record.language, languageLabel: 'Português (Brasil)', codec: 'aac', browserSupported: true });
    idx = 0;
  }
  const ordinal = Number.isInteger(tracks[idx].trackIndex) ? tracks[idx].trackIndex : idx;
  tracks[idx] = {
    ...tracks[idx],
    language: tracks[idx].language && tracks[idx].language !== 'und' ? tracks[idx].language : record.language,
    languageEvidence: tracks[idx].languageEvidence || 'tag',
    delivery: { mode: 'sidecar', url, codec: 'aac', complete: true },
    sidecarAudioUrl: url
  };
  return {
    ...diag,
    audioTracks: tracks,
    audioTrackCount: tracks.length,
    hasSidecarAudio0: true,
    sidecarAudioUrl: url,
    sidecarAudioHlsUrl: null,
    sidecarAudioComplete: true,
    sidecarAudioDurationSec: record.durationSec || diag.sidecarAudioDurationSec || 0,
    requiresSidecarAudio: true,
    browserAudioSupported: true,
    preparedAudio: { ...record, url },
    audioSelection: { version: 1, preferredAudioTrackIndex: ordinal, reason: 'prepared_portuguese' },
    portugueseStatus: 'prepared',
    mediaStatus: 'ready'
  };
}

// --- Rotas do Worker ---------------------------------------------------------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

/**
 * POST /api/audio-robot/:fileId/upload-session  (somente o robô, via OIDC)
 * Corpo: { size, sourceAudioIndex, sourceCodec, language, durationSec }
 */
export async function handleAudioRobotUploadSession(request, fileId, { env, client, catalogFolderIds, isCatalogMovie, fetcher = fetch }) {
  try {
    await verifyAudioRobotToken(request.headers.get('authorization'), env, { fetcher });
    if (!isValidDriveFileId(fileId) || !(await isCatalogMovie(fileId))) {
      throw new AudioRobotError(404, 'not_in_catalog', 'Filme não está no catálogo.');
    }
    if (!client || client.mode === 'none') throw new AudioRobotError(503, 'drive_not_configured', 'Conta do Google Drive não conectada no Worker.');
    let body;
    try { body = await request.json(); } catch (_) { body = null; }
    const size = Number(body?.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_AUDIO_BYTES) throw new AudioRobotError(400, 'invalid_size', 'Tamanho inválido.');
    const language = /^(pt-BR|pt|pt-PT)$/.test(String(body?.language || '')) ? body.language : 'pt-BR';
    const folders = [...catalogFolderIds].filter(isValidDriveFileId);
    if (!folders.length) throw new AudioRobotError(503, 'catalog_folder_missing', 'Pasta do catálogo não configurada.');
    const audioFolder = await client.ensureChildFolder(folders[0], AUDIO_FOLDER_NAME, { cpAudioFolder: '1' });
    const props = {
      cpAudioFor: fileId,
      cpAudioLang: language,
      cpAudioSrcIdx: Number.isInteger(body?.sourceAudioIndex) ? String(body.sourceAudioIndex) : '',
      cpAudioSrcCodec: String(body?.sourceCodec || '').slice(0, 20),
      cpAudioDur: Number.isFinite(Number(body?.durationSec)) ? String(Math.round(Number(body.durationSec))) : ''
    };
    const uploadUrl = await client.createResumableUpload({
      name: `${fileId}.${language}.m4a`, mimeType: 'audio/mp4', parents: [audioFolder], appProperties: props, size
    });
    forgetPreparedAudio(fileId);
    return json({ ok: true, uploadUrl });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return json({ ok: false, error: error?.code || 'audio_robot_error', message: error?.message || 'Falha.' }, status >= 400 && status < 600 ? status : 500);
  }
}

/** GET /api/videos/:fileId/audio-pt.m4a — entrega o .m4a do Drive com suporte a Range. */
export async function handlePreparedAudioStream(request, fileId, { client }) {
  const record = await findPreparedAudio(fileId, client);
  if (!record) return json({ ok: false, error: 'audio_not_prepared', message: 'Áudio em português ainda não foi preparado.' }, 404);
  const range = request.headers.get('range');
  const upstream = await client.fetchMedia(record.audioFileId, range && /^bytes=\d*-\d*$/.test(range) ? range : undefined);
  if (!upstream || (!upstream.ok && upstream.status !== 206)) {
    await upstream?.body?.cancel().catch(() => {});
    if (upstream && upstream.status === 404) forgetPreparedAudio(fileId);
    return json({ ok: false, error: 'audio_upstream_failed', message: 'Falha ao buscar o áudio no Drive.' }, 502);
  }
  const headers = new Headers({
    'Content-Type': 'audio/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  });
  for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
}
