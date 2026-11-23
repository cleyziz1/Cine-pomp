import { describeAudioTracks, recommendAudioTrack } from '../server/media-audio.mjs';
import { resolveMovieMetadata, trustedPoster } from '../server/media-metadata.mjs';
import { SECURITY_HEADERS } from '../src/shared/media-utils.mjs';
import { createMediaStorage, StorageError } from './media-storage.mjs';

export const MEDIA_PREFIX = '/api/v1/media/';
const PART_SIZE = 8 * 1024 * 1024;
const EXPIRES = 600;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PART_ETAG = /^"?[a-f0-9]{32}"?$/i;
const POSTER_SIZES = new Set(['w185', 'w342', 'w500']);
const PLACEHOLDER = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750" viewBox="0 0 500 750"><rect width="500" height="750" fill="#151828"/><path d="M150 300h200v150H150z" fill="#343951"/><path d="m226 335 64 40-64 40z" fill="#f5c518"/></svg>';
const uploadKey = id => 'uploads/' + id + '.json';
const movieKey = id => 'movies/' + id + '.json';

class MediaError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const invalid = message => new MediaError(400, 'INVALID_REQUEST', message);
const missing = () => new MediaError(404, 'NOT_FOUND', 'Recurso inexistente.');
const etagValue = value => value?.replace(/^W\//, '').replaceAll('"', '');
const isMatch = (raw, etag) => Boolean(raw) && (raw === '*' || raw.split(',').some(tag => etagValue(tag.trim()) === etagValue(etag)));

async function boundedBytes(body, max) {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new MediaError(413, 'PAYLOAD_TOO_LARGE', 'O corpo supera o limite permitido.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

async function jsonBody(request, max = 256 * 1024) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new MediaError(415, 'JSON_REQUIRED', 'Envie application/json.');
  }
  try {
    const data = JSON.parse(new TextDecoder().decode(await boundedBytes(request.body, max)));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid('Objeto JSON inválido.');
    return data;
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw invalid('JSON inválido.');
  }
}

function uploadDetails(body) {
  const { size, year, tmdbId, imdbId, audioTracks } = body;
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if ((!title && tmdbId == null && imdbId == null) || title.length > 200 || !Number.isSafeInteger(size) || size < 16 || size > PART_SIZE * 10000 ||
      (year != null && (!Number.isInteger(year) || year < 1870 || year > 2200)) ||
      (tmdbId != null && (!Number.isSafeInteger(tmdbId) || tmdbId < 1)) ||
      (imdbId != null && (typeof imdbId !== 'string' || !/^tt\d{7,12}$/.test(imdbId)))) {
    throw invalid('Título, tamanho, ano ou identificadores inválidos.');
  }
  if (!Array.isArray(audioTracks) || !audioTracks.length || audioTracks.length > 32 ||
      audioTracks.some(track => !track || track.codec !== 'aac' || track.channels !== 2 ||
        (track.language != null && (typeof track.language !== 'string' || track.language.length > 12)) ||
        (track.label != null && (typeof track.label !== 'string' || track.label.length > 100)))) {
    throw invalid('Informe as faixas AAC estéreo do MP4 preparado.');
  }
  const tracks = describeAudioTracks(audioTracks);
  const recommendedTrackIndex = recommendAudioTrack(tracks);
  if (tracks.filter(track => track.default).length !== 1 || !tracks[recommendedTrackIndex]?.default) {
    throw invalid('A faixa recomendada do MP4 deve ser a única faixa padrão.');
  }
  return { size, title, year, tmdbId, imdbId, tracks, recommendedTrackIndex };
}

function summary(record) {
  const media = MEDIA_PREFIX + 'movies/' + record.key;
  const { posterUrl, ...metadata } = record.metadata;
  return { id: record.id, size: record.size, etag: record.etag, assetUrl: media + '/file',
    coverUrl: media + '/cover', audioTracksUrl: media + '/audio-tracks', metadata };
}

async function confirmMultipart(storage, upload, provided) {
  const err = () => new MediaError(409, 'PART_MISMATCH', 'As partes enviadas não correspondem às partes gravadas no R2.');
  if (!Array.isArray(provided) || provided.length !== upload.partCount ||
      provided.some(part => !part || typeof part.etag !== 'string' || !PART_ETAG.test(part.etag))) throw err();
  const claimed = new Map(provided.map(part => [part.number, etagValue(part.etag)]));
  const saved = (await storage.parts(upload.object, upload.uploadId)).sort((a, b) => a.number - b.number);
  if (saved.length !== upload.partCount || saved.some((part, index) =>
    part.number !== index + 1 || part.size !== Math.min(PART_SIZE, upload.size - index * PART_SIZE) ||
    !PART_ETAG.test(part.etag || '') || claimed.get(part.number) !== etagValue(part.etag))) throw err();
  return storage.complete(upload.object, upload.uploadId, saved);
}

async function finishUpload(storage, upload, body, env, resolveMetadata) {
  let head = await storage.head(upload.object);
  let expectedETag;
  if (!head) {
    try {
      expectedETag = await confirmMultipart(storage, upload, body.parts);
    } catch (error) {
      if (error instanceof MediaError) throw error;
      head = await storage.head(upload.object);
      if (!head) throw error;
    }
    head ||= await storage.head(upload.object);
  }
  if (!head?.etag || head.size !== upload.size || head.uploadId !== upload.id ||
      (expectedETag && etagValue(head.etag) !== etagValue(expectedETag))) {
    throw new MediaError(409, 'OBJECT_MISMATCH', 'O objeto final não corresponde ao upload.');
  }
  const first = await storage.get(upload.object, 'bytes=0-15');
  const bytes = await boundedBytes(first.body, 16);
  if (first.status !== 206 || new TextDecoder().decode(bytes.slice(4, 8)) !== 'ftyp') {
    throw new MediaError(409, 'INVALID_MP4', 'Envie o MP4 criado pelo script de preparo.');
  }
  const metadata = await resolveMetadata(upload, env);
  const record = { key: upload.key, id: upload.id, object: upload.object, size: upload.size, etag: head.etag,
    tracks: upload.tracks, recommendedTrackIndex: upload.recommendedTrackIndex, metadata };
  const key = movieKey(record.key);
  if (await storage.writeJson(key, record, true)) return record;
  const committed = await storage.readJson(key);
  if (!committed) throw new StorageError(502);
  return committed;
}

async function serveFile(request, record, storage) {
  const method = request.method;
  const full = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', ETag: record.etag };
  if (isMatch(request.headers.get('If-None-Match'), record.etag)) return new Response(null, { status: 304, headers: full });
  if (method === 'HEAD') return new Response(null, { headers: { ...full, 'Content-Length': String(record.size) } });
  let range = request.headers.get('Range');
  const ifRange = request.headers.get('If-Range');
  if (ifRange && ifRange !== record.etag) range = null;
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    return new Response(null, { status: 416, headers: { ...full, 'Content-Range': 'bytes */' + record.size } });
  }
  const response = await storage.get(record.object, range);
  if (response.status === 416) {
    await response.body?.cancel();
    return new Response(null, { status: 416, headers: { ...full, 'Content-Range': 'bytes */' + record.size } });
  }
  const headers = new Headers(full);
  for (const name of ['Content-Range', 'Content-Length']) {
    if (response.headers.has(name)) headers.set(name, response.headers.get(name));
  }
  return new Response(response.body, { status: response.status, headers });
}

