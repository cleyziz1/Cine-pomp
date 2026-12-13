import trailerBackfill from './trailer-backfill.mjs';
import backfill from './catalog-tmdb-backfill.mjs';
import { buildSearchQueries, isFallbackOrMissingPoster, normalizeTitleForMatch, scoreTmdbCandidate,
  searchTmdbCandidates, tmdbFetchJson, tmdbVote } from './tmdb-catalog-engine.mjs';
import { genreFields, tmdbGenreNames } from './genre-engine.mjs';
import { parseMovieFilename } from './media-utils.mjs';

export { tmdbVote } from './tmdb-catalog-engine.mjs';

export async function lookupCatalogTmdb(movie, tmdbKey, fetchImpl = fetch, { requireUnambiguous = false } = {}) {
  const filename = movie.fileName || movie.driveFileName || '';
  const file = parseMovieFilename(filename);
  file.year ||= filename.match(/\[((?:19|20)\d{2})\]/)?.[1] || '';
  const input = { ...movie, year: file.year || movie.year };
  const { primaryTitle, year, queries } = buildSearchQueries(input);
  const titles = [...new Set([file.title, primaryTitle, movie.originalTitle].filter(Boolean)
    .map(title => title.replace(/\s+[A-Z][a-z]+[A-Z][a-z]*$/u, '').replace(/\s+2 0[-–—]$/, '').replace(/[\s:–—+-]+$/, '')))];
  const hits = new Map();
  const mediaType = movie.mediaType === 'tv' || /^p[. ]*d(?:\.mp4)?$/i.test(movie.fileName || '') ? 'tv' : 'movie';
  for (const query of [...new Set([...titles, ...queries])].slice(0, 4)) {
    for (const hit of await searchTmdbCandidates(query, year, tmdbKey, { mediaType, maxCandidates: 8, includeDetails: false, fetchImpl })) {
      hits.set(hit.id, hit);
    }
    if ([...hits.values()].some(hit => String(hit.release_date || hit.first_air_date || '').startsWith(year || '----') &&
      titles.some(title => normalizeTitleForMatch(title) === normalizeTitleForMatch(hit.title || hit.name)))) break;
  }
  const candidates = [...hits.values()].map(hit => {
    const score = titles.reduce((best, title) => {
      const candidate = scoreTmdbCandidate({ primaryTitle: title.replace(/\bpop star\b/gi, 'popstar'), year, mediaType }, { ...hit, title: hit.title?.replace(/&/g, 'e') });
      return candidate.bestTitleScore > best.bestTitleScore ? candidate : best;
    }, { bestTitleScore: 0 });
    return { hit, ...score };
  });
  const compatible = candidates.filter(row => row.bestTitleScore >= 0.88 && (!year || row.yearMatched))
    .sort((a, b) => b.confidence - a.confidence);
  // A year copied into an unverified legacy card can be wrong. Only override it for
  // a unique exact title when the filename itself contains no conflicting year.
  const exact = candidates.filter(row => row.bestTitleScore >= 0.97);
  const dominantExact = rows => {
    const localized = rows.filter(row => titles.some(title =>
      normalizeTitleForMatch(title) === normalizeTitleForMatch(row.hit.title || row.hit.name)));
    const ranked = [...localized].sort((a, b) => (b.hit.vote_count || 0) - (a.hit.vote_count || 0));
    if (ranked.length === 1) return ranked[0];
    if (ranked[0]?.hit.vote_count > 100 && ranked[0].hit.vote_count > 5 * (ranked[1]?.hit.vote_count || 0)) return ranked[0];
    return null;
  };
  if (requireUnambiguous && !year && exact.length > 1) return { rating: null, genres: [] };
  const best = compatible[0];
  const selected = best && (!compatible[1] || best.confidence - compatible[1].confidence >= 0.035)
    ? best : dominantExact(compatible) || (!file.year && !movie.releaseDate ? dominantExact(exact) : null);
  if (!selected) return { rating: null, genres: [] };
  const details = await tmdbFetchJson('/' + mediaType + '/' + selected.hit.id, { language: 'pt-BR' }, tmdbKey, { fetchImpl });
  return {
    tmdbId: details.id,
    rating: tmdbVote(details),
    genres: tmdbGenreNames(details.genres?.length ? details.genres : selected.hit.genre_ids),
    mediaType, title: details.title || details.name, originalTitle: details.original_title || details.original_name,
    runtimeMinutes: details.runtime, originalLanguage: details.original_language,
    year: (details.release_date || details.first_air_date || '').slice(0, 4),
    releaseDate: details.release_date || details.first_air_date || '',
    overview: details.overview || '',
    poster: details.poster_path ? 'https://image.tmdb.org/t/p/w500' + details.poster_path : '',
    backdrop: details.backdrop_path ? 'https://image.tmdb.org/t/p/w1280' + details.backdrop_path : ''
  };
}

