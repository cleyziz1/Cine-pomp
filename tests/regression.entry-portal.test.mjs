import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../src/worker.js';

const root = process.cwd();
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const portalCss = fs.readFileSync(path.join(root, 'public/portal.css'), 'utf8');
const vercelCfg = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

test('Entry Portal HTML has semantic accessible navigation cards, title, subtitle, and zero-CLS WebP artwork', () => {
  assert.ok(indexHtml.includes('id="entryPortalView"'), 'Portal view section must exist');
  assert.ok(indexHtml.includes('O que vamos assistir hoje?'), 'Portal heading must match requirement');
  assert.ok(indexHtml.includes('Escolha sua experiência.'), 'Portal subtitle must match requirement');
  assert.ok(indexHtml.includes('id="portalCardMovies"'), 'Movies portal card must exist');
  assert.ok(indexHtml.includes('href="/filmes"'), 'Movies portal card must link to /filmes');
  assert.ok(indexHtml.includes('id="portalCardWatchTogether"'), 'Watch Together portal card must exist');
  assert.ok(indexHtml.includes('href="/assistir-junto"'), 'Watch Together portal card must link to /assistir-junto');
  assert.ok(indexHtml.includes('/assets/portal-filmes.webp'), 'Movies card must use optimized WebP');
  assert.ok(indexHtml.includes('/assets/portal-outros.webp'), 'Watch Together card must use optimized WebP');
  assert.ok(indexHtml.includes('id="navPortalBtn"'), 'Navbar must include discrete return to Portal');
  assert.ok(portalCss.includes('prefers-reduced-motion: reduce'), 'Portal CSS must respect reduced motion');
});

test('Optimized Portal WebP and JPEG images exist and are lightweight (< 120 KB)', () => {
  const assets = ['portal-filmes.webp', 'portal-filmes.jpg', 'portal-outros.webp', 'portal-outros.jpg'];
  for (const file of assets) {
    const full = path.join(root, 'public/assets', file);
    assert.ok(fs.existsSync(full), `Missing asset public/assets/${file}`);
    const sz = fs.statSync(full).size;
    assert.ok(sz > 5000 && sz < 120 * 1024, `Asset ${file} size out of expected bounds: ${sz} bytes`);
  }
});

test('SPA rewrites in vercel.json and Cloudflare Worker support /, /filmes, and /assistir-junto cleanly', async () => {
  assert.ok(vercelCfg.rewrites.some((r) => r.source === '/filmes' && r.destination === '/index.html'));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === '/filmes/:path*' && r.destination === '/index.html'));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === '/assistir-junto' && r.destination === '/index.html'));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === '/assistir-junto/:path*' && r.destination === '/index.html'));
  assert.ok(vercelCfg.headers.some((h) => h.source === '/assets/(.*)'));

  const env = {
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/index.html') {
          return new Response(indexHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
        }
        return new Response('Not Found', { status: 404 });
      }
    }
  };

  for (const route of ['/filmes', '/filmes/destaques', '/assistir-junto', '/assistir-junto/WT-ABC123']) {
    const res = await worker.fetch(new Request(`https://cine-pomp.workers.dev${route}`), env);
    assert.equal(res.status, 200, `Worker must serve index.html on ${route}`);
    const body = await res.text();
    assert.ok(body.includes('id="entryPortalView"'));
  }
});

test('Router in public/app.js lazy-loads movies catalog and preserves legacy ?room= invite links', () => {
  assert.ok(appJs.includes('ensureMoviesCatalogLoaded'), 'Catalog must be lazy-loaded on /filmes entry');
  assert.ok(appJs.includes("if (pathname === '/' && roomQuery)"), 'Legacy /?room= invites must bypass portal');
  assert.ok(appJs.includes("switchMainView('portal'"), 'Root / must render entry portal');
});
