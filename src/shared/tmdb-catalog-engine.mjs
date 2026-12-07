// ============================================================================
// POMPEIA2GETHER — MOTOR INTELIGENTE DE RECONHECIMENTO TMDB, CAPAS E METADADOS
// Módulo ESM puro compartilhado entre Node.js (server.js) e Cloudflare Workers (src/worker.js)
// ============================================================================

import { computeTitleSimilarity, parseMovieFilename } from './media-utils.mjs';
import { genreFields, tmdbGenreNames } from './genre-engine.mjs';

export function tmdbVote(details) {
  const value = details?.vote_average;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10 &&
    (details.vote_count == null || details.vote_count > 0) ? value.toFixed(1) : null;
}

export const TMDB_API_BASE = 'https://api.themoviedb.org/3';
export const TMDB_IMAGE_BASE_W500 = 'https://image.tmdb.org/t/p/w500';
export const TMDB_IMAGE_BASE_ORIGINAL = 'https://image.tmdb.org/t/p/original';

export const IDENTIFICATION_STATUS = Object.freeze({
  AUTO_MATCHED: 'auto_matched',
  AMBIGUOUS: 'ambiguous',
  PENDING: 'pending',
  MANUAL_LOCKED: 'manual_locked',
  ERROR: 'error'
});

