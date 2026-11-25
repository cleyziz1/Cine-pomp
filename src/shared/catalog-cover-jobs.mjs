import { applyIdentificationResultToMovie, identifyMovieWithTmdb, IDENTIFICATION_STATUS,
  isFallbackOrMissingPoster, normalizeTitleForMatch, resolveTmdbAuth } from './tmdb-catalog-engine.mjs';
import { isValidDriveFileId } from './media-utils.mjs';

export const CINE_POSTER = '/assets/poster-placeholder.svg';
export const POSTER_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const READY = new Set(['queued', 'retry']);

export function coverLocked(movie) {
  return Boolean(movie.posterLocked || movie.manualOverride || movie.customEdited);
}

export function initialCoverMetadata(title, year) {
  return { title, year: year || '', poster: '', posterSource: 'pending_placeholder', posterStatus: 'pending',
    rating: null, overview: '', metadataSource: 'pending_review',
    identificationStatus: IDENTIFICATION_STATUS.PENDING, needsReview: true };
}

export function coverEvidence(movie) {
  const overview = String(movie.overview || '').trim();
  const hasMeta = ['auto_matched', 'manual_locked'].includes(movie.identificationStatus) &&
    Boolean(overview) && !/^(?:Filme dispon[ií]vel|Arquivo sincronizado|Filme adicionado|Este filme está dispon[ií]vel)/i.test(overview);
  const hasPoster = movie.posterStatus === 'ok' && Boolean(movie.posterCheckedAt && movie.poster) && !isFallbackOrMissingPoster(movie);
  const posterStatus = hasPoster ? 'ok' : ['missing', 'pending', 'review'].includes(movie.posterStatus)
    ? movie.posterStatus : isFallbackOrMissingPoster(movie) ? 'missing' : 'review';
  return { hasMeta, hasPoster, posterStatus, metadataStatus: hasMeta ? 'ok' : 'unverified' };
}

export function publicCoverFields(movie) {
  const { posterStatus } = coverEvidence(movie);
  const missingPhoto = isFallbackOrMissingPoster(movie);
  const pendingMetadata = movie.metadataSource === 'pending_review' || movie.posterSource === 'ffmpeg_frame_fallback';
  const attribution = ['tmdb_api', 'tmdb_manual'].includes(movie.metadataSource)
    ? { source: 'TMDB', text: 'Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB.' }
    : movie.posterSource === 'omdb' ? { source: 'OMDb', text: 'Arte via OMDb.', url: 'https://www.omdbapi.com/' } : null;
  return {
    poster: missingPhoto ? '' : movie.poster,
    backdrop: !movie.backdrop || isFallbackOrMissingPoster({ poster: movie.backdrop }) ? '' : movie.backdrop,
    posterFallbackUrl: CINE_POSTER,
    posterStatus, posterCheckedAt: movie.posterCheckedAt || null, posterLocal: movie.posterLocal || null,
    rating: pendingMetadata && !coverLocked(movie) ? null : movie.rating ?? null,
    overview: pendingMetadata && !coverLocked(movie) ? '' : movie.overview || '',
    metadataAttribution: attribution
  };
}

export function coverCounts(movies) {
  const counts = { ok: 0, pending: 0, review: 0, missing: 0 };
  for (const movie of movies) counts[coverEvidence(movie).posterStatus]++;
  return counts;
}

export function coverRepairCandidates(movies, movieIds) {
  const ids = Array.isArray(movieIds) ? new Set(movieIds) : null;
  return movies.filter(movie => movie.driveFileId && !coverLocked(movie) && (!ids || ids.has(movie.id)) &&
    (movie.needsReview || coverEvidence(movie).posterStatus !== 'ok'));
}

export async function resolveCatalogMetadata(movie, tmdbKey) {
  if (!movie.title && !movie.fileName) return null;
  const result = await identifyMovieWithTmdb(movie, { tmdbKey });
  return applyIdentificationResultToMovie(initialCoverMetadata(movie.title || result.parsedQuery?.primaryTitle || 'Filme',
    movie.year || result.parsedQuery?.year), result);
}

export function queueCatalogCover(movie, file = {}, now = Date.now(), { repair = false } = {}) {
  if (!movie.driveFileId || coverLocked(movie) ||
      (!repair && movie.poster && movie.poster !== CINE_POSTER && !isFallbackOrMissingPoster(movie))) return movie;
  const modifiedTime = file.modifiedTime || movie.modifiedTime || '';
  const size = file.size || movie.size || 0;
  const version = [movie.driveFileId, modifiedTime, size].join(':');
  if (!repair && movie.coverJob?.version === version) return movie;
  return { ...movie, modifiedTime: modifiedTime || null, size,
    durationMillis: Number(file.videoMediaMetadata?.durationMillis || file.durationMillis || movie.durationMillis) || null,
    ...publicCoverFields(movie), poster: isFallbackOrMissingPoster(movie) ? '' : movie.poster,
    posterStatus: 'pending', posterFallbackUrl: CINE_POSTER,
    coverJob: { version, state: 'queued', attempts: 0, nextAt: now } };
}

