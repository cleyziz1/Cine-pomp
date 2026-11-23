import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const vercel = 'https://cine-pomp.vercel.app';
const cloudflare = 'https://cine-pomp.cz-santosf.workers.dev';

export async function verifyProductionRelease(expectedSha, fetchImpl = fetch) {
  if (!/^[a-f0-9]{40}$/.test(expectedSha || '')) throw new Error('Informe o SHA completo esperado.');
  const checks = [
    ['Vercel', `${vercel}/release.json`, 'vercel'],
    ['Cloudflare', `${cloudflare}/api/release`, 'cloudflare'],
    ['Proxy Vercel → Cloudflare', `${vercel}/api/release`, 'cloudflare']
  ];
  const reports = await Promise.all(checks.map(async ([name, address, provider]) => {
    const url = new URL(address);
    url.searchParams.set('revision', expectedSha);
    const response = await fetchImpl(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}.`);
    const release = await response.json();
    if (release.provider !== provider || release.environment !== 'production' || release.sha !== expectedSha) {
      const observed = /^[a-f0-9]{40}$/.test(release.sha || '') ? release.sha : 'indisponível';
      throw new Error(`${name}: SHA servido ${observed}; esperado ${expectedSha} em produção.`);
    }
    return { name, sha: release.sha };
  }));
  const page = await fetchImpl(`${vercel}/assistir-junto?revision=${expectedSha}`, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  if (!page.ok || !(await page.text()).includes('id="wtQueuePanel"')) {
    throw new Error('A rota pública não serve o painel de fila esperado.');
  }
  return reports;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const expectedSha = process.env.GITHUB_SHA;
  const timeoutMs = process.argv.includes('--once') ? 0 : 5 * 60 * 1000;
  const until = Date.now() + timeoutMs;
  do {
    try {
      console.log(JSON.stringify(await verifyProductionRelease(expectedSha)));
      process.exit(0);
    } catch (error) {
      console.error(error.message);
      if (Date.now() >= until) process.exit(1);
      await delay(10000);
    }
  } while (true);
}