const TMDB_GENRE_TO_CATEGORY = Object.freeze({
  28: 'Ação & Aventura',
  12: 'Ação & Aventura',
  878: 'Ficção & Fantasia',
  14: 'Ficção & Fantasia',
  27: 'Terror & Suspense',
  53: 'Terror & Suspense',
  9648: 'Terror & Suspense',
  35: 'Comédia',
  16: 'Animação & Família',
  10751: 'Animação & Família',
  18: 'Drama & Aclamados',
  36: 'Drama & Aclamados',
  10752: 'Drama & Aclamados',
  80: 'Drama & Aclamados',
  99: 'Documentários'
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeTitleForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[:\-–—_.,!?'"()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isFallbackOrMissingPoster(movie) {
  if (!movie || !movie.poster) return true;
  const poster = String(movie.poster).trim();
  if (!poster) return true;
  if (poster.includes('placehold.co')) return true;
  if (poster.includes('poster_fallback.jpg')) return true;
  if (poster.startsWith('data:image/svg+xml')) return true;
  if (movie.posterSource === 'ffmpeg_frame_fallback' || movie.posterSource === 'pending_placeholder') return true;
  return false;
}

export function hasIncompleteMetadata(movie) {
  if (!movie) return true;
  if (!movie.tmdbId) return true;
  if (!Array.isArray(movie.genres) || movie.genres.length === 0) return true;
  if (!movie.releaseDate) return true;
  if (!movie.overview || String(movie.overview).startsWith('Filme disponível no catálogo') || String(movie.overview).startsWith('Arquivo sincronizado')) {
    return true;
  }
  return false;
}

export function buildSearchQueries(movie) {
  const rawTitle = String((movie && movie.title) || '').trim();
  const rawFileName = String((movie && movie.fileName) || '').trim();
  const parsedFromFile = rawFileName ? parseMovieFilename(rawFileName) : { title: '', year: '' };
  const parsedFromTitle = rawTitle ? parseMovieFilename(rawTitle) : { title: '', year: '' };

  const preferredYear = String((movie && movie.year) || parsedFromFile.year || parsedFromTitle.year || '').trim();
  const validYear = /^(19\d{2}|20\d{2})$/.test(preferredYear) ? preferredYear : '';

  const candidates = [];
  const pushQuery = (q) => {
    const clean = String(q || '').replace(/\s+/g, ' ').trim();
    if (clean && clean.length >= 2 && !candidates.some((c) => normalizeTitleForMatch(c) === normalizeTitleForMatch(clean))) {
      candidates.push(clean);
    }
  };

  pushQuery(parsedFromTitle.title || rawTitle);
  pushQuery(parsedFromFile.title);

  // Variantes sem sufixos comuns de tradução ou divisão em partes apenas como consulta secundária
  for (const base of [...candidates]) {
    const withoutOFilme = base.replace(/\s*[-:]?\s*o filme\s*$/i, '').trim();
    if (withoutOFilme !== base) pushQuery(withoutOFilme);

    const withoutPart = base.replace(/\s*[-:]?\s*parte\s*(?:1|2|i|ii)\s*$/i, '').trim();
    if (withoutPart !== base && withoutPart.length >= 4) pushQuery(withoutPart);

    const beforeColon = base.split(/[:\-–—]/)[0].trim();
    if (beforeColon !== base && beforeColon.length >= 5) pushQuery(beforeColon);
  }

  return {
    primaryTitle: candidates[0] || rawTitle || parsedFromFile.title || 'Filme',
    year: validYear,
    queries: candidates.slice(0, 4)
  };
}

export function resolveTmdbAuth(tmdbInput) {
  let readToken = '';
  let apiKey = '';

  if (typeof tmdbInput === 'string') {
    const trimmed = tmdbInput.trim();
    if (trimmed.startsWith('eyJ')) readToken = trimmed;
    else apiKey = trimmed;
  } else if (tmdbInput && typeof tmdbInput === 'object') {
    readToken = String(tmdbInput.TMDB_READ_ACCESS_TOKEN || tmdbInput.readAccessToken || '').trim();
    apiKey = String(tmdbInput.TMDB_API_KEY || tmdbInput.apiKey || '').trim();
    if (!readToken && apiKey.startsWith('eyJ')) {
      readToken = apiKey;
      apiKey = '';
    }
  }

  // Prioriza autenticação oficial Bearer (TMDB_READ_ACCESS_TOKEN) sem misturar api_key na URL
  if (readToken) {
    return {
      hasAuth: true,
      mode: 'read_access_token',
      hasReadAccessToken: true,
      hasApiKey: Boolean(apiKey),
      headers: {
        Authorization: `Bearer ${readToken}`,
        Accept: 'application/json'
      },
      apiKeyParam: null
    };
  }

  if (apiKey) {
    return {
      hasAuth: true,
      mode: 'api_key_v3',
      hasReadAccessToken: false,
      hasApiKey: true,
      headers: { Accept: 'application/json' },
      apiKeyParam: apiKey
    };
  }

  return {
    hasAuth: false,
    mode: 'none',
    hasReadAccessToken: false,
    hasApiKey: false,
    headers: { Accept: 'application/json' },
    apiKeyParam: null
  };
}

export async function tmdbFetchJson(path, params, tmdbInput, options = {}) {
  const { fetchImpl = fetch, maxRetries = 3, timeoutMs = 6000 } = options;
  const auth = resolveTmdbAuth(tmdbInput);
  if (!auth.hasAuth) {
    const err = new Error('TMDB_READ_ACCESS_TOKEN ou TMDB_API_KEY não configurada no servidor.');
    err.code = 'MISSING_TMDB_KEY';
    throw err;
  }

  const url = new URL(`${TMDB_API_BASE}${path}`);
  if (auth.apiKeyParam) url.searchParams.set('api_key', auth.apiKeyParam);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      url.searchParams.set(k, String(v));
    }
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(url.toString(), {
        headers: auth.headers,
        signal: controller ? controller.signal : undefined
      });
      if (timer) clearTimeout(timer);

      if (res.status === 429 || res.status >= 500) {
        const retryAfterSec = Number(res.headers.get('retry-after') || 0);
        const waitMs = retryAfterSec > 0 ? Math.min(4000, retryAfterSec * 1000) : 300 * Math.pow(2, attempt);
        if (attempt < maxRetries) {
          await sleep(waitMs);
          continue;
        }
        const err = new Error(`TMDB HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }

      if (!res.ok) {
        const err = new Error(`TMDB HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }

      return await res.json();
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      if (attempt < maxRetries && (!err.status || err.status === 429 || err.status >= 500)) {
        await sleep(250 * Math.pow(2, attempt));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error('Falha ao consultar TMDB');
}

export function selectBestPosterAndBackdrop(details) {
  const posters = (details && details.images && Array.isArray(details.images.posters)) ? details.images.posters : [];
  const backdrops = (details && details.images && Array.isArray(details.images.backdrops)) ? details.images.backdrops : [];

  const pickByLang = (list, langs) => {
    for (const lang of langs) {
      const matches = list
        .filter((img) => (lang === null ? img.iso_639_1 === null || img.iso_639_1 === '' : String(img.iso_639_1 || '').toLowerCase() === lang))
        .sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0) || (b.vote_count || 0) - (a.vote_count || 0));
      if (matches.length > 0 && matches[0].file_path) {
        return { path: matches[0].file_path, lang: lang || 'textless' };
      }
    }
    return null;
  };

  let posterPath = null;
  let posterLang = null;
  const ptPoster = pickByLang(posters, ['pt']);
  if (ptPoster) {
    posterPath = ptPoster.path;
    posterLang = 'pt-BR';
  } else if (details && details.poster_path) {
    posterPath = details.poster_path;
    posterLang = 'pt-BR';
  } else {
    const fallbackPoster = pickByLang(posters, ['en', null]);
    if (fallbackPoster) {
      posterPath = fallbackPoster.path;
      posterLang = fallbackPoster.lang;
    }
  }

  let backdropPath = null;
  const bestBackdrop = pickByLang(backdrops, [null, 'pt', 'en']);
  if (bestBackdrop) {
    backdropPath = bestBackdrop.path;
  } else if (details && details.backdrop_path) {
    backdropPath = details.backdrop_path;
  }

  return {
    poster: posterPath ? `${TMDB_IMAGE_BASE_W500}${posterPath}` : '',
    backdrop: backdropPath
      ? `${TMDB_IMAGE_BASE_ORIGINAL}${backdropPath}`
      : posterPath
      ? `${TMDB_IMAGE_BASE_W500}${posterPath}`
      : '',
    posterLang: posterLang || 'unknown'
  };
}

export function scoreTmdbCandidate(input, details) {
  const queryTitle = String((input && input.primaryTitle) || (input && input.title) || '').trim();
  const queryYear = input && input.year ? Number(input.year) : 0;
  const expectedMediaType = (input && input.mediaType) || 'movie';
  const actualMediaType = (details && details.media_type) || 'movie';

  const titlesToCompare = [];
  if (details && details.title) titlesToCompare.push({ value: details.title, weight: 1.0 });
  if (details && details.name) titlesToCompare.push({ value: details.name, weight: 1.0 });
  if (details && details.original_title) titlesToCompare.push({ value: details.original_title, weight: 0.98 });
  if (details && details.original_name) titlesToCompare.push({ value: details.original_name, weight: 0.98 });

  const altTitles = (details && details.alternative_titles && (details.alternative_titles.titles || details.alternative_titles.results)) || [];
  for (const alt of altTitles) {
    if (alt && alt.title) {
      const isPtOrBr = alt.iso_3166_1 === 'BR' || alt.iso_3166_1 === 'PT';
      titlesToCompare.push({ value: alt.title, weight: isPtOrBr ? 0.97 : 0.92 });
    }
  }

  const translations = (details && details.translations && details.translations.translations) || [];
  for (const tr of translations) {
    const trTitle = tr && tr.data && (tr.data.title || tr.data.name);
    if (trTitle) {
      const isPt = tr.iso_639_1 === 'pt';
      titlesToCompare.push({ value: trTitle, weight: isPt ? 0.99 : 0.91 });
    }
  }

  let bestTitleScore = 0;
  const normQuery = normalizeTitleForMatch(queryTitle);
  for (const item of titlesToCompare) {
    const normCand = normalizeTitleForMatch(item.value);
    if (!normCand) continue;
    let sim = computeTitleSimilarity(normQuery, normCand);
    if (normQuery === normCand) sim = 1.0;
    const weighted = sim * item.weight;
    if (weighted > bestTitleScore) bestTitleScore = weighted;
  }

  const releaseDate = (details && (details.release_date || details.first_air_date)) || '';
  const candYear = releaseDate ? Number(releaseDate.slice(0, 4)) : 0;

  let yearFactor = 0;
  if (queryYear > 0 && candYear > 0) {
    const diff = Math.abs(queryYear - candYear);
    if (diff === 0) yearFactor = 0.16;
    else if (diff === 1) yearFactor = 0.09;
    else if (diff === 2) yearFactor = -0.04;
    else yearFactor = -Math.min(0.32, 0.16 + diff * 0.03);
  } else if (!queryYear && candYear > 0) {
    yearFactor = 0.02;
  }

  let mediaFactor = actualMediaType === expectedMediaType ? 0.03 : -0.08;

  let runtimeFactor = 0;
  const expectedRuntimeMin = input && Number(input.runtimeMinutes) > 15 ? Number(input.runtimeMinutes) : 0;
  const actualRuntimeMin = details && Number(details.runtime) > 15 ? Number(details.runtime) : 0;
  if (expectedRuntimeMin > 0 && actualRuntimeMin > 0) {
    const runtimeDiff = Math.abs(expectedRuntimeMin - actualRuntimeMin);
    if (runtimeDiff <= 8) runtimeFactor = 0.06;
    else if (runtimeDiff <= 20) runtimeFactor = 0.02;
    else runtimeFactor = -0.08;
  }

  let existingIdBonus = 0;
  if (input && input.tmdbId && details && Number(input.tmdbId) === Number(details.id)) {
    existingIdBonus = 0.15;
  }

  const pop = Number((details && details.popularity) || 0);
  const votes = Number((details && details.vote_count) || 0);
  const popTieBreaker = Math.min(0.04, (Math.log10(Math.max(1, pop)) * 0.015) + (votes > 50 ? 0.015 : 0));

  const rawScore = (bestTitleScore * 0.80) + yearFactor + mediaFactor + runtimeFactor + existingIdBonus + popTieBreaker;
  const confidence = Number(Math.max(0, Math.min(1, rawScore)).toFixed(3));

  return {
    confidence,
    bestTitleScore: Number(bestTitleScore.toFixed(3)),
    yearMatched: Boolean(queryYear && candYear && Math.abs(queryYear - candYear) <= 1),
    candYear: candYear ? String(candYear) : ''
  };
}

function mapGenresToCategory(genres, mediaType) {
  if (mediaType === 'tv') return 'Séries & Episódios';
  if (Array.isArray(genres)) {
    for (const g of genres) {
      if (g && TMDB_GENRE_TO_CATEGORY[g.id]) return TMDB_GENRE_TO_CATEGORY[g.id];
    }
  }
  return 'Lançamentos & Destaques';
}

export async function searchTmdbCandidates(query, year, tmdbKey, options = {}) {
  const { mediaType = 'movie', includeDetails = true, maxCandidates = 5, fetchImpl = fetch } = options;
  const searchPath = mediaType === 'tv' ? '/search/tv' : '/search/movie';

  const searchRuns = [];
  if (year) {
    searchRuns.push({ query, year, language: 'pt-BR', include_adult: 'false' });
  }
  searchRuns.push({ query, language: 'pt-BR', include_adult: 'false' });

  const rawMap = new Map();
  for (const params of searchRuns) {
    const data = await tmdbFetchJson(searchPath, params, tmdbKey, { fetchImpl });
    const list = Array.isArray(data && data.results) ? data.results : [];
    for (const item of list.slice(0, 8)) {
      if (item && item.id && !rawMap.has(item.id)) {
        rawMap.set(item.id, { ...item, media_type: mediaType });
      }
    }
    if (rawMap.size >= maxCandidates) break;
  }

  const rawHits = Array.from(rawMap.values()).slice(0, maxCandidates);
  if (!includeDetails) return rawHits;

  const detailed = [];
  for (const hit of rawHits) {
    try {
      const detailsPath = mediaType === 'tv' ? `/tv/${hit.id}` : `/movie/${hit.id}`;
      const det = await tmdbFetchJson(
        detailsPath,
        {
          language: 'pt-BR',
          append_to_response: 'alternative_titles,images,translations',
          include_image_language: 'pt,pt-BR,en,null'
        },
        tmdbKey,
        { fetchImpl, maxRetries: 2 }
      );
      detailed.push({ ...det, media_type: mediaType });
    } catch (_) {
      detailed.push(hit);
    }
  }
  return detailed;
}

function formatCandidateSummary(details, scoreInfo) {
  const images = selectBestPosterAndBackdrop(details);
  const title = details.title || details.name || '';
  const originalTitle = details.original_title || details.original_name || title;
  const releaseDate = details.release_date || details.first_air_date || '';
  const year = releaseDate ? releaseDate.slice(0, 4) : '';
  const genres = tmdbGenreNames(details.genres?.length ? details.genres : details.genre_ids);
  return {
    tmdbId: Number(details.id),
    mediaType: details.media_type || 'movie',
    title,
    originalTitle,
    year,
    releaseDate,
    runtimeMinutes: Number(details.runtime || 0) || null,
    genres,
    originalLanguage: details.original_language || '',
    rating: tmdbVote(details),
    category: mapGenresToCategory(details.genres, details.media_type),
    poster: images.poster,
    backdrop: images.backdrop,
    posterLang: images.posterLang,
    overview: details.overview || '',
    confidence: scoreInfo.confidence,
    bestTitleScore: scoreInfo.bestTitleScore
  };
}

async function searchItunesBrCandidates(primaryTitle, year, fetchImpl = fetch) {
  try {
    const itunesUrl = new URL('https://itunes.apple.com/search');
    itunesUrl.searchParams.set('term', year ? `${primaryTitle} ${year}` : primaryTitle);
    itunesUrl.searchParams.set('country', 'BR');
    itunesUrl.searchParams.set('media', 'movie');
    itunesUrl.searchParams.set('entity', 'movie');
    itunesUrl.searchParams.set('limit', '6');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
    const res = await fetchImpl(itunesUrl.toString(), { signal: controller ? controller.signal : undefined });
    if (timer) clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const results = Array.isArray(data && data.results) ? data.results : [];
    const normQuery = normalizeTitleForMatch(primaryTitle);
    const queryYear = year ? Number(year) : 0;

    return results
      .filter((item) => item && item.artworkUrl100 && item.trackName)
      .map((item) => {
        const title = String(item.trackName).trim();
        const releaseDate = item.releaseDate ? String(item.releaseDate).slice(0, 10) : '';
        const candYear = releaseDate ? Number(releaseDate.slice(0, 4)) : 0;
        let sim = computeTitleSimilarity(normQuery, normalizeTitleForMatch(title));
        if (normQuery === normalizeTitleForMatch(title)) sim = 1.0;
        let yearFactor = 0;
        if (queryYear > 0 && candYear > 0) {
          const diff = Math.abs(queryYear - candYear);
          if (diff === 0) yearFactor = 0.16;
          else if (diff === 1) yearFactor = 0.09;
          else if (diff >= 3) yearFactor = -0.22;
        }
        const confidence = Number(Math.max(0, Math.min(1, sim * 0.84 + yearFactor)).toFixed(3));
        return {
          tmdbId: null,
          itunesTrackId: item.trackId || null,
          mediaType: 'movie',
          title,
          originalTitle: title,
          year: candYear ? String(candYear) : '',
          releaseDate,
          runtimeMinutes: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 60000) : null,
          genres: item.primaryGenreName ? [item.primaryGenreName] : [],
          originalLanguage: 'pt',
          rating: '',
          category: item.primaryGenreName || 'Lançamentos & Destaques',
          poster: item.artworkUrl100.replace(/100x100bb/i, '600x900bb'),
          backdrop: item.artworkUrl100.replace(/100x100bb/i, '1200x675bb'),
          posterLang: 'pt-BR',
          overview: item.longDescription || item.shortDescription || '',
          confidence,
          bestTitleScore: Number(sim.toFixed(3)),
          source: 'itunes_br'
        };
      })
      .sort((a, b) => b.confidence - a.confidence);
  } catch (_) {
    return [];
  }
}

