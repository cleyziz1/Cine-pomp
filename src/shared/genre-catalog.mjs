import { GENRES, buildHomeRows, classifyGenres, genreFields, normalizeGenres, shelfGenreCounts } from './genre-engine.mjs';

const retries = [60_000, 300_000, 1_800_000, 21_600_000, 86_400_000];

export const publicMovies = movies => movies.filter(movie => !movie.unavailable && !movie.trashed);

export function catalogGenrePayload(path, movies) {
  const visible = publicMovies(movies);
  return path === '/api/catalog/home' ? { rows: buildHomeRows(visible) } : { genres: shelfGenreCounts(visible) };
}

export function catalogRows(movies) {
  const byId = new Map(movies.map(movie => [movie.id, movie]));
  return buildHomeRows(movies).map(({ movieIds, ...row }) => ({
    ...row, style: 'standard', items: movieIds.map(id => byId.get(id))
  }));
}

export function editMovieGenres(movie, body) {
  const { genres, genresLocked, category } = body;
  if (genresLocked !== undefined && typeof genresLocked !== 'boolean') return null;
  if (genres !== undefined && (!Array.isArray(genres) || genres.length > 3 ||
      new Set(genres).size !== genres.length || genres.some(genre => !GENRES.includes(genre)))) return null;
  if (genres === undefined && (movie.genresLocked || category === undefined))
    return genreFields({ ...movie, genresLocked: genresLocked ?? movie.genresLocked });
  return genreFields({
    genres: genres ?? normalizeGenres(category), genresLocked: genresLocked ?? (genres !== undefined),
    genresSource: 'manual'
  });
}

export function newMovieGenres(body) {
  if (body?.genresLocked !== undefined && typeof body.genresLocked !== 'boolean') return null;
  if (!body?.genresLocked && (body?.genres === undefined || Array.isArray(body.genres) && !body.genres.length)) return {};
  return editMovieGenres({}, body);
}

export function canonicalGenreRecord(movie) {
  if (movie.genresLocked) return movie;
  const fields = genreFields(movie);
  if (!fields.category && ['Lançamentos & Destaques', 'Séries & Episódios'].includes(movie.category)) {
    fields.legacyCategory = movie.category;
  }
  return Object.entries(fields).every(([key, value]) => JSON.stringify(movie[key]) === JSON.stringify(value))
    ? movie : { ...movie, ...fields };
}

export function planGenreMutation(movies, action, id, now = Date.now()) {
  const target = action === 'classify' && movies.find(movie => movie.id === id);
  if (action === 'classify' && !target) return { status: 404, code: 'movie_not_found' };
  if (target?.genresLocked) return { status: 409, code: 'genres_locked' };
  let changed = 0;
  let queued = 0;
  const next = movies.map(movie => {
    if (movie.genresLocked || (action === 'classify' && movie.id !== id)) return movie;
    const fields = genreFields(movie);
    const normalized = action === 'migrate' && Object.entries(fields).some(([key, value]) =>
      JSON.stringify(movie[key]) !== JSON.stringify(value));
    const existing = movie.enrichment?.genres;
    const queue = !movie.unavailable && !movie.trashed && fields.genresStatus !== 'ok' &&
      (action === 'classify' || !existing);
    if (!normalized && !queue) return movie;
    if (normalized) changed++;
    if (queue) queued++;
    return {
      ...movie,
      ...(normalized ? fields : {}),
      ...(queue ? { enrichment: { ...movie.enrichment, genres: { attempts: 0, nextAt: now } } } : {})
    };
  });
  return { movies: next, changed, queued };
}

export function nextGenreMovie(movies, now = Date.now()) {
  return publicMovies(movies).filter(movie => !movie.genresLocked && !movie.tmdbRatingCheckedAt && genreFields(movie).genresStatus !== 'ok' &&
    (movie.enrichment?.genres?.nextAt ?? 0) <= now &&
    !['cover', 'trailer'].some(stage => ['queued', 'running'].includes(movie.enrichment?.[stage]?.status)))
    .sort((a, b) => Number(b.addedAt || 0) - Number(a.addedAt || 0))[0];
}

export async function enrichMovieGenres(movie, options, now = Date.now()) {
  const fields = await classifyGenres(movie, options);
  const attempts = (movie.enrichment?.genres?.attempts || 0) + 1;
  return {
    ...fields,
    enrichment: {
      ...movie.enrichment,
      genres: { attempts, nextAt: now + retries[Math.min(attempts - 1, retries.length - 1)] }
    }
  };
}
