// Storyboards densos de preview (estilo Netflix / Prime Video) + avatares ilustrados WebP.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import worker from '../src/worker.js';
import {
  PREVIEW_ROBOT_AUDIENCE,
  PREVIEW_FOLDER_NAME,
  verifyPreviewRobotToken,
  findPreparedStoryboard,
  forgetPreparedStoryboard,
  storyboardRecordToMeta,
  isDenseStoryboardMeta,
  buildStoryboardVtt,
  handlePreviewRobotUploadSession,
  handlePreparedStoryboardImage,
  _resetPreviewJwksCacheForTests,
  _resetStoryboardLookupCacheForTests
} from '../src/shared/prepared-storyboards.mjs';
import {
  requestPreviewRobotRun,
  _resetPreviewRobotDispatchMemory
} from '../src/shared/preview-robot-dispatch.mjs';
import { computeStoryboardPlan } from '../scripts/preview-robot.mjs';

const FILE_ID = '1ZDgfdVRocjVUWDUBhhcbnD4rQG1mmAVv';
const root = process.cwd();

// --- Planejamento de grade do robô --------------------------------------------

test('computeStoryboardPlan calcula grade densa (24 a 144 quadros) dentro da duração do filme', () => {
  const shortPlan = computeStoryboardPlan(600);
  assert.equal(shortPlan.count, 60);
  assert.equal(shortPlan.cols, 8);
  assert.equal(shortPlan.rows, 8);
  assert.equal(shortPlan.width, 160);
  assert.equal(shortPlan.height, 90);
  assert.equal(shortPlan.timestamps.length, 60);
  assert.ok(shortPlan.timestamps[0] >= 0.5 && shortPlan.timestamps.at(-1) <= 599);

  const featurePlan = computeStoryboardPlan(5400);
  assert.equal(featurePlan.count, 144);
  assert.equal(featurePlan.cols, 12);
  assert.equal(featurePlan.rows, 12);
  assert.equal(featurePlan.timestamps.length, 144);
  for (let i = 1; i < featurePlan.timestamps.length; i += 1) {
    assert.ok(featurePlan.timestamps[i] > featurePlan.timestamps[i - 1], 'timestamps devem ser crescentes');
  }

  const epicPlan = computeStoryboardPlan(10800);
  assert.equal(epicPlan.count, 144);
  assert.equal(epicPlan.intervalSec, 75);
  assert.ok(epicPlan.timestamps.at(-1) < 10800);
});

// --- Token OIDC do robô de storyboards ----------------------------------------

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

async function makeSigner() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'sb-k1' };
  const sign = async (claims, kid = 'sb-k1') => {
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
    const body = b64url(JSON.stringify(claims));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
  };
  const fetcher = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  return { sign, fetcher };
}

const goodClaims = () => ({
  iss: 'https://token.actions.githubusercontent.com',
  aud: PREVIEW_ROBOT_AUDIENCE,
  exp: Math.floor(Date.now() / 1000) + 300,
  repository: 'cleyziz1/Cine-pomp',
  ref: 'refs/heads/main',
  workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/preview-storyboards.yml@refs/heads/main'
});

