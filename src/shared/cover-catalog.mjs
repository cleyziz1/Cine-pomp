import { COVER_LIMIT, COVER_SOURCES } from './cover-finder.mjs';
import { probeImage, readImageBytes } from './image-probe.mjs';

export const PLACEHOLDER = '/assets/poster-placeholder.svg';
export const COVER_CACHE = 'public, max-age=31536000, immutable';
const DELAYS = [60_000, 300_000, 1800_000, 21_600_000, 86_400_000];
const LOCKED = new Set(['manual_custom', 'tmdb_manual']);
const sources = new Set([...COVER_SOURCES, 'tmdb']);
export const lockedCover = movie => movie.posterLocked || movie.customEdited || movie.manualOverride || LOCKED.has(movie.posterSource);
export const verifiedCover = movie => movie.posterStatus === 'ok' && Boolean(movie.posterCheckedAt && !placeholder(movie.poster));
const existingTmdb = movie => /^tmdb(?:_|$)/.test(movie.posterSource || '') ||
  /^https:\/\/image\.tmdb\.org\/t\/p\//.test(movie.poster || '');
const placeholder = value => !value || value === PLACEHOLDER || /poster_fallback\.jpg|placehold\.co/.test(value);
export const canFindCover = movie => !movie.unavailable && !movie.trashed && !lockedCover(movie) &&
  !existingTmdb(movie) && (!verifiedCover(movie) || movie.posterAuto === true);
export const needsCover = movie => canFindCover(movie) && !verifiedCover(movie);

export function coverFields(movie) {
  const legacy = ['pending_review', 'pending'].includes(movie.metadataSource) ||
    ['ffmpeg_frame_fallback', 'pending_placeholder'].includes(movie.posterSource);
  return {
    poster: placeholder(movie.poster) ? '' : movie.poster,
    backdrop: placeholder(movie.backdrop) ? '' : movie.backdrop,
    posterFallbackUrl: PLACEHOLDER,
    rating: legacy && !lockedCover(movie) && !movie.ratingProvided && ['8.0','8.5'].includes(String(movie.rating)) ? null : movie.rating || null,
    overview: legacy && /^(?:Filme armazenado|Arquivo sincronizado|Filme dispon[ií]vel)/i.test(movie.overview || '') ? '' : movie.overview || '',
    posterStatus: verifiedCover(movie) ? 'ok' : movie.posterStatus || (movie.coverJob ? 'pending' : undefined)
  };
}

export function newCoverMovie(movie, now = Date.now()) {
  if (!needsCover(movie) || movie.coverJob) return movie;
  return queueCover({ ...movie, ...coverFields(movie) }, now);
}

export function queueCover(movie, now = Date.now(), refresh = false) {
  if (!(refresh ? canFindCover(movie) : needsCover(movie))) return movie;
  if (movie.coverJob?.nextAt != null && !refresh) return movie;
  return { ...movie, posterStatus: verifiedCover(movie) ? 'ok' : 'pending',
    coverJob: { id: crypto.randomUUID(), attempts: 0, nextAt: now, errors: {} } };
}

export function finalizeCoverJob(movie, result, now = Date.now()) {
  const attempts = movie.coverJob.attempts + 1;
  const nextAt = result.match || attempts >= 8 ? null : now + DELAYS[Math.min(attempts - 1, DELAYS.length - 1)];
  return { ...movie, posterCandidates: result.candidates, posterStatus: verifiedCover(movie) ? 'ok' : nextAt == null ? 'not_found' : 'pending',
    coverJob: { ...movie.coverJob, attempts, nextAt, checkedAt: new Date(now).toISOString(), errors: result.errors } };
}

export async function coverDigest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}

export async function attachCover(movie, image, store, { source, sourceUrl, locked = false, now = Date.now() } = {}) {
  const digest = await coverDigest(image.bytes);
  await store(digest, image);
  const poster = '/api/posters/' + digest + '?v=' + digest.slice(0, 12);
  return { ...movie, poster, posterLocal: poster, posterStatus: 'ok', posterAuto: !locked,
    posterSource: locked ? 'manual_custom' : 'web:' + source, posterSourceUrl: sourceUrl || null,
    posterLocked: locked || Boolean(movie.posterLocked), posterCheckedAt: new Date(now).toISOString(),
    coverJob: movie.coverJob ? { ...movie.coverJob, nextAt: null } : null };
}

const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failure = (code, status) => json({ ok: false, code }, status);

export function coverStatus(movies, finder) {
  return { enabled: finder.sources.length > 0, sources: finder.sources,
    queueSize: movies.filter(movie => movie.coverJob?.nextAt != null && canFindCover(movie)).length };
}

export async function runCoverJobs(context, now = Date.now()) {
  const snapshot = await context.read();
  const movies = snapshot.movies.filter(movie => canFindCover(movie) && movie.coverJob?.nextAt != null &&
    movie.coverJob.nextAt <= now).sort((a, b) => a.coverJob.nextAt - b.coverJob.nextAt).slice(0, context.limit || 2);
  const updates = await Promise.all(movies.map(async movie => {
    try {
      const result = await context.finder.find(movie);
      let next = finalizeCoverJob(movie, result, now);
      if (result.match) next = await attachCover(next, result.match, context.store, {
        source: result.match.source, sourceUrl: result.match.url, now
      });
      return [movie, next];
    } catch {
      return [movie, finalizeCoverJob(movie, { match: null, candidates: movie.posterCandidates || [], errors: { job: 'search_or_storage_failed' } }, now)];
    }
  }));
  if (updates.length) await context.change(current => current.map(movie => {
    const pair = updates.find(([original]) => original.id === movie.id &&
      original.coverJob.id === movie.coverJob?.id && original.poster === movie.poster && canFindCover(movie));
    return pair ? pair[1] : movie;
  }));
  const pending = (await context.read()).movies.filter(movie => canFindCover(movie) && movie.coverJob?.nextAt != null);
  return pending.length ? Math.min(...pending.map(movie => movie.coverJob.nextAt)) : null;
}

