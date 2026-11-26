import assert from 'node:assert/strict';
import test from 'node:test';
import { createDriveClient, driveAppProperties } from '../src/shared/drive-write.mjs';
import { driveCatalogOperations } from '../src/shared/drive-catalog-ops.mjs';
import { coverVersion, readDriveEdit, COVER_LIMIT } from '../src/shared/drive-cover.mjs';

const folder = 'TEST_DRIVE_FOLDER_0000001';
const video = 'TEST_DRIVE_VIDEO_00000001';
const archive = 'TEST_DRIVE_ARCHIVE_00001';
const poster = 'TEST_DRIVE_POSTER_000001';
const folderType = 'application/vnd.google-apps.folder';
const allowed = new Set([folder]);
const keys = { GOOGLE_OAUTH_CLIENT_ID: 'mock', GOOGLE_OAUTH_CLIENT_SECRET: 'mock', GOOGLE_OAUTH_REFRESH_TOKEN: 'mock' };
const jpeg = Uint8Array.of(255, 216, 255, 0, 255, 217);
const videoRow = { id: video, name: 'Teste.mp4', parents: [folder], mimeType: 'video/mp4',
  capabilities: { canTrash: true, canUntrash: true, canDelete: true, canEdit: true, canMoveItemWithinDrive: true } };

function mockDrive(rows = videoRow, list = { files: [] }) {
  const calls = [];
  const client = createDriveClient(keys, { fetcher: async (input, init) => {
    const url = new URL(input);
    const method = init.method;
    const id = url.pathname.split('/').at(-1);
    calls.push({ url, method, body: init.body });
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
    if (method === 'GET' && id === video) return Response.json(rows);
    if (method === 'GET' && id === folder) return Response.json({ id, mimeType: folderType, capabilities: { canAddChildren: true } });
    if (method === 'GET' && id === archive) return Response.json({ id, name: '_Removidos Cine Pompeia', mimeType: folderType, parents: [folder] });
    if (method === 'GET' && id === poster) return Response.json({ id, mimeType: 'image/jpeg', parents: [folder],
      capabilities: { canEdit: true }, appProperties: { cpPosterFor: video } });
    if (method === 'GET' && id === 'files') return Response.json(list);
    if (method === 'POST' && id === 'files') return Response.json({ id: archive, mimeType: folderType, parents: [folder] });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'PATCH') return Response.json({ id });
    throw new Error('Unexpected mock request');
  } });
  return { client, calls };
}

test('Drive trash, restore, permanent confirmation, token cache and parent guard', async () => {
  const { client, calls } = mockDrive();
  const writes = () => calls.filter(call => ['PATCH', 'DELETE'].includes(call.method));
  assert.equal((await client.remove(video, allowed)).status, 'trashed');
  assert.deepEqual(JSON.parse(writes()[0].body), { trashed: true });
  await assert.rejects(client.remove(video, new Set(['WRONG_DRIVE_FOLDER_0001'])), { status: 403 });
  await assert.rejects(client.remove(video, allowed, { permanent: true, title: 'Teste', confirm: 'outra' }), { status: 400 });
  assert.equal(writes().length, 1);
  assert.equal((await client.remove(video, allowed, { permanent: true, title: 'Teste', confirm: 'Teste' })).status, 'deleted_permanently');
  assert.equal(calls.filter(call => call.url.hostname === 'oauth2.googleapis.com').length, 1);
  const trashed = mockDrive({ ...videoRow, trashed: true });
  assert.equal((await trashed.client.restore(video, allowed)).status, 'restored');
  assert.deepEqual(JSON.parse(trashed.calls.at(-1).body), { trashed: false });
  await assert.rejects(mockDrive({ ...videoRow, mimeType: folderType }).client.remove(video, allowed), { status: 403 });
});

test('Drive moves a video when it cannot trash it and restores from the validated archive', async () => {
  const { client, calls } = mockDrive({ ...videoRow, capabilities: { canMoveItemWithinDrive: true } });
  const result = await client.remove(video, allowed);
  assert.equal(result.status, 'moved');
  assert.equal(calls.at(-1).url.searchParams.get('addParents'), archive);
  assert.equal(calls.at(-1).url.searchParams.get('removeParents'), folder);
  const moved = mockDrive({ ...videoRow, parents: [archive] });
  assert.equal((await moved.client.restore(video, allowed, result)).status, 'restored');
  assert.equal(moved.calls.at(-1).url.searchParams.get('addParents'), folder);
  assert.equal(moved.calls.at(-1).url.searchParams.get('removeParents'), archive);
});

