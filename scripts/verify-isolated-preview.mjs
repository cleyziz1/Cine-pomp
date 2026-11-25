#!/usr/bin/env node
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  preview: { type: 'string' }, worker: { type: 'string' }, sha: { type: 'string' }
} });
const productionWorker = 'https://cine-pomp.cz-santosf.workers.dev';
const productionVercel = 'https://cine-pomp.vercel.app';

function origin(value, suffix) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith(suffix) || url.pathname !== '/' ||
      url.username || url.password || url.port || url.search || url.hash) throw new Error('Origem de teste inválida.');
  return url.origin;
}
const preview = origin(values.preview, '-cleyziz1s-projects.vercel.app');
const worker = origin(values.worker, '.cz-santosf.workers.dev');
if (worker === productionWorker || preview === productionVercel || !/^[a-f0-9]{40}$/.test(values.sha || '')) {
  throw new Error('Informe os dois ambientes isolados e o SHA completo.');
}

const previewHeaders = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  ? { 'x-vercel-protection-bypass': process.env.VERCEL_AUTOMATION_BYPASS_SECRET } : {};
async function get(base, path) {
  const result = await fetch(base + path, { headers: base === preview ? previewHeaders : {},
    redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!result.ok) throw new Error(`${base}${path}: HTTP ${result.status}`);
  return result;
}

const configResponse = await get(preview, '/env-config.js');
const config = (await configResponse.text()).match(/Object\.freeze\((\{[\s\S]+\})\);/);
if (!config) throw new Error('Configuração pública do preview ausente.');
const configuration = JSON.parse(config[1].replace(/^\s*([a-zA-Z]+):/gm, '"$1":'));
if (configuration.releaseSha !== values.sha || configuration.backendOrigin !== worker || configuration.useSameOriginProxy !== true) {
  throw new Error('O preview da Vercel não aponta para o Worker isolado ou serve outro commit.');
}
const [direct, proxied] = await Promise.all([get(worker, '/api/health').then(r => r.json()), get(preview, '/api/health').then(r => r.json())]);
for (const response of [direct, proxied]) {
  if (!['test', 'preview', 'staging'].includes(response.environment) || response.testDataReady === false ||
      response.releaseSha !== values.sha) {
    throw new Error('A API associada ao preview não confirmou um ambiente isolado no SHA esperado.');
  }
}
const [directCatalog, proxiedCatalog] = await Promise.all([get(worker, '/drive_catalog.json'), get(preview, '/drive_catalog.json')]);
for (const response of [directCatalog, proxiedCatalog]) {
  if (!response.headers.get('cache-control')?.includes('no-store')) throw new Error('O catálogo precisa vir do Worker, sem cache estático.');
}
const [workerData, previewData] = await Promise.all([directCatalog.json(), proxiedCatalog.json()]);
if (!Array.isArray(workerData.movies) || JSON.stringify(workerData.movies) !== JSON.stringify(previewData.movies)) {
  throw new Error('O catálogo via Vercel difere do catálogo isolado.');
}
console.log(JSON.stringify({ preview, worker, sha: values.sha, catalogMatches: true }, null, 2));