test('robô de previews: aceita só OIDC RS256 do preview-storyboards.yml na main deste repositório', async () => {
  _resetPreviewJwksCacheForTests();
  const { sign, fetcher } = await makeSigner();
  const claims = await verifyPreviewRobotToken(`Bearer ${await sign(goodClaims())}`, {}, { fetcher });
  assert.equal(claims.repository, 'cleyziz1/Cine-pomp');

  const badClaims = [
    { ...goodClaims(), ref: 'refs/heads/feature' },
    { ...goodClaims(), repository: 'outro/repo' },
    { ...goodClaims(), aud: 'cine-pompeia-audio-robot' },
    { ...goodClaims(), workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/audio-pt.yml@refs/heads/main' },
    { ...goodClaims(), exp: Math.floor(Date.now() / 1000) - 5 }
  ];
  for (const c of badClaims) {
    await assert.rejects(verifyPreviewRobotToken(`Bearer ${await sign(c)}`, {}, { fetcher }), (e) => e.status === 403);
  }

  const token = await sign(goodClaims());
  const tampered = token.slice(0, token.lastIndexOf('.') + 1) + b64url(new Uint8Array(256));
  await assert.rejects(verifyPreviewRobotToken(`Bearer ${tampered}`, {}, { fetcher }), (e) => e.code === 'oidc_signature');
  await assert.rejects(verifyPreviewRobotToken('', {}, { fetcher }), (e) => e.status === 401);
});

// --- Sessão de upload, cache de borda e entrega do sprite JPEG ----------------

function fakeDriveClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    mode: 'oauth',
    async ensureChildFolder(parent, name, props) {
      calls.push(['folder', parent, name, props]);
      return 'previewFolder999999';
    },
    async createResumableUpload(meta) {
      calls.push(['upload', meta]);
      return 'https://www.googleapis.com/upload/drive/v3/files?upload_id=sb123';
    },
    async findAppFiles(q) {
      calls.push(['find', q]);
      return [];
    },
    async fetchMedia(id) {
      calls.push(['media', id]);
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': '6', etag: '"sb-etag"' }
      });
    },
    ...overrides
  };
}

function fakeEdgeCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const hit = store.get(typeof req === 'string' ? req : req.url);
      return hit ? hit.clone() : null;
    },
    async put(req, res) {
      store.set(typeof req === 'string' ? req : req.url, res.clone());
    }
  };
}

test('robô de previews: abre sessão resumable no Drive só para filmes do catálogo com metadados da grade', async () => {
  _resetPreviewJwksCacheForTests();
  const { sign, fetcher } = await makeSigner();
  const client = fakeDriveClient();
  const deps = {
    env: {},
    client,
    catalogFolderIds: new Set(['185iFV7I5x107sxJDTVbSxA9F0pY3GtTr']),
    isCatalogMovie: async (id) => id === FILE_ID,
    fetcher
  };

  const post = async (id, body, auth) =>
    handlePreviewRobotUploadSession(
      new Request('https://x/api', {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }),
      id,
      deps
    );

  const ok = await post(
    FILE_ID,
    { size: 280000, cols: 12, rows: 12, count: 144, width: 160, height: 90, durationSec: 5400, intervalSec: 37.5 },
    `Bearer ${await sign(goodClaims())}`
  );
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).uploadUrl, /^https:\/\/www\.googleapis\.com\/upload\/drive\//);

  const folderCall = client.calls.find((c) => c[0] === 'folder');
  assert.equal(folderCall[2], PREVIEW_FOLDER_NAME);

  const uploadMeta = client.calls.find((c) => c[0] === 'upload')[1];
  assert.equal(uploadMeta.mimeType, 'image/jpeg');
  assert.equal(uploadMeta.name, `${FILE_ID}.storyboard.jpg`);
  assert.deepEqual(uploadMeta.parents, ['previewFolder999999']);
  assert.equal(uploadMeta.appProperties.cpStoryboardFor, FILE_ID);
  assert.equal(uploadMeta.appProperties.cpSbCols, '12');
  assert.equal(uploadMeta.appProperties.cpSbRows, '12');
  assert.equal(uploadMeta.appProperties.cpSbCount, '144');
  assert.equal(uploadMeta.appProperties.cpSbDur, '5400');

  // Casos negados
  assert.equal((await post('1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ', { size: 50000 }, `Bearer ${await sign(goodClaims())}`)).status, 404);
  assert.equal((await post(FILE_ID, { size: 50000 }, 'Bearer invalido')).status, 401);
  assert.equal((await post(FILE_ID, { size: 100 }, `Bearer ${await sign(goodClaims())}`)).status, 400);
  assert.equal((await post(FILE_ID, { size: 99 * 1024 * 1024 }, `Bearer ${await sign(goodClaims())}`)).status, 400);

  const noDrive = await handlePreviewRobotUploadSession(
    new Request('https://x/api', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await sign(goodClaims())}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ size: 50000 })
    }),
    FILE_ID,
    { ...deps, client: { mode: 'none' } }
  );
  assert.equal(noDrive.status, 503);
});

