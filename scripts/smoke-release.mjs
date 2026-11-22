const [provider, mode] = process.argv.slice(2);
const sha = provider === 'vercel' ? process.env.VERCEL_PREVIEW_SHA : process.env.GITHUB_SHA;
const vercelAudience = 'https://vercel.com/cleyziz1s-projects/cine-pomp/preview-smoke';
const production = 'https://cine-pomp.cz-santosf.workers.dev';
const staging = 'https://cine-pomp-staging.cz-santosf.workers.dev';

async function request(origin, path, headers = {}) {
  return fetch(new URL(path, origin), {
    headers, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000)
  });
}

async function checkCloudflare() {
  const environment = process.env.RELEASE_ENV;
  if (!['production', 'staging'].includes(environment)) throw new Error('Ambiente Cloudflare inválido.');
  const origin = environment === 'production' ? production : staging;
  const healthResponse = await request(origin, '/api/health');
  if (mode === 'gate' && environment === 'staging' && healthResponse.status === 404) {
    console.log('deploy=true');
    return;
  }
  if (!healthResponse.ok) throw new Error(`Health do Worker retornou HTTP ${healthResponse.status}.`);
  const health = await healthResponse.json();
  if (health.environment !== environment || health.status !== 'ok') {
    throw new Error('O Worker consultado não corresponde ao ambiente solicitado.');
  }
  if (mode === 'gate') {
    console.log(`deploy=${health.releaseSha !== sha}`);
    return;
  }
  if (health.releaseSha !== sha || health.capabilities?.watchTogetherDurableObjects !== true) {
    throw new Error('SHA ativo incorreto ou binding de salas indisponível.');
  }
  const page = await request(origin, '/assistir-junto');
  if (!page.ok || !(await page.text()).includes('wtRoomStage')) throw new Error('Página de salas indisponível.');
  console.log(`Cloudflare ${environment} validado para ${sha}.`);
}

async function requestVercelIdentity() {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) throw new Error('OIDC indisponível. Confira id-token: write no job.');
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    throw new Error('Endpoint OIDC do GitHub inválido.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !url.hostname.endsWith('.actions.githubusercontent.com')) {
    throw new Error('Endpoint OIDC fora do domínio do GitHub Actions.');
  }
  url.searchParams.set('audience', vercelAudience);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${requestToken}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Emissão da identidade GitHub recusada (HTTP ${response.status}).`);
  const { value } = await response.json();
  if (typeof value !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) {
    throw new Error('Identidade GitHub inválida.');
  }
  return value;
}

async function checkVercel() {
  const url = new URL(process.env.VERCEL_PREVIEW_URL || '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
      url.pathname !== '/' || !/^cine-pomp-[a-z0-9-]+-cleyziz1s-projects\.vercel\.app$/.test(url.hostname)) {
    throw new Error('Informe a URL HTTPS do deployment Preview deste projeto.');
  }
  const headers = { 'x-vercel-trusted-oidc-idp-token': await requestVercelIdentity() };
  for (const [path, pattern] of [
    ['/assistir-junto', /wtRoomStage/],
    ['/filmes', /<html/i],
    ['/env-config.js', new RegExp(`environment: "preview",[\\s\\S]*releaseSha: "${sha}"`)],
    ['/watch-together.js', /WatchTogether/]
  ]) {
    const response = await request(url, path, headers);
    if (!response.ok) throw new Error(`Preview ${path} retornou HTTP ${response.status}.`);
    if (!pattern.test(await response.text())) throw new Error(`Resposta inesperada em ${path}.`);
  }
  // The existing frontend rewrites target production. Check their availability using GET only.
  const healthResponse = await request(url, '/api/health', headers);
  if (!healthResponse.ok || (await healthResponse.json()).status !== 'ok') {
    throw new Error('Health via rewrite indisponível.');
  }
  console.log(`Preview Vercel validado para ${sha}.`);
}

try {
  if (!/^[a-f0-9]{40}$/.test(sha || '')) throw new Error('Informe o SHA completo da revisão a verificar.');
  if (provider === 'cloudflare' && ['gate', 'verify'].includes(mode)) await checkCloudflare();
  else if (provider === 'vercel' && mode === 'verify') await checkVercel();
  else throw new Error('Modo de verificação desconhecido.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