export async function identifyMovieWithTmdb(movie, options = {}) {
  const { tmdbKey, fetchImpl = fetch, force = false } = options;

  if (!force && (movie.manualOverride || movie.posterLocked)) {
    return {
      status: IDENTIFICATION_STATUS.MANUAL_LOCKED,
      skipped: true,
      reason: 'manual_locked'
    };
  }

  const { primaryTitle, year, queries } = buildSearchQueries(movie);
  const runtimeMinutes =
    Number(movie.runtimeMinutes || 0) ||
    (Number(movie.duration || 0) > 60 ? Math.round(Number(movie.duration) / 60) : 0);

  const scoringInput = {
    primaryTitle,
    title: movie.title || primaryTitle,
    year,
    runtimeMinutes,
    tmdbId: movie.tmdbId || null,
    mediaType: movie.mediaType || 'movie'
  };

  let tmdbError = null;
  const candidateById = new Map();
  const authInfo = resolveTmdbAuth(tmdbKey);

  if (authInfo.hasAuth) {
    try {
      for (const q of queries) {
        const results = await searchTmdbCandidates(q, year, tmdbKey, {
          mediaType: 'movie',
          includeDetails: true,
          maxCandidates: 5,
          fetchImpl
        });
        for (const det of results) {
          if (det && det.id && !candidateById.has(`movie:${det.id}`)) {
            candidateById.set(`movie:${det.id}`, det);
          }
        }
        if (candidateById.size >= 5) break;
      }

      if (candidateById.size === 0) {
        const tvResults = await searchTmdbCandidates(primaryTitle, year, tmdbKey, {
          mediaType: 'tv',
          includeDetails: true,
          maxCandidates: 3,
          fetchImpl
        });
        for (const det of tvResults) {
          if (det && det.id && !candidateById.has(`tv:${det.id}`)) {
            candidateById.set(`tv:${det.id}`, det);
          }
        }
      }
    } catch (err) {
      tmdbError = err && err.message ? err.message : 'Erro TMDB';
    }
  } else {
    tmdbError = 'TMDB_API_KEY não configurada no back-end.';
  }

  let scored = Array.from(candidateById.values())
    .map((det) => {
      const s = scoreTmdbCandidate(scoringInput, det);
      return formatCandidateSummary(det, s);
    })
    .filter((c) => Boolean(c.tmdbId))
    .sort((a, b) => b.confidence - a.confidence);

  let usedFallbackProvider = false;
  if (scored.length === 0 && tmdbError) {
    const itunesCands = await searchItunesBrCandidates(primaryTitle, year, fetchImpl);
    if (itunesCands.length > 0) {
      scored = itunesCands;
      usedFallbackProvider = true;
    }
  }

  if (scored.length === 0) {
    if (tmdbError) {
      return {
        status: IDENTIFICATION_STATUS.ERROR,
        error: tmdbError,
        parsedQuery: { primaryTitle, year }
      };
    }
    return {
      status: IDENTIFICATION_STATUS.PENDING,
      confidence: 0,
      candidates: [],
      parsedQuery: { primaryTitle, year }
    };
  }

  const top = scored[0];
  const second = scored[1] || null;
  const gap = second ? Number((top.confidence - second.confidence).toFixed(3)) : 1;

  const isClearAutoMatch =
    top.confidence >= 0.78 &&
    Boolean(top.poster) &&
    (!second || second.confidence < 0.72 || gap >= 0.08);

  if (isClearAutoMatch) {
    return {
      status: IDENTIFICATION_STATUS.AUTO_MATCHED,
      confidence: top.confidence,
      match: top,
      candidates: scored.slice(0, 5),
      fallbackProvider: usedFallbackProvider ? 'itunes_br' : null,
      parsedQuery: { primaryTitle, year }
    };
  }

  if (top.confidence >= 0.50) {
    return {
      status: IDENTIFICATION_STATUS.AMBIGUOUS,
      confidence: top.confidence,
      match: null,
      candidates: scored.slice(0, 5),
      parsedQuery: { primaryTitle, year }
    };
  }

  return {
    status: IDENTIFICATION_STATUS.PENDING,
    confidence: top.confidence,
    match: null,
    candidates: scored.slice(0, 3),
    parsedQuery: { primaryTitle, year }
  };
}

