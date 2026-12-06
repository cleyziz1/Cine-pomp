// Áudio em português: leitura das faixas MKV, máscara no stream, robô de conversão e entrega do .m4a.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseMkvTracks, planMkvAudio, patchMkvHeaderForPreferredAudio, detectMkvTrackLanguage } from '../src/shared/mkv-tracks.mjs';
import { patchEbmlHeaderForUnsupportedAudio } from '../src/shared/media-utils.mjs';
import {
  verifyAudioRobotToken, applyPreparedAudioToDiagnostics, handleAudioRobotUploadSession,
  handlePreparedAudioStream, findPreparedAudio, forgetPreparedAudio, _resetJwksCacheForTests, AUDIO_ROBOT_AUDIENCE
} from '../src/shared/prepared-audio.mjs';
import { planConversion, needsInspection, streamLanguage, shouldSkipByState } from '../scripts/audio-robot.mjs';
import { createDriveClient } from '../src/shared/drive-write.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(here, 'fixtures', 'mkv', `${name}.head.bin`)));
const FILE_ID = '1AayQ_w6esYnD4tUK2Fl32aORrXNjt06j';

// --- Faixas MKV reais (cabeçalhos gerados pelo FFmpeg) ------------------------

test('lê idioma e codec das faixas de um MKV DUAL real (PT AC-3 + EN AAC)', () => {
  const parsed = parseMkvTracks(fixture('pt_ac3_en_aac'));
  assert.equal(parsed.ok, true);
  const plan = planMkvAudio(parsed.tracks);
  assert.deepEqual(plan.audioTracks.map((t) => [t.language, t.codec, t.browserSupported]), [['pt', 'ac3', false], ['en', 'aac', true]]);
  assert.equal(plan.portugueseStatus, 'needs_conversion');
  assert.equal(plan.playingOrdinal, 1, 'até a conversão, toca a faixa compatível em vez de ficar mudo');
  assert.deepEqual(plan.maskedOrdinals, [0]);
});

test('português tocável em segundo lugar: esconde o inglês para o Chrome tocar PT', () => {
  for (const name of ['en_aac_pt_aac', 'en_opus_pt_opus']) {
    const input = fixture(name);
    const result = patchMkvHeaderForPreferredAudio(input);
    assert.equal(result.plan.portugueseStatus, 'native', name);
    assert.equal(result.plan.playingOrdinal, 1, name);
    assert.equal(result.bytes.byteLength, input.byteLength, 'offsets de Range preservados');
    const after = planMkvAudio(parseMkvTracks(result.bytes).tracks);
    assert.deepEqual(after.audioTracks.map((t) => t.language), ['pt'], 'só a faixa PT continua sendo áudio');
    assert.notStrictEqual(result.bytes, input, 'não altera o buffer original');
  }
});

test('patchEbmlHeaderForUnsupportedAudio usa o plano por idioma e mantém o fallback antigo', () => {
  const patched = patchEbmlHeaderForUnsupportedAudio(fixture('en_aac_pt_aac'));
  assert.deepEqual(planMkvAudio(parseMkvTracks(patched).tracks).audioTracks.map((t) => t.language), ['pt']);
  const allDolby = planMkvAudio(parseMkvTracks(patchEbmlHeaderForUnsupportedAudio(fixture('pt_eac3_en_eac3'))).tracks);
  assert.equal(allDolby.audioTracks.length, 0, 'faixas E-AC-3 continuam escondidas como antes');
});

test('idioma: tag ausente não vira inglês e o nome da faixa é considerado', () => {
  assert.equal(detectMkvTrackLanguage({ language: null, name: '' }).code, 'und');
  assert.equal(detectMkvTrackLanguage({ language: 'eng', name: 'Português - Dublado' }).code, 'pt-BR');
  assert.equal(detectMkvTrackLanguage({ language: 'por', name: 'PT-BR 5.1' }).code, 'pt-BR');
  assert.equal(detectMkvTrackLanguage({ language: 'por', name: 'Portugal' }).code, 'pt-PT');
  assert.equal(detectMkvTrackLanguage({ language: 'eng', name: 'English' }).code, 'en');
  assert.equal(parseMkvTracks(new Uint8Array([0, 1, 2, 3])).ok, false);
});

