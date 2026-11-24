import assert from 'node:assert/strict';
import test from 'node:test';
import { preparedMediaUrl, readPreparedMedia } from '../src/shared/prepared-media.mjs';
import { fetchDriveMedia, matchesDriveRange } from '../src/shared/drive-media.mjs';
import { catalogArtwork } from '../src/shared/catalog-artwork.mjs';

test('R2 media supports range, conditional requests and validates the registered object key', async () => {
  const id = 'source_drivemovie_12345';
  const src = new TextEncoder().encode('abcdef');
  const bucket = {
    head: async () => ({ size: 6, etag: 'tag', httpEtag: '"tag"' }),
    get: async (_key, options) => ({
      body: new Response(options.range ? src.slice(options.range.offset, options.range.offset + options.range.length) : src).body
    })
  };
  const media = init => readPreparedMedia(bucket, 'test', new Request('https://fixture.invalid/', init));
  const got = await media({ headers: { Range: 'bytes=1-3' } });
  assert.equal(got.status, 206);
  assert.equal(got.headers.get('Content-Range'), 'bytes 1-3/6');
  assert.equal(await got.text(), 'bcd');
  assert.equal((await media({ headers: { Range: 'bytes=30-40' } })).status, 416);
  assert.equal((await media({ headers: { 'If-None-Match': '"tag"' } })).status, 304);
  assert.equal((await media({ method: 'HEAD' })).headers.get('Content-Length'), '6');
  assert.equal(preparedMediaUrl({ driveFileId: id, mediaObjectKey: 'other-object' }), undefined);
  assert.equal(preparedMediaUrl({ driveFileId: id, mediaObjectKey: 'prepared/' + id + '.mp4' }), '/api/media/' + id);
});

test('Drive HTML block is retried and misaligned partial responses are rejected', async () => {
  let attempts = 0;
  const result = await fetchDriveMedia('https://fixture.invalid', {}, async () => {
    attempts += 1;
    return attempts === 1 ? new Response('<html>quota</html>', { headers: { 'Content-Type': 'text/html' } })
      : new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 0-2/6', 'Content-Length': '3' } });
  });
  assert.equal(attempts, 2);
  assert.equal(matchesDriveRange(result, 0, 2, 6), true);
  assert.equal(matchesDriveRange(result, 3, 5, 6), false);
});

test('posters preserve TMDB attribution and fall back to a local asset', () => {
  const local = '/posters/sample/w342-hash.jpg';
  assert.equal(catalogArtwork({ poster: 'https://placehold.co/400', posterLocal: local }).poster, local);
  assert.equal(catalogArtwork({}).poster, '/assets/movie-placeholder.svg');
  assert.ok(catalogArtwork({ poster: 'https://image.tmdb.org/t/p/w342/example.jpg' }).tmdbAttribution.text.includes('TMDB'));
});
