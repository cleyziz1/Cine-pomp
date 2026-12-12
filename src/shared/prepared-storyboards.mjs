// ============================================================================
// CINE POMPEIA — STORYBOARDS DE PREVIEW PRÉ-GERADOS (ESTILO NETFLIX / PRIME)
//
// Em vez de buscar blocos de 4 MB no Google Drive na hora em que o usuário
// passa o mouse na linha do tempo, o robô (.github/workflows/preview-storyboards.yml)
// gera 1 único sprite JPEG de alta densidade (até 144 quadros 160x90, ~250-400 KB)
// e grava no Google Drive privado do dono, na pasta `_Previews Cine Pompeia`.
//
// Este módulo (ESM puro, compartilhado entre Worker e Node):
//   - autentica o robô via OIDC RS256 do GitHub Actions (sem segredo compartilhado);
//   - abre a sessão de upload resumable no Drive com metadados da grade em appProperties;
//   - encontra o storyboard do filme e entrega o JPEG com cache de borda Cloudflare.
// ============================================================================

import { isValidDriveFileId } from './media-utils.mjs';

export const PREVIEW_ROBOT_AUDIENCE = 'cine-pompeia-preview-robot';
export const PREVIEW_ROBOT_WORKFLOW = '.github/workflows/preview-storyboards.yml';
export const PREVIEW_FOLDER_NAME = '_Previews Cine Pompeia';
export const STORYBOARD_VERSION = 2;
export const DENSE_STORYBOARD_MIN_TILES = 24;

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const GITHUB_JWKS = GITHUB_ISSUER + '/.well-known/jwks';
const DEFAULT_REPOSITORY = 'cleyziz1/Cine-pomp';
const MAX_STORYBOARD_BYTES = 10 * 1024 * 1024; // 10 MiB (storyboards reais têm ~200-450 KB)

export class PreviewRobotError extends Error {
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
  if (!res.ok) throw new PreviewRobotError(503, 'oidc_jwks_unavailable', 'Chaves do GitHub indisponíveis.');
  const data = await res.json();
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  jwksCache = { at: now, keys };
  return keys;
}

export function _resetPreviewJwksCacheForTests() {
  jwksCache = null;
}

/**
 * Valida o token OIDC do GitHub Actions para o robô de storyboards.
 */
export async function verifyPreviewRobotToken(authorizationHeader, env = {}, { fetcher = fetch, now = Date.now() } = {}) {
  const match = /^Bearer\s+([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(authorizationHeader || '').trim());
  if (!match) throw new PreviewRobotError(401, 'oidc_missing', 'Token do robô ausente.');
  let header;
  let claims;
  try {
    header = b64urlJson(match[1]);
    claims = b64urlJson(match[2]);
  } catch (_) {
    throw new PreviewRobotError(401, 'oidc_malformed', 'Token do robô inválido.');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new PreviewRobotError(401, 'oidc_alg', 'Token do robô inválido.');
  const jwk = (await githubJwks(fetcher, now)).find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) throw new PreviewRobotError(401, 'oidc_unknown_key', 'Token do robô inválido.');
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(match[3]),
    new TextEncoder().encode(match[1] + '.' + match[2])
  );
  if (!ok) throw new PreviewRobotError(401, 'oidc_signature', 'Token do robô inválido.');

  const seconds = Math.floor(now / 1000);
  const repository = String(env.PREVIEW_ROBOT_REPOSITORY || env.AUDIO_ROBOT_REPOSITORY || DEFAULT_REPOSITORY);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const expectedWorkflow = `${repository}/${PREVIEW_ROBOT_WORKFLOW}@refs/heads/main`;
  const problems = [];
  if (claims.iss !== GITHUB_ISSUER) problems.push('iss');
  if (!aud.includes(PREVIEW_ROBOT_AUDIENCE)) problems.push('aud');
  if (!(Number(claims.exp) > seconds)) problems.push('exp');
  if (Number(claims.nbf) && Number(claims.nbf) > seconds + 60) problems.push('nbf');
  if (String(claims.repository || '').toLowerCase() !== repository.toLowerCase()) problems.push('repository');
  if (claims.ref !== 'refs/heads/main') problems.push('ref');
  if (String(claims.workflow_ref || '').toLowerCase() !== expectedWorkflow.toLowerCase()) problems.push('workflow');
  if (problems.length) throw new PreviewRobotError(403, 'oidc_claims', 'Token do robô não autorizado: ' + problems.join(', '));
  return claims;
}

// --- Busca do storyboard pronto no Drive ------------------------------------

const lookupCache = new Map();
const POSITIVE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 2 * 60 * 1000;

export function forgetPreparedStoryboard(fileId) {
  lookupCache.delete(fileId);
}