function approvedImageUrl(input, driveAllowed, omdbAllowed) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (url.hostname === 'image.tmdb.org') return /^\/t\/p\/(?:w\d+|original)\/[\w.-]+$/.test(url.pathname);
  if (omdbAllowed && url.hostname === 'm.media-amazon.com' && url.pathname.startsWith('/images/')) return true;
  if (!driveAllowed) return false;
  return (url.hostname === 'drive.google.com' && url.pathname === '/thumbnail') ||
    url.hostname === 'lh3.googleusercontent.com' || url.hostname === 'drive.googleusercontent.com';
}

export async function downloadVerifiedCover(input, { fetchImpl = fetch, driveAllowed = false, omdbAllowed = false } = {}) {
  let url = new URL(input);
  for (let redirects = 0; redirects <= 2; redirects++) {
    if (!approvedImageUrl(url, driveAllowed, omdbAllowed)) return { code: 'image_origin_not_approved' };
    const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      await response.body?.cancel();
      url = new URL(response.headers.get('location'), url);
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      return { code: response.status === 429 ? 'rate_limited' : 'image_temporarily_unavailable', retry: true };
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
    if (response.status !== 200 || !['image/jpeg', 'image/png', 'image/webp'].includes(type) ||
        Number(response.headers.get('content-length')) > MAX_IMAGE_SIZE || !response.body) {
      await response.body?.cancel();
      return { code: 'image_unusable' };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_IMAGE_SIZE) {
        await reader.cancel();
        return { code: 'image_unusable' };
      }
      chunks.push(value);
    }
    if (length <= 1024) return { code: 'image_unusable' };
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const isPng = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
    const isWebp = String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP';
    if (!(type === 'image/jpeg' ? isJpeg : type === 'image/png' ? isPng : isWebp)) return { code: 'image_unusable' };
    return { url: String(url), type, bytes };
  }
  return { code: 'image_redirect_limit' };
}

export async function storeVerifiedCover(put, image) {
  const hash = await crypto.subtle.digest('SHA-256', image.bytes);
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  await put(digest, image);
  return '/api/posters/' + digest;
}

