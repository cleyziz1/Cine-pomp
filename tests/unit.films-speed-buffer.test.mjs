import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { compactCatalogArtwork } from '../src/shared/catalog-artwork.mjs';

const appJs = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('capas embutidas ganham URL versionada pelo conteúdo (cache longo sem servir capa velha)', () => {
  const base = { driveFileId: 'FILE_1', poster: 'data:image/jpeg;base64,/9j/AAAA' };
  const a = compactCatalogArtwork(base).poster;
  const b = compactCatalogArtwork({ ...base, poster: 'data:image/jpeg;base64,/9j/BBBBCC' }).poster;
  assert.match(a, /^\/api\/catalog\/artwork\/FILE_1\/poster\?v=[0-9a-z]+$/);
  assert.notEqual(a, b);
  assert.equal(compactCatalogArtwork(base).poster, a, 'mesmo conteúdo, mesma URL');
});

test('catálogo de Filmes começa a baixar no <head> e é reaproveitado pelo app', () => {
  assert.ok(indexHtml.includes('window.__cpCatalogPrefetch = fetch('));
  assert.ok(indexHtml.includes('<link rel="preconnect" href="https://image.tmdb.org">'));
  assert.ok(appJs.includes('window.__cpCatalogPrefetch = null;'));
  assert.ok(appJs.includes("const CATALOG_SNAPSHOT_KEY = 'cine_pompeia_catalog_snapshot_v1';"));
});

test('player principal pede blocos de 32 MB só para o stream do Drive na mesma origem', () => {
  const start = appJs.indexOf('  const MAIN_PLAYER_STREAM_CHUNK_MB');
  const end = appJs.indexOf('  function loadUrlIntoCustomPlayer(');
  const ctx = { window: { location: { origin: 'https://cine.test' } }, URL };
  vm.runInNewContext(appJs.slice(start, end) + '\nthis.fn = withMainPlayerStreamChunk;', ctx);
  assert.equal(ctx.fn('/api/videos/abc_1/stream'), '/api/videos/abc_1/stream?chunkMB=32');
  assert.equal(ctx.fn('/api/gdrive/stream/abc_1'), '/api/gdrive/stream/abc_1?chunkMB=32');
  assert.equal(ctx.fn('/api/videos/abc_1/stream?chunkMB=4'), '/api/videos/abc_1/stream?chunkMB=4');
  assert.equal(ctx.fn('/media_cache/abc/compat.mp4'), '/media_cache/abc/compat.mp4');
  assert.equal(ctx.fn('https://other.example/api/videos/abc/stream'), 'https://other.example/api/videos/abc/stream');
});
