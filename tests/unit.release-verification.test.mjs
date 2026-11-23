import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyProductionRelease } from '../scripts/verify-production-release.mjs';

const sha = 'a'.repeat(40);
function fixtures(overrides = {}, page = '<main id="wtQueuePanel"></main>') {
  return async (address, options) => {
    assert.equal(options.redirect, 'error');
    const url = new URL(address);
    assert.equal(url.searchParams.get('revision'), sha);
    if (url.pathname === '/assistir-junto') return new Response(page);
    const provider = url.pathname === '/release.json' ? 'vercel' : 'cloudflare';
    return Response.json({ sha, provider, environment: 'production', ...overrides[url.hostname + url.pathname] });
  };
}

test('requires the expected production SHA on frontend, worker and frontend API proxy', async () => {
  assert.equal((await verifyProductionRelease(sha, fixtures())).length, 3);
  await assert.rejects(verifyProductionRelease(sha, fixtures({
    'cine-pomp.vercel.app/api/release': { sha: 'b'.repeat(40) }
  })), /Proxy Vercel → Cloudflare: SHA servido/);
  await assert.rejects(verifyProductionRelease(sha, fixtures({
    'cine-pomp.cz-santosf.workers.dev/api/release': { environment: 'preview' }
  })), /Cloudflare: SHA servido/);
  await assert.rejects(verifyProductionRelease(sha, fixtures({}, '<main></main>')), /painel de fila/);
});
