import assert from 'node:assert/strict';
import test from 'node:test';
import { CINE_POSTER, applyDueCatalogCoverJobs, queueCatalogCover } from '../src/shared/catalog-cover-jobs.mjs';

const movie = { id: 'clip', driveFileId: 'TEST_COVER_CLIP_001', title: 'Filme de teste', year: '2025', tmdbId: 321 };
const initial = queueCatalogCover(movie, { size: 2048, modifiedTime: '2026-11-25' }, 10);
const tmdbKey = 'fixture-token-for-tmdb-12345';
const details = { id: 321, title: movie.title, original_title: movie.title, release_date: '2025-01-01',
  images: { posters: [{ iso_639_1: 'pt', file_path: '/fixture.jpg' }] } };

test('queues a stable placeholder once and preserves a manually locked poster', async () => {
  assert.equal(initial.poster, CINE_POSTER);
  assert.equal(queueCatalogCover(initial, {}, 11), initial);
  assert.notEqual(queueCatalogCover(initial, { size: 4000 }, 12).coverJob.version, initial.coverJob.version);
  const locked = { ...initial, poster: 'https://editor.invalid/manual.jpg', posterLocked: true };
  assert.equal(queueCatalogCover(locked, {}, 12), locked);
  assert.equal((await applyDueCatalogCoverJobs([locked], { tmdbKey, now: 15 })).size, 0);
});

test('confirmed id is fetched directly and a validated image becomes the poster', async () => {
  const calls = [];
  const result = await applyDueCatalogCoverJobs([initial], { tmdbKey, now: 20, fetchImpl: async (url, init) => {
    const parsed = new URL(url);
    calls.push({ origin: parsed.origin, path: parsed.pathname });
    if (parsed.hostname === 'api.themoviedb.org') return Response.json(details);
    assert.equal(init.method, 'HEAD');
    return new Response(null, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '12345' } });
  } });
  assert.deepEqual(calls.map(call => call.path), ['/3/movie/321', '/t/p/w500/fixture.jpg']);
  assert.equal(result.get(movie.id).movie.coverJob.state, 'found');
  assert.equal(result.get(movie.id).movie.poster, 'https://image.tmdb.org/t/p/w500/fixture.jpg');
});

test('handles missing credentials and image failures without replacing the placeholder', async () => {
  const unavailable = await applyDueCatalogCoverJobs([initial], { now: 20 });
  assert.equal(unavailable.get(movie.id).movie.coverJob.code, 'credential_missing');
  const retry = await applyDueCatalogCoverJobs([unavailable.get(movie.id).movie], { tmdbKey, now: 30, fetchImpl: async (url) =>
    new URL(url).hostname === 'api.themoviedb.org' ? Response.json(details) : new Response(null, { status: 429 }) });
  const queued = retry.get(movie.id).movie;
  assert.equal(queued.coverJob.code, 'rate_limited');
  assert.equal(queued.coverJob.nextAt, 60_030);
  assert.equal(queued.poster, CINE_POSTER);
  assert.equal((await applyDueCatalogCoverJobs([queued], { tmdbKey, now: 31 })).size, 0);
  const broken = await applyDueCatalogCoverJobs([initial], { tmdbKey, now: 20, fetchImpl: async (url) =>
    new URL(url).hostname === 'api.themoviedb.org' ? Response.json(details) : new Response(null, {
      headers: { 'Content-Type': 'text/html', 'Content-Length': '100' }
    }) });
  assert.equal(broken.get(movie.id).movie.coverJob.state, 'review');
  assert.equal(broken.get(movie.id).movie.poster, CINE_POSTER);
});
