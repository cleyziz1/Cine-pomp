import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../src/worker.js';

const root = process.cwd();
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

const SPA_HTML = '<!doctype html><html><body>SPA FALLBACK</body></html>';

function makeSpaAssets(existing = {}) {
  return {
    async fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (pathname === '/drive_catalog.json') {
        return new Response(JSON.stringify({ movies: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (pathname === '/media_cache/registry.json') {
        return new Response(JSON.stringify({ files: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (existing[pathname]) {
        return new Response(existing[pathname].body, {
          status: 200,
          headers: { 'Content-Type': existing[pathname].type }
        });
      }
      // Reproduz not_found_handling: "single-page-application" do wrangler.jsonc.
      return new Response(SPA_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }
  };
}

test('Movie detail modal removes the Baixar button while preserving Watch/Admin actions and Claude motion assets', () => {
  assert.equal(indexHtml.includes('downloadDriveMovieBtn'), false, 'public/index.html must not render #downloadDriveMovieBtn');
  assert.equal(indexHtml.includes('↓ Baixar'), false, 'public/index.html must not render ↓ Baixar label');
  assert.equal(appJs.includes('downloadDriveMovieBtn'), false, 'public/app.js must not wire #downloadDriveMovieBtn');

  assert.ok(indexHtml.includes('id="playDriveMovieNowBtn"'), 'Assistir Agora button must stay present');
  assert.ok(indexHtml.includes('id="editDriveMovieBtn"'), 'Admin edit button must stay present');
  assert.ok(indexHtml.includes('id="deleteDriveMovieBtn"'), 'Admin delete button must stay present');
  assert.ok(indexHtml.includes('/motion/cine-motion.js'), 'Claude motion integration must remain intact');
});

test('Worker thumbnail endpoints never serve SPA HTML as JSON, VTT, or fake image/jpeg when media_cache is missing', async () => {
  const newMovieId = '1NewUploadedDriveMovieId12345';
  const env = { ENVIRONMENT: 'production', ASSETS: makeSpaAssets() };

  const metaRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${newMovieId}/thumbnails/meta`),
    env,
    {}
  );
  assert.equal(metaRes.status, 200, 'missing meta.json must not crash with 500');
  assert.match(metaRes.headers.get('content-type') || '', /application\/json/i);
  const metaBody = await metaRes.json();
  assert.equal(metaBody.available, false);
  assert.equal(metaBody.spriteUrl, null);
  assert.equal(metaBody.thumb0Url, null);
  assert.equal(metaBody.clientCaptureSupported, true);

  const vttRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${newMovieId}/thumbnails.vtt`),
    env,
    {}
  );
  assert.equal(vttRes.status, 200);
  assert.match(vttRes.headers.get('content-type') || '', /text\/vtt/i);
  const vttText = await vttRes.text();
  assert.ok(vttText.startsWith('WEBVTT'), 'missing thumbnails.vtt must return valid empty WEBVTT');
  assert.doesNotMatch(vttText, /SPA FALLBACK|<!doctype/i);

  const frameRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${newMovieId}/thumbnails/frame?t=1680`),
    env,
    {}
  );
  assert.equal(frameRes.status, 404, 'missing thumb_0.jpg must return 404 instead of HTML as image/jpeg');
  assert.doesNotMatch(frameRes.headers.get('content-type') || '', /^image\//i);
  const frameErr = await frameRes.json();
  assert.ok(frameErr.error);
});

test('Worker thumbnail endpoints still serve real cached meta.json, thumbnails.vtt, and thumb_0.jpg and reject invalid IDs', async () => {
  const cachedId = '1CachedMovieDriveId0123456789';
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const env = {
    ENVIRONMENT: 'production',
    ASSETS: makeSpaAssets({
      [`/media_cache/${cachedId}/meta.json`]: {
        body: JSON.stringify({
          available: true,
          fileId: cachedId,
          duration: 5000,
          interval: 10,
          intervalSeconds: 10,
          spriteUrl: `/media_cache/${cachedId}/sprite.jpg`
        }),
        type: 'application/json'
      },
      [`/media_cache/${cachedId}/thumbnails.vtt`]: {
        body: `WEBVTT\n\n00:00:00.000 --> 00:00:10.000\n/media_cache/${cachedId}/sprite.jpg#xywh=0,0,160,90\n`,
        type: 'text/vtt; charset=utf-8'
      },
      [`/media_cache/${cachedId}/thumb_0.jpg`]: {
        body: jpegBytes,
        type: 'image/jpeg'
      }
    })
  };

  const metaRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${cachedId}/thumbnails/meta`),
    env,
    {}
  );
  assert.equal(metaRes.status, 200);
  const metaBody = await metaRes.json();
  assert.equal(metaBody.available, true);
  assert.equal(metaBody.spriteUrl, `/media_cache/${cachedId}/sprite.jpg`);

  const vttRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${cachedId}/thumbnails.vtt`),
    env,
    {}
  );
  assert.equal(vttRes.status, 200);
  assert.match(await vttRes.text(), /sprite\.jpg#xywh=0,0,160,90/);

  const frameRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${cachedId}/thumbnails/frame?t=10`),
    env,
    {}
  );
  assert.equal(frameRes.status, 200);
  assert.equal(frameRes.headers.get('content-type'), 'image/jpeg');
  const buf = new Uint8Array(await frameRes.arrayBuffer());
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);

  for (const suffix of ['/thumbnails/meta', '/thumbnails.vtt', '/thumbnails/frame']) {
    const badRes = await worker.fetch(
      new Request(`https://cine-pomp.workers.dev/api/videos/short${suffix}`),
      env,
      {}
    );
    assert.equal(badRes.status, 400, `invalid ID on ${suffix} must return 400`);
  }
});