async function serveCover(request, url, record, fetchImpl, cache, ctx) {
  const size = url.searchParams.get('size') || 'w342';
  if (!POSTER_SIZES.has(size)) throw invalid('Tamanho de capa inválido.');
  const key = new Request(url.origin + url.pathname + '?size=' + size);
  let response = await cache?.match(key);
  if (!response) {
    const provider = record.metadata.posterSource;
    let poster = trustedPoster(record.metadata.posterUrl, provider);
    if (provider === 'tmdb') poster = poster?.replace('/t/p/w500/', '/t/p/' + size + '/');
    let body, type;
    if (poster) {
      try {
        const r = await fetchImpl(poster, { redirect: 'error', signal: AbortSignal.timeout(5000) });
        type = r.headers.get('Content-Type')?.split(';')[0].toLowerCase();
        if (r.ok && /^image\/(jpeg|png|webp|avif)$/.test(type || '')) body = await boundedBytes(r.body, 8 * 1024 * 1024);
        else await r.body?.cancel();
      } catch {
        // The inline placeholder is independent of upstream availability.
      }
    }
    if (!body?.length) {
      if (poster) console.warn(JSON.stringify({ event: 'media_cover_fetch_failed', provider }));
      body = new TextEncoder().encode(PLACEHOLDER);
      type = 'image/svg+xml';
    }
    const checksum = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
    const etag = '"' + Array.from(checksum, byte => byte.toString(16).padStart(2, '0')).join('') + '"';
    response = new Response(body, { headers: {
      'Content-Type': type, ETag: etag, 'Content-Length': String(body.length),
      'Cache-Control': type === 'image/svg+xml' ? 'public, max-age=300' : 'public, max-age=86400, s-maxage=604800'
    } });
    if (cache) {
      const writing = cache.put(key, response.clone()).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(writing);
      else await writing;
    }
  }
  if (isMatch(request.headers.get('If-None-Match'), response.headers.get('ETag'))) {
    await response.body?.cancel();
    const headers = new Headers(response.headers);
    headers.delete('Content-Length');
    return new Response(null, { status: 304, headers });
  }
  if (request.method === 'HEAD') {
    await response.body?.cancel();
    return new Response(null, { headers: response.headers });
  }
  return response;
}