export function _resetStoryboardLookupCacheForTests() {
  lookupCache.clear();
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toRecord(row) {
  const props = row.appProperties || {};
  const cols = clampInt(props.cpSbCols, 1, 20, 12);
  const rows = clampInt(props.cpSbRows, 1, 20, 12);
  const count = clampInt(props.cpSbCount, 1, cols * rows, cols * rows);
  const width = clampInt(props.cpSbW, 80, 320, 160);
  const height = clampInt(props.cpSbH, 45, 180, 90);
  const durationSec = Math.max(0, Number(props.cpSbDur) || 0);
  const intervalSec = Math.max(1, Number(props.cpSbInt) || (durationSec > 0 ? Math.max(1, Math.round(durationSec / count)) : 30));
  const version = clampInt(props.cpSbVer, 1, 99, STORYBOARD_VERSION);
  return {
    storyboardFileId: row.id,
    version,
    cols,
    rows,
    count,
    width,
    height,
    durationSec,
    intervalSec,
    size: Number(row.size) || 0,
    preparedAt: row.modifiedTime || null
  };
}

/** Procura o storyboard pré-gerado do filme no Drive. Nunca lança. */
export async function findPreparedStoryboard(fileId, client, { now = Date.now() } = {}) {
  if (!isValidDriveFileId(fileId) || !client || client.mode === 'none' || typeof client.findAppFiles !== 'function') return null;
  const hit = lookupCache.get(fileId);
  if (hit && now - hit.at < (hit.record ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS)) return hit.record;
  try {
    const rows = await client.findAppFiles(
      "mimeType = 'image/jpeg' and trashed = false and appProperties has { key='cpStoryboardFor' and value='" + fileId + "' }"
    );
    rows.sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
    const record = rows[0] && Number(rows[0].size) > 1000 ? toRecord(rows[0]) : null;
    lookupCache.set(fileId, { at: now, record });
    return record;
  } catch (_) {
    lookupCache.set(fileId, { at: now, record: hit ? hit.record : null });
    return hit ? hit.record : null;
  }
}

export function preparedStoryboardUrl(fileId, storyboardFileId = '') {
  const base = `/api/videos/${encodeURIComponent(fileId)}/storyboard.jpg`;
  return storyboardFileId ? `${base}?v=${encodeURIComponent(storyboardFileId)}` : base;
}

export function isDenseStoryboardMeta(meta) {
  if (!meta || meta.available === false || !meta.spriteUrl) return false;
  if (meta.dense === true) return true;
  const tilesCount = Array.isArray(meta.tiles) ? meta.tiles.length : 0;
  const gridCount = (Number(meta.cols) || 0) * (Number(meta.rows) || 0);
  const declaredCount = Number(meta.count) || 0;
  return Math.max(tilesCount, gridCount) >= DENSE_STORYBOARD_MIN_TILES && (declaredCount === 0 || Math.max(tilesCount, gridCount) >= DENSE_STORYBOARD_MIN_TILES);
}

/** Converte o registro do Drive para o contrato JSON de /api/videos/:id/thumbnails/meta. */
export function storyboardRecordToMeta(fileId, record) {
  if (!record) return null;
  const spriteUrl = preparedStoryboardUrl(fileId, record.storyboardFileId);
  const dense = record.count >= DENSE_STORYBOARD_MIN_TILES;
  return {
    available: true,
    dense,
    source: 'storyboard',
    version: record.version,
    fileId,
    duration: record.durationSec,
    interval: record.intervalSec,
    intervalSeconds: record.intervalSec,
    count: record.count,
    cols: record.cols,
    rows: record.rows,
    width: record.width,
    height: record.height,
    spriteUrl,
    thumb0Url: spriteUrl,
    vttUrl: `/api/videos/${encodeURIComponent(fileId)}/thumbnails.vtt`,
    frameEndpoint: `/api/videos/${encodeURIComponent(fileId)}/thumbnails/frame`,
    clientCaptureSupported: true,
    preparedAt: record.preparedAt
  };
}

function formatVttTs(sec) {
  const total = Math.max(0, Number(sec) || 0);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = (total % 60).toFixed(3).padStart(6, '0');
  return `${h}:${m}:${s}`;
}

export function buildStoryboardVtt(fileId, record) {
  if (!record || !record.count) return 'WEBVTT\n\n';
  const spriteUrl = preparedStoryboardUrl(fileId, record.storyboardFileId);
  const dur = record.durationSec > 0 ? record.durationSec : record.count * record.intervalSec;
  const step = dur / record.count;
  const lines = ['WEBVTT', ''];
  for (let i = 0; i < record.count; i += 1) {
    const start = i * step;
    const end = Math.min(dur, (i + 1) * step);
    const col = i % record.cols;
    const row = Math.floor(i / record.cols);
    const x = col * record.width;
    const y = row * record.height;
    lines.push(`${formatVttTs(start)} --> ${formatVttTs(end)}`);
    lines.push(`${spriteUrl}#xywh=${x},${y},${record.width},${record.height}`);
    lines.push('');
  }
  return lines.join('\n');
}

// --- Rotas do Worker --------------------------------------------------------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function defaultEdgeCache() {
  try {
    return typeof caches !== 'undefined' && caches.default ? caches.default : null;
  } catch (_) {
    return null;
  }
}

