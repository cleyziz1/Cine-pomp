import test from 'node:test';
import assert from 'node:assert/strict';

// Arquivos enviados pelo painel ficam privados na conta do dono: o link público do Drive responde 404.
function privateFileFetch(ID, body, seen) {
  return async (url, init = {}) => {
    const u = String(url);
    seen.push(u);
    if (u.includes('oauth2.googleapis.com')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
    if (u.includes('drive.usercontent.google.com')) return new Response('Not Found', { status: 404 });
    if (u.includes(`/drive/v3/files/${ID}?alt=media`)) {
      assert.equal(init.headers.Authorization, 'Bearer tok');
      return new Response(body, { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': `bytes 0-${body.length - 1}/100`, 'content-length': String(body.length) } });
    }
    if (u.includes(`/drive/v3/files/${ID}`)) {
      if (!init.headers?.Authorization && !init.headers?.authorization) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify({ id: ID, name: 'Hercules.1997.mp4', mimeType: 'video/mp4', size: '100', trashed: false, capabilities: { canDownload: true } }), { status: 200 });
    }
    return new Response('', { status: 404 });
  };
}

const envFor = () => ({ ENVIRONMENT: 'test', GOOGLE_OAUTH_CLIENT_ID: 'a', GOOGLE_OAUTH_CLIENT_SECRET: 'b', GOOGLE_OAUTH_REFRESH_TOKEN: 'c',
  ASSETS: { async fetch() { return new Response('Not Found', { status: 404 }); } } });

test('stream: arquivo privado (link público 404) toca pela conta Google conectada', async () => {
  const { default: worker } = await import('../src/worker.js');
  const ID = '1Nxa70JQ2QBzmwp-pGhtuR2p7qjqnbczz';
  const orig = globalThis.fetch;
  const seen = [];
  globalThis.fetch = privateFileFetch(ID, 'abcd', seen);
  try {
    const res = await worker.fetch(new Request(`https://cine-pomp.workers.dev/api/videos/${ID}/stream`, { headers: { Range: 'bytes=0-3' } }), envFor(), { waitUntil() {} });
    assert.equal(res.status, 206);
    assert.equal(await res.text(), 'abcd');
    assert.ok(!seen.slice(seen.findIndex(u => u.includes('alt=media')) - 1).some(u => u.includes('usercontent')), 'bytes não passam pelo link público');
  } finally {
    globalThis.fetch = orig;
  }
});

test('diagnostics: arquivo privado responde em vez de 404', async () => {
  const { default: worker } = await import('../src/worker.js');
  const ID = '1Nxa70JQ2QBzmwp-pGhtuR2p7qjqnbcyy';
  const orig = globalThis.fetch;
  globalThis.fetch = privateFileFetch(ID, 'ftypmp4a', []);
  try {
    const res = await worker.fetch(new Request(`https://cine-pomp.workers.dev/api/videos/${ID}/diagnostics`), envFor(), { waitUntil() {} });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.fileName, 'Hercules.1997.mp4');
  } finally {
    globalThis.fetch = orig;
  }
});
