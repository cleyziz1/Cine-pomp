// Versão compatível (H.264 1080p) de filmes em HEVC: detecção do codec, diagnóstico que
// manda o player tocar o MP4, rotas do Worker (Range, upload do robô via OIDC) e plano do FFmpeg.
// Caso real: "F1: O Filme" (MKV 4K HEVC 10-bit HDR/Dolby Vision) tocava o áudio com tela preta.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mkvVideoCodecLabel, detectVideoCodecs, videoNeedsCompat, findCompatVideo, applyCompatVideoToDiagnostics,
  handleCompatVideoStream, handleCompatRobotUploadSession, _resetCompatVideoCacheForTests, COMPAT_ROBOT_AUDIENCE
} from '../src/shared/compat-video.mjs';
import { parseMkvTracks } from '../src/shared/mkv-tracks.mjs';
import { _resetJwksCacheForTests } from '../src/shared/prepared-audio.mjs';
import { planCompatEncode, targetSize, videoFilter, ffmpegArgs, needsCompat, shouldSkipByState } from '../scripts/compat-video-robot.mjs';

const FILE_ID = '1Gc1rgHveVdX32V9PkAW7id19ItNlSpWP';

// --- MKV mínimo com faixa de vídeo + 2 de áudio ---------------------------------
function vint(n) {
  if (n < 0x7f) return [0x80 | n];
  if (n < 0x3fff) return [0x40 | (n >> 8), n & 0xff];
  return [0x20 | (n >> 16), (n >> 8) & 0xff, n & 0xff];
}
const idBytes = (id) => { const out = []; let v = id; while (v > 0) { out.unshift(v & 0xff); v = Math.floor(v / 256); } return out; };
const el = (id, payload) => [...idBytes(id), ...vint(payload.length), ...payload];
const str = (s) => [...Buffer.from(s, 'utf8')];
function mkv(tracks) {
  const entries = tracks.flatMap((t, i) => el(0xae, [
    ...el(0xd7, [i + 1]), ...el(0x83, [t.type]), ...el(0x86, str(t.codec)), ...(t.lang ? el(0x22b59c, str(t.lang)) : [])
  ]));
  const header = el(0x1a45dfa3, el(0x4282, str('matroska')));
  const segment = [...idBytes(0x18538067), 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...el(0x1654ae6b, entries)];
  return new Uint8Array([...header, ...segment]);
}

test('codec de vídeo vem da faixa MKV (antes era sempre "H.264")', () => {
  const bytes = mkv([{ type: 1, codec: 'V_MPEGH/ISO/HEVC' }, { type: 2, codec: 'A_AAC', lang: 'por' }, { type: 2, codec: 'A_EAC3', lang: 'eng' }]);
  const parsed = parseMkvTracks(bytes);
  assert.ok(parsed.ok);
  assert.deepEqual(detectVideoCodecs({ mkvTracks: parsed.tracks }), ['H.265 (HEVC)']);
  assert.equal(mkvVideoCodecLabel('V_MPEG4/ISO/AVC'), 'H.264 (AVC)');
  assert.equal(mkvVideoCodecLabel('V_VP9'), 'VP9');
  assert.deepEqual(detectVideoCodecs({ ascii: 'ftypisom....moov....hvc1' }), ['H.265 (HEVC)']);
  assert.deepEqual(detectVideoCodecs({ ascii: 'ftypisom....avc1' }), ['H.264 (AVC)']);
});

test('só HEVC e codecs antigos pedem a versão compatível', () => {
  assert.equal(videoNeedsCompat(['H.265 (HEVC)']), true);
  assert.equal(videoNeedsCompat(['MPEG-4 Part 2']), true);
  assert.equal(videoNeedsCompat(['H.264 (AVC)']), false);
  assert.equal(videoNeedsCompat(['VP9']), false);
  assert.equal(videoNeedsCompat(['AV1']), false);
  assert.equal(videoNeedsCompat([]), false);
});

const row = { id: 'compatFile1234567890', size: '6000000000', modifiedTime: '2026-12-13T18:00:00Z',
  appProperties: { cpCompatFor: FILE_ID, cpCompatW: '1920', cpCompatH: '802', cpCompatDur: '9314', cpCompatSrcCodec: 'hevc', cpCompatLang: 'pt-BR', cpCompatHdr: '1' } };