test('storyboard: gera meta denso, WebVTT válido e entrega JPEG com cache imutável na borda', async () => {
  _resetStoryboardLookupCacheForTests();
  const row = {
    id: 'sbDriveFileId123456',
    size: '295000',
    modifiedTime: '2026-12-12T12:00:00Z',
    appProperties: {
      cpStoryboardFor: FILE_ID,
      cpSbVer: '2',
      cpSbCols: '12',
      cpSbRows: '12',
      cpSbCount: '144',
      cpSbW: '160',
      cpSbH: '90',
      cpSbDur: '5400',
      cpSbInt: '37.5'
    }
  };
  const client = fakeDriveClient({ async findAppFiles() { return [row]; } });
  const cache = fakeEdgeCache();

  const record = await findPreparedStoryboard(FILE_ID, client);
  assert.equal(record.storyboardFileId, 'sbDriveFileId123456');
  assert.equal(record.count, 144);

  const meta = storyboardRecordToMeta(FILE_ID, record);
  assert.equal(meta.available, true);
  assert.equal(meta.dense, true);
  assert.equal(isDenseStoryboardMeta(meta), true);
  assert.equal(isDenseStoryboardMeta({ available: true, cols: 2, rows: 2, count: 4, spriteUrl: '/media_cache/x/sprite.jpg' }), false);
  assert.equal(meta.spriteUrl, `/api/videos/${FILE_ID}/storyboard.jpg?v=sbDriveFileId123456`);

  const vtt = buildStoryboardVtt(FILE_ID, record);
  assert.ok(vtt.startsWith('WEBVTT\n'));
  assert.ok(vtt.includes(`/api/videos/${FILE_ID}/storyboard.jpg?v=sbDriveFileId123456#xywh=0,0,160,90`));
  assert.ok(vtt.includes('#xywh=1760,990,160,90'));

  // 1ª requisição versionada: busca do Drive e popula Edge Cache com immutable
  const urlVersioned = `https://cine-pomp.workers.dev${meta.spriteUrl}`;
  const res1 = await handlePreparedStoryboardImage(new Request(urlVersioned), FILE_ID, { client, cache });
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('content-type'), 'image/jpeg');
  assert.match(res1.headers.get('cache-control') || '', /immutable/);
  assert.equal(res1.headers.get('x-storyboard-tiles'), '144');
  const bytes = new Uint8Array(await res1.arrayBuffer());
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  assert.equal(client.calls.filter((c) => c[0] === 'media').length, 1);

  // 2ª requisição versionada: serve direto do Edge Cache sem tocar no Drive
  const res2 = await handlePreparedStoryboardImage(new Request(urlVersioned), FILE_ID, { client, cache });
  assert.equal(res2.status, 200);
  assert.equal(client.calls.filter((c) => c[0] === 'media').length, 1);

  // HEAD retorna 200 sem corpo
  const headRes = await handlePreparedStoryboardImage(new Request(urlVersioned, { method: 'HEAD' }), FILE_ID, { client, cache });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  // Sem ?v= usa cache mais curto (não-imutável)
  const resUnversioned = await handlePreparedStoryboardImage(
    new Request(`https://cine-pomp.workers.dev/api/videos/${FILE_ID}/storyboard.jpg`),
    FILE_ID,
    { client, cache }
  );
  assert.equal(resUnversioned.status, 200);
  assert.doesNotMatch(resUnversioned.headers.get('cache-control') || '', /immutable/);

  // Filme sem storyboard pronto -> 404
  forgetPreparedStoryboard(FILE_ID);
  const missingClient = fakeDriveClient({ async findAppFiles() { return []; } });
  const res404 = await handlePreparedStoryboardImage(new Request(urlVersioned), FILE_ID, { client: missingClient, cache: fakeEdgeCache() });
  assert.equal(res404.status, 404);

  // Falha upstream do Drive -> 502
  forgetPreparedStoryboard(FILE_ID);
  const brokenClient = fakeDriveClient({
    async findAppFiles() { return [row]; },
    async fetchMedia() { return new Response('err', { status: 500 }); }
  });
  const res502 = await handlePreparedStoryboardImage(new Request(urlVersioned), FILE_ID, { client: brokenClient, cache: fakeEdgeCache() });
  assert.equal(res502.status, 502);
});

