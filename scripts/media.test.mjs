import assert from 'node:assert/strict';
import test from 'node:test';
import { audioFromProbe, describeAudioTracks, recommendAudioTrack } from '../server/media-audio.mjs';
import { resolveMovieMetadata, trustedPoster } from '../server/media-metadata.mjs';
import { createMediaApi } from '../workers/media-api.mjs';
import { createMediaStorage } from '../workers/media-storage.mjs';
import worker from '../workers/index.mjs';

const quiet = { warn() {} };
const input = { title: 'Filme Exemplo', year: 2010 };

test('TMDB uses Brazilian Portuguese and returns persistent attribution', async () => {
  const result = await resolveMovieMetadata(input, { TMDB_READ_ACCESS_TOKEN: 'fixture' }, {
    log: quiet,
    async fetchImpl(url, opts) {
      assert.equal(url.searchParams.get('language'), 'pt-BR');
      assert.equal(opts.headers.Authorization, 'Bearer fixture');
      assert.equal(url.searchParams.has('api_key'), false);
      return Response.json({ results: [
        { id: 1, title: 'Outro', release_date: '2010-06-06', poster_path: '/incorrect.jpg' },
        { id: 2, title: 'Filme Exemplo', release_date: '2010-01-01', poster_path: '/cover.jpg', overview: 'Resumo' }
      ] });
    }
  });
  assert.equal(result.posterUrl, 'https://image.tmdb.org/t/p/w500/cover.jpg');
  assert.equal(result.attribution.provider, 'TMDB');
  assert.equal(result.overview, 'Resumo');
});

test('cover retries a transient rate limit, falls back to OMDb then Fanart and rejects arbitrary hosts', async () => {
  const seen = [];
  const result = await resolveMovieMetadata({ ...input, tmdbId: 12 },
    { TMDB_API_KEY: 'fixture', OMDB_API_KEY: 'fixture', FANART_API_KEY: 'fixture' }, {
      log: quiet,
      async fetchImpl(url, options) {
        assert.equal(options.redirect, 'error');
        seen.push(url.hostname);
        if (url.hostname === 'api.themoviedb.org') {
          return new Response(null, { status: 429, headers: { 'Retry-After': seen.length === 1 ? '0' : '60' } });
        }
        if (url.hostname === 'www.omdbapi.com') {
          return Response.json({ Response: 'True', Title: input.title, Year: '2010', Poster: 'http://localhost/poster.jpg' });
        }
        return Response.json({ movieposter: [
          { lang: 'en', url: 'https://assets.fanart.tv/en.jpg' }, { lang: 'pt', url: 'https://assets.fanart.tv/pt.jpg' }
        ] });
      }
    });
  assert.deepEqual(seen, ['api.themoviedb.org', 'api.themoviedb.org', 'www.omdbapi.com', 'webservice.fanart.tv']);
  assert.equal(result.posterUrl, 'https://assets.fanart.tv/pt.jpg');
  assert.equal(result.source, 'omdb');
  assert.equal(result.posterSource, 'fanart');
  assert.equal(trustedPoster('https://assets.fanart.tv.evil.invalid/x.jpg', 'fanart'), null);
  assert.equal((await resolveMovieMetadata(input, {}, { log: quiet })).posterUrl, null);
});

test('audio choice prefers proven pt-BR, preserves unknown languages and falls back to declared default', () => {
  const tracks = audioFromProbe({ streams: [
    { codec_type: 'video', codec_name: 'h264' },
    { codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'eng' }, disposition: { default: 1 } },
    { codec_type: 'audio', codec_name: 'ac3', channels: 6, tags: { language: 'por', title: 'Português (Brasil)' } },
    { codec_type: 'audio', codec_name: 'dts', channels: 6 }
  ] });
  assert.deepEqual(tracks.map(track => track.language), ['en', 'pt-BR', 'und']);
  assert.equal(recommendAudioTrack(tracks), 1);
  assert.equal(recommendAudioTrack(tracks.filter(track => track.language !== 'pt-BR')), 0);
  assert.equal(recommendAudioTrack(describeAudioTracks([])), null);
});

