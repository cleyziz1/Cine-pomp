// Prévias da barra de tempo (estilo Netflix): formato do pacote, leitura em streaming no navegador,
// rotas do Worker (entrega do Drive e upload do robô via OIDC) e disparo do robô.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  encodeTrickplayPack, decodeTrickplayPack, coarseToFineOrder, trickplayInterval, handleTrickplayStream,
  handleTrickplayRobotUploadSession, findTrickplay, _resetTrickplayCacheForTests, TRICKPLAY_ROBOT_AUDIENCE
} from '../src/shared/trickplay.mjs';
import { _resetJwksCacheForTests } from '../src/shared/prepared-audio.mjs';
import { requestAudioRobotRun, _resetAudioRobotDispatchMemory } from '../src/shared/audio-robot-dispatch.mjs';
import { tileTimes, preferFirst, shouldSkipByState } from '../scripts/trickplay-robot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const FILE_ID = '1AayQ_w6esYnD4tUK2Fl32aORrXNjt06j';

function loadClientReader() {
  const code = fs.readFileSync(path.join(root, 'public', 'trickplay.js'), 'utf8');
  const sandbox = { TextDecoder, Blob, URL, Uint8Array, globalThis: null };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.CineTrickplay;
}

const fakeJpeg = (i) => new Uint8Array([0xff, 0xd8, i & 0xff, (i >> 8) & 0xff, 0xff, 0xd9]);
function samplePack(count = 40) {
  const tiles = coarseToFineOrder(count).map((index) => ({ index, bytes: fakeJpeg(index) }));
  return encodeTrickplayPack({ fileId: FILE_ID, duration: count * 10, interval: 10, count, width: 320, height: 134, format: 'jpeg' }, tiles);
}

// --- Formato ------------------------------------------------------------------

test('ordem do mais espaçado ao mais denso cobre todos os quadros uma vez', () => {
  for (const n of [1, 2, 3, 7, 8, 9, 100, 719]) {
    const order = coarseToFineOrder(n);
    assert.equal(order.length, n, `n=${n}`);
    assert.equal(new Set(order).size, n);
    assert.equal(order[0], 0);
  }
  // Com os primeiros 1/8 dos bytes já existe quadro a no máximo ~16 posições de qualquer ponto.
  const order = coarseToFineOrder(720);
  const early = new Set(order.slice(0, 90));
  for (let i = 0; i < 720; i += 1) {
    let d = 0;
    while (!early.has(i - d) && !early.has(i + d)) d += 1;
    assert.ok(d <= 8, `quadro ${i} longe demais (${d})`);
  }
});

test('intervalo: 5 s até 30 min, 10 s nos filmes', () => {
  assert.equal(trickplayInterval(600), 5);
  assert.equal(trickplayInterval(1800), 5);
  assert.equal(trickplayInterval(7200), 10);
  assert.equal(trickplayInterval(0), 10);
});

test('pacote: codifica e decodifica cabeçalho e quadros', () => {
  const { header, tiles } = decodeTrickplayPack(samplePack(12));
  assert.equal(header.v, 1);
  assert.equal(header.count, 12);
  assert.equal(tiles.length, 12);
  assert.deepEqual([...tiles.find((t) => t.index === 5).bytes], [...fakeJpeg(5)]);
  assert.throws(() => decodeTrickplayPack(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])));
});

test('robô: um quadro por janela, o primeiro fora do preto inicial', () => {
  const t = tileTimes(7186.7, 10);
  assert.equal(t.length, 719);
  assert.equal(t[0], 1);
  assert.equal(t[1], 10);
  assert.ok(t[718] <= 7186.2);
  assert.deepEqual(tileTimes(0, 10), []);
});

test('robô: filme aberto por alguém vai para o começo da fila', () => {
  const movies = [{ driveFileId: 'a' }, { driveFileId: 'b' }, { driveFileId: 'c' }];
  assert.deepEqual(preferFirst(movies, 'c').map((m) => m.driveFileId), ['c', 'a', 'b']);
  assert.deepEqual(preferFirst(movies, '').map((m) => m.driveFileId), ['a', 'b', 'c']);
  assert.deepEqual(preferFirst(movies, 'zz').map((m) => m.driveFileId), ['a', 'b', 'c']);
  const now = Date.now();
  assert.equal(shouldSkipByState({ decision: 'failed', at: now - 1000 }, {}, now), true);
  assert.equal(shouldSkipByState({ decision: 'failed', at: now - 7 * 3600e3 }, {}, now), false);
  assert.equal(shouldSkipByState({ decision: 'failed', at: now, size: 1 }, { size: 2 }, now), false, 'arquivo trocado tenta de novo');
});

// --- Leitor do navegador (public/trickplay.js) -----------------------------------

