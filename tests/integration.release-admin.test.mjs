import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import worker from '../src/worker.js';
import { registerDriveWatch, socketOriginAllowed } from '../src/shared/backend-security.mjs';

test('Worker fails closed for missing independent key and protects media preparation and Drive webhooks', async () => {
  const url = 'https://fixture.invalid';
  const env = { ADMIN_PASSWORD: 'fixture-only', GOOGLE_DRIVE_WEBHOOK_TOKEN: 'fixture-channel' };
  const post = (route, headers = {}) => worker.fetch(new Request(url + route, {
    method: 'POST', headers, body: '{}'
  }), env, {});
  assert.equal((await post('/api/auth/login')).status, 503);
  assert.equal((await post('/api/videos/12345678901234567890/prepare-audio')).status, 403);
  assert.equal((await post('/api/drive/watch')).status, 403);
  assert.equal((await post('/api/drive/webhook')).status, 401);
  assert.equal((await post('/api/drive/webhook', { 'X-Goog-Channel-Token': 'wrong' })).status, 401);
  assert.equal((await post('/api/drive/webhook', { 'X-Goog-Channel-Token': 'fixture-channel', 'X-Goog-Resource-State': 'sync' })).status, 200);
  assert.equal((await worker.fetch(new Request(url + '/api/health'), env, {})).status, 200);
});

test('Drive registration sends the channel token without returning it, and Socket.IO origins are exact', async () => {
  const result = await registerDriveWatch({
    oauth: 'fixture-oauth', address: 'https://site.invalid/api/drive/webhook', token: 'fixture-channel',
    pageToken: 'cursor',
    fetchImpl: async (url, options) => {
      assert.equal(url.hostname, 'www.googleapis.com');
      assert.equal(JSON.parse(options.body).token, 'fixture-channel');
      return Response.json({ id: 'channel', resourceId: 'resource', token: 'fixture-channel' });
    }
  });
  assert.equal(result.channel.id, 'channel');
  assert.equal(result.channel.token, undefined);
  assert.equal(socketOriginAllowed('https://real.invalid', 'https://real.invalid'), true);
  assert.equal(socketOriginAllowed('https://real.invalid.example', 'https://real.invalid'), false);
});

test('Worker admin fails closed without a configured password, even with a signing secret', async () => {
  const env = { ADMIN_TOKEN_SECRET: 'local-test-signing-key' };
  const url = 'https://fixture.invalid';
  const login = new Request(url + '/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'fixture' }) });
  const loginResponse = await worker.fetch(login, env, {});
  assert.equal(loginResponse.status, 503);
  assert.equal((await loginResponse.json()).token, undefined);
  const read = new Request(url + '/api/admin/movies-health', { headers: { Authorization: 'Bearer invalid.token' } });
  assert.equal((await worker.fetch(read, env, {})).status, 403);
});

test('Node admin fails closed without a configured password', () => {
  const output = execFileSync(process.execPath, ['-e', `
    const app = require('./server.js');
    const listener = app.listen(0, '127.0.0.1', async () => {
      try {
        const base = 'http://127.0.0.1:' + listener.address().port;
        const r = await fetch(base + '/api/auth/login', {
          method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({password:'fixture'})
        });
        console.log('LOGIN_STATUS=' + r.status);
        await r.body.cancel();
        for (const path of ['/api/drive/watch','/api/drive/webhook','/api/videos/12345678901234567890/prepare-audio']) {
          const protectedRoute = await fetch(base + path, { method: 'POST' });
          console.log(path + '=' + protectedRoute.status);
          await protectedRoute.body.cancel();
        }
      } finally { listener.close(); }
    });
  `], { env: { ...process.env, VERCEL: '1', ADMIN_PASSWORD: '', ADMIN_TOKEN_SECRET: 'local-test-signing-key' },
    encoding: 'utf8', timeout: 12000 });
  assert.match(output, /LOGIN_STATUS=503/);
  assert.match(output, /drive\/watch=403/);
  assert.match(output, /drive\/webhook=401/);
  assert.match(output, /prepare-audio=403/);
});
