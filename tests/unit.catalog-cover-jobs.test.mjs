import assert from 'node:assert/strict';
import test from 'node:test';
import { CINE_POSTER, applyDueCatalogCoverJobs, coverCounts, downloadVerifiedCover, publicCoverFields,
  queueCatalogCover, queueDailyCoverRepairs, storeVerifiedCover } from '../src/shared/catalog-cover-jobs.mjs';

const movie = { id: 'clip', driveFileId: 'TEST_COVER_CLIP_001', title: 'Filme de teste', year: '2025', tmdbId: 321 };
const initial = queueCatalogCover(movie, { size: 2048, modifiedTime: '2026-11-25' }, 10);
const tmdbKey = 'fixture-token-for-tmdb-12345';
const details = { id: 321, title: movie.title, original_title: movie.title, release_date: '2025-01-01',
  images: { posters: [{ iso_639_1: 'pt', file_path: '/fixture.jpg' }] } };

function fixtureImage() {
  const bytes = new Uint8Array(1100);
  bytes.set([255, 216, 255]);
  return new Response(bytes, { headers: { 'content-type': 'image/jpeg' } });
}

test('queues a stable placeholder once and preserves a manually locked poster', async () => {
  assert.equal(initial.poster, '');
  assert.equal(initial.posterFallbackUrl, CINE_POSTER);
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
    assert.equal(init.redirect, 'manual');
    return fixtureImage();

  } });
  assert.deepEqual(calls.map(call => call.path), ['/3/movie/321', '/t/p/w500/fixture.jpg']);
  assert.equal(result.get(movie.id).movie.coverJob.state, 'found');
  assert.equal(result.get(movie.id).movie.poster, 'https://image.tmdb.org/t/p/w500/fixture.jpg');
  assert.equal(result.get(movie.id).movie.posterStatus, 'ok');
});

test('handles missing credentials and image failures without replacing the placeholder', async () => {
  const unavailable = await applyDueCatalogCoverJobs([initial], { now: 20 });
  assert.equal(unavailable.get(movie.id).movie.coverJob.code, 'credential_missing');
  const retry = await applyDueCatalogCoverJobs([unavailable.get(movie.id).movie], { tmdbKey, now: 30, fetchImpl: async (url) =>
    new URL(url).hostname === 'api.themoviedb.org' ? Response.json(details) : new Response(null, { status: 429 }) });
  const queued = retry.get(movie.id).movie;
  assert.equal(queued.coverJob.code, 'rate_limited');
  assert.equal(queued.coverJob.nextAt, 120_030);
  assert.equal(queued.poster, '');
  assert.equal((await applyDueCatalogCoverJobs([queued], { tmdbKey, now: 31 })).size, 0);
  const broken = await applyDueCatalogCoverJobs([initial], { tmdbKey, now: 20, fetchImpl: async (url) =>
    new URL(url).hostname === 'api.themoviedb.org' ? Response.json(details) : new Response(null, {
      headers: { 'Content-Type': 'text/html', 'Content-Length': '100' }
    }) });
  assert.equal(broken.get(movie.id).movie.coverJob.state, 'review');
  assert.equal(broken.get(movie.id).movie.poster, '');
});

test('only verifies image bytes and keeps legacy placeholder or rating out of public results', async () => {
  const input = 'https://image.tmdb.org/t/p/w500/fixture.jpg';
  const spoofed = await downloadVerifiedCover(input, { fetchImpl: async () =>
    new Response('a'.repeat(2000), { headers: { 'content-type': 'image/jpeg' } }) });
  assert.equal(spoofed.code, 'image_unusable');
  const redirected = await downloadVerifiedCover(input, { fetchImpl: async () =>
    Response.redirect('https://invalid.example/poster.jpg') });
  assert.equal(redirected.code, 'image_origin_not_approved');
  const legacy = { ...movie, poster: '/media_cache/test/poster_fallback.jpg', posterSource: 'ffmpeg_frame_fallback',
    rating: '8.0', overview: 'Arquivo sincronizado', metadataSource: 'pending_review' };
  const fields = publicCoverFields(legacy);
  assert.equal(fields.poster, '');
  assert.equal(fields.rating, null);
  assert.equal(fields.overview, '');
  const edited = { ...legacy, customEdited: true };
  const daily = queueDailyCoverRepairs([legacy, edited], 1000);
  assert.equal(daily[0].coverJob.state, 'queued');
  assert.equal(daily[1], edited);
  assert.deepEqual(coverCounts(daily), { ok: 0, pending: 1, review: 0, missing: 1 });
});

test('stores content-addressed size variants and isolates the public Drive thumbnail for review', async () => {
  const saved = new Map();
  const savePoster = image => storeVerifiedCover((digest, value) => saved.set(digest, value.bytes), image);
  const jobs = await applyDueCatalogCoverJobs([initial], { tmdbKey, now: 20, savePoster,
    fetchImpl: async url => new URL(url).hostname === 'api.themoviedb.org' ? Response.json(details) : fixtureImage() });
  const matched = jobs.get(movie.id).movie;
  assert.match(matched.posterLocal, /^\/api\/posters\/[a-f0-9]{64}$/);
  assert.equal(matched.posterVariants.w342, matched.posterVariants.w500);
  assert.equal(saved.size, 1);
  const fallback = await applyDueCatalogCoverJobs([initial], { now: 20, savePoster, driveAllowed: true,
    fetchImpl: async url => {
      assert.equal(new URL(url).origin, 'https://drive.google.com');
      return fixtureImage();
    } });
  assert.equal(fallback.get(movie.id).movie.posterSource, 'drive_thumbnail');
  assert.equal(fallback.get(movie.id).movie.posterStatus, 'review');
});

test('OMDb fallback only stores an exact title and year from an allowed image host', async () => {
  const savePoster = async () => '/api/posters/test';
  const resolve = year => applyDueCatalogCoverJobs([initial], {
    now: 25, omdbKey: 'fixture', savePoster,
    fetchImpl: async url => {
      const host = new URL(url).hostname;
      if (host === 'www.omdbapi.com') return Response.json({
        Response: 'True', Year: year, Title: movie.title, Type: 'movie',
        Poster: 'https://m.media-amazon.com/images/fixture.jpg'
      });
      assert.equal(host, 'm.media-amazon.com');
      return fixtureImage();
    }
  });
  const exact = (await resolve('2025')).get(movie.id).movie;
  assert.equal(exact.posterSource, 'omdb');
  assert.equal(exact.needsReview, true);
  const incorrect = (await resolve('2024')).get(movie.id).movie;
  assert.equal(incorrect.poster, '');
});