test('navegador: lê o pacote em pedaços pequenos e entrega cada quadro assim que chega', () => {
  const { createTrickplayReader, createTrickplayStore } = loadClientReader();
  const pack = samplePack(40);
  const reader = createTrickplayReader();
  let store = null;
  const seen = [];
  for (let pos = 0; pos < pack.length; pos += 7) {
    const out = reader.push(pack.subarray(pos, pos + 7));
    if (out.header) store = createTrickplayStore(out.header);
    for (const t of out.tiles) {
      store.add(t.index, t.bytes);
      seen.push(t.index);
    }
  }
  assert.deepEqual(seen, coarseToFineOrder(40));
  assert.equal(store.complete(), true);
});

test('navegador: com o pacote pela metade mostra o quadro mais próximo; completo, o exato', () => {
  const { createTrickplayStore } = loadClientReader();
  const urls = [];
  const sandboxURL = globalThis.URL;
  const store = createTrickplayStore({ count: 100, interval: 10 });
  store.add(0, fakeJpeg(0));
  store.add(64, fakeJpeg(64));
  let hit = store.lookup(620); // quadro 62
  assert.equal(hit.index, 64);
  assert.equal(hit.exact, false);
  assert.match(hit.url, /^blob:/);
  urls.push(hit.url);
  store.add(62, fakeJpeg(62));
  hit = store.lookup(625);
  assert.equal(hit.index, 62);
  assert.equal(hit.exact, true);
  assert.equal(hit.time, 620);
  assert.equal(store.lookup(99999).index, 64, 'depois do fim usa o último disponível');
  store.dispose();
  assert.equal(store.size(), 0);
  assert.ok(sandboxURL);
});

test('navegador: loadTrickplay devolve as prévias antes do download terminar e null sem pacote', async () => {
  const { loadTrickplay } = loadClientReader();
  const pack = samplePack(64);
  let pushMore;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(pack.subarray(0, 400));
      pushMore = () => { controller.enqueue(pack.subarray(400)); controller.close(); };
    }
  });
  const result = await loadTrickplay('/x', { fetchImpl: async () => new Response(body, { status: 200 }) });
  assert.ok(result.store.size() > 0 && result.store.size() < 64, 'primeiros quadros já disponíveis');
  pushMore();
  const finalStore = await result.done;
  assert.equal(finalStore.complete(), true);
  assert.equal(await loadTrickplay('/x', { fetchImpl: async () => new Response('{}', { status: 404 }) }), null);
});

// --- Worker: entrega do pacote ---------------------------------------------------

function fakeClient({ rows = [], media = null } = {}) {
  const calls = [];
  return {
    mode: 'oauth',
    calls,
    async findAppFiles(q) { calls.push(['find', q]); return rows; },
    async fetchMedia(id) { calls.push(['media', id]); return media || new Response(samplePack(10), { status: 200, headers: { 'content-length': String(samplePack(10).length) } }); },
    async ensureChildFolder(parent, name, marker) { calls.push(['folder', parent, name, marker]); return 'previewFolder12345'; },
    async createResumableUpload(meta) { calls.push(['upload', meta]); return 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc'; }
  };
}

test('Worker: sem pacote responde 404 e pede o robô só quando o player abre (GET)', async () => {
  _resetTrickplayCacheForTests();
  const missing = [];
  const client = fakeClient();
  const res = await handleTrickplayStream(new Request('https://x/api'), FILE_ID, { client, onMissing: (id) => missing.push(id) });
  assert.equal(res.status, 404);
  assert.deepEqual(missing, [FILE_ID]);
  const head = await handleTrickplayStream(new Request('https://x/api', { method: 'HEAD' }), FILE_ID, { client, onMissing: (id) => missing.push(id) });
  assert.equal(head.status, 404);
  assert.equal(missing.length, 1, 'HEAD do robô não dispara outro robô');
  assert.match(client.calls[0][1], /appProperties has \{ key='cpTrickFor' and value='1AayQ_w6esYnD4tUK2Fl32aORrXNjt06j' \}/);
});

test('Worker: entrega o pacote do Drive com ETag e 304 na revalidação', async () => {
  _resetTrickplayCacheForTests();
  const client = fakeClient({ rows: [{ id: 'packFile123456789', size: '5000', modifiedTime: '2026-12-12T10:00:00Z', appProperties: { cpTrickFor: FILE_ID, cpTrickCount: '719', cpTrickInterval: '10' } }] });
  const res = await handleTrickplayStream(new Request('https://x/api'), FILE_ID, { client });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.equal(res.headers.get('x-trickplay-count'), '719');
  const etag = res.headers.get('etag');
  assert.ok(etag);
  const { header } = decodeTrickplayPack(new Uint8Array(await res.arrayBuffer()));
  assert.equal(header.count, 10);
  const again = await handleTrickplayStream(new Request('https://x/api', { headers: { 'If-None-Match': etag } }), FILE_ID, { client });
  assert.equal(again.status, 304);
  const head = await handleTrickplayStream(new Request('https://x/api', { method: 'HEAD' }), FILE_ID, { client });
  assert.equal(head.status, 200);
  assert.equal(client.calls.filter((c) => c[0] === 'media').length, 1, 'HEAD e 304 não baixam do Drive');
});

test('Worker: sem conta do Google conectada não quebra (404)', async () => {
  _resetTrickplayCacheForTests();
  assert.equal(await findTrickplay(FILE_ID, { mode: 'none' }), null);
  const res = await handleTrickplayStream(new Request('https://x/api'), FILE_ID, { client: { mode: 'none' } });
  assert.equal(res.status, 404);
});

// --- Worker: upload do robô (OIDC) ----------------------------------------------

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
  iss: 'https://token.actions.githubusercontent.com', aud: TRICKPLAY_ROBOT_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 300,
  repository: 'cleyziz1/Cine-pomp', ref: 'refs/heads/main',
  workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/trickplay.yml@refs/heads/main', ...over
});