export function createMediaApi({ authorize, makeStorage = createMediaStorage, fetchImpl = fetch, resolveMetadata = resolveMovieMetadata }) {
  return async function mediaApi(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = ['https://cine-pomp.vercel.app', url.origin, ...(env.MEDIA_ALLOWED_ORIGINS || '').split(',').map(s => s.trim())];
    const cors = origin && allowed.includes(origin) ? {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, If-Range, If-None-Match',
      'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, ETag',
      'Access-Control-Max-Age': '600'
    } : {};
    const withHeaders = response => {
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries({ ...SECURITY_HEADERS, Vary: 'Origin', ...cors })) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    };
    const json = (value, status = 200) => withHeaders(Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } }));
    try {
      if (origin && !allowed.includes(origin)) throw new MediaError(403, 'ORIGIN_DENIED', 'Origem não permitida.');
      if (request.method === 'OPTIONS') return withHeaders(new Response(null, { status: 204 }));
      const [resource, id, action, extra] = url.pathname.slice(MEDIA_PREFIX.length).split('/');
      if (extra !== undefined || (id !== undefined && !ID.test(id)) || !['uploads', 'movies'].includes(resource)) throw missing();
      if (resource === 'uploads' && !(await authorize(request, env, ctx))) {
        throw new MediaError(403, 'ADMIN_REQUIRED', 'É necessária uma sessão administrativa.');
      }
      const storage = makeStorage(env);
      if (!storage) throw new MediaError(503, 'MEDIA_UNCONFIGURED', 'O storage de mídia não está configurado.');
      if (resource === 'movies') {
        if (!id || !['GET', 'HEAD'].includes(request.method)) throw missing();
        const record = await storage.readJson(movieKey(id));
        if (!record) throw missing();
        if (action === 'file') return withHeaders(await serveFile(request, record, storage));
        if (action === 'cover') return withHeaders(await serveCover(request, url, record, fetchImpl, globalThis.caches?.default, ctx));
        if (action === 'audio-tracks' && request.method === 'GET') return json({ tracks: record.tracks, recommendedTrackIndex: record.recommendedTrackIndex });
        throw missing();
      }
      if (!id && request.method === 'POST') {
        const details = uploadDetails(await jsonBody(request));
        const id = crypto.randomUUID();
        const key = crypto.randomUUID();
        const object = 'files/' + id + '.mp4';
        const partCount = Math.ceil(details.size / PART_SIZE);
        const uploadId = await storage.start(object, id);
        await storage.writeJson(uploadKey(id), { ...details, id, key, object, uploadId, partCount });
        return json({ id, partSize: PART_SIZE, partCount }, 201);
      }
      if (!id) throw missing();
      const upload = await storage.readJson(uploadKey(id));
      if (!upload) throw missing();
      const record = await storage.readJson(movieKey(upload.key));
      if (record && ((!action && request.method === 'GET') || (action === 'complete' && request.method === 'POST'))) return json(summary(record));
      if (record) throw new MediaError(409, 'ALREADY_COMPLETE', 'O upload já foi finalizado.');
      if (!action && request.method === 'GET') {
        return json({ id, partSize: PART_SIZE, partCount: upload.partCount, parts: await storage.parts(upload.object, upload.uploadId) });
      }
      if (action === 'parts' && request.method === 'POST') {
        const { numbers } = await jsonBody(request);
        if (!Array.isArray(numbers) || !numbers.length || numbers.length > 32 || new Set(numbers).size !== numbers.length ||
            numbers.some(number => !Number.isInteger(number) || number < 1 || number > upload.partCount)) throw invalid('Partes inválidas.');
        const parts = await Promise.all(numbers.map(async number => ({
          number, url: await storage.partUrl(upload.object, upload.uploadId, number, EXPIRES)
        })));
        return json({ expiresIn: EXPIRES, parts });
      }
      if (action === 'complete' && request.method === 'POST') {
        const body = await jsonBody(request, 1024 * 1024);
        return json(summary(await finishUpload(storage, upload, body, env, resolveMetadata)));
      }
      throw missing();
    } catch (error) {
      if (error instanceof MediaError) return json({ error: { code: error.code, message: error.message } }, error.status);
      console.warn(JSON.stringify({ event: 'media_storage_error', status: error instanceof StorageError ? error.status : null }));
      return json({ error: { code: 'MEDIA_BACKEND_ERROR', message: 'Não foi possível acessar o serviço de mídia.' } }, 502);
    }
  };
}