test('Worker handleStream respects bounded chunkMB query param for lightweight preview range requests', async (t) => {
  const fileId = '1ChunkPreviewMovieId123456789';
  const totalSize = 100 * 1024 * 1024;
  const upstreamRanges = [];

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const s = String(url);
    const headers = init.headers || {};
    const range = headers.Range || headers.range || '';
    if (s.includes('drive.usercontent.google.com') && range === 'bytes=0-0') {
      return new Response(new Uint8Array([0]), {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes 0-0/${totalSize}`,
          'Content-Length': '1'
        }
      });
    }
    if (s.includes('drive.usercontent.google.com')) {
      upstreamRanges.push(range);
      const m = range.match(/^bytes=(\d+)-(\d+)$/);
      const start = Number(m[1]);
      const end = Number(m[2]);
      return new Response(new Uint8Array(16), {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': String(end - start + 1)
        }
      });
    }
    return new Response('Not Found', { status: 404 });
  });

  const env = { ENVIRONMENT: 'production', ASSETS: makeSpaAssets() };

  const previewRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${fileId}/stream?chunkMB=2`, {
      headers: { Range: 'bytes=0-' }
    }),
    env,
    {}
  );
  assert.equal(previewRes.status, 206);
  assert.equal(upstreamRanges[0], `bytes=0-${2 * 1024 * 1024 - 1}`);

  const clampedRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${fileId}/stream?chunkMB=99`, {
      headers: { Range: 'bytes=0-' }
    }),
    env,
    {}
  );
  assert.equal(clampedRes.status, 206);
  assert.equal(upstreamRanges[1], `bytes=0-${64 * 1024 * 1024 - 1}`, 'chunkMB must stay capped at 64 MB');
});

test('Frontend seek preview validates images, binds error fallback, and supports client-side video frame capture', () => {
  assert.ok(appJs.includes("seekPreviewImg.addEventListener('error'"), 'seekPreviewImg must guard against broken image display');
  assert.ok(appJs.includes('function verifyImageUrl('), 'Fetched fallback thumbnails must be decoded before reveal');
  assert.ok(appJs.includes("contentType.startsWith('image/')"), 'Fetched fallback thumbnails must require image/* content-type');
  assert.ok(appJs.includes('function ensureSeekPreviewVideoLoaded('), 'Client-side hidden video scrubber must exist');
  assert.ok(appJs.includes('function seekAndCapturePreviewFrame('), 'Client-side exact timestamp frame capture must exist');
  assert.ok(appJs.includes('function drawVideoFrameToDataUrl('), 'Canvas frame capture helper must exist');
  assert.ok(appJs.includes("parsed.searchParams.set('chunkMB', '4')"), 'Preview scrubber must request bounded 4 MB stream chunks for MKV clusters');
  assert.ok(appJs.includes("videoEl.preload = 'auto'"), 'Preview scrubber must lift Chromium 128 KB metadata cap during active seeks');
  assert.ok(appJs.includes('function resetSeekPreviewCaptureState('), 'Preview scrubber must clean up on movie change/stop');
  assert.ok(appJs.includes('function scheduleSeekPreviewPrewarm('), 'Preview video metadata must pre-warm in background after movie loads');
  assert.ok(appJs.includes('function canCaptureHoverPreview('), 'Active hover preview must not deadlock on transient buffering');
  assert.ok(appJs.includes('function findNearestCachedPreviewFrame('), 'Nearby cached frame lookup should avoid placeholder flashes');
  assert.ok(appJs.includes('const SEEK_PREVIEW_LOAD_TIMEOUT_MS = 25000'), 'Metadata timeout must tolerate large 2-4 GB MKV files over Drive');
  assert.ok(appJs.includes('const SEEK_PREVIEW_SEEK_TIMEOUT_MS = 12000'), 'Seek timeout must tolerate high-bitrate Drive keyframes');
  assert.ok(appJs.includes("seekPreviewTooltip.setAttribute('aria-hidden', 'false')"), 'Tooltip aria-hidden contract preserved');
});

test('Seek preview never stays stuck on "Carregando cena..." and captures even when the player uses HLS/blob/other origin', () => {
  assert.ok(appJs.includes('const SEEK_PREVIEW_WATCHDOG_MS'), 'Preview must have a watchdog that replaces the loading text');
  assert.ok(appJs.includes('function showSeekPreviewFallback('), 'Preview must fall back to sprite tile, nearest frame or time only');
  assert.ok(appJs.includes('armSeekPreviewWatchdog(fileId)'), 'Loading placeholder must arm the watchdog');
  assert.ok(appJs.includes('return directStream;'), 'Preview must fall back to the same-origin Drive stream for HLS/blob/cross-origin players');
  assert.ok(!/function canCaptureHoverPreview\(\)\s*\{[^}]*nativeVideo\.seeking/.test(appJs), 'Hover capture must not wait for the main player to stop seeking');
});
