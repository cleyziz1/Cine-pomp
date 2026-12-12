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
  'account.js',
  'account.css',
  'style.css',
  'design-tokens.css',
  'theme-redesign.css',
  'watch-together.css',
  'portal.css',
  'favicon.svg',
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
if (process.argv.includes('--exclude-drive-seed')) {
  // A Vercel serve arquivos estáticos antes de rewrites. O Cloudflare ainda usa a semente.
  const seed = path.join(PUBLIC_DIR, 'drive_catalog.json');
  if (fs.existsSync(seed)) fs.renameSync(seed, path.join(ROOT, '.vercel-drive-catalog-seed.json'));
}
console.log(
  `[VERCEL_BUILD] Front-end preparado | env=${vercelEnv} | backend=${backendUrl} | proxy=same-origin`
);