function fakeClient({ rows = [], media = null } = {}) {
  const calls = [];
  return {
    mode: 'oauth',
    calls,
    async findAppFiles(q) { calls.push(['find', q]); return rows; },
    async fetchMedia(id, range) { calls.push(['media', id, range]); return media || new Response('abc', { status: 206, headers: { 'content-range': 'bytes 0-2/6000000000', 'content-length': '3' } }); },
    async ensureChildFolder(parent, name, marker) { calls.push(['folder', parent, name, marker]); return 'compatFolder12345'; },
    async createResumableUpload(meta) { calls.push(['upload', meta]); return 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc'; }
  };
}

test('diagnóstico com a versão pronta manda o player tocar o MP4 com português', async () => {
  _resetCompatVideoCacheForTests();
  const record = await findCompatVideo(FILE_ID, fakeClient({ rows: [row] }));
  assert.equal(record.compatFileId, 'compatFile1234567890');
  assert.equal(record.height, 802);
  const diag = {
    fileId: FILE_ID, videoCodecs: ['H.265 (HEVC)'], videoNeedsCompat: true, container: 'mkv', isEbmlRemappableDual: true,
    portugueseStatus: 'native', audioTracks: [{ trackIndex: 0, language: 'pt-BR' }, { trackIndex: 1, language: 'en' }]
  };
  const out = applyCompatVideoToDiagnostics(diag, record);
  assert.equal(out.recommendedCustomPlayerUrl, `/api/videos/${FILE_ID}/compat.mp4`);
  assert.equal(out.requiresAudioFallbackOrRemux, true, 'caminho do player que troca de URL');
  assert.equal(out.requiresSidecarAudio, false);
  assert.equal(out.hasCompatMp4, true);
  assert.equal(out.compatVideo.status, 'ready');
  assert.deepEqual(out.videoCodecs, ['H.264 (AVC)']);
  assert.deepEqual(out.originalVideoCodecs, ['H.265 (HEVC)']);
  assert.equal(out.audioTracks.length, 1);
  assert.equal(out.audioTracks[0].language, 'pt-BR');
  assert.equal(needsCompat(out), false, 'robô não refaz');
  assert.equal(needsCompat({ videoNeedsCompat: true, compatVideo: { status: 'pending' } }), true);
  assert.equal(needsCompat({ videoNeedsCompat: false }), false);
});

test('Worker: compat.mp4 repassa Range do Drive; sem versão pronta responde 404', async () => {
  _resetCompatVideoCacheForTests();
  const missing = await handleCompatVideoStream(new Request('https://x/api'), FILE_ID, { client: fakeClient() });
  assert.equal(missing.status, 404);
  _resetCompatVideoCacheForTests();
  const client = fakeClient({ rows: [row] });
  const res = await handleCompatVideoStream(new Request('https://x/api', { headers: { Range: 'bytes=0-2' } }), FILE_ID, { client });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('content-range'), 'bytes 0-2/6000000000');
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(client.calls.find((c) => c[0] === 'media'), ['media', 'compatFile1234567890', 'bytes=0-2']);
  const head = await handleCompatVideoStream(new Request('https://x/api', { method: 'HEAD' }), FILE_ID, { client });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '6000000000');
  assert.equal(client.calls.filter((c) => c[0] === 'media').length, 1, 'HEAD não baixa do Drive');
  assert.equal(await findCompatVideo(FILE_ID, { mode: 'none' }), null);
});

// --- Upload do robô (OIDC) ---------------------------------------------------------
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function makeSigner() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
  const sign = async (claims) => {
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' }));
    const body = b64url(JSON.stringify(claims));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
  };
  return { sign, fetcher: async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }) };
}
const claims = (over = {}) => ({
  iss: 'https://token.actions.githubusercontent.com', aud: COMPAT_ROBOT_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 300,
  repository: 'cleyziz1/Cine-pomp', ref: 'refs/heads/main',
  workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/compat-video.yml@refs/heads/main', ...over
});