async function imageVariants(match, fetchImpl, savePoster) {
  const original = new URL(match.poster);
  const w500 = await downloadVerifiedCover(original, { fetchImpl });
  if (!w500.bytes || !savePoster) return w500;
  const posterLocal = await savePoster(w500);
  const urls = { w500: posterLocal };
  const smallUrl = new URL(original);
  smallUrl.pathname = smallUrl.pathname.replace(/\/t\/p\/[^/]+\//, '/t/p/w342/');
  const small = await downloadVerifiedCover(smallUrl, { fetchImpl }).catch(() => null);
  if (small?.bytes) urls.w342 = await savePoster(small);
  if (match.backdrop) {
    const backdropUrl = new URL(match.backdrop);
    backdropUrl.pathname = backdropUrl.pathname.replace(/\/t\/p\/[^/]+\//, '/t/p/w780/');
    const backdrop = await downloadVerifiedCover(backdropUrl, { fetchImpl }).catch(() => null);
    if (backdrop?.bytes) urls.w780 = await savePoster(backdrop);
  }
  return { ...w500, posterLocal, urls };
}

async function resolveOmdbArtwork(movie, result, { omdbKey, fetchImpl, savePoster }) {
  if (!omdbKey || !savePoster || result.status === IDENTIFICATION_STATUS.AMBIGUOUS) return null;
  const year = result.parsedQuery?.year;
  const title = result.parsedQuery?.primaryTitle || movie.title;
  if (!title || !/^\d{4}$/.test(year || '')) return null;
  const url = new URL('https://www.omdbapi.com/');
  url.search = new URLSearchParams({ apikey: omdbKey, t: title, y: year, type: 'movie' });
  const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) { await response.body?.cancel(); return null; }
  const item = await response.json();
  if (item.Response !== 'True' || item.Year !== year || item.Type !== 'movie' ||
      normalizeTitleForMatch(item.Title) !== normalizeTitleForMatch(title) || !item.Poster?.startsWith('https://')) return null;
  const image = await downloadVerifiedCover(item.Poster, { fetchImpl, omdbAllowed: true });
  return image.bytes ? savePoster(image) : null;
}

export async function resolveVerifiedCover(movie, { tmdbKey, fetchImpl = fetch, savePoster, driveAllowed = false, omdbKey, now = Date.now() } = {}) {
  const checkedAt = new Date(now).toISOString();
  if (!isFallbackOrMissingPoster(movie) && movie.posterSource !== 'drive_thumbnail') {
    const poster = new URL(movie.poster, 'https://cine.invalid');
    if (poster.origin === 'https://image.tmdb.org') {
      const existing = await imageVariants({ poster: movie.poster, backdrop: movie.backdrop }, fetchImpl, savePoster);
      if (existing.bytes) return { result: { status: movie.identificationStatus || IDENTIFICATION_STATUS.PENDING },
        state: 'found', code: null, movie: { ...movie, poster: existing.posterLocal || existing.url,
          posterLocal: existing.posterLocal || null, posterVariants: existing.urls || null,
          posterStatus: 'ok', posterCheckedAt: checkedAt } };
      if (existing.retry) return { result: { status: IDENTIFICATION_STATUS.ERROR, code: existing.code },
        state: 'retry', code: existing.code, movie };
      movie = { ...movie, poster: '', posterStatus: 'pending', needsReview: true };
    } else if (movie.posterStatus === 'ok') {
      return { result: { status: movie.identificationStatus || IDENTIFICATION_STATUS.PENDING },
        state: 'found', code: null, movie };
    }
  }
  const result = await identifyMovieWithTmdb(movie, { tmdbKey, fetchImpl, useStoreArtwork: false, maxRetries: 0 });
  if (result.status === IDENTIFICATION_STATUS.AUTO_MATCHED) {
    const image = await imageVariants(result.match, fetchImpl, savePoster);
    if (image.bytes) {
      return { result, state: 'found', code: null, movie: { ...applyIdentificationResultToMovie(movie, result),
        poster: image.posterLocal || image.url,
        backdrop: image.urls?.w780 || result.match.backdrop || '',
        posterLocal: image.posterLocal || null, posterVariants: image.urls || null,
        posterStatus: 'ok', posterCheckedAt: checkedAt } };
    }
    if (image.retry) return { result: { ...result, status: IDENTIFICATION_STATUS.ERROR, code: image.code }, state: 'retry', code: image.code, movie };
    result.status = IDENTIFICATION_STATUS.AMBIGUOUS;
    result.code = image.code;
  }
  const code = result.code || (result.status === IDENTIFICATION_STATUS.PENDING ? 'no_match' : 'needs_review');
  if (['rate_limited', 'provider_temporarily_unavailable'].includes(code)) return { result, state: 'retry', code, movie };
  const next = applyIdentificationResultToMovie(movie, result);
  const omdbPoster = await resolveOmdbArtwork(movie, result, { omdbKey, fetchImpl, savePoster }).catch(() => null);
  if (omdbPoster) return { result, code, state: 'review', movie: { ...next,
    poster: omdbPoster, posterLocal: omdbPoster, posterStatus: 'ok',
    posterSource: 'omdb', posterCheckedAt: checkedAt, needsReview: true } };
  if (driveAllowed && isFallbackOrMissingPoster(movie) && isValidDriveFileId(movie.driveFileId)) {
    const url = new URL('https://drive.google.com/thumbnail');
    url.search = new URLSearchParams({ id: movie.driveFileId, sz: 'w500' });
    const thumbnail = await downloadVerifiedCover(url, { fetchImpl, driveAllowed: true });
    if (thumbnail.bytes && savePoster) {
      const posterLocal = await savePoster(thumbnail);
      return { result, code, state: 'review', movie: { ...next,
        poster: posterLocal, posterLocal, posterSource: 'drive_thumbnail', posterStatus: 'review',
        posterCheckedAt: checkedAt, needsReview: true } };
    }
  }
  return { result, code, state: 'review', movie: { ...next, posterStatus: next.poster ? 'review' : 'missing', posterCheckedAt: checkedAt } };
}

export async function applyDueCatalogCoverJobs(movies, options = {}) {
  const { tmdbKey, now = Date.now(), limit = 2 } = options;
  const configured = resolveTmdbAuth(tmdbKey).hasAuth;
  const selected = movies.filter(movie => {
    const job = movie.coverJob;
    return job && !coverLocked(movie) && ((READY.has(job.state) && job.nextAt <= now) ||
      (configured && job.code === 'credential_missing'));
  }).sort((a, b) => (a.coverJob.nextAt ?? 0) - (b.coverJob.nextAt ?? 0)).slice(0, limit);

  const updates = new Map();
  for (const movie of selected) {
    const { coverJob } = movie;
    const attempts = coverJob.attempts + 1;
    let resolution;
    try {
      resolution = await resolveVerifiedCover(movie, { ...options, now });
    } catch {
      resolution = { state: 'retry', code: 'network_error', movie };
    }
    const state = resolution.state === 'retry' && attempts >= 4 ? 'review' : resolution.state;
    updates.set(movie.id, { original: movie, movie: { ...resolution.movie,
      coverJob: { ...coverJob, state, attempts, code: resolution.code, lastAttemptAt: new Date(now).toISOString(),
        nextAt: state === 'retry' ? now + 60_000 * 2 ** (attempts - 1) : null }
    } });
  }
  return updates;
}


export function queueDailyCoverRepairs(movies, now = Date.now(), { trackedOnly = false } = {}) {
  const eligible = new Set(coverRepairCandidates(movies).filter(movie =>
    (!trackedOnly || movie.coverJob) && (!movie.coverJob || !READY.has(movie.coverJob.state)) &&
    (!movie.coverJob?.lastAttemptAt || now - Date.parse(movie.coverJob.lastAttemptAt) >= 24 * 60 * 60 * 1000)
  ).map(movie => movie.id));
  if (!eligible.size) return movies;
  return movies.map(movie => eligible.has(movie.id) ? queueCatalogCover(movie, {}, now, { repair: true }) : movie);
}
