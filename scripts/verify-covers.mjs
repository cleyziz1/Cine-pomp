#!/usr/bin/env node
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const { values } = parseArgs({ options: { url: { type: 'string' }, sha: { type: 'string' } } });
const target = new URL(values.url);
assert.equal(target.pathname, '/');
const local = ['localhost', '127.0.0.1'].includes(target.hostname);
assert.ok(!target.username && !target.password && !target.search && !target.hash);
if (!local) {
  assert.ok(target.protocol === 'https:' &&
    (target.hostname.endsWith('-cleyziz1s-projects.vercel.app') ||
    (target.hostname.endsWith('.cz-santosf.workers.dev') && target.hostname !== 'cine-pomp.cz-santosf.workers.dev')));
}
const password = process.env.CINE_TEST_ADMIN_PASSWORD;
assert.ok(password, 'Defina CINE_TEST_ADMIN_PASSWORD no ambiente de teste.');
const headers = process.env.VERCEL_AUTOMATION_BYPASS_SECRET && target.hostname.endsWith('-cleyziz1s-projects.vercel.app')
  ? { 'x-vercel-protection-bypass': process.env.VERCEL_AUTOMATION_BYPASS_SECRET } : {};
const request = (path, config = {}) => fetch(new URL(path, target), {
  ...config, headers: { ...headers, ...config.headers }, redirect: 'error', signal: AbortSignal.timeout(10000)
});
const health = await request('/api/health').then(response => response.json());
assert.equal(health.tmdbConfigured, true, 'TMDB indisponível no ambiente de teste.');
if (!local) {
  assert.match(values.sha || '', /^[a-f0-9]{40}$/);
  assert.ok(['test', 'staging'].includes(health.environment) && health.testDataReady === true);
  assert.equal(health.releaseSha, values.sha);
}
assert.equal((await request('/api/admin/covers/status')).status, 401);
const login = await request('/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
});
assert.equal(login.status, 200);
const { token } = await login.json();
assert.ok(token);
const admin = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
const getJson = async (path, options) => {
  const response = await request(path, options);
  assert.ok(response.ok, path + ' HTTP ' + response.status);
  return response.json();
};

for (let round = 1; round <= 2; round++) {
  const driveId = 'TEST_COVER_' + crypto.randomUUID().replaceAll('-', '');
  const title = 'Carros 2 (2011) 1080p Dublado JohnL.mp4';
  const added = await getJson('/api/drive/movies', {
    method: 'POST', headers: admin,
    body: JSON.stringify({ title, year: '2011', rawUrl: 'https://drive.google.com/file/d/' + driveId + '/view' })
  });
  assert.equal(added.movie.rating, null);
  assert.equal(added.movie.poster, '');
  const started = Date.now();
  let movie;
  while (Date.now() - started < 60_000) {
    const catalog = await getJson('/api/drive/catalog');
    movie = catalog.movies.find(item => item.driveFileId === driveId);
    if (movie?.posterStatus === 'ok') break;
    if (movie?.coverJob?.state === 'review') throw new Error('Capa pendente: ' + movie.coverJob.code);
    await delay(800);
  }
  assert.equal(movie?.posterStatus, 'ok', 'Nenhuma capa verificada em até 60 segundos.');
  assert.equal(Number(movie.tmdbId), 49013);
  assert.equal(movie.title, 'Carros 2');
  const cover = new URL(movie.poster, target);
  assert.ok(cover.origin === target.origin || cover.origin === 'https://image.tmdb.org');
  const asset = await fetch(cover, { headers: cover.origin === target.origin ? headers : {}, signal: AbortSignal.timeout(10000) });
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') || '', /^image\//);
  assert.ok((await asset.arrayBuffer()).byteLength > 1024);
  if (movie.posterLocal) assert.match(asset.headers.get('cache-control'), /immutable/);
  const status = await getJson('/api/admin/covers/status', { headers: admin });
  assert.ok(status.counts.ok >= round);
  const audit = await getJson('/api/admin/movies-health', { headers: admin });
  const record = audit.movies.find(item => item.driveFileId === driveId);
  assert.equal(record.posterStatus, 'ok');
  assert.equal(record.audioCodec, 'Desconhecido');
  assert.equal(record.overallStatus, 'Parcialmente disponível');
  console.log(JSON.stringify({ round, result: 'ok', elapsedMs: Date.now() - started, stored: Boolean(movie.posterLocal) }));
}