test('robô de vídeo compatível: só o próprio workflow abre upload, e só para filmes do catálogo', async () => {
  _resetJwksCacheForTests();
  const { sign, fetcher } = await makeSigner();
  const client = fakeClient();
  const deps = { env: {}, client, catalogFolderIds: new Set(['185iFV7I5x107sxJDTVbSxA9F0pY3GtTr']), isCatalogMovie: async (id) => id === FILE_ID, fetcher };
  const req = async (id, body, auth) => handleCompatRobotUploadSession(new Request('https://x/api', {
    method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), id, deps);

  const ok = await req(FILE_ID, { size: 6_000_000_000, width: 1920, height: 802, durationSec: 9314.2, sourceCodec: 'hevc', audioLanguage: 'pt-BR', hdrToneMapped: true }, `Bearer ${await sign(claims())}`);
  assert.equal(ok.status, 200);
  const upload = client.calls.find((c) => c[0] === 'upload')[1];
  assert.equal(upload.mimeType, 'video/mp4');
  assert.deepEqual(upload.parents, ['compatFolder12345']);
  assert.equal(upload.appProperties.cpCompatFor, FILE_ID);
  assert.equal(upload.appProperties.cpCompatH, '802');
  assert.equal(upload.appProperties.cpCompatHdr, '1');
  assert.equal(client.calls.find((c) => c[0] === 'folder')[2], '_Vídeo compatível Cine Pompeia');

  const trick = await req(FILE_ID, { size: 10 }, `Bearer ${await sign(claims({ aud: 'cine-pompeia-trickplay-robot', workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/trickplay.yml@refs/heads/main' }))}`);
  assert.equal(trick.status, 403);
  const otherWf = await req(FILE_ID, { size: 10 }, `Bearer ${await sign(claims({ workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/audio-pt.yml@refs/heads/main' }))}`);
  assert.equal(otherWf.status, 403);
  assert.equal((await req('1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ', { size: 10 }, `Bearer ${await sign(claims())}`)).status, 404);
  assert.equal((await req(FILE_ID, { size: 10 }, 'Bearer nada')).status, 401);
  assert.equal((await req(FILE_ID, { size: 99_000_000_000 }, `Bearer ${await sign(claims())}`)).status, 400);
});

// --- Plano do FFmpeg -------------------------------------------------------------------
const f1Probe = {
  format: { duration: '9314.2', format_name: 'matroska,webm' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'hevc', width: 3840, height: 1604, sample_aspect_ratio: '1:1', pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084', side_data_list: [{ dv_profile: 8 }] },
    { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 6, tags: { language: 'por', title: 'PT-BR 5.1' } },
    { index: 2, codec_type: 'audio', codec_name: 'eac3', channels: 6, tags: { language: 'eng', title: 'INGLÊS 5.1' } },
    { index: 3, codec_type: 'subtitle', codec_name: 'subrip' }
  ]
};

test('plano: 4K HDR vira 1080p SDR H.264 com o português copiado', () => {
  const plan = planCompatEncode(f1Probe);
  assert.deepEqual(plan.size, { width: 1920, height: 802 });
  assert.equal(plan.hdr, true);
  assert.equal(plan.dolbyVisionProfile, 8);
  assert.match(plan.filter, /tonemap=tonemap=hable/);
  assert.equal(plan.audio.audioIndex, 0);
  assert.equal(plan.audio.copy, true);
  const args = ffmpegArgs(plan, 'pipe:0', '/tmp/out.mp4');
  assert.deepEqual(args.slice(args.indexOf('-map'), args.indexOf('-map') + 4), ['-map', '0:v:0', '-map', '0:a:0']);
  assert.ok(args.includes('libx264'));
  assert.ok(args.includes('+faststart'));
  assert.ok(args.includes('language=por'));

  const ptAc3 = planCompatEncode({ ...f1Probe, streams: [f1Probe.streams[0], f1Probe.streams[2], { ...f1Probe.streams[1], codec_name: 'ac3' }] });
  assert.equal(ptAc3.audio.audioIndex, 1, 'acha o PT mesmo não sendo a 1ª faixa');
  assert.equal(ptAc3.audio.copy, false);
  assert.deepEqual(ptAc3.audio.args, ['-c:a', 'aac', '-b:a', '384k', '-ac', '6']);
});

test('tamanho de saída: nunca aumenta, respeita 1920x1080 e o SAR', () => {
  assert.deepEqual(targetSize(1280, 720), { width: 1280, height: 720 });
  assert.deepEqual(targetSize(3840, 2160), { width: 1920, height: 1080 });
  assert.deepEqual(targetSize(1440, 1080, '4:3'), { width: 1920, height: 1080 });
  assert.deepEqual(targetSize(720, 480, '32:27'), { width: 854, height: 480 });
  assert.equal(targetSize(0, 0), null);
  assert.match(videoFilter({ width: 1280, height: 720 }, false), /^scale=1280:720/);
});

test('falha recente segura nova tentativa por 12 h', () => {
  const now = Date.now();
  assert.equal(shouldSkipByState({ decision: 'failed', at: now - 3600_000 }, {}, now), true);
  assert.equal(shouldSkipByState({ decision: 'failed', at: now - 13 * 3600_000 }, {}, now), false);
  assert.equal(shouldSkipByState(undefined, {}, now), false);
});
