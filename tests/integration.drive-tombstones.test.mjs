import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker, { WatchTogetherRoomDO } from '../src/worker.js';
import { normalizeTombstones, removeDriveMovie, restoreDriveMovie } from '../src/shared/catalog-tombstones.mjs';

const id = 'TEST_DRIVE_VIDEO_00000001';
const replacement = 'TEST_DRIVE_VIDEO_00000002';
const folder = 'TEST_DRIVE_FOLDER_0000001';
const password = 'fixture-admin-password';
const signingKey = 'fixture-signing-material-for-catalog';
const video = { id: 'film-one', driveFileId: id, folderId: folder, title: 'Mesmo nome', fileName: 'Mesmo nome.mp4' };
const fixture = () => ({ folders: [{ folderId: folder }], movies: [video], removedMovies: [] });

function fakeStorage() {
  const entries = new Map();
  let tail = Promise.resolve();
  const storage = {
    async get(key) { return structuredClone(entries.get(key)); },
    async put(key, value) { entries.set(key, structuredClone(value)); },
    async delete(key) { entries.delete(key); },
    transaction(callback) {
      const current = tail.then(() => callback(storage));
      tail = current.catch(() => {});
      return current;
    }
  };
  return storage;
}

function adminApi(call, bearer) {
  return (path, method = 'GET', payload) => call(path, {
    method, headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
}

test('legacy tombstones keep exact Drive IDs and do not affect same-name replacements', () => {
  const legacy = { ...fixture(), movies: [video, { ...video, id: 'second', driveFileId: replacement }], removedMovies: [
    { id: video.id, driveFileId: id, title: video.title, reason: 'removed_by_admin' }
  ] };
  const catalog = normalizeTombstones(legacy);
  assert.deepEqual(catalog.movies.map(item => item.driveFileId), [replacement]);
  assert.equal(removeDriveMovie(catalog, id).changed, false);
  const restored = restoreDriveMovie(catalog, video.id);
  assert.equal(restored.movie.title, video.title);
  assert.equal(restored.catalog.tombstones.length, 0);
  assert.deepEqual(restored.catalog.removedMovies, []);
});

test('Worker keeps tombstones across seed reads, manual sync, restart and concurrent snapshots', async t => {
  const storage = fakeStorage();
  const state = { storage, blockConcurrencyWhile(callback) { return callback(); } };
  let object = new WatchTogetherRoomDO(state, {});
  const internal = (method, body) => object.fetch(new Request('https://do.internal/internal/catalog-state', {
    method, body: body === undefined ? undefined : JSON.stringify(body)
  }));
  const env = {
    ENVIRONMENT: 'test', ADMIN_PASSWORD: password, ADMIN_TOKEN_SECRET: signingKey,
    WATCH_TOGETHER_ROOMS: { idFromName: value => value, get: () => ({
      fetch: (url, init) => object.fetch(new Request(url, init))
    }) },
    ASSETS: { async fetch(request) {
      return Response.json(new URL(request.url).pathname === '/drive_catalog.json' ? fixture() : { files: {} });
    } }
  };
  const fetchApi = (path, init) => worker.fetch(new Request('https://cine-fixture.workers.dev' + path, init), env, { waitUntil() {} });
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    networkCalls++;
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'drive.google.com' && url.pathname === '/embeddedfolderview') {
      return new Response('<div id="entry-' + id + '"><div class="flip-entry-title">Mesmo nome.mp4</div></div>');
    }
    return Response.json({ results: [] });
  });
  const unauthenticated = await fetchApi('/api/drive/removed');
  assert.equal(unauthenticated.status, 401);
  const auth = await fetchApi('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
  });
  assert.equal(auth.status, 200);
  const admin = adminApi(fetchApi, (await auth.json()).token);
  const first = await fetchApi('/api/drive/catalog?refresh=1');
  assert.equal(first.status, 200);
  assert.equal((await fetchApi('/api/drive/sync-status')).status, 200);
  assert.equal(networkCalls, 0);
  const deleted = await admin('/api/drive/movies/' + video.id, 'DELETE');
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).drive.status, 'skipped_no_credentials');
  assert.equal((await admin('/api/drive/movies/' + id, 'DELETE')).status, 200);
  const old = (await (await internal('GET')).json()).state;
  assert.equal(old.catalogRevision, 1);
  assert.equal(old.movies.length, 0);
  assert.equal(old.tombstones.length, 1);
  const hidden = await (await admin('/api/drive/removed')).json();
  assert.equal(hidden.removedMovies.length, 1);
  assert.equal(Object.hasOwn(hidden.removedMovies[0], 'snapshot'), false);

  const sync = await admin('/api/drive/sync-folder', 'POST', { folderUrl: 'https://drive.google.com/drive/folders/' + folder });
  assert.equal(sync.status, 200);
  assert.equal((await sync.json()).addedCount, 0);
  object = new WatchTogetherRoomDO(state, {});
  assert.deepEqual((await (await fetchApi('/drive_catalog.json')).json()).movies, []);
  const restored = await admin('/api/drive/movies/' + id + '/restore', 'POST');
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).movie.id, video.id);
  const stale = await internal('PUT', old);
  assert.equal(stale.status, 409);
  assert.equal((await (await fetchApi('/drive_catalog.json')).json()).movies[0].driveFileId, id);
  assert.equal((await admin('/api/drive/movies/' + id, 'DELETE')).status, 200);
  const add = await admin('/api/drive/movies', 'POST', {
    title: video.title, rawUrl: 'https://drive.google.com/file/d/' + id + '/view', poster: '/test.jpg'
  });
  assert.equal(add.status, 200);
  assert.deepEqual((await (await admin('/api/drive/removed')).json()).removedMovies, []);
  const snapshot = (await (await internal('GET')).json()).state;
  assert.equal((await internal('PUT', { ...snapshot, movies: [] })).status, 200);
  object = new WatchTogetherRoomDO(state, {});
  assert.deepEqual((await (await fetchApi('/drive_catalog.json')).json()).movies, [], 'Uma semente não recompõe o estado já persistido.');
});

