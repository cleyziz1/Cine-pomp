import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectMediaFileTracks } from '../src/frontend/utils/mediaTrackInspector.js';
import { apiInitMultipartUpload, apiUploadPart, apiCompleteMultipartUpload, buildFallbackAudioTracks } from '../src/frontend/mocks/apiMocks.js';

test('inspectMediaFileTracks detects MKV pt-BR and incompatible EAC3 codecs without WASM', async () => {
  const sampleHeader = new TextEncoder().encode('EBML...Tracks...por...A_EAC3...eng...A_AAC...');
  const fakeFile = {
    name: 'Filme.Teste.2025.mkv',
    size: sampleHeader.length,
    slice: (start, end) => ({
      arrayBuffer: async () => sampleHeader.slice(start, end).buffer
    })
  };
  const report = await inspectMediaFileTracks(fakeFile);
  assert.equal(report.container, 'mkv');
  assert.equal(report.hasPtBr, true);
  assert.equal(report.hasIncompatibleAudio, true);
  assert.ok(report.incompatibleCodecs.includes('EAC3'));
  assert.ok(report.warnings.some((w) => w.includes('incompatível')));
});

test('apiMocks multipart upload flow works cleanly in fallback mode', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  try {
    const init = await apiInitMultipartUpload({ fileName: 'demo.mp4', fileSize: 1024, chunkSize: 512, totalParts: 2 });
    assert.equal(init.ok, true);
    assert.equal(init.mocked, true);
    const p1 = await apiUploadPart(init.uploadId, 1, new Blob(['abc']));
    assert.equal(p1.ok, true);
    const done = await apiCompleteMultipartUpload(init.uploadId, [{ partNumber: 1, etag: p1.etag }]);
    assert.equal(done.ok, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('buildFallbackAudioTracks detects pt-BR dubbing hints and marks non-pt films honestly', () => {
  const dub = buildFallbackAudioTracks({ title: 'Filme Exemplo Dublado' });
  assert.equal(dub.some((t) => t.language === 'pt-BR'), true);
  const orig = buildFallbackAudioTracks({ title: 'Foreign Film Original' });
  assert.equal(orig.some((t) => t.language === 'pt-BR'), false);
});

test('React + Vite frontend components and handoff docs exist', () => {
  const root = process.cwd();
  for (const rel of [
    'vite.config.mjs',
    'src/frontend/App.jsx',
    'src/frontend/components/Poster.jsx',
    'src/frontend/components/AudioTrackSelector.jsx',
    'src/frontend/components/ChunkedUploadModal.jsx',
    'src/frontend/components/SyncStatusBar.jsx',
    'docs/BACKEND_HANDOFF.md',
    'docs/FRONTEND_REQUESTS.md',
    'docs/DECISIONS.md'
  ]) {
    assert.equal(fs.existsSync(path.join(root, rel)), true, `${rel} must exist`);
  }
});