// --- Disparo automático do robô (preview-robot-dispatch.mjs) ------------------

function fakeDispatchFetch(status = 204) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => 'err' };
  };
  return { calls, impl };
}

test('dispatch do robô de previews: sem token não dispara; com token envia priority_file_id e respeita throttle', async () => {
  _resetPreviewRobotDispatchMemory();
  const f = fakeDispatchFetch();
  assert.equal((await requestPreviewRobotRun({}, { fileId: FILE_ID, fetchImpl: f.impl, cache: null })).status, 'no_token');
  assert.equal(f.calls.length, 0);

  const env = { GITHUB_ROBOT_TOKEN: 'gh-tok' };
  const T = 1_900_000_000_000;
  const r1 = await requestPreviewRobotRun(env, { fileId: FILE_ID, reason: 'thumbnails_meta', fetchImpl: f.impl, cache: null, now: T });
  assert.equal(r1.status, 'dispatched');
  assert.match(f.calls[0].url, /\/actions\/workflows\/preview-storyboards\.yml\/dispatches$/);
  const body = JSON.parse(f.calls[0].init.body);
  assert.equal(body.ref, 'main');
  assert.equal(body.inputs.priority_file_id, FILE_ID);
  assert.equal(body.inputs.max, '12');

  // Throttle por arquivo (30 min) e global (3 min)
  assert.equal((await requestPreviewRobotRun(env, { fileId: FILE_ID, fetchImpl: f.impl, cache: null, now: T + 10 * 60 * 1000 })).status, 'throttled');
  assert.equal((await requestPreviewRobotRun(env, { fileId: '1OtherMovieId1234567890', fetchImpl: f.impl, cache: null, now: T + 60 * 1000 })).status, 'throttled');
  assert.equal((await requestPreviewRobotRun(env, { fileId: '1ThirdMovieId1234567890', fetchImpl: f.impl, cache: null, now: T + 4 * 60 * 1000 })).status, 'dispatched');
  assert.equal(f.calls.length, 2);

  // Falha do GitHub libera retentativa imediata
  _resetPreviewRobotDispatchMemory();
  const bad = fakeDispatchFetch(500);
  assert.equal((await requestPreviewRobotRun(env, { fileId: FILE_ID, fetchImpl: bad.impl, cache: null, now: T })).status, 'failed');
  const ok = fakeDispatchFetch(204);
  assert.equal((await requestPreviewRobotRun(env, { fileId: FILE_ID, fetchImpl: ok.impl, cache: null, now: T + 1000 })).status, 'dispatched');
});

// --- Rotas do Worker + segurança de disparo -----------------------------------

