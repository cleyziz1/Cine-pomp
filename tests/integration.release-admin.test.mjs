import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import worker from '../src/worker.js';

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
      } finally { listener.close(); }
    });
  `], { env: { ...process.env, VERCEL: '1', ADMIN_PASSWORD: '', ADMIN_TOKEN_SECRET: 'local-test-signing-key' },
    encoding: 'utf8', timeout: 12000 });
  assert.match(output, /LOGIN_STATUS=503/);
});