export function applyIdentificationResultToMovie(movie, result) {
  const nowIso = new Date().toISOString();
  const next = { ...movie };

  if (!result || result.skipped) {
    return next;
  }

  next.lastMetadataUpdatedAt = nowIso;

  if (result.status === IDENTIFICATION_STATUS.AUTO_MATCHED && result.match) {
    const m = result.match;
    next.tmdbId = m.tmdbId;
    next.mediaType = m.mediaType || 'movie';
    next.identifiedTitle = m.title;
    next.title = m.title || next.title;
    next.originalTitle = m.originalTitle || next.originalTitle || m.title;
    next.year = m.year || next.year;
    next.releaseDate = m.releaseDate || next.releaseDate || '';
    if (m.runtimeMinutes) next.runtimeMinutes = m.runtimeMinutes;
    if (!movie.genresLocked && m.source !== 'itunes_br') Object.assign(next, genreFields({ genres: m.genres, genresSource: 'tmdb' }));
    if (m.originalLanguage) next.originalLanguage = m.originalLanguage;
    if (m.source !== 'itunes_br') {
      next.rating = m.rating ?? null;
      next.tmdbRatingCheckedAt = nowIso;
    }
    if (m.poster) next.poster = m.poster;
    if (m.backdrop) next.backdrop = m.backdrop;
    if (m.overview) next.overview = m.overview;
    next.metadataSource = m.source === 'itunes_br' ? 'itunes_br' : 'tmdb_api';
    next.posterSource = m.source === 'itunes_br' ? 'itunes_br' : (m.posterLang === 'pt-BR' ? 'tmdb_pt_br' : `tmdb_${m.posterLang || 'api'}`);
    next.matchConfidence = m.confidence;
    next.matchScore = m.confidence;
    next.identificationStatus = IDENTIFICATION_STATUS.AUTO_MATCHED;
    next.needsReview = false;
    next.matchCandidates = Array.isArray(result.candidates) ? result.candidates : [];
    next.identificationError = null;
    if (next.stages) {
      next.stages = { ...next.stages, metadata: true, poster: Boolean(next.poster) };
    }
    return next;
  }

  if (result.status === IDENTIFICATION_STATUS.AMBIGUOUS) {
    next.identificationStatus = IDENTIFICATION_STATUS.AMBIGUOUS;
    next.matchConfidence = result.confidence || 0;
    next.matchScore = result.confidence || 0;
    next.needsReview = true;
    next.matchCandidates = Array.isArray(result.candidates) ? result.candidates : [];
    next.identificationError = null;
    return next;
  }

  if (result.status === IDENTIFICATION_STATUS.PENDING) {
    next.identificationStatus = IDENTIFICATION_STATUS.PENDING;
    next.matchConfidence = result.confidence || 0;
    next.matchScore = result.confidence || 0;
    next.needsReview = true;
    next.matchCandidates = Array.isArray(result.candidates) ? result.candidates : [];
    next.identificationError = null;
    return next;
  }

  if (result.status === IDENTIFICATION_STATUS.ERROR) {
    next.identificationError = result.error || 'Erro na identificação TMDB';
    // Preserva filmes que já possuem capa oficial válida; só marca status 'error' se estiver sem capa ou já pendente
    if (isFallbackOrMissingPoster(next)) {
      next.identificationStatus = IDENTIFICATION_STATUS.ERROR;
      next.needsReview = true;
    }
    return next;
  }

  return next;
}

