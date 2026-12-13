import assert from 'node:assert/strict';
import test from 'node:test';
import { createDriveClient, uploadVideoType } from '../src/shared/drive-write.mjs';
import { driveEnv, signOAuthState, verifyOAuthState, consentUrl, exchangeOAuthCode, allowedReturnOrigin } from '../src/shared/drive-oauth.mjs';
import { readUploadRequest, replaceMovieFile, uploadMovieBody } from '../src/shared/drive-upload.mjs';

const folder = 'TEST_DRIVE_FOLDER_0000001';
const video = 'TEST_DRIVE_VIDEO_00000002';
const folderType = 'application/vnd.google-apps.folder';
const allowed = new Set([folder]);
const oauth = { GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret', GOOGLE_OAUTH_REFRESH_TOKEN: 'refresh' };
const sessionUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc';

function uploadDrive({ canAddChildren = true, driveId, env = oauth } = {}) {
  const calls = [];
  const client = createDriveClient(env, { fetcher: async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
    const id = url.pathname.split('/').at(-1);
    if (url.pathname.startsWith('/upload/')) return new Response(null, { status: 200, headers: { Location: sessionUrl } });
    if (id === folder) return Response.json({ id, mimeType: folderType, driveId, capabilities: { canAddChildren } });
    if (id === video) return Response.json({ id, name: 'Duna 2024.mkv', mimeType: 'video/x-matroska', parents: [folder] });
    throw new Error('unexpected ' + url);
  } });
  return { client, calls };
}

test('admin upload opens a resumable Drive session for the browser origin', async () => {
  const { client, calls } = uploadDrive();
  const session = await client.startUpload(folder, allowed, { fileName: 'Duna 2024.mkv', mimeType: '', sizeBytes: 5e9,
    origin: 'https://cine-pomp.vercel.app' });
  assert.equal(session.uploadUrl, sessionUrl);
  assert.equal(session.chunkSizeBytes % (256 * 1024), 0);
  const init = calls.at(-1).init;
  assert.equal(init.headers.Origin, 'https://cine-pomp.vercel.app');
  assert.equal(init.headers['X-Upload-Content-Type'], 'video/x-matroska');
  assert.equal(init.headers['X-Upload-Content-Length'], '5000000000');
  assert.deepEqual(JSON.parse(init.body).parents, [folder]);
  assert.deepEqual(await client.uploadedVideo(video, allowed), { id: video, name: 'Duna 2024.mkv', mimeType: 'video/x-matroska' });
});

test('admin upload refuses non-video files, wrong folders and service accounts without a shared drive', async () => {
  const { client } = uploadDrive();
  await assert.rejects(client.startUpload(folder, allowed, { fileName: 'notas.txt', mimeType: 'text/plain', sizeBytes: 10 }), { code: 'invalid_upload_type' });
  await assert.rejects(client.startUpload(folder, allowed, { fileName: 'a.mp4', sizeBytes: 0 }), { code: 'invalid_upload_size' });
  await assert.rejects(client.startUpload('OTHER_DRIVE_FOLDER_000001', allowed, { fileName: 'a.mp4', sizeBytes: 10 }), { status: 403 });
  await assert.rejects(uploadDrive({ canAddChildren: false }).client.startUpload(folder, allowed, { fileName: 'a.mp4', sizeBytes: 10 }), { status: 403 });
  assert.equal(uploadVideoType('x.MP4', ''), 'video/mp4');
  assert.equal(uploadVideoType('x.bin', 'application/octet-stream'), null);
});

