import { CatalogError } from './catalog-tombstones.mjs';

export const COVER_LIMIT = 1536 * 1024;
export const EDIT_LIMIT = 2 * 1024 * 1024;
const invalid = message => new CatalogError(400, 'invalid_poster', message);
const oversized = () => new CatalogError(413, 'poster_too_large', 'Capa acima do limite permitido.');

async function bounded(body, limit) {
  if (!body) throw invalid('Corpo obrigatório.');
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw oversized();
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

function jpeg(bytes, type) {
  const size = bytes.byteLength;
  if (size > COVER_LIMIT) throw oversized();
  if (type.split(';')[0].trim().toLowerCase() !== 'image/jpeg' || size < 5 ||
      bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 ||
      bytes[size - 2] !== 255 || bytes[size - 1] !== 217) throw invalid('Envie uma imagem JPEG válida.');
  return bytes;
}

export async function readDriveEdit(request, env = {}, fetcher = fetch) {
  let updates, upload;
  const contentType = request.headers.get('content-type') || '';
  const bytes = await bounded(request.body, EDIT_LIMIT);
  try {
    if (/^multipart\/form-data\b/i.test(contentType)) {
      const form = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData();
      if (form.getAll('posterFile').length > 1 || form.getAll('metadata').length > 1) throw new Error();
      upload = form.get('posterFile');
      updates = JSON.parse(form.get('metadata') ?? '{}');
    } else updates = JSON.parse(new TextDecoder().decode(bytes));
  } catch { throw invalid('Os metadados da edição devem ser um objeto JSON válido.'); }
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw invalid('Edição inválida.');
  const { posterUrl, tmdbPosterPath, ...metadata } = updates;
  const { rename, ...fields } = metadata;
  if ([upload, posterUrl, tmdbPosterPath].filter(value => value != null).length > 1 ||
      (upload !== null && upload !== undefined && !(upload instanceof Blob))) throw invalid('Envie uma única fonte de capa.');
  let cover;
  if (upload instanceof Blob) {
    if (upload.size > COVER_LIMIT) throw oversized();
    cover = jpeg(new Uint8Array(await upload.arrayBuffer()), upload.type);
  } else if (posterUrl != null || tmdbPosterPath != null) {
    if (tmdbPosterPath != null && (typeof tmdbPosterPath !== 'string' || !/^\/[\w-]+\.jpg$/i.test(tmdbPosterPath))) throw invalid('Caminho do TMDB inválido.');
    let url;
    try { url = new URL(tmdbPosterPath != null ? 'https://image.tmdb.org/t/p/w500' + tmdbPosterPath : posterUrl); }
    catch { throw invalid('URL de capa inválida.'); }
    const allowed = ['https://image.tmdb.org', ...String(env.DRIVE_POSTER_ALLOWED_ORIGINS || '').split(',').map(value => value.trim())];
    if (url.protocol !== 'https:' || !allowed.includes(url.origin) || url.username || url.password) throw invalid('Origem da capa não aprovada.');
    let response;
    try { response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) }); }
    catch { throw new CatalogError(502, 'poster_unavailable', 'Não foi possível baixar a capa.'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new CatalogError(502, 'poster_unavailable', 'Não foi possível baixar a capa.');
    }
    try { cover = jpeg(await bounded(response.body, COVER_LIMIT), response.headers.get('content-type') || ''); }
    catch (error) {
      if (error instanceof CatalogError) throw error;
      throw new CatalogError(502, 'poster_unavailable', 'Não foi possível baixar a capa.');
    }
  }
  return { fields, cover, rename: rename === true };
}

export async function coverVersion(cover) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', cover));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export const driveCoverPath = (id, version) => '/api/drive/movies/' + id + '/poster-local/' + version + '.jpg';

export function coverHeaders(version) {
  return { 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=3600', ETag: '"' + version + '"' };
}
