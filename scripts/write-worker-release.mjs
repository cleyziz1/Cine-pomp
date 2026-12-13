#!/usr/bin/env node
// Grava o SHA do commit publicado em src/generated/release.mjs para /api/release e /api/health.
// Roda como build.command do wrangler. Só escreve quando o Workers Builds (ou o CI) informa o SHA,
// para não sujar a árvore local. Nunca falha o deploy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = [process.env.WORKERS_CI_COMMIT_SHA, process.env.GITHUB_SHA, process.env.RELEASE_SHA]
  .map((value) => String(value || '').trim().toLowerCase())
  .find((value) => /^[a-f0-9]{40}$/.test(value));

try {
  if (!sha) {
    console.log('[release] SHA não informado pelo ambiente; mantendo src/generated/release.mjs.');
  } else {
    const release = {
      sha,
      branch: String(process.env.WORKERS_CI_BRANCH || process.env.GITHUB_REF_NAME || '').slice(0, 200) || null,
      builtAt: new Date().toISOString(),
      source: process.env.WORKERS_CI ? 'workers-builds' : 'ci'
    };
    const file = path.join(root, 'src', 'generated', 'release.mjs');
    fs.writeFileSync(
      file,
      `// Gerado por scripts/write-worker-release.mjs (sem segredos).\nexport const RELEASE = Object.freeze(${JSON.stringify(release)});\n`
    );
    console.log(`[release] SHA ${sha} gravado para o Worker.`);
  }
} catch (err) {
  console.warn('[release] Não foi possível gravar o SHA:', err?.message || err);
}