export function applyCatalogTmdb(movie, record, checkedAt) {
  const next = { ...movie, rating: record.rating, tmdbRatingCheckedAt: checkedAt };
  if (record.tmdbId) {
    Object.assign(next, { tmdbId: record.tmdbId, mediaType: record.mediaType || movie.mediaType || 'movie', year: record.year || movie.year,
      releaseDate: record.releaseDate || movie.releaseDate, overview: record.overview || movie.overview });
    if (!movie.posterLocked && (isFallbackOrMissingPoster(movie) || movie.tmdbId !== record.tmdbId)) {
      if (record.poster) Object.assign(next, { poster: record.poster, posterSource: 'tmdb_pt_br' });
      if (record.backdrop) next.backdrop = record.backdrop;
    }
  }
  if (!movie.genresLocked) Object.assign(next, genreFields({
    genres: record.genres, genresSource: 'tmdb'
  }));
  return next;
}

export async function verifyCatalogSelection(selection, tmdbKey) {
  const { rating, tmdbRatingCheckedAt, tmdbId, ...fields } = selection;
  if (!/^\d+$/.test(String(tmdbId ?? '')) || Number(tmdbId) <= 0) return fields;
  const media = selection.mediaType === 'tv' ? 'tv' : 'movie';
  const details = await tmdbFetchJson('/' + media + '/' + Number(tmdbId), { language: 'pt-BR' }, tmdbKey);
  return { ...fields, tmdbId: details.id, rating: tmdbVote(details),
    genres: tmdbGenreNames(details.genres), tmdbRatingCheckedAt: new Date().toISOString() };
}

export function applyCatalogTmdbBackfill(movie) {
  const record = backfill.records[movie?.driveFileId];
  const next = record && !movie.tmdbRatingCheckedAt ? applyCatalogTmdb(movie, record, backfill.checkedAt) : movie;
  const trailer = trailerBackfill.records[next.driveFileId];
  if (!trailer || next.trailerCheckedAt || next.trailerYoutubeId || next.trailerLocked || next.trailerTmdbCheckedAt || Object.hasOwn(next, 'trailerTmdbId') ||
      ((next.trailerManualIdentity || next.metadataSource === 'tmdb_manual') && next.tmdbId !== trailer.tmdbId)) return next;
  return applyMovieTrailer(next, trailer, trailerBackfill.checkedAt);
}

export function applyMovieTrailer(movie, record, checkedAt) {
  const { tmdbId, trailer_key, trailer_alternatives, language } = record;
  return { ...movie, trailerYoutubeId:trailer_key, trailerCheckedAt:trailer_key ? checkedAt : null, tmdbId, trailer_key, trailer_alternatives, trailerTmdbCheckedAt: checkedAt, trailerTmdbId: tmdbId, trailerJob: null,
    trailerStatus: trailer_key ? 'ok' : 'not_found',
    trailer: trailer_key ? { youtubeId: trailer_key, source: 'tmdb_videos', status: 'ok',
      language, start: 5, end: 35, checkedAt } : null,
    trailerCandidates: trailer_alternatives.map(youtubeId => ({ youtubeId })) };
}

// Filmes com capa escolhida à mão (posterLocked) ficam fora da identificação automática,
// mas não devem ficar sem sinopse, gêneros e nota. Aqui completamos só esses dados,
// sem tocar no título nem na capa escolhida pelo admin.
const PLACEHOLDER_OVERVIEW = /^(?:Filme disponível no catálogo POMPEIA|Arquivo sincronizado automaticamente)/;

export function needsLockedMetadata(movie) {
  return Boolean(movie && (movie.posterLocked || movie.manualOverride) && !movie.tmdbRatingCheckedAt &&
    !movie.trashed && (!String(movie.overview || '').trim() || PLACEHOLDER_OVERVIEW.test(movie.overview)));
}

