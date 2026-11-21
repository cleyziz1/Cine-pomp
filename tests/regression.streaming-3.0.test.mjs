import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCatalogAudiovisualAudit } from '../src/shared/audiovisual-audit.mjs';

const root = process.cwd();
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const workerJs = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
const baseCatalog = JSON.parse(fs.readFileSync(path.join(root, 'public/drive_catalog.json'), 'utf8'));
const baseRegistry = JSON.parse(fs.readFileSync(path.join(root, 'public/media_cache/registry.json'), 'utf8'));

test('Streaming 3.0 Catalog removes all visual 1..10 ranking overlays while keeping movie ordering', () => {
  assert.equal(appJs.includes('top10-rank-number'), false, 'public/app.js must not render top10-rank-number');
  assert.equal(appJs.includes("style: 'top10'"), false, 'public/app.js must not emit style: top10');
  assert.equal(serverJs.includes("style: 'top10'"), false, 'server.js must not emit style: top10');
  assert.equal(workerJs.includes("style: 'top10'"), false, 'src/worker.js must not emit style: top10');
});

test('Streaming 3.0 Catalog hover preview uses real sprite scenes with debounce, IntersectionObserver, and reduced-motion guard', () => {
  assert.ok(appJs.includes('CARD_HOVER_DELAY_MS'), 'Hover intent debounce must be configured');
  assert.ok(appJs.includes('card-scene-preview'), 'Card real scene preview container must be rendered');
  assert.ok(appJs.includes('cardPreviewIntersectionObserver'), 'Offscreen preview auto-stop must use IntersectionObserver');
  assert.ok(appJs.includes('prefers-reduced-motion: reduce'), 'Reduced motion preference must be respected');
  assert.ok(appJs.includes('navigator.connection.saveData'), 'Save-Data preference must be respected');
  assert.ok(appJs.includes('card-quick-play-btn'), 'Quick play button must be present on hover');
});

test('Streaming 3.0 Player includes buffering bar, progress fill, and post-seek audio recovery watchdog', () => {
  assert.ok(indexHtml.includes('id="nativeBufferBar"'), 'Player must include #nativeBufferBar');
  assert.ok(indexHtml.includes('id="nativeProgressFill"'), 'Player must include #nativeProgressFill');
  assert.ok(appJs.includes('schedulePostSeekAudioVerification'), 'Post-seek audio watchdog must exist');
  assert.ok(appJs.includes('compatSidecarWaitingSince'), 'Waiting deadlock timeout guard must exist');
  assert.ok(appJs.includes('compatSidecarFallbackToNative'), 'Dual-audio MKV native AAC fallback must exist');
  assert.ok(appJs.includes('reloadLiveSidecarAtPosition'), 'Localhost live FFmpeg seek reload must exist');
  assert.ok(appJs.includes("seekPreviewTooltip.setAttribute('aria-hidden', 'false')"), 'Tooltip aria-hidden must toggle');
});

test('Streaming 3.0 Audiovisual Audit explicitly classifies "Falha de áudio após seek"', () => {
  const report = runCatalogAudiovisualAudit(baseCatalog.movies, baseRegistry.files, {});
  assert.equal(typeof report.summary.seekAudioFailures, 'number');
  assert.equal(report.summary.seekAudioFailures, 5);

  const seekFailures = report.items.filter((i) => i.seekAudioFailure);
  assert.equal(seekFailures.length, 5);
  for (const item of seekFailures) {
    assert.equal(item.seekAudioStatus, 'Falha de áudio após seek');
    assert.ok(item.classifications.includes('Falha de áudio após seek'));
  }

  // Filmes com HLS 100% completo devem estar OK após seek
  const civilWar = report.items.find((i) => i.fileId === '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN');
  assert.ok(civilWar);
  assert.equal(civilWar.seekAudioFailure, false);
  assert.ok(civilWar.seekAudioStatus.includes('HLS AAC-LC 100%'));

  // Dual-Audio MKV com fallback AAC EN 100% deve estar OK após seek
  const moana = report.items.find((i) => i.fileId === '1e3h6g223C6u4kF5o8a5V-8P1201g3q1m');
  if (moana) {
    assert.equal(moana.seekAudioFailure, false);
  }
});