export function isCoverRequest(path, method) {
  return (method === 'GET' && /^\/api\/admin\/covers\/(?:jobs|status|backup)$/.test(path)) ||
    (method === 'POST' && /^\/api\/admin\/(?:covers\/(?:fill|find\/[^/]+)|movies\/[^/]+\/poster(?:\/select)?)$/.test(path));
}

export function coverImageResponse(request, image) {
  if (!image) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const headers = { 'Content-Type': image.type, 'Cache-Control': COVER_CACHE, ETag: '"' + image.digest + '"',
    'X-Content-Type-Options': 'nosniff' };
  if (request.headers.get('if-none-match') === headers.ETag) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : image.bytes, { headers });
}

export function createCoverMutationLimit() {
  const hits = [];
  return (now = Date.now()) => {
    while (hits.length && hits[0] <= now - 60_000) hits.shift();
    if (hits.length >= 20) return false;
    hits.push(now);
    return true;
  };
}

export async function adminCovers(request, context) {
  const path = new URL(request.url).pathname;
  const catalog = await context.read();
  if (request.method === 'GET') {
    if (path.endsWith('/backup')) return json(catalog);
    if (path.endsWith('/jobs')) {
      return json({ ok: true, jobs: catalog.movies.filter(movie => movie.coverJob || needsCover(movie)).map(movie => ({
        id: movie.id, title: movie.title, fileName: movie.fileName, originalTitle: movie.originalTitle, year: movie.year,
        posterStatus: movie.posterStatus || 'pending', job: movie.coverJob || null, posterCandidates: movie.posterCandidates || [],
        eligible: needsCover(movie)
      })) });
    }
    const counts = { ok: 0, pending: 0, not_found: 0, preserved: 0 };
    const bySource = {};
    for (const movie of catalog.movies) {
      if (verifiedCover(movie)) {
        counts.ok++;
        const source = movie.posterSource || 'manual';
        bySource[source] = (bySource[source] || 0) + 1;
      } else if (!needsCover(movie)) counts.preserved++;
      else if (movie.posterStatus === 'not_found') counts.not_found++;
      else counts.pending++;
    }
    return json({ ok: true, counts, bySource });
  }
  if (context.allowMutation && !context.allowMutation()) return failure('rate_limited', 429);
  if (path.endsWith('/fill')) {
    await context.backup(catalog);
    let queued = 0;
    await context.change(current => current.map(movie => {
      const next = queueCover(movie);
      if (next !== movie) queued++;
      return next;
    }));
    await context.schedule(Date.now());
    return json({ ok: true, queued }, 202);
  }
  const [, id] = path.match(/\/(?:find|movies)\/([^/]+)/) || [];
  const movie = catalog.movies.find(entry => entry.id === decodeURIComponent(id));
  if (!movie) return failure('movie_not_found', 404);
  if (lockedCover(movie) || existingTmdb(movie)) return failure('poster_locked', 409);
  if (path.includes('/find/')) {
    const body = await request.json().catch(() => ({}));
    const next = queueCover(movie, Date.now(), body?.refresh === true);
    if (next === movie) return failure('poster_not_eligible', 409);
    if (!await context.replace(movie, next)) return failure('catalog_conflict', 409);
    await context.schedule(Date.now());
    return json({ ok: true, queued: 1 }, 202);
  }
  const manual = path.endsWith('/select');
  let image;
  let source;
  let sourceUrl;
  if (manual) {
    const body = await request.json();
    const candidates = movie.posterCandidates || [];
    const selection = Number.isInteger(body?.index) ? candidates[body.index] : candidates.find(entry => entry.url === body?.url);
    if (!selection) return failure('candidate_not_found', 404);
    image = await context.finder.download(selection.url).catch(() => null);
    source = selection.source;
    sourceUrl = selection.url;
  } else {
    if (!needsCover(movie)) return failure('poster_not_eligible', 409);
    const bytes = await readImageBytes(request, COVER_LIMIT + 16384).catch(() => null);
    if (!bytes) return failure('payload_too_large', 413);
    const data = await new Response(bytes, { headers: { 'content-type': request.headers.get('content-type') || '' } })
      .formData().catch(() => null);
    const file = data?.get('poster');
    if (!file || typeof file.arrayBuffer !== 'function' || file.size > COVER_LIMIT) return failure('invalid_image', 422);
    const imageBytes = new Uint8Array(await file.arrayBuffer());
    const info = probeImage(imageBytes);
    if (info) image = { ...info, bytes: imageBytes };
    const named = data.get('source');
    source = sources.has(named) ? named : 'upload';
    try {
      const url = new URL(String(data.get('sourceUrl') || ''));
      if (url.protocol === 'https:' && !url.username && !url.password) sourceUrl = url.origin + url.pathname;
    } catch { /* optional source attribution */ }
  }
  if (!image || image.width < 300 || image.width / image.height < .55 || image.width / image.height > .80) {
    return failure('invalid_image', 422);
  }
  const next = await attachCover(movie, image, context.store, { locked: manual || source === 'upload', source, sourceUrl });
  if (!await context.replace(movie, next)) return failure('catalog_conflict', 409);
  return json({ ok: true, movie: next });
}
