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
const jpeg = Uint8Array.of(255, 216, 255, 0, 255, 217);
const video = { id: 'film-one', driveFileId: id, folderId: folder, title: 'Mesmo nome', fileName: 'Mesmo nome.mp4', category: 'Google Drive', poster: 'data:image/jpeg;base64,/9j/AP/Z' };
const fixture = () => ({ folders: [{ folderId: folder }], movies: [video], removedMovies: [] });

async function assertGenresBeforeDelete(call, admin) {
  assert.equal((await call('/api/admin/genres/migrate', { method: 'POST' })).status, 401);
  for (const path of ['/drive_catalog.json', '/api/drive/catalog']) {
    const { movies } = await (await call(path)).json();
    assert.equal(movies[0].category, '');
    assert.equal(movies[0].genresStatus, 'pending');
  }
  const assign = '/api/drive/movies/' + video.id;
  assert.equal((await admin(assign, 'PUT', { genres: ['Auto'] })).status, 400);
  assert.equal((await admin(assign, 'PUT', { genres: ['Ação', 'Aventura'] })).status, 200);
  const { rows } = await (await call('/api/catalog/home')).json();
  assert.deepEqual(rows.map(row => row.kind), ['genre', 'genre', 'all']);
  assert.ok(rows.every(row => row.movieIds.includes(video.id)));
  const compact = await (await call('/api/drive/catalog?layout=ids')).json();
  assert.deepEqual(compact.homeRows, rows);
  assert.equal(compact.movies[0].id, video.id);
  assert.equal(Object.hasOwn(compact, 'rows'), false);
  const artwork = '/api/catalog/artwork/' + id + '/poster';
  assert.match(compact.movies[0].poster, new RegExp('^' + artwork + '\\?v=[0-9a-z]+$'));
  const image = await call(compact.movies[0].poster);
  assert.equal(image.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), jpeg);
  assert.equal((await call('/api/catalog/artwork/' + id + '/rawUrl')).status, 404);
  const { genres } = await (await call('/api/catalog/genres')).json();
  assert.deepEqual(genres.map(item => item.count), [1, 1]);
  assert.equal((await admin('/api/admin/genres/classify/' + video.id, 'POST')).status, 409);
}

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

async function verifyLocalCover(call, bearer, movieId = video.id) {
  const form = new FormData();
  form.set('metadata', JSON.stringify({ title: video.title }));
  form.set('posterFile', new Blob([jpeg], { type: 'image/jpeg' }), 'test.jpg');
  const edited = await call('/api/drive/movies/' + movieId, {
    method: 'PUT', headers: { Authorization: 'Bearer ' + bearer }, body: form
  });
  assert.equal(edited.status, 200);
  const { movie, drive } = await edited.json();
  assert.equal(drive.status, 'skipped_no_credentials');
  const image = await call(movie.poster);
  assert.equal(image.status, 200);
  assert.match(image.headers.get('content-type'), /^image\/jpeg/);
  assert.match(image.headers.get('etag'), /^"[a-f0-9]{64}"$/);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), jpeg);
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
    ENVIRONMENT: 'test', CINE_GENRES_ENRICHMENT: '0', ADMIN_PASSWORD: password, ADMIN_TOKEN_SECRET: signingKey,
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
  const { token } = await auth.json();
  const admin = adminApi(fetchApi, token);
  assert.equal((await fetchApi('/api/admin/drive/status')).status, 401);
  assert.equal((await (await admin('/api/admin/drive/status')).json()).mode, 'none');
  const first = await fetchApi('/api/drive/catalog?refresh=1');
  assert.equal(first.status, 200);
  assert.equal(networkCalls, 0);
  const migrated = await admin('/api/admin/genres/migrate', 'POST');
  assert.deepEqual(await migrated.json(), { ok: true, changed: 1, queued: 1 });
  assert.equal((await storage.get('genre_backup:0')).movies[0].category, 'Google Drive');
  assert.deepEqual(await (await admin('/api/admin/genres/migrate', 'POST')).json(), { ok: true, changed: 0, queued: 0 });
  await assertGenresBeforeDelete(fetchApi, admin);
  const beforeDelete = (await (await internal('GET')).json()).state.catalogRevision;
  const deleted = await admin('/api/drive/movies/' + video.id, 'DELETE');
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).drive.status, 'skipped_no_credentials');
  assert.equal((await admin('/api/drive/movies/' + id, 'DELETE')).status, 200);
  const old = (await (await internal('GET')).json()).state;
  assert.equal(old.catalogRevision, beforeDelete + 1);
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
    title: video.title, rawUrl: 'https://drive.google.com/file/d/' + id + '/view', poster: '/test.jpg',
    genres: ['Comédia'], genresLocked: true
  });
  assert.equal(add.status, 200);
  assert.equal((await add.json()).movie.category, 'Comédia');
  assert.deepEqual((await (await admin('/api/drive/removed')).json()).removedMovies, []);
  await verifyLocalCover(fetchApi, token, (await (await fetchApi('/drive_catalog.json')).json()).movies[0].id);
  const actions = await (await admin('/api/admin/actions')).json();
  assert.equal(actions.actions[0].status, 'skipped_no_credentials');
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
    ADMIN_PASSWORD: password, ADMIN_TOKEN_SECRET: signingKey, CINE_CATALOG_FILE: file, GOOGLE_SERVICE_ACCOUNT_JSON: '',
    GOOGLE_OAUTH_CLIENT_ID: '', GOOGLE_OAUTH_CLIENT_SECRET: '', GOOGLE_OAUTH_REFRESH_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const { token } = await login.json();
  const api = adminApi(fetchApi, token);
  assert.equal((await (await api('/api/admin/drive/status')).json()).write, false);
  await assertGenresBeforeDelete(fetchApi, api);
  await verifyLocalCover(fetchApi, token);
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
  const result = await (await api('/api/drive/movies/bulk-delete', 'POST', { ids: [id, replacement] })).json();
  assert.deepEqual(result.results.map(item => item.success), [true, false]);
  const added = await api('/api/drive/movies', 'POST', {
    title: 'Teste de gênero', rawUrl: 'https://drive.google.com/file/d/' + replacement + '/view',
    genres: ['Comédia'], genresLocked: true, autoFetchCover: false
  });
  assert.equal(added.status, 200);
  assert.equal((await added.json()).movie.category, 'Comédia');
});
