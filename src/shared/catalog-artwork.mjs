export const PLACEHOLDER_POSTER = '/assets/movie-placeholder.svg';
export const TMDB_ATTRIBUTION = Object.freeze({
  text: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
  logoPage: 'https://www.themoviedb.org/about/logos-attribution'
});

export function catalogArtwork(movie) {
  const local = typeof movie.posterLocal === 'string' && /^\/posters\/[a-zA-Z0-9_/-]+\.jpg$/.test(movie.posterLocal)
    ? movie.posterLocal : null;
  const poster = typeof movie.poster === 'string' && !/^https?:\/\/placehold\.co\//i.test(movie.poster)
    ? movie.poster : '';
  const backdrop = typeof movie.backdrop === 'string' && !/^https?:\/\/placehold\.co\//i.test(movie.backdrop)
    ? movie.backdrop : '';
  const tmdb = /tmdb/i.test(movie.posterSource || '') ||
    poster.startsWith('https://image.tmdb.org/') || backdrop.startsWith('https://image.tmdb.org/');
  return { posterLocal: local, poster: (poster.startsWith('/media_cache/') && local ? local : poster) || local || PLACEHOLDER_POSTER, backdrop: backdrop || local || PLACEHOLDER_POSTER,
    placeholderPoster: PLACEHOLDER_POSTER, tmdbAttribution: tmdb ? TMDB_ATTRIBUTION : null };
}
