import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import worker from '../src/worker.js';
import {
  driveWatchAddress,
  isStrictStaticPath,
  socketOriginAllowed,
  validDriveWebhook
} from '../src/shared/backend-security.mjs';

const WEBHOOK_TOKEN = 'fixture-webhook-token-0123456789';
const SPA_HTML = '<!doctype html><html><body>SPA</body></html>';

function spaAssets(existing = {}) {
  const calls = [];
  return {
    calls,
    async fetch(req) {
      const pathname = new URL(req.url).pathname;
      calls.push(pathname);
      if (pathname === '/drive_catalog.json') {
        return new Response(JSON.stringify({ movies: [] }), { headers: { 'Content-Type': 'application/json' } });
      }
      if (existing[pathname]) {
        return new Response(existing[pathname].body, { headers: { 'Content-Type': existing[pathname].type } });
      }
      // Reproduz not_found_handling: "single-page-application" do wrangler.jsonc.
      return new Response(SPA_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
  };
}

test('backend-security: webhook token, watch URL and Socket.IO origin rules', () => {
  assert.equal(validDriveWebhook('', 'anything'), false, 'sem token configurado o webhook fica fechado');
  assert.equal(validDriveWebhook(WEBHOOK_TOKEN, undefined), false);
  assert.equal(validDriveWebhook(WEBHOOK_TOKEN, 'wrong'), false);
  assert.equal(validDriveWebhook(WEBHOOK_TOKEN, WEBHOOK_TOKEN), true);

  assert.equal(driveWatchAddress('https://cine.example/api/drive/webhook'), 'https://cine.example/api/drive/webhook');
  assert.equal(driveWatchAddress('http://cine.example/api/drive/webhook'), null);
  assert.equal(driveWatchAddress('https://user:pw@cine.example/api/drive/webhook'), null);
  assert.equal(driveWatchAddress('https://evil.example/collect'), null);

  assert.equal(socketOriginAllowed(undefined), true);
  assert.equal(socketOriginAllowed('http://localhost:3200'), true);
  assert.equal(socketOriginAllowed('https://cine.example', { host: 'cine.example' }), true);
  assert.equal(socketOriginAllowed('https://evil.example', { host: 'cine.example' }), false);
  assert.equal(socketOriginAllowed('https://cine-pomp.vercel.app', { host: 'x', allowed: 'https://cine-pomp.vercel.app/, https://b.example' }), true);
  assert.equal(socketOriginAllowed('null', { host: 'cine.example' }), false);

  assert.equal(isStrictStaticPath('/sw.js'), true);
  assert.equal(isStrictStaticPath('/media_cache/abc/poster_fallback.jpg'), true);
  assert.equal(isStrictStaticPath('/filmes'), false);
});

test('Worker: PWA paths and missing media return 404 instead of the SPA index', async () => {
  const assets = spaAssets({ '/media_cache/abc/poster_fallback.jpg': { body: 'JPEG', type: 'image/jpeg' } });
  const env = { ENVIRONMENT: 'production', ASSETS: assets };
  for (const pathname of ['/sw.js', '/manifest.webmanifest', '/manifest.json', '/media_cache/missing/poster_fallback.jpg', '/posters/x.jpg']) {
    const res = await worker.fetch(new Request('https://fixture.invalid' + pathname), env, {});
    assert.equal(res.status, 404, pathname);
    assert.doesNotMatch(await res.text(), /SPA/, pathname);
  }
  const ok = await worker.fetch(new Request('https://fixture.invalid/media_cache/abc/poster_fallback.jpg'), env, {});
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/jpeg');

  const spa = await worker.fetch(new Request('https://fixture.invalid/qualquer-rota'), env, {});
  assert.equal(spa.status, 200, 'demais rotas continuam no fallback da SPA');
});

test('Worker: Drive webhook requires the channel token and /api/release reports the SHA', async (t) => {
  const driveFetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 503 }));
  const env = { ENVIRONMENT: 'production', ASSETS: spaAssets(), GOOGLE_DRIVE_WEBHOOK_TOKEN: WEBHOOK_TOKEN };
  const post = (headers) => worker.fetch(new Request('https://fixture.invalid/api/drive/webhook', { method: 'POST', headers }), env, {
    waitUntil() {}
  });

  assert.equal((await post({})).status, 401);
  assert.equal((await post({ 'X-Goog-Channel-Token': 'wrong' })).status, 401);
  const closed = await worker.fetch(new Request('https://fixture.invalid/api/drive/webhook', {
    method: 'POST', headers: { 'X-Goog-Channel-Token': WEBHOOK_TOKEN }
  }), { ENVIRONMENT: 'production', ASSETS: spaAssets() }, {});
  assert.equal(closed.status, 401, 'sem GOOGLE_DRIVE_WEBHOOK_TOKEN configurado o webhook fica fechado');
  const sync = await post({ 'X-Goog-Channel-Token': WEBHOOK_TOKEN, 'X-Goog-Resource-State': 'sync' });
  assert.equal(sync.status, 200);
  assert.deepEqual(await sync.json(), { received: true, resourceState: 'sync' });
  assert.equal(driveFetch.mock.callCount(), 0, 'mensagem sync do Google não dispara reconciliação');

  const sha = 'a'.repeat(40);
  const release = await (await worker.fetch(new Request('https://fixture.invalid/api/release'), { ...env, RELEASE_SHA: sha }, {})).json();
  assert.equal(release.sha, sha);
  const health = await (await worker.fetch(new Request('https://fixture.invalid/api/health'), { ...env, RELEASE_SHA: sha }, {})).json();
  assert.equal(health.releaseSha, sha);
  const unknown = await (await worker.fetch(new Request('https://fixture.invalid/api/release'), env, {})).json();
  assert.equal(unknown.sha, null);
});