// --- Token OIDC do robô -------------------------------------------------------

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function makeSigner() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
  const sign = async (claims, kid = 'k1') => {
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const body = b64url(JSON.stringify(claims));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
  };
  const fetcher = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  return { sign, fetcher };
}
const goodClaims = () => ({
  iss: 'https://token.actions.githubusercontent.com', aud: AUDIO_ROBOT_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 300,
  repository: 'cleyziz1/Cine-pomp', ref: 'refs/heads/main',
  workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/audio-pt.yml@refs/heads/main'
});

test('robô: aceita só o token OIDC do workflow audio-pt.yml na main deste repositório', async () => {
  _resetJwksCacheForTests();
  const { sign, fetcher } = await makeSigner();
  const claims = await verifyAudioRobotToken(`Bearer ${await sign(goodClaims())}`, {}, { fetcher });
  assert.equal(claims.repository, 'cleyziz1/Cine-pomp');

  const bad = [
    { ...goodClaims(), ref: 'refs/heads/feature' },
    { ...goodClaims(), repository: 'outro/repo' },
    { ...goodClaims(), aud: 'outra-coisa' },
    { ...goodClaims(), workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/ci.yml@refs/heads/main' },
    { ...goodClaims(), exp: Math.floor(Date.now() / 1000) - 10 }
  ];
  for (const c of bad) {
    await assert.rejects(verifyAudioRobotToken(`Bearer ${await sign(c)}`, {}, { fetcher }), (e) => e.status === 403);
  }
  const token = await sign(goodClaims());
  const tampered = token.slice(0, token.lastIndexOf('.') + 1) + b64url(new Uint8Array(256));
  await assert.rejects(verifyAudioRobotToken(`Bearer ${tampered}`, {}, { fetcher }), (e) => e.code === 'oidc_signature');
  await assert.rejects(verifyAudioRobotToken('', {}, { fetcher }), (e) => e.status === 401);
});

// --- Sessão de upload e entrega do .m4a ---------------------------------------

function fakeClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    mode: 'oauth',
    async ensureChildFolder(parent, name) { calls.push(['folder', parent, name]); return 'audioFolder123456'; },
    async createResumableUpload(meta) { calls.push(['upload', meta]); return 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc'; },
    async findAppFiles(q) { calls.push(['find', q]); return []; },
    async fetchMedia(id, range) { calls.push(['media', id, range]); return new Response('abc', { status: 206, headers: { 'content-range': 'bytes 0-2/10', 'content-length': '3' } }); },
    ...overrides
  };
}

test('robô: abre sessão resumable no Drive só para filmes do catálogo', async () => {
  _resetJwksCacheForTests();
  const { sign, fetcher } = await makeSigner();
  const client = fakeClient();
  const deps = { env: {}, client, catalogFolderIds: new Set(['185iFV7I5x107sxJDTVbSxA9F0pY3GtTr']), isCatalogMovie: async (id) => id === FILE_ID, fetcher };
  const req = async (id, body, auth) => handleAudioRobotUploadSession(new Request('https://x/api', {
    method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), id, deps);

  const ok = await req(FILE_ID, { size: 1000, sourceAudioIndex: 0, sourceCodec: 'ac3', language: 'pt-BR', durationSec: 7200 }, `Bearer ${await sign(goodClaims())}`);
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).uploadUrl, /^https:\/\/www\.googleapis\.com\/upload\/drive\//);
  const upload = client.calls.find((c) => c[0] === 'upload')[1];
  assert.equal(upload.mimeType, 'audio/mp4');
  assert.deepEqual(upload.parents, ['audioFolder123456']);
  assert.equal(upload.appProperties.cpAudioFor, FILE_ID);
  assert.equal(upload.appProperties.cpAudioSrcIdx, '0');

  assert.equal((await req('1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ', { size: 1000 }, `Bearer ${await sign(goodClaims())}`)).status, 404);
  assert.equal((await req(FILE_ID, { size: 1000 }, 'Bearer nada')).status, 401);
  assert.equal((await req(FILE_ID, { size: -1 }, `Bearer ${await sign(goodClaims())}`)).status, 400);
  const noDrive = await handleAudioRobotUploadSession(new Request('https://x/api', { method: 'POST',
    headers: { Authorization: `Bearer ${await sign(goodClaims())}` }, body: JSON.stringify({ size: 10 }) }), FILE_ID, { ...deps, client: { mode: 'none' } });
  assert.equal(noDrive.status, 503);
});