test('Drive shares only bounded appProperties and writes a marked JPEG sibling in the same folder', async () => {
  const properties = driveAppProperties({ title: '🎥'.repeat(100), posterLocked: true });
  assert.ok(Buffer.byteLength('cpTitle' + properties.cpTitle) <= 124);
  assert.equal(properties.cpPosterLocked, 'true');
  const { client, calls } = mockDrive(videoRow, { files: [{ id: poster }] });
  assert.equal((await client.reflect(video, allowed, { title: 'Novo' }, { cover: jpeg })).status, 'updated');
  const metadata = JSON.parse(calls.find(call => call.method === 'PATCH').body);
  assert.equal(metadata.name, undefined);
  assert.equal(metadata.appProperties.cpTitle, 'Novo');
  const upload = calls.find(call => call.url.pathname.startsWith('/upload/'));
  assert.equal(upload.method, 'PATCH');
  assert.ok(upload.url.pathname.endsWith(poster));
  assert.match(await upload.body.text(), /Teste\.mp4\.cp-poster\.jpg/);
  assert.equal(JSON.parse(calls.at(-1).body).contentHints.thumbnail.mimeType, 'image/jpeg');
});

test('verified service-account JWT is RS256 and tokens are cached across calls', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256',
    modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1) }, true, ['sign', 'verify']);
  const privateBytes = await crypto.subtle.exportKey('pkcs8', keys.privateKey);
  const email = 'fixture@example.iam.gserviceaccount.com';
  const fixture = { type: 'service_account', client_email: email,
    private_key: '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(privateBytes).toString('base64') + '\n-----END PRIVATE KEY-----' };
  let exchanges = 0;
  const client = createDriveClient({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(fixture) }, { fetcher: async (input, init) => {
    if (new URL(input).hostname === 'oauth2.googleapis.com') {
      exchanges++;
      const [header, claims, sig] = init.body.get('assertion').split('.');
      assert.equal(JSON.parse(Buffer.from(header, 'base64url')).alg, 'RS256');
      assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).scope, 'https://www.googleapis.com/auth/drive.file');
      assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', keys.publicKey, Buffer.from(sig, 'base64url'), Buffer.from(header + '.' + claims)));
      return Response.json({ access_token: 'fixture', expires_in: 3600 });
    }
    return Response.json(videoRow);
  } });
  await Promise.all([client.remove(video, allowed), client.remove(video, allowed)]);
  assert.equal(exchanges, 1);
});

test('queue persists a tombstone before calling Google and retries transient failures once due', async () => {
  let catalog = { folders: [{ folderId: folder }], movies: [{ id: 'fixture', driveFileId: video, title: 'Teste' }] };
  let now = 1_900_000_000_000;
  let calls = 0;
  let cleanups = 0;
  const client = createDriveClient(keys, { fetcher: async (input, init) => {
    if (new URL(input).hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
    if (init.method === 'GET') return Response.json(videoRow);
    assert.equal(catalog.movies.length, 0);
    assert.equal(catalog.tombstones.length, 1);
    if (++calls === 1) return new Response(null, { status: 429 });
    return Response.json({ id: video, trashed: true });
  } });
  const ops = driveCatalogOperations({ client, env: {}, now: () => now, read: async () => catalog,
    change: async apply => { const changed = apply(structuredClone(catalog)); catalog = changed.catalog || catalog; return changed.value; },
    cleanup: async () => { cleanups++; } });
  assert.equal((await ops.remove('fixture')).drive.status, 'queued');
  await ops.drain();
  assert.equal(calls, 1);
  now += 20_001;
  await ops.drain();
  assert.equal(catalog.tombstones[0].drive.status, 'trashed');
  assert.equal(cleanups, 1);
});

test('cover accepts bounded JPEG multipart and TMDB, rejects oversized and unsafe origins', async () => {
  const form = new FormData();
  form.set('metadata', JSON.stringify({ title: 'Novo', rename: true }));
  form.set('posterFile', new Blob([jpeg], { type: 'image/jpeg' }), 'fixture.jpg');
  const result = await readDriveEdit(new Request('https://test.invalid/', { method: 'PUT', body: form }));
  assert.deepEqual(result.cover, jpeg);
  assert.equal(result.rename, true);
  assert.equal((await coverVersion(result.cover)).length, 64);
  const edit = payload => new Request('https://test.invalid/', { method: 'PUT', body: JSON.stringify(payload) });
  await assert.rejects(readDriveEdit(edit({ posterUrl: 'https://image.tmdb.org.example.invalid/test.jpg' })), { status: 400 });
  await assert.rejects(readDriveEdit(edit({ tmdbPosterPath: '/cover.jpg' }), {}, async () =>
    new Response(new Uint8Array(COVER_LIMIT + 1), { headers: { 'Content-Type': 'image/jpeg' } })), { status: 413 });
  const tmdb = await readDriveEdit(edit({ tmdbPosterPath: '/cover.jpg' }), {}, async (url, options) => {
    assert.equal(String(url), 'https://image.tmdb.org/t/p/w500/cover.jpg');
    assert.equal(options.redirect, 'error');
    return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } });
  });
  assert.deepEqual(tmdb.cover, jpeg);
});
