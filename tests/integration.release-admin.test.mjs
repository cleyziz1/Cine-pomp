import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import worker from '../src/worker.js';

const TEST_PW = 'test-only-strong-admin-pw-2026!';
const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function makeWorkerEnv(overrides = {}) {
  return {
    ENVIRONMENT: 'production',
    ADMIN_PASSWORD: TEST_PW,
    ADMIN_TOKEN_SECRET: TEST_SECRET,
    ASSETS: {
      async fetch() {
        return new Response(JSON.stringify({ movies: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    },
    ...overrides
  };
}

test('Worker admin contract: missing ADMIN_* -> 503 admin_not_configured, wrong pw -> 401, right pw -> token, /me & admin route -> 200, no token -> 401, excess -> 429', async () => {
  const baseUrl = 'https://fixture.invalid';

  // 1. Sem ADMIN_PASSWORD ou sem ADMIN_TOKEN_SECRET -> 503 admin_not_configured + /api/health adminConfigured: false
  for (const incompleteEnv of [
    { ENVIRONMENT: 'production', ADMIN_PASSWORD: '', ADMIN_TOKEN_SECRET: TEST_SECRET },
    { ENVIRONMENT: 'production', ADMIN_PASSWORD: TEST_PW, ADMIN_TOKEN_SECRET: '' },
    { ENVIRONMENT: 'preview', ADMIN_PASSWORD: TEST_PW, ADMIN_TOKEN_SECRET: TEST_SECRET }
  ]) {
    const healthRes = await worker.fetch(new Request(`${baseUrl}/api/health`), incompleteEnv, {});
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.adminConfigured, false);

    const login503 = await worker.fetch(
      new Request(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.201' },
        body: JSON.stringify({ password: TEST_PW })
      }),
      incompleteEnv,
      {}
    );
    assert.equal(login503.status, 503);
    const body503 = await login503.json();
    assert.equal(body503.code, 'admin_not_configured');
    assert.equal(body503.error, 'Administração não configurada no servidor.');
    assert.equal(body503.token, undefined);

    const unauthAdmin = await worker.fetch(
      new Request(`${baseUrl}/api/admin/diagnostics`, {
        headers: { Authorization: 'Bearer invalid.token' }
      }),
      incompleteEnv,
      {}
    );
    assert.equal(unauthAdmin.status, 401);
  }

  // 2. Com ADMIN_PASSWORD + ADMIN_TOKEN_SECRET configurados
  const env = makeWorkerEnv();
  const healthOk = await (await worker.fetch(new Request(`${baseUrl}/api/health`), env, {})).json();
  assert.equal(healthOk.adminConfigured, true);

  // Rota admin sem token -> 401
  const noTokenRes = await worker.fetch(new Request(`${baseUrl}/api/admin/diagnostics`), env, {});
  assert.equal(noTokenRes.status, 401);

  // Senha errada -> 401 "Senha incorreta."
  const wrongRes = await worker.fetch(
    new Request(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.202' },
      body: JSON.stringify({ password: 'senha-errada' })
    }),
    env,
    {}
  );
  assert.equal(wrongRes.status, 401);
  assert.equal((await wrongRes.json()).error, 'Senha incorreta.');

  // Senha certa -> 200 + token válido em /api/auth/me e em rota admin
  const okRes = await worker.fetch(
    new Request(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.202' },
      body: JSON.stringify({ password: TEST_PW })
    }),
    env,
    {}
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.ok(okBody.token);

  const meRes = await worker.fetch(
    new Request(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${okBody.token}` } }),
    env,
    {}
  );
  assert.equal(meRes.status, 200);
  assert.deepEqual(await meRes.json(), { authenticated: true, role: 'admin' });

  const adminDiagRes = await worker.fetch(
    new Request(`${baseUrl}/api/admin/diagnostics`, { headers: { Authorization: `Bearer ${okBody.token}` } }),
    env,
    {}
  );
  assert.equal(adminDiagRes.status, 200);

  // Logout revoga token -> rota admin retorna 401
  await worker.fetch(
    new Request(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${okBody.token}` }
    }),
    env,
    {}
  );
  const afterLogoutRes = await worker.fetch(
    new Request(`${baseUrl}/api/admin/diagnostics`, { headers: { Authorization: `Bearer ${okBody.token}` } }),
    env,
    {}
  );
  assert.equal(afterLogoutRes.status, 401);

  // 8 tentativas erradas -> 9ª retorna 429 "Muitas tentativas. Aguarde e tente de novo."
  const rlIp = '198.51.100.203';
  for (let i = 0; i < 8; i++) {
    const r = await worker.fetch(
      new Request(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': rlIp },
        body: JSON.stringify({ password: `err-${i}` })
      }),
      env,
      {}
    );
    assert.equal(r.status, 401);
  }
  const r429 = await worker.fetch(
    new Request(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': rlIp },
      body: JSON.stringify({ password: TEST_PW })
    }),
    env,
    {}
  );
  assert.equal(r429.status, 429);
  assert.equal((await r429.json()).error, 'Muitas tentativas. Aguarde e tente de novo.');
});

