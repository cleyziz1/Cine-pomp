import { lookupCatalogTmdb } from './catalog-tmdb.mjs';
import { tmdbFetchJson } from './tmdb-catalog-engine.mjs';

const languages = ['pt', 'en', null];
const videoId = /^[A-Za-z0-9_-]{11}$/;

export async function lookupMovieTrailer(movie, auth, fetchImpl = fetch) {
  const pacedFetch = async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 250));
    return fetchImpl(...args);
  };
  const input = movie.metadataSource === 'pending_review' && !movie.releaseDate
    ? { ...movie, year: '' } : movie;
  const manual = movie.trailerManualIdentity || movie.metadataSource === 'tmdb_manual';
  const match = manual && Number.isSafeInteger(movie.tmdbId) && movie.tmdbId > 0
    ? { tmdbId: movie.tmdbId, mediaType: movie.mediaType || 'movie' }
    : await lookupCatalogTmdb(input, auth, pacedFetch, { requireUnambiguous: true });
  let videos = [];
  if (match.tmdbId && match.mediaType === 'movie') {
    const data = await tmdbFetchJson('/movie/' + match.tmdbId + '/videos', {
      language: 'pt-BR', include_video_language: 'pt,en,null'
    }, auth, { fetchImpl: pacedFetch });
    if (!Array.isArray(data.results)) throw new Error('invalid_tmdb_videos');
    videos = data.results;
  }
  return { tmdbId: match.tmdbId ?? null, ...selectMovieTrailer(videos) };
}

export function selectMovieTrailer(results) {
  const eligible = results.filter(v => v.site === 'YouTube' && videoId.test(v.key || '') &&
    ['Trailer', 'Teaser'].includes(v.type) && languages.includes(v.iso_639_1));
  const rank = v => (v.type === 'Trailer' ? 0 : 10) + (v.official ? 0 : 3) + languages.indexOf(v.iso_639_1);
  const videos = eligible.sort((a, b) => rank(a) - rank(b) || Number(b.iso_3166_1 === 'BR') - Number(a.iso_3166_1 === 'BR'));
  const keys = [...new Set(videos.map(v => v.key))].slice(0, 3);
  return { trailer_key: keys[0] ?? null,
    trailer_alternatives: keys.slice(1), language: videos[0]?.iso_639_1 || null };
}
