import { normalizeTitleForMatch, resolveTmdbAuth } from '../src/shared/tmdb-catalog-engine.mjs';

const TMDB_ATTRIBUTION = {
  provider: 'TMDB',
  text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
  logoPage: 'https://www.themoviedb.org/about/logos-attribution'
};
const ASSET_HOSTS = {
  tmdb: new Set(['image.tmdb.org']), omdb: new Set(['m.media-amazon.com', 'ia.media-imdb.com', 'images-na.ssl-images-amazon.com']),
  fanart: new Set(['assets.fanart.tv', 'fanart.tv'])
};

export function trustedPoster(raw, provider) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      ASSET_HOSTS[provider]?.has(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

async function fetchJson(url, headers, fetchImpl) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const r = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(3500) });
      if (r.ok) return await r.json();
      await r.body?.cancel();
      const retryAfter = r.headers.get('Retry-After');
      const wait = retryAfter === null ? 150 : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
      if (attempt || (r.status !== 429 && r.status < 500) || !Number.isFinite(wait) || wait > 1000) return null;
      await new Promise(resolve => setTimeout(resolve, Math.max(100, wait)));
    } catch {
      return null;
    }
  }
  return null;
}

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const yearOf = value => /^\d{4}/.test(value || '') ? Number(String(value).slice(0, 4)) : null;

export async function resolveMovieMetadata(input, env, { fetchImpl = fetch, log = console } = {}) {
  const { title, year, tmdbId, imdbId } = input;
  let metadata = { title: title || 'Filme', year: year || null, overview: '', source: null, posterUrl: null, posterSource: null, attribution: null };
  let knownTmdbId = tmdbId;
  let knownImdbId = imdbId;

  const tmdb = resolveTmdbAuth(env);
  if (tmdb.hasAuth) {
    const path = tmdbId ? 'movie/' + tmdbId : imdbId ? 'find/' + imdbId : 'search/movie';
    const url = new URL('https://api.themoviedb.org/3/' + path);
    url.searchParams.set('language', 'pt-BR');
    if (imdbId && !tmdbId) url.searchParams.set('external_source', 'imdb_id');
    if (!tmdbId && !imdbId) {
      url.searchParams.set('query', title);
      if (year) url.searchParams.set('year', String(year));
    }
    if (tmdb.apiKeyParam) url.searchParams.set('api_key', tmdb.apiKeyParam);
    const response = await fetchJson(url, tmdb.headers, fetchImpl);
    const movie = tmdbId ? response?.id && response : imdbId ? response?.movie_results?.[0] : response?.results?.find(candidate =>
      (!year || yearOf(candidate.release_date) === year) &&
      [candidate.title, candidate.original_title].some(name => normalizeTitleForMatch(name) === normalizeTitleForMatch(title)));
    if (movie) {
      knownTmdbId = movie.id;
      knownImdbId ||= movie.imdb_id;
      const poster = typeof movie.poster_path === 'string' && /^\/[\w-]+\.jpg$/i.test(movie.poster_path)
        ? 'https://image.tmdb.org/t/p/w500' + movie.poster_path : null;
      metadata = { title: text(movie.title, 200) || metadata.title, year: yearOf(movie.release_date) || year || null,
        overview: text(movie.overview, 4000), source: 'tmdb', posterUrl: poster,
        posterSource: poster ? 'tmdb' : null, attribution: TMDB_ATTRIBUTION };
      if (poster) return metadata;
    }
  }
  if (env.OMDB_API_KEY && (knownImdbId || title)) {
    const url = new URL('https://www.omdbapi.com/');
    url.searchParams.set('apikey', env.OMDB_API_KEY);
    url.searchParams.set('type', 'movie');
    if (knownImdbId) url.searchParams.set('i', knownImdbId);
    else {
      url.searchParams.set('t', title);
      if (year) url.searchParams.set('y', String(year));
    }
    const result = await fetchJson(url, {}, fetchImpl);
    if (result?.Response === 'True' && (!year || knownImdbId || yearOf(result.Year) === year)) {
      if (/^tt\d{7,12}$/.test(result.imdbID || '')) knownImdbId ||= result.imdbID;
      if (!metadata.source) metadata = { ...metadata, source: 'omdb', title: text(result.Title, 200) || metadata.title,
        year: yearOf(result.Year) || year || null, overview: result.Plot === 'N/A' ? '' : text(result.Plot, 4000) };
      const poster = trustedPoster(result.Poster, 'omdb');
      if (poster) return { ...metadata, posterUrl: poster, posterSource: 'omdb' };
    }
  }
  if (env.FANART_API_KEY && (knownTmdbId || knownImdbId)) {
    const url = new URL('https://webservice.fanart.tv/v3.2/movies/' + (knownTmdbId || knownImdbId));
    const result = await fetchJson(url, { 'api-key': env.FANART_API_KEY }, fetchImpl);
    const posters = Array.isArray(result?.movieposter) ? result.movieposter : [];
    const sorted = [...posters].sort((a, b) => Number(/^(pt|pt-br)$/i.test(b.lang)) - Number(/^(pt|pt-br)$/i.test(a.lang)));
    const poster = sorted.map(item => trustedPoster(item.url, 'fanart')).find(Boolean);
    if (poster) return { ...metadata, posterUrl: poster, posterSource: 'fanart' };
  }
  log.warn(JSON.stringify({ event: 'media_cover_placeholder', tmdbId: knownTmdbId || null }));
  return metadata;
}