test('Node server.js admin contract: missing ADMIN_* -> 503 admin_not_configured, wrong pw -> 401, right pw -> token, /me & admin route -> 200, no token -> 401, excess -> 429', () => {
  // Caso A: sem ADMIN_PASSWORD -> 503 admin_not_configured e adminConfigured: false
  const unconfiguredOut = execFileSync(
    process.execPath,
    [
      '-e',
      `
      const app = require('./server.js');
      const listener = app.listen(0, '127.0.0.1', async () => {
        try {
          const base = 'http://127.0.0.1:' + listener.address().port;
          const h = await (await fetch(base + '/api/health')).json();
          const r = await fetch(base + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: 'any' })
          });
          const body = await r.json();
          const adm = await fetch(base + '/api/admin/diagnostics');
          console.log(JSON.stringify({ healthAdmin: h.adminConfigured, status: r.status, code: body.code, error: body.error, admStatus: adm.status }));
        } finally {
          listener.close();
          process.exit(0);
        }
      });
    `
    ],
    {
      env: { ...process.env, VERCEL: '1', ADMIN_PASSWORD: '', ADMIN_TOKEN_SECRET: TEST_SECRET },
      encoding: 'utf8',
      timeout: 15000
    }
  );
  const uncfgLine = unconfiguredOut.trim().split(/\r?\n/).pop();
  const uncfg = JSON.parse(uncfgLine);
  assert.equal(uncfg.healthAdmin, false);
  assert.equal(uncfg.status, 503);
  assert.equal(uncfg.code, 'admin_not_configured');
  assert.equal(uncfg.error, 'Administração não configurada no servidor.');
  assert.equal(uncfg.admStatus, 401);

  // Caso B: configurado -> fluxo completo (401 sem token, 401 senha errada, 200 token, /me, rota admin, 429 após excesso)
  const configuredOut = execFileSync(
    process.execPath,
    [
      '-e',
      `
      const app = require('./server.js');
      const listener = app.listen(0, '127.0.0.1', async () => {
        try {
          const base = 'http://127.0.0.1:' + listener.address().port;
          const h = await (await fetch(base + '/api/health')).json();
          const noTok = await fetch(base + '/api/admin/diagnostics');
          const badPw = await fetch(base + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.50' },
            body: JSON.stringify({ password: 'wrong' })
          });
          const badPwJson = await badPw.json();
          const goodPw = await fetch(base + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.50' },
            body: JSON.stringify({ password: process.env.ADMIN_PASSWORD })
          });
          const goodJson = await goodPw.json();
          const me = await (await fetch(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + goodJson.token } })).json();
          const diag = await fetch(base + '/api/admin/diagnostics', { headers: { Authorization: 'Bearer ' + goodJson.token } });

          for (let i = 0; i < 8; i++) {
            await fetch(base + '/api/auth/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
              body: JSON.stringify({ password: 'wrong-' + i })
            });
          }
          const rl = await fetch(base + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
            body: JSON.stringify({ password: process.env.ADMIN_PASSWORD })
          });
          const rlJson = await rl.json();

          console.log(JSON.stringify({
            healthAdmin: h.adminConfigured,
            noTokStatus: noTok.status,
            badPwStatus: badPw.status,
            badPwError: badPwJson.error,
            goodStatus: goodPw.status,
            hasToken: Boolean(goodJson.token),
            meAuth: me.authenticated,
            diagStatus: diag.status,
            rlStatus: rl.status,
            rlError: rlJson.error
          }));
        } finally {
          listener.close();
          process.exit(0);
        }
      });
    `
    ],
    {
      env: { ...process.env, VERCEL: '1', ADMIN_PASSWORD: TEST_PW, ADMIN_TOKEN_SECRET: TEST_SECRET },
      encoding: 'utf8',
      timeout: 15000
    }
  );
  const cfgLine = configuredOut.trim().split(/\r?\n/).pop();
  const cfg = JSON.parse(cfgLine);
  assert.equal(cfg.healthAdmin, true);
  assert.equal(cfg.noTokStatus, 401);
  assert.equal(cfg.badPwStatus, 401);
  assert.equal(cfg.badPwError, 'Senha incorreta.');
  assert.equal(cfg.goodStatus, 200);
  assert.equal(cfg.hasToken, true);
  assert.equal(cfg.meAuth, true);
  assert.equal(cfg.diagStatus, 200);
  assert.equal(cfg.rlStatus, 429);
  assert.equal(cfg.rlError, 'Muitas tentativas. Aguarde e tente de novo.');
});

test('scripts/preflight-secrets.mjs fails when ADMIN_* secrets are missing and succeeds when present', async () => {
  const scriptPath = path.join(process.cwd(), 'scripts', 'preflight-secrets.mjs');

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, '--name', 'cine-pomp'], {
      env: { ...process.env, WRANGLER_SECRET_LIST_JSON: JSON.stringify([{ name: 'ADMIN_PASSWORD' }]) }
    });
    child.on('exit', (code) => {
      try {
        assert.equal(code, 1, 'preflight must fail when ADMIN_TOKEN_SECRET is missing');
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  });

  const okOut = execFileSync(process.execPath, [scriptPath, '--name', 'cine-pomp'], {
    env: {
      ...process.env,
      WRANGLER_SECRET_LIST_JSON: JSON.stringify([
        { name: 'ADMIN_PASSWORD' },
        { name: 'ADMIN_TOKEN_SECRET' },
        { name: 'TMDB_READ_ACCESS_TOKEN' }
      ])
    },
    encoding: 'utf8'
  });
  assert.match(okOut, /\[PREFLIGHT OK\]/);
});
