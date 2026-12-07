import test from 'node:test';
import assert from 'node:assert/strict';
import { fillLockedMovieMetadata, needsLockedMetadata } from '../src/shared/catalog-tmdb.mjs';

const key = { TMDB_READ_ACCESS_TOKEN: 'eyJtest' };
const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const hercules = {
  id: 'drive_x', driveFileId: 'x', title: 'Hercules', year: '1997', tmdbId: 11970, posterLocked: true, manualOverride: true,
  poster: '/api/catalog/artwork/x/poster', backdrop: '/media_cache/x/poster_fallback.jpg',
  overview: 'Filme disponível no catálogo POMPEIA (Hercules).', genres: [], fileName: 'Hercules.1997.1080p.mkv'
};

test('só completa filmes travados com sinopse provisória', () => {
  assert.equal(needsLockedMetadata(hercules), true);
  assert.equal(needsLockedMetadata({ ...hercules, posterLocked: false, manualOverride: false }), false);
  assert.equal(needsLockedMetadata({ ...hercules, overview: 'Sinopse escrita pelo admin.' }), false);
  assert.equal(needsLockedMetadata({ ...hercules, tmdbRatingCheckedAt: '2026-12-01' }), false);
});

test('preenche sinopse, gêneros, nota e fundo sem mudar título nem capa', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(String(url));
    return json({ id: 11970, title: 'Hércules', overview: 'Filho de Zeus...', vote_average: 7.5, vote_count: 9000,
      genres: [{ id: 16 }, { id: 10751 }], runtime: 93, release_date: '1997-06-13', original_language: 'en',
      original_title: 'Hercules', backdrop_path: '/b.jpg' });
  };
  const next = await fillLockedMovieMetadata(hercules, key, fetchImpl, '2026-12-07T00:00:00Z');
  assert.match(urls[0], /\/movie\/11970\?/);
  assert.equal(next.title, 'Hercules');
  assert.equal(next.poster, hercules.poster);
  assert.equal(next.posterLocked, true);
  assert.equal(next.overview, 'Filho de Zeus...');
  assert.equal(next.backdrop, 'https://image.tmdb.org/t/p/w1280/b.jpg');
  assert.ok(next.genres.length > 0);
  assert.equal(next.tmdbRatingCheckedAt, '2026-12-07T00:00:00Z');
  assert.equal(next.runtimeMinutes, 93);
});

test('sem tmdbId, procura pelo título e tenta sem o " 1" final', async () => {
  const fetchImpl = async url => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/search/movie')) {
      return json({ results: u.searchParams.get('query') === 'Carros'
        ? [{ id: 920, title: 'Carros', original_title: 'Cars', release_date: '2006-06-08', vote_count: 15000, genre_ids: [16] }]
        : [] });
    }
    if (u.pathname.endsWith('/movie/920')) return json({ id: 920, title: 'Carros', overview: 'Relâmpago McQueen...', genres: [{ id: 16 }], release_date: '2006-06-08' });
    return json({ results: [] });
  };
  const carros = { ...hercules, title: 'Carros 1', year: '2006', tmdbId: null, fileName: 'Carros 1 (2006) 1080p Dublado JohnL.mp4',
    overview: 'Filme disponível no catálogo POMPEIA (Carros 1 JohnL).' };
  const next = await fillLockedMovieMetadata(carros, key, fetchImpl);
  assert.equal(next?.tmdbId, 920);
  assert.equal(next.title, 'Carros 1');
  assert.equal(next.overview, 'Relâmpago McQueen...');
});

test('não muda nada quando o TMDB não acha o filme', async () => {
  const fetchImpl = async () => json({ results: [] });
  assert.equal(await fillLockedMovieMetadata({ ...hercules, tmdbId: null, title: 'Zzzz' }, key, fetchImpl), null);
});