export function applyManualSelectionToMovie(movie, selection) {
  const nowIso = new Date().toISOString();
  const next = { ...movie };
  if (selection.tmdbId) {
    next.tmdbId = Number(selection.tmdbId);
    next.trailerManualIdentity = true;
  }
  if (selection.mediaType) next.mediaType = selection.mediaType;
  if (selection.title) {
    next.title = selection.title;
    next.identifiedTitle = selection.title;
  }
  if (selection.originalTitle) next.originalTitle = selection.originalTitle;
  if (selection.year) next.year = String(selection.year);
  if (selection.releaseDate) next.releaseDate = selection.releaseDate;
  if (selection.runtimeMinutes) next.runtimeMinutes = Number(selection.runtimeMinutes);
  if (!movie.genresLocked && Array.isArray(selection.genres)) Object.assign(next, genreFields({ genres: selection.genres, genresSource: 'tmdb' }));
  if (selection.originalLanguage) next.originalLanguage = selection.originalLanguage;
  if (selection.tmdbRatingCheckedAt) {
    next.rating = selection.rating ?? null;
    next.tmdbRatingCheckedAt = selection.tmdbRatingCheckedAt;
  }
  if (selection.category && !Array.isArray(selection.genres) && !movie.genresLocked) next.category = selection.category;
  if (selection.poster) next.poster = selection.poster;
  if (selection.backdrop) next.backdrop = selection.backdrop;
  else if (selection.poster && !next.backdrop) next.backdrop = selection.poster;
  if (selection.overview !== undefined && selection.overview !== null && String(selection.overview).trim() !== '') {
    next.overview = selection.overview;
  }

  next.metadataSource = selection.metadataSource || (selection.tmdbId ? 'tmdb_manual' : 'manual_custom');
  next.posterSource = selection.posterSource || (selection.tmdbId ? 'tmdb_manual' : 'manual_custom');
  next.matchConfidence = 1.0;
  next.matchScore = 1.0;
  next.identificationStatus = IDENTIFICATION_STATUS.MANUAL_LOCKED;
  next.needsReview = false;
  next.manualOverride = selection.manualOverride !== false;
  next.posterLocked = selection.posterLocked !== false;
  next.identificationError = null;
  next.lastMetadataUpdatedAt = nowIso;
  if (next.stages) {
    next.stages = { ...next.stages, metadata: true, poster: Boolean(next.poster) };
  }
  return next;
}