test('Worker /storyboard.jpg rejeita ID inválido (400) e /thumbnails/meta não dispara robô para ID fora do catálogo', async (t) => {
  _resetStoryboardLookupCacheForTests();
  _resetPreviewRobotDispatchMemory();

  const dispatchedUrls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const s = String(url);
    if (s.includes('api.github.com')) {
      dispatchedUrls.push({ url: s, body: init?.body ? JSON.parse(init.body) : null });
      return new Response(null, { status: 204 });
    }
    return new Response('Not Found', { status: 404 });
  });

  const env = {
    ENVIRONMENT: 'production',
    GITHUB_ROBOT_TOKEN: 'gh-test-token',
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === '/drive_catalog.json') {
          return new Response(JSON.stringify({ movies: [{ id: 'm1', driveFileId: FILE_ID, title: 'Filme Real' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (p === '/media_cache/registry.json') {
          return new Response(JSON.stringify({ files: {} }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response('<!doctype html><html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
    }
  };

  // ID inválido em /storyboard.jpg -> 400
  const badSb = await worker.fetch(new Request('https://cine-pomp.workers.dev/api/videos/short/storyboard.jpg'), env, {});
  assert.equal(badSb.status, 400);

  // ID fora do catálogo em /thumbnails/meta -> não dispara o robô no GitHub
  const waits1 = [];
  const nonCatalogRes = await worker.fetch(
    new Request('https://cine-pomp.workers.dev/api/videos/1NotInCatalogDriveId1234567/thumbnails/meta'),
    env,
    { waitUntil: (p) => waits1.push(p) }
  );
  assert.equal(nonCatalogRes.status, 200);
  await Promise.all(waits1);
  assert.equal(dispatchedUrls.length, 0, 'ID fora do catálogo não deve acionar GitHub Actions');

  // ID real do catálogo sem storyboard -> dispara robô com priority_file_id
  const waits2 = [];
  const catalogRes = await worker.fetch(
    new Request(`https://cine-pomp.workers.dev/api/videos/${FILE_ID}/thumbnails/meta`),
    env,
    { waitUntil: (p) => waits2.push(p) }
  );
  assert.equal(catalogRes.status, 200);
  const metaBody = await catalogRes.json();
  assert.equal(metaBody.dense, false);
  assert.equal(metaBody.previewRobot?.autoTrigger, true);
  await Promise.all(waits2);
  assert.equal(dispatchedUrls.length, 1);
  assert.equal(dispatchedUrls[0].body.inputs.priority_file_id, FILE_ID);
});

// --- Frontend 0ms GPU sprite + Avatares Nano Banana WebP ----------------------

test('Frontend integra camada GPU #seekPreviewSprite, pré-carregamento no modal e avatares WebP com fallback SVG', () => {
  const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  const accountJs = fs.readFileSync(path.join(root, 'public/account.js'), 'utf8');

  assert.ok(indexHtml.includes('id="seekPreviewSprite"'), 'index.html deve incluir #seekPreviewSprite');
  assert.ok(styleCss.includes('.seek-preview-sprite'), 'style.css deve estilizar .seek-preview-sprite');
  assert.ok(appJs.includes('function isDenseStoryboardMeta('), 'app.js deve detectar storyboards densos');
  assert.ok(appJs.includes('function showSeekPreviewSpriteTile('), 'app.js deve renderizar tiles via CSS background-position em 0 ms');
  assert.ok(appJs.includes('function scheduleStoryboardUpgradePoll('), 'app.js deve atualizar storyboard quando o robô concluir');
  assert.ok(appJs.includes('preloadThumbnailMetaForVideo(detailFileId)'), 'modal de detalhes deve pré-carregar storyboard antes do play');

  const webpChars = ['pipoca', 'claquete', 'raposa', 'coruja', 'astronauta', 'robo', 'gata', 'dragao', 'fantasma', 'panda', 'polvo', 'alien'];
  for (const id of webpChars) {
    const p = path.join(root, 'public/assets/characters', `${id}.webp`);
    assert.ok(fs.existsSync(p), `falta avatar WebP ${id}.webp`);
    const buf = fs.readFileSync(p);
    assert.ok(buf.length > 1000, `${id}.webp parece vazio`);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${id}.webp deve ter cabeçalho RIFF`);
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${id}.webp deve ter assinatura WEBP`);
    assert.ok(accountJs.includes(`'${id}'`), `account.js deve registrar ${id}`);
  }
  assert.ok(accountJs.includes('characterSvg'), 'account.js deve preservar fallback automático para .svg');
});