test('robô de trickplay: só o workflow de trickplay abre upload, e só para filmes do catálogo', async () => {
  _resetJwksCacheForTests();
  const { sign, fetcher } = await makeSigner();
  const client = fakeClient();
  const deps = { env: {}, client, catalogFolderIds: new Set(['185iFV7I5x107sxJDTVbSxA9F0pY3GtTr']), isCatalogMovie: async (id) => id === FILE_ID, fetcher };
  const req = async (id, body, auth) => handleTrickplayRobotUploadSession(new Request('https://x/api', {
    method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), id, deps);

  const ok = await req(FILE_ID, { size: 4_600_000, count: 719, interval: 10, width: 320, height: 134, durationSec: 7186.7 }, `Bearer ${await sign(claims())}`);
  assert.equal(ok.status, 200);
  const upload = client.calls.find((c) => c[0] === 'upload')[1];
  assert.deepEqual(upload.parents, ['previewFolder12345']);
  assert.equal(upload.appProperties.cpTrickFor, FILE_ID);
  assert.equal(upload.appProperties.cpTrickCount, '719');
  assert.equal(upload.appProperties.cpTrickDur, '7187');
  assert.equal(client.calls.find((c) => c[0] === 'folder')[2], '_Trickplay Cine Pompeia');

  // Tokens do robô de áudio e do robô de storyboards (outras audiências/workflows) não servem aqui.
  const storyboards = await req(FILE_ID, { size: 10 }, `Bearer ${await sign(claims({ aud: 'cine-pompeia-preview-robot', workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/preview-storyboards.yml@refs/heads/main' }))}`);
  assert.equal(storyboards.status, 403);
  const audio = await req(FILE_ID, { size: 10 }, `Bearer ${await sign(claims({ aud: 'cine-pompeia-audio-robot' }))}`);
  assert.equal(audio.status, 403);
  const otherWf = await req(FILE_ID, { size: 10 }, `Bearer ${await sign(claims({ workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/audio-pt.yml@refs/heads/main' }))}`);
  assert.equal(otherWf.status, 403);
  const branch = await req(FILE_ID, { size: 10 }, `Bearer ${await sign(claims({ ref: 'refs/heads/x', workflow_ref: 'cleyziz1/Cine-pomp/.github/workflows/trickplay.yml@refs/heads/x' }))}`);
  assert.equal(branch.status, 403);
  assert.equal((await req('1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ', { size: 10 }, `Bearer ${await sign(claims())}`)).status, 404);
  assert.equal((await req(FILE_ID, { size: 10 }, 'Bearer nada')).status, 401);
  assert.equal((await req(FILE_ID, { size: 999_000_000 }, `Bearer ${await sign(claims())}`)).status, 400);
});

// --- Disparo do robô ---------------------------------------------------------------

test('disparo: workflow de prévias com o filme preferido, limite separado do robô de áudio', async () => {
  _resetAudioRobotDispatchMemory();
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 204, text: async () => '' }; };
  const env = { GITHUB_ROBOT_TOKEN: 'tok' };
  const T = 1_800_000_000_000;
  assert.equal((await requestAudioRobotRun(env, { fileId: FILE_ID, fetchImpl, cache: null, now: T })).status, 'dispatched');
  const r = await requestAudioRobotRun(env, { fileId: FILE_ID, fetchImpl, cache: null, now: T + 1000, workflow: 'trickplay.yml', inputs: { max: '4', prefer: FILE_ID } });
  assert.equal(r.status, 'dispatched', 'o disparo do áudio não segura o de prévias');
  assert.match(calls[1].url, /\/actions\/workflows\/trickplay\.yml\/dispatches$/);
  assert.deepEqual(calls[1].body.inputs, { max: '4', prefer: FILE_ID });
  const again = await requestAudioRobotRun(env, { fileId: FILE_ID, fetchImpl, cache: null, now: T + 2000, workflow: 'trickplay.yml' });
  assert.equal(again.status, 'throttled');
});

// --- Página ---------------------------------------------------------------------

test('página carrega o leitor de prévias antes do app e a barra usa a proporção do filme', () => {
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const tp = html.indexOf('/trickplay.js');
  const app = html.indexOf('/app.js');
  assert.ok(tp > 0 && tp < app);
  const css = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');
  assert.match(css, /aspect-ratio:\s*var\(--seek-preview-ar/);
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /tryShowTrickplayPreview\(fileId, targetSec\)/);
  assert.match(appJs, /\/trickplay\.bin`/);
});