test('entrega o .m4a do Drive com Range e o diagnóstico passa a usar a faixa PT pronta', async () => {
  forgetPreparedAudio(FILE_ID);
  const row = { id: 'audioFile1234567890', size: '1234', modifiedTime: '2026-12-06T10:00:00Z',
    appProperties: { cpAudioFor: FILE_ID, cpAudioLang: 'pt-BR', cpAudioSrcIdx: '0', cpAudioSrcCodec: 'ac3', cpAudioDur: '7200' } };
  const client = fakeClient({ async findAppFiles() { return [row]; } });
  const record = await findPreparedAudio(FILE_ID, client);
  assert.equal(record.audioFileId, 'audioFile1234567890');

  const res = await handlePreparedAudioStream(new Request('https://x', { headers: { Range: 'bytes=0-2' } }), FILE_ID, { client });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'audio/mp4');
  assert.equal(res.headers.get('content-range'), 'bytes 0-2/10');
  assert.deepEqual(client.calls.at(-1), ['media', 'audioFile1234567890', 'bytes=0-2']);

  const diag = applyPreparedAudioToDiagnostics({
    fileId: FILE_ID,
    audioTracks: [
      { trackIndex: 0, language: 'pt', codec: 'ac3', browserSupported: false },
      { trackIndex: 1, language: 'en', codec: 'aac', browserSupported: true }
    ],
    portugueseStatus: 'needs_conversion'
  }, record);
  assert.equal(diag.requiresSidecarAudio, true);
  assert.equal(diag.audioSelection.preferredAudioTrackIndex, 0);
  assert.deepEqual(diag.audioTracks[0].delivery, { mode: 'sidecar', url: `/api/videos/${FILE_ID}/audio-pt.m4a`, codec: 'aac', complete: true });
  assert.equal(diag.portugueseStatus, 'prepared');

  forgetPreparedAudio(FILE_ID);
  const empty = await handlePreparedAudioStream(new Request('https://x'), FILE_ID, { client: fakeClient() });
  assert.equal(empty.status, 404);
  assert.equal(await findPreparedAudio(FILE_ID, { mode: 'none' }), null);
});

test('drive-write: createResumableUpload devolve a URL de sessão do Google', async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push([String(url), init]);
    if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
    return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=xyz' } });
  };
  const client = createDriveClient({ GOOGLE_OAUTH_CLIENT_ID: 'a', GOOGLE_OAUTH_CLIENT_SECRET: 'b', GOOGLE_OAUTH_REFRESH_TOKEN: 'c' }, { fetcher });
  const url = await client.createResumableUpload({ name: 'x.m4a', mimeType: 'audio/mp4', parents: ['p'], appProperties: {}, size: 99 });
  assert.equal(url, 'https://www.googleapis.com/upload/drive/v3/files?upload_id=xyz');
  const [, init] = seen.at(-1);
  assert.equal(init.headers['X-Upload-Content-Length'], '99');
  assert.equal(init.headers.Authorization, 'Bearer tok');
});

// --- Regras do robô -----------------------------------------------------------

const probe = (...audio) => ({ format: { format_name: 'mov,mp4', duration: '100' }, streams: [{ codec_type: 'video', codec_name: 'h264' },
  ...audio.map(([codec, language, title]) => ({ codec_type: 'audio', codec_name: codec, tags: { language, ...(title ? { title } : {}) } }))] });