export function inferMovieIdentificationStatus(movie) {
  if (!movie) return IDENTIFICATION_STATUS.PENDING;
  if (movie.manualOverride || movie.posterLocked) return IDENTIFICATION_STATUS.MANUAL_LOCKED;
  if (movie.identificationStatus && Object.values(IDENTIFICATION_STATUS).includes(movie.identificationStatus)) {
    return movie.identificationStatus;
  }
  if (movie.identificationError) return IDENTIFICATION_STATUS.ERROR;
  if (isFallbackOrMissingPoster(movie)) return IDENTIFICATION_STATUS.PENDING;
  if (movie.needsReview) return IDENTIFICATION_STATUS.AMBIGUOUS;
  return IDENTIFICATION_STATUS.AUTO_MATCHED;
}

export function analyzeCatalogIdentification(moviesList = [], extra = {}) {
  const movies = Array.isArray(moviesList) ? moviesList : [];
  let autoMatched = 0;
  let validCovers = 0;
  let missingCover = 0;
  let ambiguous = 0;
  let pending = 0;
  let errors = 0;
  let manualLocked = 0;
  let needsProcessing = 0;

  const items = movies.map((m) => {
    const status = inferMovieIdentificationStatus(m);
    const missing = isFallbackOrMissingPoster(m);
    const incomplete = hasIncompleteMetadata(m);

    if (status === IDENTIFICATION_STATUS.AUTO_MATCHED) autoMatched++;
    else if (status === IDENTIFICATION_STATUS.MANUAL_LOCKED) manualLocked++;
    else if (status === IDENTIFICATION_STATUS.AMBIGUOUS) ambiguous++;
    else if (status === IDENTIFICATION_STATUS.ERROR) errors++;
    else pending++;

    if (missing) missingCover++;
    else validCovers++;

    const eligibleForBatch = !m.manualOverride && !m.posterLocked && (missing || incomplete || status === IDENTIFICATION_STATUS.ERROR);
    if (eligibleForBatch) needsProcessing++;

    return {
      id: m.id,
      driveFileId: m.driveFileId || '',
      title: m.title || '',
      originalTitle: m.originalTitle || '',
      fileName: m.fileName || '',
      year: m.year || '',
      tmdbId: m.tmdbId || null,
      poster: m.poster || '',
      backdrop: m.backdrop || '',
      posterSource: m.posterSource || '',
      metadataSource: m.metadataSource || '',
      identificationStatus: status,
      matchConfidence: typeof m.matchConfidence === 'number' ? m.matchConfidence : Number(m.matchScore || 0),
      manualOverride: Boolean(m.manualOverride),
      posterLocked: Boolean(m.posterLocked),
      missingCover: missing,
      incompleteMetadata: incomplete,
      eligibleForBatch,
      matchCandidates: Array.isArray(m.matchCandidates) ? m.matchCandidates : [],
      identificationError: m.identificationError || null,
      lastMetadataUpdatedAt: m.lastMetadataUpdatedAt || null
    };
  });

  return {
    total: movies.length,
    autoMatched: autoMatched + manualLocked,
    validCovers,
    missingCover,
    ambiguous,
    pending,
    errors,
    manualLocked,
    needsProcessing,
    lastSyncAt: extra.lastSyncAt || null,
    activeJob: extra.activeJob || null,
    history: Array.isArray(extra.history) ? extra.history : [],
    items
  };
}

