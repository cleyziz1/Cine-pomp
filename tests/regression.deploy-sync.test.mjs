import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../src/worker.js';

const root = process.cwd();
const wtJs = fs.readFileSync(path.join(root, 'public/watch-together.js'), 'utf8');
const workerJs = fs.readFileSync(path.join(root, 'src/worker.js'), 'utf8');
const wranglerRaw = fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8');
const wranglerCfg = JSON.parse(wranglerRaw);

test('public/watch-together.js routes all HTTP API calls through safeApiJsonRequest (zero blind res.json())', () => {
  assert.ok(wtJs.includes('async function safeApiJsonRequest('), 'safeApiJsonRequest helper must exist');
  assert.equal(/await\s+res\.json\(\)/.test(wtJs), false, 'Must never call blind await res.json()');
  assert.ok(wtJs.includes('status === 204'), 'Must handle HTTP 204 No Content');
  assert.ok(wtJs.includes('looksLikeHtml'), 'Must handle unexpected HTML responses');
  assert.ok(wtJs.includes('AbortController'), 'Must protect against hung requests via timeout');
});

test('Worker guarantees structured JSON 404/405/500 on /api/* and never leaks empty ASSETS 404', async () => {
  const env = {
    ENVIRONMENT: 'staging',
    ASSETS: {
      async fetch() {
        return new Response('', { status: 404 });
      }
    }
  };

  // Unknown /api/* route MUST return structured JSON 404 (not empty ASSETS 404!)
  const r404 = await worker.fetch(
    new Request('https://cine-pomp.workers.dev/api/unknown-endpoint', { method: 'POST' }),
    env
  );
  assert.equal(r404.status, 404);
  assert.ok((r404.headers.get('content-type') || '').includes('application/json'));
  const d404 = await r404.json();
  assert.equal(d404.ok, false);
  assert.equal(d404.code, 'API_NOT_FOUND');

  // Wrong HTTP method on Watch Together action MUST return structured JSON 405
  const r405 = await worker.fetch(
    new Request('https://cine-pomp.workers.dev/api/watch-together/rooms/WT-ABC123/join', { method: 'GET' }),
    env
  );
  assert.equal(r405.status, 405);
  const d405 = await r405.json();
  assert.equal(d405.ok, false);
  assert.equal(d405.code, 'METHOD_NOT_ALLOWED');

  // /api/health exposes capabilities & apiVersion
  const rHealth = await worker.fetch(new Request('https://cine-pomp.workers.dev/api/health'), env);
  assert.equal(rHealth.status, 200);
  const dHealth = await rHealth.json();
  assert.equal(dHealth.ok, true);
  assert.equal(dHealth.capabilities.watchTogether, true);
  assert.equal(dHealth.capabilities.entryPortal, true);
});

test('Worker preserves WebSocket 101 responses without re-wrapping and passes ALLOWED_ORIGINS string', () => {
  assert.ok(
    workerJs.includes('if (res.status === 101 && res.webSocket)'),
    'Worker must pass through WebSocket 101 responses directly'
  );
  assert.equal(
    workerJs.includes('buildCorsHeaders(originHeader, env)'),
    false,
    'Must pass env && env.ALLOWED_ORIGINS, not raw env object'
  );
});

test('wrangler.jsonc configures SPA handling and run_worker_first for /filmes and /assistir-junto', () => {
  assert.equal(wranglerCfg.assets.not_found_handling, 'single-page-application');
  assert.ok(wranglerCfg.assets.run_worker_first.includes('/api/*'));
  assert.ok(wranglerCfg.assets.run_worker_first.includes('/filmes'));
  assert.ok(wranglerCfg.assets.run_worker_first.includes('/assistir-junto'));
  assert.equal(wranglerCfg.env.staging.assets.not_found_handling, 'single-page-application');
});