test('stored OAuth token completes env only when the client is configured', () => {
  const base = { GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret' };
  assert.equal(driveEnv(base, 'saved').GOOGLE_OAUTH_REFRESH_TOKEN, 'saved');
  assert.equal(driveEnv({ ...base, GOOGLE_OAUTH_REFRESH_TOKEN: 'env' }, 'saved').GOOGLE_OAUTH_REFRESH_TOKEN, 'env');
  assert.equal(driveEnv({}, 'saved').GOOGLE_OAUTH_REFRESH_TOKEN, undefined);
  assert.equal(createDriveClient(driveEnv(base, 'saved')).mode, 'oauth');
});

test('OAuth state is signed, expires and only returns to known origins', async () => {
  const state = await signOAuthState('s3cret', { returnOrigin: 'https://cine-pomp.vercel.app', redirectUri: 'https://w.dev/cb' }, 1000);
  assert.deepEqual(await verifyOAuthState('s3cret', state, 2000), { returnOrigin: 'https://cine-pomp.vercel.app', redirectUri: 'https://w.dev/cb' });
  assert.equal(await verifyOAuthState('other', state, 2000), null);
  assert.equal(await verifyOAuthState('s3cret', state, 1000 + 11 * 60_000), null);
  assert.equal(await verifyOAuthState('s3cret', state.slice(0, -2) + 'xx', 2000), null);
  assert.equal(allowedReturnOrigin('https://evil.example'), null);
  const url = new URL(consentUrl({ GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 's' }, 'https://w.dev/cb', state));
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive');
});

test('OAuth code exchange requires Drive scope and a refresh token', async () => {
  const env = { GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 's' };
  const reply = body => async () => Response.json(body);
  assert.equal(await exchangeOAuthCode(env, 'c', 'u', reply({ refresh_token: 'r', scope: 'https://www.googleapis.com/auth/drive' })), 'r');
  await assert.rejects(exchangeOAuthCode(env, 'c', 'u', reply({ refresh_token: 'r', scope: 'openid' })), { code: 'drive_scope_denied' });
  await assert.rejects(exchangeOAuthCode(env, 'c', 'u', reply({ scope: 'https://www.googleapis.com/auth/drive' })), { code: 'drive_refresh_token_missing' });
});

test('replacing a movie file keeps title, poster and id but drops old file data', () => {
  const catalog = { movies: [{ id: 'drive_OLD', title: 'Duna', poster: '/p.jpg', driveFileId: 'OLD_DRIVE_FILE_0000000001',
    duration: 100, audioTracks: [{ language: 'en' }], fileName: 'old.mkv' }], tombstones: [] };
  const { movie, oldFileId } = replaceMovieFile(catalog, 'drive_OLD', { id: video, name: 'Duna dublado.mkv' }, folder);
  assert.equal(oldFileId, 'OLD_DRIVE_FILE_0000000001');
  assert.equal(movie.id, 'drive_OLD');
  assert.equal(movie.title, 'Duna');
  assert.equal(movie.driveFileId, video);
  assert.equal(movie.streamUrl, `/api/gdrive/stream/${video}`);
  assert.equal(movie.duration, undefined);
  assert.equal(movie.audioTracks, undefined);
  assert.throws(() => replaceMovieFile(catalog, 'missing', { id: video, name: 'x' }, folder), { status: 404 });
  const request = readUploadRequest({ title: '', year: '2024', category: 'Auto', driveFileId: video });
  assert.deepEqual(uploadMovieBody(request, { id: video, name: 'Duna.mkv' }),
    { title: 'Duna.mkv', year: '2024', rawUrl: `https://drive.google.com/file/d/${video}/view` });
});

test('Drive status explains why the catalog folder is inaccessible', async () => {
  const client = createDriveClient(oauth, { fetcher: async input => {
    if (new URL(input).hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
    return Response.json({ error: { errors: [{ reason: 'accessNotConfigured' }] } }, { status: 403 });
  } });
  const status = await client.status(allowed, true);
  assert.equal(status.googleStatus, 403);
  assert.equal(status.googleReason, 'accessNotConfigured');
  assert.match(status.detail, /Google Drive API está desativada/);
});

test('Drive requests avoid redirect "error", which Cloudflare Workers reject', async () => {
  const client = createDriveClient(oauth, { fetcher: async (input, init) => {
    // Workers: TypeError Invalid redirect value, must be one of "follow" or "manual".
    if (init.redirect === 'error') throw new TypeError('Invalid redirect value');
    if (new URL(input).hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture', expires_in: 3600 });
    return Response.json({ id: folder, mimeType: folderType, capabilities: { canAddChildren: true } });
  } });
  const status = await client.status(allowed, true);
  assert.equal(status.folderAccessible, true);
});
