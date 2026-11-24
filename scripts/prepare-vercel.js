#!/usr/bin/env node
'use strict';

/**
 * Script de build para o Front-end Híbrido na Vercel.
 * - Valida presença dos assets essenciais em public/
 * - Gera public/env-config.js (APENAS metadados públicos, NUNCA segredos!)
 * - Permite diferenciar Preview/Staging vs Production via CLOUDFLARE_BACKEND_URL
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

const requiredFiles = [
  'index.html',
  'app.js',
  'watch-together.js',
  'style.css',
  'design-tokens.css',
  'theme-redesign.css',
  'watch-together.css',
  'portal.css',
  'favicon.svg',
  'manifest.webmanifest',
  'assets/pompeia-logo.svg',
  'assets/portal-filmes.webp',
  'assets/portal-outros.webp'
];
for (const f of requiredFiles) {
  const full = path.join(PUBLIC_DIR, f);
  if (!fs.existsSync(full)) {
    console.error(`[VERCEL_BUILD] Arquivo obrigatório ausente: public/${f}`);
    process.exit(1);
  }
}

const vercelEnv = process.env.VERCEL_ENV || process.env.NODE_ENV || 'development';
// Alinha backendOrigin com o destino real configurado no rewrite de vercel.json,
// permitindo sobrescrever explicitamente via CLOUDFLARE_BACKEND_URL quando um Worker staging estiver ativo.
const backendUrl = (
  process.env.CLOUDFLARE_BACKEND_URL || 'https://cine-pomp.cz-santosf.workers.dev'
).replace(/\/+$/, '');

if (vercelEnv === 'preview' && (process.env.VERCEL === '1' || process.env.CINE_ENFORCE_PREVIEW === '1')) {
  const backend = new URL(backendUrl);
  const rewrites = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).rewrites;
  const isolated = /^cine-pomp-t-codex(?:-[a-z0-9]{1,22})?\.[a-z0-9-]+\.workers\.dev$/.test(backend.hostname) ||
    /^cine-pomp-t-antigravity(?:-[a-z0-9]{1,22})?\.[a-z0-9-]+\.workers\.dev$/.test(backend.hostname);
  if (!isolated || backend.origin !== backendUrl || backend.protocol !== 'https:' ||
      !['/api/:path*', '/media_cache/:path*'].every(source =>
        rewrites.some(rule => rule.source === source && rule.destination === backend.origin + source))) {
    throw new Error('O preview exige os dois rewrites para o Worker temporário. Use scripts/prepare-vercel-preview.mjs.');
  }
}

const releaseSha = /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA || '')
  ? process.env.VERCEL_GIT_COMMIT_SHA : null;

const envConfigContent = `// Gerado automaticamente em build por scripts/prepare-vercel.js (sem segredos)
window.__CINE_ENV__ = Object.freeze({
  environment: ${JSON.stringify(vercelEnv)},
  releaseSha: ${JSON.stringify(releaseSha)},
  architecture: 'hybrid-vercel-cloudflare',
  backendOrigin: ${JSON.stringify(backendUrl)},
  useSameOriginProxy: true,
  builtAt: ${JSON.stringify(new Date().toISOString())}
});
`;

fs.writeFileSync(path.join(PUBLIC_DIR, 'env-config.js'), envConfigContent, 'utf8');
console.log(
  `[VERCEL_BUILD] Front-end preparado | env=${vercelEnv} | backend=${backendUrl} | proxy=same-origin`
);