test('Worker: login rate limit ignores client-supplied X-Forwarded-For', async () => {
  const env = {
    ENVIRONMENT: 'production',
    ADMIN_PASSWORD: 'fixture-admin-pw-xff',
    ADMIN_TOKEN_SECRET: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    ASSETS: spaAssets()
  };
  let last;
  for (let i = 0; i < 12; i++) {
    last = await worker.fetch(new Request('https://fixture.invalid/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.77', 'x-forwarded-for': `198.18.0.${i}` },
      body: JSON.stringify({ password: 'wrong-' + i })
    }), env, {});
  }
  assert.equal(last.status, 429, 'trocar X-Forwarded-For não pode zerar o limite');
});

test('Node: webhook token, PWA 404, Socket.IO origin check and rate limit without X-Forwarded-For', () => {
  const out = execFileSync(process.execPath, ['-e', `
    const app = require('./server.js');
    const listener = app.httpServer.listen(0, '127.0.0.1', async () => {
      try {
        const base = 'http://127.0.0.1:' + listener.address().port;
        const hook = (headers) => fetch(base + '/api/drive/webhook', { method: 'POST', headers }).then(r => r.status);
        const noToken = await hook({});
        const badToken = await hook({ 'X-Goog-Channel-Token': 'wrong' });
        const goodToken = await hook({ 'X-Goog-Channel-Token': process.env.GOOGLE_DRIVE_WEBHOOK_TOKEN, 'X-Goog-Resource-State': 'sync' });
        const sw = (await fetch(base + '/sw.js')).status;
        const manifest = (await fetch(base + '/manifest.webmanifest')).status;
        const media = (await fetch(base + '/media_cache/missing/poster_fallback.jpg')).status;
        const io = (origin) => fetch(base + '/socket.io/?EIO=4&transport=polling', { headers: origin ? { Origin: origin } : {} }).then(r => r.status);
        const ioEvil = await io('https://evil.example');
        const ioSame = await io(base);
        let rl;
        for (let i = 0; i < 10; i++) {
          rl = await fetch(base + '/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.18.1.' + i },
            body: JSON.stringify({ password: 'wrong-' + i })
          });
        }
        console.log(JSON.stringify({ noToken, badToken, goodToken, sw, manifest, media, ioEvil, ioSame, rl: rl.status }));
      } finally {
        listener.close();
        process.exit(0);
      }
    });
  `], {
    env: {
      ...process.env,
      VERCEL: '1',
      ADMIN_PASSWORD: 'fixture-admin-pw-node',
      ADMIN_TOKEN_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      GOOGLE_DRIVE_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
      TRUST_PROXY: ''
    },
    encoding: 'utf8',
    timeout: 20000
  });
  const result = JSON.parse(out.trim().split(/\r?\n/).pop());
  assert.deepEqual(result, {
    noToken: 401, badToken: 401, goodToken: 200, sw: 404, manifest: 404, media: 404, ioEvil: 403, ioSame: 200, rl: 429
  });
});