async function lockedMetadataRecord(movie, tmdbKey, fetchImpl) {
  const mediaType = movie.mediaType === 'tv' ? 'tv' : 'movie';
  if (/^\d+$/.test(String(movie.tmdbId ?? '')) && Number(movie.tmdbId) > 0) {
    const details = await tmdbFetchJson('/' + mediaType + '/' + Number(movie.tmdbId), { language: 'pt-BR' }, tmdbKey, { fetchImpl });
    return {
      tmdbId: details.id, rating: tmdbVote(details), genres: tmdbGenreNames(details.genres),
      originalTitle: details.original_title || details.original_name, runtimeMinutes: details.runtime,
      originalLanguage: details.original_language, releaseDate: details.release_date || details.first_air_date || '',
      year: (details.release_date || details.first_air_date || '').slice(0, 4), overview: details.overview || '',
      backdrop: details.backdrop_path ? 'https://image.tmdb.org/t/p/w1280' + details.backdrop_path : ''
    };
  }
  const found = await lookupCatalogTmdb(movie, tmdbKey, fetchImpl);
  if (found?.tmdbId) return found;
  // "Carros 1" é como o arquivo chama o primeiro filme de uma série; no TMDB ele é só "Carros".
  const title = String(movie.title || '');
  if (/\s1$/.test(title)) {
    const retry = await lookupCatalogTmdb({ ...movie, title: title.replace(/\s1$/, ''), fileName: '' }, tmdbKey, fetchImpl);
    if (retry?.tmdbId) return retry;
  }
  return null;
}

export async function fillLockedMovieMetadata(movie, tmdbKey, fetchImpl = fetch, now = new Date().toISOString()) {
  if (!needsLockedMetadata(movie)) return null;
  const record = await lockedMetadataRecord(movie, tmdbKey, fetchImpl);
  if (!record?.tmdbId) return null;
  const next = { ...movie, tmdbId: record.tmdbId, rating: record.rating ?? null, tmdbRatingCheckedAt: now,
    year: movie.year || record.year || '', releaseDate: movie.releaseDate || record.releaseDate || '',
    originalTitle: movie.originalTitle || record.originalTitle || '', originalLanguage: movie.originalLanguage || record.originalLanguage || '',
    runtimeMinutes: movie.runtimeMinutes || record.runtimeMinutes || null, lastMetadataUpdatedAt: now };
  if (record.overview) next.overview = record.overview;
  const backdrop = String(movie.backdrop || '');
  if (record.backdrop && (!backdrop || backdrop.startsWith('/media_cache/'))) next.backdrop = record.backdrop;
  if (!movie.genresLocked && record.genres?.length) Object.assign(next, genreFields({ genres: record.genres, genresSource: 'tmdb' }));
  return next;
}

// Cena de fundo (backdrop) quebrada: quadro do ffmpeg em /media_cache (não existe em produção),
// vazia, ou a própria capa em pé repetida. Some no card Filmes/hero e mostra a capa pequena no lugar.
export function hasBrokenBackdrop(movie) {
  const backdrop = String(movie?.backdrop || '').trim();
  if (!backdrop || backdrop.startsWith('/media_cache/') || backdrop.includes('poster_fallback')) return true;
  if (backdrop === String(movie.poster || '').trim() || backdrop === String(movie.posterUrl || '').trim()) return true;
  return /^https:\/\/image\.tmdb\.org\/t\/p\/w(?:92|154|185|342|500)\//.test(backdrop);
}

export function needsBackdropRepair(movie) {
  return Boolean(movie && !movie.trashed && !movie.backdropCheckedAt &&
    /^\d+$/.test(String(movie.tmdbId ?? '')) && Number(movie.tmdbId) > 0 && hasBrokenBackdrop(movie));
}

export async function fillMovieBackdrop(movie, tmdbKey, fetchImpl = fetch, now = new Date().toISOString()) {
  if (!needsBackdropRepair(movie)) return null;
  const mediaType = movie.mediaType === 'tv' ? 'tv' : 'movie';
  const details = await tmdbFetchJson('/' + mediaType + '/' + Number(movie.tmdbId), { language: 'pt-BR' }, tmdbKey, { fetchImpl });
  const path = details?.backdrop_path;
  return { backdrop: path ? 'https://image.tmdb.org/t/p/w1280' + path : movie.backdrop, backdropCheckedAt: now };
}