test('R2 signs a scoped upload-part URL with short expiry', async () => {
  const storage = createMediaStorage({
    MEDIA_R2_ACCOUNT_ID: 'abcdef0123456789abcdef0123456789', MEDIA_R2_BUCKET: 'private-test',
    MEDIA_R2_ACCESS_KEY_ID: 'test_key', MEDIA_R2_SECRET_ACCESS_KEY: 'test_signing_material'
  });
  const signed = new URL(await storage.partUrl('files/test.mp4', 'opaque-id', 2, 600));
  assert.equal(signed.pathname, '/private-test/files/test.mp4');
  assert.equal(signed.searchParams.get('uploadId'), 'opaque-id');
  assert.equal(signed.searchParams.get('partNumber'), '2');
  assert.equal(signed.searchParams.get('X-Amz-Expires'), '600');
  assert.ok(signed.searchParams.has('X-Amz-Signature'));
  assert.ok(!signed.toString().includes('test_signing_material'));
});

test('multipart resume, validation, Range, cover cache headers and existing Worker routing', async () => {
  const PART = 8388608;
  const firstTag = '"' + 'a'.repeat(32) + '"';
  const secondTag = '"' + 'b'.repeat(32) + '"';
  const objectTag = '"object-2"';
  const files = new Map();
  let storedParts = [];
  let activeHead = null;
  let completed = 0;
  let providerCalls = 0;
  const storage = {
    readJson: async key => files.get(key),
    writeJson: async (key, value) => files.set(key, structuredClone(value)),
    start: async () => 'upload-test',
    partUrl: async (_key, _id, number) => 'https://fixture.invalid/' + number,
    parts: async () => storedParts,
    head: async () => activeHead,
    complete: async key => { completed += 1; activeHead = { size: PART + 32, etag: objectTag,
      uploadId: key.slice(6, -4) }; return objectTag; },
    get: async (_key, range) => new Response(range === 'bytes=0-15' ? '....ftyp........' : 'abc', {
      status: range ? 206 : 200, headers: { 'Content-Range': 'bytes 0-2/' + (PART + 32), 'Content-Length': '3' }
    })
  };
  const app = createMediaApi({
    authorize: async request => request.headers.get('Authorization') === 'Bearer fixture',
    makeStorage: () => storage,
    resolveMetadata: async () => { providerCalls += 1; return { title: input.title, posterSource: null }; }
  });
  const request = async (path, body, headers = {}, method = body ? 'POST' : 'GET') => app(new Request('https://example.invalid' + path, {
    method, headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  }), {}, {});
  const base = '/api/v1/media/uploads';
  assert.equal((await request(base, {}, { Authorization: 'Bearer wrong' })).status, 403);
  assert.equal((await request(base, {}, { Origin: 'https://outside.invalid' })).status, 403);
  const init = await request(base, { ...input, size: PART + 32,
    audioTracks: [{ language: 'pt-BR', codec: 'aac', channels: 2, default: true }] });
  assert.equal(init.status, 201);
  const upload = await init.json();
  const path = base + '/' + upload.id;
  assert.equal(upload.partCount, 2);
  assert.equal((await (await request(path + '/parts', { numbers: [2] })).json()).parts[0].number, 2);
  assert.equal((await request(path + '/parts', { numbers: [3] })).status, 400);
  storedParts = [{ number: 1, size: PART, etag: firstTag }];
  assert.deepEqual((await (await request(path)).json()).parts, storedParts);
  const completion = { parts: [{ number: 1, etag: firstTag }, { number: 2, etag: secondTag }] };
  assert.equal((await request(path + '/complete', completion)).status, 409);
  storedParts.push({ number: 2, size: 32, etag: secondTag });
  const result = await request(path + '/complete', completion);
  assert.equal(result.status, 200);
  const movie = await result.json();
  assert.equal(movie.etag, objectTag);
  assert.notEqual(movie.assetUrl.split('/')[5], upload.id);
  await request(path + '/complete', completion);
  assert.equal(completed, 1);
  assert.equal(providerCalls, 1);
  assert.equal((await (await request(movie.audioTracksUrl)).json()).recommendedTrackIndex, 0);
  const ranged = await request(movie.assetUrl, undefined, { Range: 'bytes=0-2', Origin: 'https://cine-pomp.vercel.app' });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('Content-Type'), 'video/mp4');
  assert.equal(ranged.headers.get('Access-Control-Allow-Origin'), 'https://cine-pomp.vercel.app');
  assert.equal(await ranged.text(), 'abc');
  assert.equal((await request(movie.assetUrl, undefined, { Range: 'bytes=0-1,5-6' })).status, 416);
  const poster = await request(movie.coverUrl + '?size=w185');
  const etag = poster.headers.get('ETag');
  assert.equal(poster.headers.get('Content-Type'), 'image/svg+xml');
  assert.equal((await request(movie.coverUrl + '?size=w185', undefined, { 'If-None-Match': etag })).status, 304);
  assert.equal((await worker.fetch(new Request('https://fixture.invalid/api/health'), {}, {})).status, 200);
});