test('Worker rejects incomplete Drive pagination and preserves catalog and cursor', async t => {
  const storage = fakeStorage();
  const state = { storage, blockConcurrencyWhile(callback) { return callback(); } };
  const catalog = new WatchTogetherRoomDO(state, {});
  const env = {
    ENVIRONMENT: 'test', ADMIN_PASSWORD: password, ADMIN_TOKEN_SECRET: signingKey, GOOGLE_OAUTH_ACCESS_TOKEN: 'fixture',
    WATCH_TOGETHER_ROOMS: { idFromName: value => value, get: () => ({
      fetch: (url, init) => catalog.fetch(new Request(url, init))
    }) },
    ASSETS: { fetch: async () => Response.json(fixture()) }
  };
  let failPage = true;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith('/startPageToken')) return Response.json({ startPageToken: 'durable-fixture-cursor' });
    if (url.pathname.endsWith('/files') && url.searchParams.has('pageToken')) {
      return failPage ? new Response(null, { status: 503 }) : Response.json({ files: [] });
    }
    if (url.pathname.endsWith('/files')) return Response.json({ files: [], nextPageToken: 'page-two' });
    throw Error('A fixture não permite chamadas externas.');
  });
  const call = (path, init) => worker.fetch(new Request('https://isolated.invalid' + path, init), env, { waitUntil() {} });
  const login = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.54' },
    body: JSON.stringify({ password }) });
  const admin = adminApi(call, (await login.json()).token);
  const options = { folderUrl: 'https://drive.google.com/drive/folders/' + folder };
  assert.equal((await admin('/api/drive/sync-folder', 'POST', options)).status, 503);
  assert.equal(await storage.get('catalog_state'), undefined);
  assert.equal((await (await call('/drive_catalog.json')).json()).movies.length, 1);
  failPage = false;
  const completed = await admin('/api/drive/sync-folder', 'POST', options);
  assert.equal((await completed.json()).confirmedEmpty, true);
  const saved = await storage.get('catalog_state');
  assert.equal(saved.driveChangesCursors[folder], 'durable-fixture-cursor');
  assert.equal(saved.movies.length, 1);
});

test('Node saves and restores by ID with an isolated catalog file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cine-drive-catalog-'));
  const file = join(dir, 'catalog.json');
  await writeFile(file, JSON.stringify(fixture()));
  const code = `
    globalThis.fetch = async () => new Response(JSON.stringify({results:[]}));
    const server = require('./server.js').listen(0, '127.0.0.1', () => console.log('TEST_PORT=' + server.address().port));
  `;
  const processUnderTest = spawn(process.execPath, ['-e', code], { env: { ...process.env, VERCEL: '1',
    ADMIN_PASSWORD: password, ADMIN_TOKEN_SECRET: signingKey, CINE_CATALOG_FILE: file }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => processUnderTest.kill());
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Servidor de teste não iniciou.')), 10_000);
    let output = '';
    processUnderTest.stdout.on('data', chunk => {
      output += chunk.toString();
      const match = /TEST_PORT=(\d+)/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    processUnderTest.once('exit', code => { clearTimeout(timer); reject(new Error('Servidor de teste saiu: ' + code)); });
  });
  const fetchApi = (path, init) => fetch('http://127.0.0.1:' + port + path, init);
  const login = await fetchApi('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }) });
  const api = adminApi(fetchApi, (await login.json()).token);
  assert.equal((await api('/api/drive/movies/' + video.id, 'DELETE')).status, 200);
  assert.equal((await api('/api/drive/movies/' + id, 'DELETE')).status, 200);
  const saved = JSON.parse(await readFile(file));
  assert.equal(saved.movies.length, 0);
  assert.equal(saved.tombstones.length, 1);
  assert.deepEqual((await (await fetchApi('/drive_catalog.json')).json()).movies, []);
  assert.equal((await api('/api/drive/movies/' + id + '/restore', 'POST')).status, 200);
  const restored = JSON.parse(await readFile(file));
  assert.deepEqual(restored.tombstones, []);
  assert.deepEqual(restored.movies.map(movie => movie.driveFileId), [id]);
});
