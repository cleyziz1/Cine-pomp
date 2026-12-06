// Envio de filmes direto pelo painel administrativo.
// O navegador envia os bytes direto ao Google (sessão retomável criada pelo servidor);
// o servidor só abre a sessão, confere o arquivo final e registra o filme no catálogo.
import { CatalogError, normalizeTombstones } from './catalog-tombstones.mjs';
import { isValidDriveFileId } from './media-utils.mjs';

const FILE_DERIVED = ['duration', 'container', 'videoCodecs', 'audioCodecs', 'stages', 'modifiedTime'];
const text = (value, max) => (typeof value === 'string' || typeof value === 'number') ? String(value).trim().slice(0, max) : '';

export function readUploadRequest(body) {
  if (!body || typeof body !== 'object') throw new CatalogError(400, 'invalid_upload', 'Dados do envio ausentes.');
  const replaceMovieId = text(body.replaceMovieId, 120);
  return {
    fileName: text(body.fileName, 240),
    mimeType: text(body.mimeType, 80),
    sizeBytes: Number(body.sizeBytes),
    title: text(body.title, 240),
    year: /^\d{4}$/.test(text(body.year, 4)) ? text(body.year, 4) : '',
    category: text(body.category, 80),
    replaceMovieId: replaceMovieId || null,
    driveFileId: isValidDriveFileId(body.driveFileId) ? body.driveFileId : null
  };
}

// Pasta onde novos filmes entram: a configurada explicitamente ou a primeira do catálogo.
export function uploadFolder(allowed) {
  const [first] = allowed;
  if (!first) throw new CatalogError(503, 'drive_folder_missing', 'Pasta do catálogo não configurada.');
  return first;
}

export function uploadMovieBody(request, file) {
  const title = request.title || file.name;
  return {
    title,
    year: request.year,
    ...(request.category && request.category !== 'Auto' ? { category: request.category } : {}),
    rawUrl: `https://drive.google.com/file/d/${file.id}/view`
  };
}

export function uploadedFileFields(file, folderId) {
  return { fileName: file.name, folderId, ...(Number(file.size) > 0 ? { size: Number(file.size) } : {}) };
}

// Troca o arquivo de um filme existente preservando título, capa, gêneros e o ID público.
export function replaceMovieFile(catalog, movieId, file, folderId) {
  const next = normalizeTombstones(catalog);
  const index = next.movies.findIndex(movie => movie.id === movieId);
  if (index < 0) throw new CatalogError(404, 'movie_not_found', 'Filme a substituir não encontrado.');
  const previous = next.movies[index];
  if (next.movies.some((movie, i) => i !== index && movie.driveFileId === file.id)) {
    throw new CatalogError(409, 'movie_id_conflict', 'Esse arquivo já pertence a outro filme do catálogo.');
  }
  const movie = { ...previous };
  for (const key of Object.keys(movie)) {
    if (FILE_DERIVED.includes(key) || /^(audio|prepared)/i.test(key)) delete movie[key];
  }
  Object.assign(movie, uploadedFileFields(file, folderId), {
    driveFileId: file.id,
    rawUrl: `https://drive.google.com/file/d/${file.id}/view`,
    streamUrl: `/api/gdrive/stream/${file.id}`,
    posterFallbackUrl: `/media_cache/${file.id}/poster_fallback.jpg`,
    fileReplacedAt: new Date().toISOString(),
    lastMetadataUpdatedAt: new Date().toISOString()
  });
  next.movies[index] = movie;
  return { catalog: normalizeTombstones(next), movie, oldFileId: previous.driveFileId };
}

export function addUploadedFileFields(catalog, file, folderId) {
  const next = normalizeTombstones(catalog);
  const index = next.movies.findIndex(movie => movie.driveFileId === file.id);
  if (index < 0) return null;
  next.movies[index] = { ...next.movies[index], ...uploadedFileFields(file, folderId) };
  return normalizeTombstones(next);
}
