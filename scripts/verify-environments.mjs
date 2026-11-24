import WebSocket from 'ws';
import { args, client, environment, origin, potentialSecret } from './environment-target.mjs';
import { readRange, smallestMovie } from './loadtest-stream.mjs';

const options = args();
const config = environment(options);
const get = client(config);
const { base, api, vercel } = config;
const reports = [];
const fail = message => { throw new Error(message); };
const expect = (value, message) => { if (!value) fail(message); };
async function check(id, task) {
  try { reports.push({ id, status: 'PASSOU', details: await task() }); }
  catch (error) { reports.push({ id, status: 'FALHOU', details: error.message }); }
}
const skip = (id, details) => reports.push({ id, status: 'BLOQUEADO', details });
const getPath = (path, destination = base, init) => get(new URL(path, destination), init);
async function textPath(path, destination = base) {
  const response = await getPath(path, destination);
  expect(response.ok, path + ' HTTP ' + response.status);
  return response.text();
}
async function imageAt(path) {
  let url = path;
  let response;
  for (let redirect = 0; redirect <= 4; redirect++) {
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) fail('URL de capa inválida.');
    if (config.target === 'vercel-preview' && ['cine-pomp.vercel.app', 'cine-pomp.cz-santosf.workers.dev'].includes(url.hostname)) {
      fail('Referência de capa aponta para produção no preview.');
    }
    response = await get(url);
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const destination = response.headers.get('location');
    await response.body?.cancel();
    if (!destination || redirect === 4) fail('Redirecionamento de capa inválido.');
    url = new URL(destination, url);
  }
  const facts = { status: response.status, type: response.headers.get('content-type') || '',
    cache: response.headers.get('cache-control') || '', etag: response.headers.get('etag') };
  await response.body?.cancel();
  return facts;
}
function assetPaths(html) {
  const paths = Array.from(html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi), match => match[1]);
  return paths.map(raw => new URL(raw, base)).filter(path =>
    path.origin === base && /\.(?:m?js|css)$/i.test(path.pathname)).map(path => path.pathname);
}
async function assetScan(html) {
  const todo = [...new Set([...assetPaths(html), '/app.js', '/env-config.js'])];
  const seen = new Set(), exposed = [], missing = [];
  while (todo.length && seen.size < 120) {
    const path = todo.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const response = await getPath(path);
    if (!response.ok) { missing.push(path + ' HTTP ' + response.status); continue; }
    const source = await response.text();
    const key = potentialSecret(source);
    if (key) exposed.push({ path, detector: key });
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["']((?:\.\.?\/|\/)[^"']+\.m?js)["']/g)) {
      const resolved = new URL(match[1], new URL(path, base));
      if (resolved.origin === base && !seen.has(resolved.pathname)) todo.push(resolved.pathname);
    }
    if (source.includes('sourceMappingURL=')) exposed.push({ path, detector: 'sourceMappingURL' });
  }
  return { paths: [...seen], exposed, missing, truncated: todo.length > 0 };
}
async function upgrade(url, head, frame) {
  return new Promise((resolve, reject) => {
    const raw = new URL(url);
    raw.protocol = raw.protocol === 'https:' ? 'wss:' : 'ws:';
    let answer = null;
    const headers = { Origin: head };
    if (config.target === 'vercel-preview' && raw.host === new URL(base).host && process.env.VERCEL_AUTOMATION_BYPASS_SECRET) {
      headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    }
    const ws = new WebSocket(raw, { headers, handshakeTimeout: 7000 });
    const timer = setTimeout(() => finish(new Error('Handshake ou frame inicial ausente.')), 8000);
    function finish(error, result) {
      clearTimeout(timer);
      if (ws.readyState < WebSocket.CLOSING) ws.terminate();
      if (error) reject(error);
      else resolve(result);
    }
    ws.on('unexpected-response', (_request, response) => {
      answer = response.statusCode;
      response.resume();
      finish(null, { status: answer, protocol: null });
    });
    ws.on('error', error => { if (answer === null) finish(error); });
    ws.once('open', () => { if (!frame) finish(null, { status: 101, protocol: 'websocket' }); });
    ws.once('message', message => finish(null, { status: 101, protocol: /^0\{/.test(String(message)) ? 'engine.io' : null }));
  });
}

async function round(number) {
  reports.push({ round: number, target: config.target, simulated: config.simulated, branchPreview: config.branchPreview });
  let html = '', previewSafe = !vercel || config.target === 'vercel-prod';
  let catalog;
  await check('front', async () => {
    html = await textPath('/filmes');
    expect(/<html[\s>]/i.test(html), 'A rota não serviu HTML.');
    return { bytes: Buffer.byteLength(html) };
  });
  await check('security-headers-csp', async () => {
    const r = await getPath('/filmes');
    await r.body?.cancel();
    const absent = ['x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'content-security-policy']
      .filter(name => !r.headers.has(name));
    const directives = (r.headers.get('content-security-policy') || '').split(';').map(directive => directive.trim().split(/\s+/));
    const unrestricted = directives.filter(([, ...entries]) => entries.includes('https:')).map(([name]) => name);
    expect(!absent.length && !unrestricted.length, JSON.stringify({ absent, unrestricted }));
    return { status: r.status, unrestricted };
  });
  await check('pwa-removed', async () => {
    const pwa = await Promise.all(['/manifest.webmanifest', '/manifest.json', '/sw.js', '/service-worker.js'].map(async file => {
      const r = await getPath(file);
      await r.body?.cancel();
      return { file, status: r.status };
    }));
    const manifestLink = /<link\b[^>]*\brel\s*=\s*["']?manifest\b/i.test(html);
    expect(html && !manifestLink && pwa.every(item => item.status === 404), JSON.stringify({ manifestLink, pwa }));
    return pwa;
  });
  let assets;
  await check('served-bundle-secrets', async () => {
    assets = await assetScan(html);
    const leaks = assets.exposed.filter(item => item.detector !== 'sourceMappingURL');
    expect(assets.paths.length && !assets.missing.length && !assets.truncated && !leaks.length,
      JSON.stringify({ leaks, missing: assets.missing, truncated: assets.truncated }));
    return { files: assets.paths.length };
  });
  await check('served-source-maps', async () => {
    expect(assets?.paths?.length && !assets.missing.length, 'Não foi possível inspecionar todos os assets visitados.');
    const limits = [...assets.exposed.filter(item => item.detector === 'sourceMappingURL')];
    for (const path of assets.paths) {
      const r = await getPath(path + '.map');
      const type = r.headers.get('content-type') || '';
      if (r.ok && /(?:json|octet-stream)/i.test(type)) limits.push({ path: path + '.map', detector: type });
      await r.body?.cancel();
    }
    expect(!limits.length, JSON.stringify(limits));
    return { probes: assets.paths.length };
  });
  if (config.target === 'vercel-preview') {
    await check('preview-isolation', async () => {
      const env = await textPath('/env-config.js');
      const match = /\bbackendOrigin:\s*["']([^"']+)["']/.exec(env);
      expect(match && origin(match[1]) === api, 'Preview bloqueado: backendOrigin não é o Worker de teste solicitado.');
      const direct = await getPath('/api/health', api);
      const proxy = await getPath('/api/health');
      try {
        expect(direct.ok && proxy.ok, 'A rota de saúde do preview ou do Worker falhou.');
        const expected = direct.headers.get('x-cine-test-worker');
        expect(expected && proxy.headers.get('x-cine-test-worker') === expected, 'Rewrite sem identidade comprovada do Worker temporário.');
        previewSafe = true;
        return { backend: api, worker: expected };
      } finally { await direct.body?.cancel(); await proxy.body?.cancel(); }
    });
  }
  if (!previewSafe) {
    skip('backend-and-media', 'O bloqueio do preview impede requisitar a API e a mídia pelo frontend.');
    return;
  }
  await check('api-health', async () => {
    const direct = await getPath('/api/health', api);
    const via = await getPath('/api/health');
    expect(direct.ok && via.ok, 'Saúde direta/proxy: ' + direct.status + '/' + via.status);
    const [a, b] = await Promise.all([direct.json(), via.json()]);
    expect(a.status === b.status && a.apiVersion && a.apiVersion === b.apiVersion, 'Contrato de saúde distinto.');
    return { status: via.status, apiVersion: a.apiVersion };
  });
  await check('cors', async () => {
    const allowed = origin(process.env.E2E_ALLOWED_ORIGIN || (config.target === 'local' ? 'http://localhost:3100' : base === api ? 'https://cine-pomp.vercel.app' : base));
    const rejected = 'https://cine-env-denied.invalid';
    const request = async value => {
      const r = await getPath('/api/health', api, { method: 'OPTIONS', headers: { Origin: value, 'Access-Control-Request-Method': 'GET' } });
      return { status: r.status, allow: r.headers.get('Access-Control-Allow-Origin') };
    };
    const [ok, deny] = await Promise.all([request(allowed), request(rejected)]);
    expect(ok.status === 204 && ok.allow === allowed && deny.allow === null, JSON.stringify({ ok, deny }));
    return { allowed, deny };
  });
  await check(config.target === 'local' ? 'socket-direct-node' : 'socket-direct-worker', async () => {
    const path = process.env.E2E_CINEMA_WS_PATH || '/socket.io/?EIO=4&transport=websocket';
    const result = await upgrade(new URL(path, api), base, !process.env.E2E_CINEMA_WS_PATH);
    expect(result.status === 101 && result.protocol, JSON.stringify({ endpoint: api + path, ...result }));
    return result;
  });
  await check('socket-from-frontend', async () => {
    const script = await textPath('/app.js');
    expect(/(?:window\.)?io\s*\(\s*\{/.test(script) || process.env.E2E_WS_URL,
      'O endpoint de socket do bundle não foi detectado. Informe E2E_WS_URL após verificar o navegador.');
    const url = process.env.E2E_WS_URL ? new URL(process.env.E2E_WS_URL) : new URL('/socket.io/?EIO=4&transport=websocket', base);
    expect([base, api].includes(url.origin.replace(/^ws/, 'http')), 'O socket não pertence a este ambiente.');
    const result = await upgrade(url, base, url.pathname === '/socket.io/');
    expect(result.status === 101 && result.protocol, JSON.stringify({ origin: url.origin, ...result }));
    return { origin: url.origin, ...result };
  });
  await check('range-206', async () => {
    const path = options.fixture && config.target === 'local' ? options.fixture : (await smallestMovie(config, get)).path;
    const r = await readRange(get, new URL(path, base), 0, 1024);
    expect(r.ok, JSON.stringify(r));
    return r;
  });
  await check('catalog-covers', async () => {
    // GET /api/drive/catalog no Worker pode reconciliar e persistir o catálogo mesmo sem refresh.
    catalog = JSON.parse(await textPath('/drive_catalog.json')).movies;
    expect(Array.isArray(catalog) && catalog.length, 'Catálogo vazio ou inválido.');
    const bad = [];
    let succeeded = 0;
    for (let index = 0; index < catalog.length; index += 3) {
      await Promise.all(catalog.slice(index, index + 3).map(async movie => {
        const poster = movie.poster || movie.posterLocal || movie.posterFallbackUrl;
        try {
          const url = new URL(poster, base);
          const result = await imageAt(url);
          if (result.status === 200 && result.type.startsWith('image/')) succeeded++;
          else bad.push({ id: movie.id, status: result.status, type: result.type });
        } catch (error) { bad.push({ id: movie.id, error: error.name }); }
      }));
    }
    expect(!bad.length, JSON.stringify({ succeeded, total: catalog.length, bad }));
    return { succeeded, total: catalog.length };
  });
  await check('asset-and-cover-cache', async () => {
    const fallback = catalog?.find(movie => movie.posterLocal || movie.posterFallbackUrl);
    expect(fallback, 'Não há capa local no catálogo.');
    const [asset, cover] = await Promise.all([imageAt(new URL('/assets/pompeia-logo.svg', base)),
      imageAt(new URL(fallback.posterLocal || fallback.posterFallbackUrl, base))]);
    expect(asset.status === 200 && /(?:max-age=[1-9]\d*|immutable)/i.test(asset.cache) &&
      cover.status === 200 && /max-age=[1-9]\d*/i.test(cover.cache),
    JSON.stringify({ asset, cover }));
    return { asset, cover };
  });
  if (vercel) await check('rewrite-media-cache', async () => {
    const item = catalog?.find(movie => movie.posterFallbackUrl?.startsWith('/media_cache/'));
    expect(item, 'Não existe fallback /media_cache no catálogo.');
    const path = item.posterFallbackUrl;
    const [direct, proxy] = await Promise.all([getPath(path, api), getPath(path)]);
    try {
      expect(direct.ok && proxy.ok && proxy.headers.get('content-type')?.startsWith('image/'), 'Falhou a capa via rewrite.');
      if (config.target === 'vercel-preview') {
        const expected = direct.headers.get('x-cine-test-worker');
        expect(expected && expected === proxy.headers.get('x-cine-test-worker'), 'Origem do rewrite de mídia não comprovada.');
      }
      const [a, b] = await Promise.all([direct.bytes(), proxy.bytes()]);
      expect(Buffer.from(a).equals(Buffer.from(b)), 'O Worker e o rewrite serviram bytes diferentes.');
      return { status: proxy.status, bytes: b.length };
    } finally {
      if (!direct.bodyUsed) await direct.body?.cancel();
      if (!proxy.bodyUsed) await proxy.body?.cancel();
    }
  });
}

const rounds = Number(options.rounds ?? 2);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 2) fail('Use uma ou duas rodadas.');
for (let index = 1; index <= rounds; index++) await round(index);
console.log(JSON.stringify(reports, null, 2));
if (reports.some(row => row.status && row.status !== 'PASSOU')) process.exitCode = 1;