test('robô: converte PT Dolby, copia PT AAC fora de ordem no MP4 e ignora o que já funciona', () => {
  assert.deepEqual(planConversion(probe(['ac3', 'por'], ['aac', 'eng']), { container: 'mkv' }), { audioIndex: 0, codec: 'ac3', copy: false, language: 'pt-BR' });
  assert.deepEqual(planConversion(probe(['eac3', 'eng'], ['eac3', 'por']), { container: 'mp4' }), { audioIndex: 1, codec: 'eac3', copy: false, language: 'pt-BR' });
  assert.deepEqual(planConversion(probe(['aac', 'eng'], ['aac', 'por']), { container: 'mp4' }), { audioIndex: 1, codec: 'aac', copy: true, language: 'pt-BR' });
  assert.equal(planConversion(probe(['aac', 'eng'], ['aac', 'por']), { container: 'mkv' }), null, 'MKV: o Worker resolve sem converter');
  assert.equal(planConversion(probe(['aac', 'por'], ['aac', 'eng']), { container: 'mp4' }), null);
  assert.equal(planConversion(probe(['ac3', 'eng']), { container: 'mkv' }), null, 'sem PT: nada a fazer');
  assert.equal(streamLanguage({ tags: { language: 'und', title: 'Português Dublado' } }), 'pt-BR');

  assert.equal(needsInspection({ portugueseStatus: 'needs_conversion' }), true);
  assert.equal(needsInspection({ portugueseStatus: 'prepared', preparedAudio: {} }), false);
  assert.equal(needsInspection({ requiresSidecarAudio: true, hasSidecarAudio0: true, sidecarAudioComplete: true }), false);
  assert.equal(needsInspection({ container: 'mp4', audioTracks: [] }), true, 'MP4 sem faixas conhecidas: o robô inspeciona');
});

test('robô: não relê filmes já analisados, mas reavalia se o arquivo mudou', () => {
  const now = Date.now();
  assert.equal(shouldSkipByState({ decision: 'not_needed', size: 10 }, { size: 10 }, now), true);
  assert.equal(shouldSkipByState({ decision: 'not_needed', size: 10 }, { size: 11 }, now), false);
  assert.equal(shouldSkipByState({ decision: 'probe_failed', at: now - 60_000 }, {}, now), true);
  assert.equal(shouldSkipByState({ decision: 'probe_failed', at: now - 7 * 3600_000 }, {}, now), false);
  assert.equal(shouldSkipByState(undefined, {}, now), false);
});

test('stream: quando o link público do Drive devolve HTML, usa a conta Google conectada', async () => {
  const { default: worker } = await import('../src/worker.js');
  const ID = '1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk';
  const env = { ENVIRONMENT: 'test', GOOGLE_OAUTH_CLIENT_ID: 'a', GOOGLE_OAUTH_CLIENT_SECRET: 'b', GOOGLE_OAUTH_REFRESH_TOKEN: 'c',
    ASSETS: { async fetch() { return new Response('Not Found', { status: 404 }); } } };
  const orig = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    seen.push(u);
    if (u.includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
    if (u.includes('drive.usercontent.google.com')) return new Response('<html>bloqueado</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (u.includes(`/drive/v3/files/${ID}?alt=media`)) {
      assert.equal(init.headers.Authorization, 'Bearer tok');
      return new Response('abcd', { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/100', 'content-length': '4' } });
    }
    if (u.includes(`/drive/v3/files/${ID}`)) return new Response(JSON.stringify({ id: ID, name: 'Bird Box.mp4', mimeType: 'video/mp4', size: '100', trashed: false, capabilities: { canDownload: true } }), { status: 200 });
    return new Response('', { status: 404 });
  };
  try {
    const res = await worker.fetch(new Request(`https://cine-pomp.workers.dev/api/videos/${ID}/stream`, { headers: { Range: 'bytes=0-3' } }), env, { waitUntil() {} });
    assert.equal(res.status, 206);
    assert.equal(await res.text(), 'abcd');
    assert.ok(seen.some((u) => u.includes('alt=media')), 'usou a API autenticada');
  } finally {
    globalThis.fetch = orig;
  }
});
