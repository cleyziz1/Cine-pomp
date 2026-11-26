import { isValidDriveFileId } from './media-utils.mjs';

export const catalogRevision = catalog => Number.isSafeInteger(catalog?.catalogRevision) ? catalog.catalogRevision : 0;
export const movieKeyValid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const catalogOnlyDrive = () => ({ status: 'skipped_no_credentials', detail: 'A alteração foi aplicada somente ao catálogo.' });
const matches = (movie, id) => movie.id === id || movie.driveFileId === id;
function publicTombstone({ snapshot: _snapshot, operation: _operation, driveResult: _result, ...item }) {
  return item;
}

export class CatalogError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeTombstones(catalog) {
  const history = Array.isArray(catalog.removedMovies) ? catalog.removedMovies : [];
  const candidates = Array.isArray(catalog.tombstones) ? catalog.tombstones
    : history.filter(item => item?.reason === 'removed_by_admin');
  const tombstones = [...new Map(candidates.filter(item => item && isValidDriveFileId(item.driveFileId))
    .map(item => [item.driveFileId, { ...item, drive: item.drive || catalogOnlyDrive() }])).values()];
  const blocked = new Set(tombstones.map(entry => entry.driveFileId));
  const removedMovies = [...tombstones.map(publicTombstone),
    ...history.filter(item => item && item.reason !== 'removed_by_admin')];
  return { ...catalog, tombstones, removedMovies, movies: (catalog.movies || []).filter(item => item && !blocked.has(item.driveFileId)) };
}

export function hiddenDriveIds(catalog) {
  return new Set(normalizeTombstones(catalog).tombstones.map(entry => entry.driveFileId));
}

export function listTombstones(catalog) {
  return normalizeTombstones(catalog).tombstones.map(publicTombstone);
}

export function addDriveMovie(catalog, movie, { restoring = false } = {}) {
  const next = normalizeTombstones(catalog);
  if (!isValidDriveFileId(movie.driveFileId)) throw new CatalogError(400, 'invalid_drive_id', 'Informe um ID válido do Google Drive.');
  if (!movieKeyValid(movie.id)) throw new CatalogError(400, 'invalid_movie_id', 'Identificador de catálogo inválido.');
  const collision = next.movies.find(item => item.id === movie.id && item.driveFileId !== movie.driveFileId);
  const removedCollision = next.tombstones.find(item => item.id === movie.id && item.driveFileId !== movie.driveFileId);
  if (collision || removedCollision) throw new CatalogError(409, 'movie_id_conflict', 'Esse ID de catálogo pertence a outro arquivo.');
  const removed = next.tombstones.find(item => item.driveFileId === movie.driveFileId);
  if (removed && removed.drive.status !== 'skipped_no_credentials' && !restoring) {
    throw new CatalogError(409, 'drive_restore_required', 'Restaure o arquivo no Drive antes de adicioná-lo novamente.');
  }
  const index = next.movies.findIndex(item => item.driveFileId === movie.driveFileId);
  if (index >= 0) {
    const previous = next.movies[index];
    next.movies[index] = { ...previous, ...movie, id: previous.id };
  } else next.movies.unshift(movie);
  next.tombstones = next.tombstones.filter(item => item.driveFileId !== movie.driveFileId);
  return { catalog: normalizeTombstones(next), movie: index >= 0 ? next.movies[index] : next.movies[0] };
}

export function removeDriveMovie(catalog, id) {
  if (!movieKeyValid(id)) throw new CatalogError(400, 'invalid_movie_id', 'Identificador de catálogo inválido.');
  const next = normalizeTombstones(catalog);
  const previous = next.tombstones.find(item => matches(item, id));
  if (previous) return { catalog: next, tombstone: previous, changed: false };
  const found = next.movies.find(item => matches(item, id));
  if (!found) throw new CatalogError(404, 'movie_not_found', 'Filme não encontrado no catálogo.');
  if (!isValidDriveFileId(found.driveFileId)) throw new CatalogError(400, 'invalid_drive_id', 'O filme não tem um ID válido do Drive.');
  const item = { id: found.id, driveFileId: found.driveFileId, title: found.title, reason: 'removed_by_admin',
    removedAt: new Date().toISOString(), drive: catalogOnlyDrive(), snapshot: found };
  next.tombstones.unshift(item);
  return { catalog: normalizeTombstones(next), tombstone: item, changed: true };
}

export function restoreDriveMovie(catalog, id) {
  if (!movieKeyValid(id)) throw new CatalogError(400, 'invalid_movie_id', 'Identificador de catálogo inválido.');
  const next = normalizeTombstones(catalog);
  const removed = next.tombstones.find(item => matches(item, id));
  if (removed) {
    const { driveFileId } = removed;
    const seed = {
      id: removed.id || 'drive_' + driveFileId, title: removed.title || 'Filme do Google Drive', driveFileId,
      rawUrl: 'https://drive.google.com/file/d/' + driveFileId + '/view',
      streamUrl: '/api/gdrive/stream/' + driveFileId,
      poster: '/media_cache/' + driveFileId + '/poster_fallback.jpg',
      posterFallbackUrl: '/media_cache/' + driveFileId + '/poster_fallback.jpg', addedAt: Date.now()
    };
    return { ...addDriveMovie(next, { ...seed, ...removed.snapshot, unavailable: false, trashed: false }, { restoring: true }), changed: true };
  }
  const movie = next.movies.find(item => matches(item, id));
  if (!movie) throw new CatalogError(404, 'movie_not_found', 'Filme removido não encontrado.');
  return { catalog: next, movie, changed: false };
}