export async function verifyImageUrlAccessible(url, fetchImpl = fetch) {
  const clean = String(url || '').trim();
  if (!clean || !clean.startsWith('http')) return false;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3500) : null;
    const res = await fetchImpl(clean, { method: 'HEAD', signal: controller ? controller.signal : undefined });
    if (timer) clearTimeout(timer);
    return res.ok;
  } catch (_) {
    return false;
  }
}

export function createIdentificationBatchManager() {
  return {
    activeJob: null,
    queuedKeys: new Set(),
    history: []
  };
}

export async function runBatchIdentificationJob(manager, getMovies, applyUpdates, options = {}) {
  const {
    tmdbKey,
    movieIds = null,
    force = false,
    checkBrokenImages = false,
    concurrency = 2,
    fetchImpl = fetch,
    reason = 'manual_batch',
    onProgress = null
  } = options;

  const dedupeKey = Array.isArray(movieIds) && movieIds.length > 0
    ? `subset:${movieIds.slice().sort().join(',')}`
    : `all:${force ? 'force' : 'smart'}`;

  if (manager.activeJob && manager.activeJob.status === 'running') {
    if (manager.queuedKeys.has(dedupeKey)) {
      return { deduplicated: true, job: manager.activeJob };
    }
    return { alreadyRunning: true, job: manager.activeJob };
  }

  const job = {
    jobId: `ident_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    reason,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: 0,
    processed: 0,
    autoMatched: 0,
    ambiguous: 0,
    pending: 0,
    errors: 0,
    skipped: 0,
    updatedIds: []
  };

  manager.activeJob = job;
  manager.queuedKeys.add(dedupeKey);

  const allMovies = getMovies() || [];
  const targets = [];

  for (const m of allMovies) {
    if (!m || !m.id) continue;
    if (Array.isArray(movieIds) && movieIds.length > 0 && !movieIds.includes(m.id)) continue;
    if (!force && (m.manualOverride || m.posterLocked)) continue;

    let brokenPoster = false;
    if (checkBrokenImages && !isFallbackOrMissingPoster(m) && String(m.poster || '').startsWith('http')) {
      brokenPoster = !(await verifyImageUrlAccessible(m.poster, fetchImpl));
    }

    if (force || isFallbackOrMissingPoster(m) || hasIncompleteMetadata(m) || brokenPoster || m.identificationStatus === IDENTIFICATION_STATUS.ERROR) {
      targets.push(m);
    }
  }

  job.total = targets.length;

  if (targets.length === 0) {
    job.status = 'completed';
    job.finishedAt = new Date().toISOString();
    manager.queuedKeys.delete(dedupeKey);
    manager.history.unshift({ ...job });
    if (manager.history.length > 30) manager.history.length = 30;
    return { started: true, completedImmediately: true, job };
  }

  let cursor = 0;
  const updatedMoviesMap = new Map();

  const workerLoop = async () => {
    while (cursor < targets.length) {
      const idx = cursor++;
      const target = targets[idx];
      const result = await identifyMovieWithTmdb(target, { tmdbKey, fetchImpl, force });

      if (result.skipped) {
        job.skipped++;
      } else {
        const updated = applyIdentificationResultToMovie(target, result);
        updatedMoviesMap.set(updated.id, updated);
        job.updatedIds.push(updated.id);

        if (result.status === IDENTIFICATION_STATUS.AUTO_MATCHED) job.autoMatched++;
        else if (result.status === IDENTIFICATION_STATUS.AMBIGUOUS) job.ambiguous++;
        else if (result.status === IDENTIFICATION_STATUS.ERROR) job.errors++;
        else job.pending++;
      }
      job.processed++;
      if (typeof onProgress === 'function') {
        try {
          await onProgress(job);
        } catch (_) {}
      }
      // Pequena pausa para respeitar limites da API TMDB
      if (cursor < targets.length) await sleep(120);
    }
  };

  const workers = [];
  const workerCount = Math.max(1, Math.min(concurrency, targets.length));
  for (let i = 0; i < workerCount; i++) {
    workers.push(workerLoop());
  }
  await Promise.all(workers);

  if (updatedMoviesMap.size > 0 && typeof applyUpdates === 'function') {
    await applyUpdates(updatedMoviesMap, job);
  }

  job.status = 'completed';
  job.finishedAt = new Date().toISOString();
  manager.queuedKeys.delete(dedupeKey);
  manager.history.unshift({
    jobId: job.jobId,
    reason: job.reason,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    total: job.total,
    processed: job.processed,
    autoMatched: job.autoMatched,
    ambiguous: job.ambiguous,
    pending: job.pending,
    errors: job.errors,
    skipped: job.skipped
  });
  if (manager.history.length > 30) manager.history.length = 30;

  return { started: true, job };
}

export async function diagnoseTmdbConnection(tmdbInput, options = {}) {
  const { fetchImpl = fetch } = options;
  const auth = resolveTmdbAuth(tmdbInput);
  const report = {
    ok: false,
    authMode: auth.mode,
    secretsPresent: {
      TMDB_READ_ACCESS_TOKEN: auth.hasReadAccessToken,
      TMDB_API_KEY: auth.hasApiKey
    },
    configuration: { ok: false, status: null, secureBaseUrl: null },
    searchTest: { ok: false, status: null, resultCount: 0, match: null },
    error: null
  };

  if (!auth.hasAuth) {
    report.error = 'Nenhuma credencial TMDB configurada (TMDB_READ_ACCESS_TOKEN ou TMDB_API_KEY).';
    return report;
  }

  try {
    const cfg = await tmdbFetchJson('/configuration', {}, tmdbInput, { fetchImpl, maxRetries: 1 });
    const secureBaseUrl = (cfg && cfg.images && cfg.images.secure_base_url) || '';
    report.configuration = {
      ok: Boolean(secureBaseUrl),
      status: 200,
      secureBaseUrl
    };

    const search = await tmdbFetchJson(
      '/search/movie',
      { query: 'The Wild Robot', language: 'pt-BR', year: '2024', include_adult: 'false' },
      tmdbInput,
      { fetchImpl, maxRetries: 1 }
    );
    const results = Array.isArray(search && search.results) ? search.results : [];
    const hit = results[0] || null;
    const validHit = Boolean(hit && hit.id && (hit.title || hit.original_title) && hit.poster_path && hit.backdrop_path);

    report.searchTest = {
      ok: validHit,
      status: 200,
      resultCount: results.length,
      match: hit
        ? {
            tmdbId: hit.id,
            title: hit.title || '',
            originalTitle: hit.original_title || '',
            year: hit.release_date ? String(hit.release_date).slice(0, 4) : '',
            poster_path: hit.poster_path || null,
            backdrop_path: hit.backdrop_path || null,
            posterUrl: hit.poster_path ? `${TMDB_IMAGE_BASE_W500}${hit.poster_path}` : null,
            backdropUrl: hit.backdrop_path ? `${TMDB_IMAGE_BASE_ORIGINAL}${hit.backdrop_path}` : null
          }
        : null
    };

    report.ok = report.configuration.ok && report.searchTest.ok;
    if (!report.ok && !report.error) {
      report.error = 'Resposta do TMDB incompleta (ausência de secure_base_url, poster_path ou backdrop_path).';
    }
    return report;
  } catch (err) {
    report.error = err && err.message ? err.message : 'Falha ao comunicar com TMDB.';
    if (err && err.status) {
      if (!report.configuration.ok) report.configuration.status = err.status;
      else report.searchTest.status = err.status;
    }
    return report;
  }
}

// Filmes com capa travada (enviada à mão) não passam pela identificação automática, mas quando já
// têm tmdbId podemos completar só o texto (sinopse, gêneros, data, duração, nota) sem mexer na capa
// nem no título escolhidos pelo dono.
export function needsLockedTextFill(movie) {
  return Boolean(movie && (movie.manualOverride || movie.posterLocked) && Number(movie.tmdbId) > 0 &&
    (movie.mediaType || 'movie') === 'movie' && hasIncompleteMetadata(movie) &&
    !(Date.parse(movie.lockedTextFillAt || '') > Date.now() - 24 * 3600_000));
}

export async function fillLockedMovieTextFromTmdb(movie, tmdbKey, options = {}) {
  const details = await tmdbFetchJson(`/movie/${Number(movie.tmdbId)}`, { language: 'pt-BR' }, tmdbKey, options);
  if (!details || !details.id) return movie;
  const next = { ...movie };
  const placeholderOverview = !next.overview || /^(Filme disponível no catálogo|Arquivo sincronizado)/.test(String(next.overview));
  let overview = String(details.overview || '').trim();
  if (placeholderOverview && !overview) {
    const en = await tmdbFetchJson(`/movie/${Number(movie.tmdbId)}`, { language: 'en-US' }, tmdbKey, options).catch(() => null);
    overview = String(en?.overview || '').trim();
  }
  if (placeholderOverview && overview) next.overview = overview;
  if (!next.releaseDate && details.release_date) next.releaseDate = details.release_date;
  if (!next.year && details.release_date) next.year = String(details.release_date).slice(0, 4);
  if (!next.runtimeMinutes && Number(details.runtime) > 0) next.runtimeMinutes = Number(details.runtime);
  if (!next.originalTitle && details.original_title) next.originalTitle = details.original_title;
  if (!next.originalLanguage && details.original_language) next.originalLanguage = details.original_language;
  if (!movie.genresLocked && (!Array.isArray(next.genres) || next.genres.length === 0) && Array.isArray(details.genres) && details.genres.length) {
    Object.assign(next, genreFields({ genres: details.genres.map(g => g.name).filter(Boolean), genresSource: 'tmdb' }));
  }
  if (next.rating == null) {
    next.rating = tmdbVote(details);
    next.tmdbRatingCheckedAt = new Date().toISOString();
  }
  if (String(next.backdrop || '').includes('poster_fallback') && details.backdrop_path) {
    next.backdrop = TMDB_IMAGE_BASE_ORIGINAL + details.backdrop_path;
  }
  next.lastMetadataUpdatedAt = new Date().toISOString();
  next.lockedTextFillAt = next.lastMetadataUpdatedAt;
  return next;
}
