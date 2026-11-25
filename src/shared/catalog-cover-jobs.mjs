import { applyIdentificationResultToMovie, identifyMovieWithTmdb, IDENTIFICATION_STATUS,
  isFallbackOrMissingPoster, resolveTmdbAuth } from './tmdb-catalog-engine.mjs';

export const CINE_POSTER = '/assets/poster-placeholder.svg';
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const READY = new Set(['queued', 'retry']);

export function initialCoverMetadata(title, year) {
  return { title, year: year || '', poster: CINE_POSTER, posterSource: 'pending_placeholder',
    metadataSource: 'pending_review', identificationStatus: IDENTIFICATION_STATUS.PENDING, needsReview: true };
}

export async function resolveCatalogMetadata(movie, tmdbKey) {
  if (!movie.title && !movie.fileName) return null;
  const result = await identifyMovieWithTmdb(movie, { tmdbKey });
  return applyIdentificationResultToMovie(initialCoverMetadata(movie.title || result.parsedQuery?.primaryTitle || 'Filme',
    movie.year || result.parsedQuery?.year), result);
}

export function queueCatalogCover(movie, file = {}, now = Date.now()) {
  if (!movie.driveFileId || movie.posterLocked || movie.manualOverride ||
      (movie.poster && movie.poster !== CINE_POSTER && !isFallbackOrMissingPoster(movie))) return movie;
  const modifiedTime = file.modifiedTime || movie.modifiedTime || '';
  const size = file.size || movie.size || 0;
  const version = [movie.driveFileId, modifiedTime, size].join(':');
  if (movie.coverJob?.version === version) return movie;
  return { ...movie, modifiedTime: modifiedTime || null, size, poster: CINE_POSTER,
    posterSource: 'pending_placeholder', posterFallbackUrl: CINE_POSTER,
    identificationStatus: IDENTIFICATION_STATUS.PENDING,
    coverJob: { version, state: 'queued', attempts: 0, nextAt: now } };
}

export async function applyDueCatalogCoverJobs(movies, { tmdbKey, now = Date.now(), fetchImpl = fetch } = {}) {
  const configured = resolveTmdbAuth(tmdbKey).hasAuth;
  const selected = movies.filter(movie => {
    const job = movie.coverJob;
    return job && ((READY.has(job.state) && job.nextAt <= now) || (configured && job.code === 'credential_missing')) && !movie.posterLocked &&
      !movie.manualOverride && movie.poster === CINE_POSTER;
  }).sort((a, b) => a.coverJob.nextAt - b.coverJob.nextAt).slice(0, 2);

  const updates = new Map();
  for (const movie of selected) {
    const { coverJob } = movie;
    if (!configured) {
      updates.set(movie.id, { original: movie, movie: { ...movie,
        coverJob: { ...coverJob, state: 'review', code: 'credential_missing', nextAt: null } } });
      continue;
    }
    const attempts = coverJob.attempts + 1;
    let result;
    let code = 'needs_review';
    let state = 'review';
    try {
      result = await identifyMovieWithTmdb(movie, { tmdbKey, fetchImpl, useStoreArtwork: false });
      if (result.status === IDENTIFICATION_STATUS.AUTO_MATCHED) {
        const original = new URL(result.match.poster);
        if (original.origin !== 'https://image.tmdb.org' || !/^\/t\/p\/(?:w\d+|original)\/[\w.-]+$/.test(original.pathname)) {
          code = 'image_origin_not_approved';
          result = { ...result, status: IDENTIFICATION_STATUS.AMBIGUOUS };
        } else {
          const response = await fetchImpl(original, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(6000) });
          const length = Number(response.headers.get('content-length'));
          if (response.status === 429 || response.status >= 500) {
            code = response.status === 429 ? 'rate_limited' : 'image_temporarily_unavailable';
            state = 'retry';
            result = null;
          } else if (!response.ok || !/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') || '') ||
              !Number.isFinite(length) || length < 1 || length > MAX_IMAGE_SIZE) {
            code = 'image_unusable';
            result = { ...result, status: IDENTIFICATION_STATUS.AMBIGUOUS };
          } else {
            state = 'found';
            code = null;
          }
        }
      } else if (result.status === IDENTIFICATION_STATUS.ERROR) {
        code = result.code || 'provider_error';
        state = ['unauthorized', 'forbidden', 'credential_missing'].includes(code) ? 'review' : 'retry';
      } else if (result.status === IDENTIFICATION_STATUS.PENDING) code = 'no_match';
    } catch {
      state = 'retry';
      code = 'network_error';
    }
    if (state === 'retry' && attempts >= 4) state = 'review';

    const next = applyIdentificationResultToMovie(movie, result);
    const { lastMetadataUpdatedAt, ...rest } = next;
    updates.set(movie.id, { original: movie, movie: { ...rest,
      ...(result ? { lastMetadataUpdatedAt } : {}),
      coverJob: { ...coverJob, state, attempts, code, lastAttemptAt: new Date(now).toISOString(),
        nextAt: state === 'retry' ? now + 60_000 * 2 ** (attempts - 1) : null }
    } });
  }
  return updates;
}
