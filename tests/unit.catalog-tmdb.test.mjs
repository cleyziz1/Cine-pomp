import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCatalogTmdb, lookupCatalogTmdb, tmdbVote } from '../src/shared/catalog-tmdb.mjs';
import { newMovieGenres } from '../src/shared/genre-catalog.mjs';

test('voting precision, absence and an explicit zero with votes', () => {
  assert.equal(tmdbVote({ vote_average: 7.36, vote_count: 12 }), '7.4');
  assert.equal(tmdbVote({ vote_average: 0, vote_count: 0 }), null);
  assert.equal(tmdbVote({ vote_average: 0, vote_count: 1 }), '0.0');
  assert.equal(tmdbVote({ vote_average: 18, vote_count: 1 }), null);
});

test('catalog lookup checks year and title ahead of result order and retains all TMDB genres', async () => {
  const matching = { id: 22, title: 'Filme Verificado', release_date: '2019-06-01', genre_ids: [12, 16, 10751, 35] };
  const fetchImpl = async input => {
    const url = new URL(input);
    if (url.pathname === '/3/search/movie') {
      assert.equal(url.searchParams.get('query'), 'Filme Verificado');
      assert.equal(url.searchParams.get('year') ?? '2019', '2019');
      return Response.json({ results: [{ ...matching, id: 11, release_date: '1987-01-01' }, matching] });
    }
    assert.equal(url.pathname, '/3/movie/22');
    return Response.json({ ...matching, vote_average: 7.36, vote_count: 10 });
  };
  const result = await lookupCatalogTmdb({ fileName: 'Filme_Verificado.2019.1080p.BluRay.Dublado.mp4', title: 'Filme Verificado' },
    { apiKey: 'fixture' }, fetchImpl);
  assert.equal(result.rating, '7.4');
  assert.deepEqual(result.genres, ['Aventura', 'Animação', 'Família', 'Comédia']);
  assert.deepEqual(newMovieGenres({ genres: [], genresLocked: false }), {});
  const edited = applyCatalogTmdb({ rating: '8.0', posterLocked: true, poster: '/capa-personalizada.jpg',
    genresSource: 'legacy' }, result, '2026-11-26');
  assert.equal(edited.poster, '/capa-personalizada.jpg');
  assert.equal(edited.rating, '7.4');
  assert.deepEqual(edited.genres, result.genres);
});

test('broken backdrops (ffmpeg frame / repeated poster) are repaired from TMDB once', async () => {
  const { hasBrokenBackdrop, needsBackdropRepair, fillMovieBackdrop } = await import('../src/shared/catalog-tmdb.mjs');
  const broken = { id: 'a', tmdbId: 870360, poster: '/api/catalog/artwork/x/poster', backdrop: '/media_cache/x/poster_fallback.jpg' };
  const samePoster = { id: 'b', tmdbId: 72720, poster: 'https://image.tmdb.org/t/p/w500/h.jpg', backdrop: 'https://image.tmdb.org/t/p/w500/h.jpg' };
  const fine = { id: 'c', tmdbId: 1, poster: 'p', backdrop: 'https://image.tmdb.org/t/p/w1280/ok.jpg' };
  assert.equal(hasBrokenBackdrop(broken), true);
  assert.equal(hasBrokenBackdrop(samePoster), true);
  assert.equal(needsBackdropRepair(fine), false);
  assert.equal(needsBackdropRepair({ ...broken, tmdbId: null }), false);
  const fetchImpl = async () => new Response(JSON.stringify({ id: 870360, backdrop_path: '/scene.jpg' }), { status: 200, headers: { 'content-type': 'application/json' } });
  const patch = await fillMovieBackdrop(broken, 'key123', fetchImpl, 'now');
  assert.deepEqual(patch, { backdrop: 'https://image.tmdb.org/t/p/w1280/scene.jpg', backdropCheckedAt: 'now' });
  assert.equal(needsBackdropRepair({ ...broken, ...patch }), false);
  const none = await fillMovieBackdrop(samePoster, 'key123', async () => new Response('{"id":1,"backdrop_path":null}', { status: 200 }), 'now');
  assert.equal(none.backdrop, samePoster.backdrop);
  assert.equal(needsBackdropRepair({ ...samePoster, ...none }), false, 'não pergunta de novo a cada cron');
});