/**
 * POST /api/preview-robot/:fileId/upload-session (somente o robô via OIDC)
 * Corpo: { size, cols, rows, count, width, height, durationSec, intervalSec }
 */
export async function handlePreviewRobotUploadSession(
  request,
  fileId,
  { env, client, catalogFolderIds, isCatalogMovie, fetcher = fetch }
) {
  try {
    await verifyPreviewRobotToken(request.headers.get('authorization'), env, { fetcher });
    if (!isValidDriveFileId(fileId) || !(await isCatalogMovie(fileId))) {
      throw new PreviewRobotError(404, 'not_in_catalog', 'Filme não está no catálogo.');
    }
    if (!client || client.mode === 'none') {
      throw new PreviewRobotError(503, 'drive_not_configured', 'Conta do Google Drive não conectada no Worker.');
    }
    let body;
    try { body = await request.json(); } catch (_) { body = null; }
    const size = Number(body?.size);
    if (!Number.isFinite(size) || size < 1000 || size > MAX_STORYBOARD_BYTES) {
      throw new PreviewRobotError(400, 'invalid_size', 'Tamanho do storyboard inválido.');
    }
    const cols = clampInt(body?.cols, 1, 20, 12);
    const rows = clampInt(body?.rows, 1, 20, 12);
    const count = clampInt(body?.count, 1, cols * rows, cols * rows);
    const width = clampInt(body?.width, 80, 320, 160);
    const height = clampInt(body?.height, 45, 180, 90);
    const durationSec = Math.max(1, Math.round(Number(body?.durationSec) || 0));
    const intervalSec = Math.max(1, Number((Number(body?.intervalSec) || durationSec / count).toFixed(2)));

    const folders = [...catalogFolderIds].filter(isValidDriveFileId);
    if (!folders.length) {
      throw new PreviewRobotError(503, 'catalog_folder_missing', 'Pasta do catálogo não configurada.');
    }
    const previewFolder = await client.ensureChildFolder(folders[0], PREVIEW_FOLDER_NAME, { cpPreviewFolder: '1' });
    const props = {
      cpStoryboardFor: fileId,
      cpSbVer: String(STORYBOARD_VERSION),
      cpSbCols: String(cols),
      cpSbRows: String(rows),
      cpSbCount: String(count),
      cpSbW: String(width),
      cpSbH: String(height),
      cpSbDur: String(durationSec),
      cpSbInt: String(intervalSec)
    };
    const uploadUrl = await client.createResumableUpload({
      name: `${fileId}.storyboard.jpg`,
      mimeType: 'image/jpeg',
      parents: [previewFolder],
      appProperties: props,
      size
    });
    forgetPreparedStoryboard(fileId);
    return json({ ok: true, uploadUrl });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return json(
      { ok: false, error: error?.code || 'preview_robot_error', message: error?.message || 'Falha.' },
      status >= 400 && status < 600 ? status : 500
    );
  }
}

/**
 * GET|HEAD /api/videos/:fileId/storyboard.jpg
 * Entrega o sprite JPEG do Drive com cache agressivo na borda da Cloudflare.
 */
export async function handlePreparedStoryboardImage(request, fileId, { client, ctx = null, cache = defaultEdgeCache() } = {}) {
  const url = new URL(request.url);
  const versionParam = (url.searchParams.get('v') || '').trim();
  const cacheKey = new Request(url.toString(), { method: 'GET' });

  if (request.method === 'GET' && versionParam && cache) {
    const hit = await cache.match(cacheKey).catch(() => null);
    if (hit) return hit;
  }

  const record = await findPreparedStoryboard(fileId, client);
  if (!record) {
    return json({ ok: false, error: 'storyboard_not_prepared', message: 'Storyboard ainda não preparado.' }, 404);
  }
  const upstream = await client.fetchMedia(record.storyboardFileId);
  if (!upstream || (!upstream.ok && upstream.status !== 206)) {
    await upstream?.body?.cancel().catch(() => {});
    if (upstream && upstream.status === 404) forgetPreparedStoryboard(fileId);
    return json({ ok: false, error: 'storyboard_upstream_failed', message: 'Falha ao buscar storyboard no Drive.' }, 502);
  }

  const isVersioned = Boolean(versionParam && versionParam === record.storyboardFileId);
  const headers = new Headers({
    'Content-Type': 'image/jpeg',
    'Cache-Control': isVersioned
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=86400, stale-while-revalidate=604800',
    'X-Content-Type-Options': 'nosniff',
    'X-Storyboard-Tiles': String(record.count)
  });
  for (const name of ['content-length', 'etag', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }

  if (request.method === 'HEAD') {
    await upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: 200, headers });
  }

  const response = new Response(upstream.body, { status: 200, headers });
  if (isVersioned && cache) {
    const putPromise = cache.put(cacheKey, response.clone()).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(putPromise);
    else await putPromise;
  }
  return response;
}
