// ============================================================================
// CINE POMPEIA — PRÉVIAS DA BARRA DE TEMPO (TRICKPLAY), estilo Netflix/Prime
//
// O robô de trickplay (.github/workflows/trickplay.yml) gera, para cada filme, uma
// miniatura a cada poucos segundos e grava tudo num único arquivo ("pacote")
// privado no Google Drive do dono. O navegador baixa esse pacote assim que o
// filme abre e mostra a cena na hora em que o mouse passa na barra.
//
// Formato do pacote (v1), todos os inteiros em little-endian:
//   "CPTP" | u8 versão | 3 bytes reservados | u32 tamanho do JSON | JSON (UTF-8)
//   depois, repetido: u32 índice do quadro | u32 tamanho | bytes do JPEG
// Os quadros vêm do mais espaçado para o mais denso (ver coarseToFineOrder):
// com poucos KB baixados já existe um quadro perto de qualquer ponto do filme.
// ============================================================================

import { isValidDriveFileId } from './media-utils.mjs';
import { verifyAudioRobotToken, AudioRobotError } from './prepared-audio.mjs';

export const TRICKPLAY_MAGIC = 'CPTP';
export const TRICKPLAY_VERSION = 1;
export const TRICKPLAY_ROBOT_AUDIENCE = 'cine-pompeia-trickplay-robot';
export const TRICKPLAY_ROBOT_WORKFLOW_PATH = '.github/workflows/trickplay.yml';
export const TRICKPLAY_ROBOT_WORKFLOW_FILE = 'trickplay.yml';
export const TRICKPLAY_FOLDER_NAME = '_Trickplay Cine Pompeia';
export const TRICKPLAY_MIME = 'application/octet-stream';
const MAX_PACK_BYTES = 64 * 1024 * 1024;

/** Intervalo entre quadros: 5 s até 30 min (curtas, episódios) e 10 s nos filmes, como a Netflix. */
export function trickplayInterval(durationSec) {
  const d = Number(durationSec) || 0;
  return d > 0 && d <= 1800 ? 5 : 10;
}

/** Ordem de envio dos quadros: 0, n/2, n/4, 3n/4... (passos que se dividem pela metade). */
export function coarseToFineOrder(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const order = [];
  if (!n) return order;
  const seen = new Uint8Array(n);
  let step = 1;
  while (step * 2 < n) step *= 2;
  for (; step >= 1; step = Math.floor(step / 2)) {
    for (let i = 0; i < n; i += step) {
      if (!seen[i]) {
        seen[i] = 1;
        order.push(i);
      }
    }
    if (step === 1) break;
  }
  return order;
}

/** Monta o pacote binário. tiles: [{ index, bytes: Uint8Array }], já na ordem desejada. */
export function encodeTrickplayPack(header, tiles) {
  const json = new TextEncoder().encode(JSON.stringify({ v: TRICKPLAY_VERSION, ...header }));
  let total = 12 + json.length;
  for (const t of tiles) total += 8 + t.bytes.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(TRICKPLAY_MAGIC), 0);
  out[4] = TRICKPLAY_VERSION;
  view.setUint32(8, json.length, true);
  out.set(json, 12);
  let pos = 12 + json.length;
  for (const t of tiles) {
    view.setUint32(pos, t.index >>> 0, true);
    view.setUint32(pos + 4, t.bytes.length >>> 0, true);
    out.set(t.bytes, pos + 8);
    pos += 8 + t.bytes.length;
  }
  return out;
}

/** Lê o pacote inteiro de uma vez (testes e conferência do robô). */
export function decodeTrickplayPack(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.length < 12 || new TextDecoder().decode(buf.subarray(0, 4)) !== TRICKPLAY_MAGIC) throw new Error('Pacote de prévias inválido.');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const jsonLen = view.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + jsonLen)));
  const tiles = [];
  let pos = 12 + jsonLen;
  while (pos + 8 <= buf.length) {
    const index = view.getUint32(pos, true);
    const len = view.getUint32(pos + 4, true);
    if (pos + 8 + len > buf.length) throw new Error('Pacote de prévias truncado.');
    tiles.push({ index, bytes: buf.subarray(pos + 8, pos + 8 + len) });
    pos += 8 + len;
  }
  return { header, tiles };
}

// --- Busca do pacote no Drive -------------------------------------------------

const lookupCache = new Map();
const POSITIVE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 60 * 1000;

export function forgetTrickplay(fileId) {
  lookupCache.delete(fileId);
}

export function _resetTrickplayCacheForTests() {
  lookupCache.clear();
}

/** Procura o pacote de prévias do filme no Drive. Nunca lança: sem credencial ou com erro, devolve null. */
export async function findTrickplay(fileId, client, { now = Date.now() } = {}) {
  if (!isValidDriveFileId(fileId) || !client || client.mode === 'none' || typeof client.findAppFiles !== 'function') return null;
  const hit = lookupCache.get(fileId);
  if (hit && now - hit.at < (hit.record ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS)) return hit.record;
  try {
    const rows = await client.findAppFiles(
      "trashed = false and appProperties has { key='cpTrickFor' and value='" + fileId + "' }"
    );
    rows.sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
    const row = rows.find((r) => Number(r.size) > 0);
    const props = (row && row.appProperties) || {};
    const record = row ? {
      packFileId: row.id,
      size: Number(row.size) || 0,
      version: Number(props.cpTrickVer) || 1,
      count: Number(props.cpTrickCount) || 0,
      interval: Number(props.cpTrickInterval) || 0,
      modifiedTime: row.modifiedTime || ''
    } : null;
    lookupCache.set(fileId, { at: now, record });
    return record;
  } catch (_) {
    lookupCache.set(fileId, { at: now, record: hit ? hit.record : null });
    return hit ? hit.record : null;
  }
}

export function trickplayUrl(fileId) {
  return `/api/videos/${encodeURIComponent(fileId)}/trickplay.bin`;
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }
  });
}

/**
 * GET/HEAD /api/videos/:fileId/trickplay.bin — entrega o pacote do Drive.
 * onMissing(fileId) é chamado quando o filme ainda não tem prévias (para pedir o robô).
 */
export async function handleTrickplayStream(request, fileId, { client, onMissing } = {}) {
  const record = await findTrickplay(fileId, client);
  if (!record) {
    // Só o player (GET) pede o robô; o HEAD é a conferência do próprio robô.
    if (request.method === 'GET' && typeof onMissing === 'function') {
      try { onMissing(fileId); } catch (_) {}
    }
    // Curto no navegador: quando o robô terminar, a próxima abertura do filme já pega o pacote.
    return json({ ok: false, error: 'trickplay_not_ready', message: 'Prévias da barra ainda não foram geradas.' }, 404,
      { 'Cache-Control': 'private, max-age=60' });
  }
  const etag = `"${record.packFileId}-${record.modifiedTime || record.size}"`;
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, max-age=3600' } });
  }
  const headers = new Headers({
    'Content-Type': TRICKPLAY_MIME,
    'Cache-Control': 'private, max-age=3600',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'X-Trickplay-Count': String(record.count || ''),
    'X-Trickplay-Interval': String(record.interval || '')
  });
  if (record.size) headers.set('Content-Length', String(record.size));
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  const upstream = await client.fetchMedia(record.packFileId).catch(() => null);
  if (!upstream || !upstream.ok) {
    await upstream?.body?.cancel().catch(() => {});
    if (upstream && upstream.status === 404) forgetTrickplay(fileId);
    return json({ ok: false, error: 'trickplay_upstream_failed', message: 'Falha ao buscar as prévias no Drive.' }, 502);
  }
  const len = upstream.headers.get('content-length');
  if (len) headers.set('Content-Length', len);
  else headers.delete('Content-Length');
  return new Response(upstream.body, { status: 200, headers });
}

/**
 * POST /api/trickplay-robot/:fileId/upload-session  (somente o robô de trickplay, via OIDC)
 * Corpo: { size, count, interval, width, height, durationSec }
 */
export async function handleTrickplayRobotUploadSession(request, fileId, { env, client, catalogFolderIds, isCatalogMovie, fetcher = fetch }) {
  try {
    await verifyAudioRobotToken(request.headers.get('authorization'), env, {
      fetcher, audience: TRICKPLAY_ROBOT_AUDIENCE, workflow: TRICKPLAY_ROBOT_WORKFLOW_PATH
    });
    if (!isValidDriveFileId(fileId) || !(await isCatalogMovie(fileId))) {
      throw new AudioRobotError(404, 'not_in_catalog', 'Filme não está no catálogo.');
    }
    if (!client || client.mode === 'none') throw new AudioRobotError(503, 'drive_not_configured', 'Conta do Google Drive não conectada no Worker.');
    let body;
    try { body = await request.json(); } catch (_) { body = null; }
    const size = Number(body?.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_PACK_BYTES) throw new AudioRobotError(400, 'invalid_size', 'Tamanho inválido.');
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? String(Math.round(Number(v))) : '');
    const folders = [...catalogFolderIds].filter(isValidDriveFileId);
    if (!folders.length) throw new AudioRobotError(503, 'catalog_folder_missing', 'Pasta do catálogo não configurada.');
    const folder = await client.ensureChildFolder(folders[0], TRICKPLAY_FOLDER_NAME, { cpTrickFolder: '1' });
    const props = {
      cpTrickFor: fileId,
      cpTrickVer: String(TRICKPLAY_VERSION),
      cpTrickCount: num(body?.count),
      cpTrickInterval: num(body?.interval),
      cpTrickW: num(body?.width),
      cpTrickH: num(body?.height),
      cpTrickDur: num(body?.durationSec)
    };
    const uploadUrl = await client.createResumableUpload({
      name: `${fileId}.trickplay.cptp`, mimeType: TRICKPLAY_MIME, parents: [folder], appProperties: props, size
    });
    forgetTrickplay(fileId);
    return json({ ok: true, uploadUrl });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return json({ ok: false, error: error?.code || 'trickplay_robot_error', message: error?.message || 'Falha.' }, status >= 400 && status < 600 ? status : 500);
  }
}
