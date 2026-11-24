import { pathToFileURL } from 'node:url';
import { args, client, environment, percentile } from './environment-target.mjs';

export async function smallestMovie(config, get = client(config)) {
  // O catálogo estático evita disparar a reconciliação que o GET dinâmico inicia no Worker.
  const response = await get(new URL('/drive_catalog.json', config.base));
  if (!response.ok) throw new Error('Catálogo HTTP ' + response.status);
  const catalog = await response.json();
  const movies = (Array.isArray(catalog.movies) ? catalog.movies : []).filter(movie =>
    /^[\w-]{15,80}$/.test(movie.driveFileId ?? '') && Number(movie.size) > 0 && !movie.unavailable && !movie.trashed);
  const film = movies.sort((a, b) => Number(a.size) - Number(b.size))[0];
  if (!film) throw new Error('Nenhum filme elegível com tamanho no catálogo.');
  return { path: '/api/gdrive/stream/' + film.driveFileId, size: Number(film.size) };
}

export async function readRange(get, url, start, length) {
  const began = performance.now();
  const response = await get(url, { headers: { Range: 'bytes=' + start + '-' + (start + length - 1) } });
  const headerMs = performance.now() - began;
  const contentRange = response.headers.get('Content-Range');
  const type = response.headers.get('Content-Type') || '';
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange || '');
  const validHeader = response.status === 206 && match && +match[1] === start && +match[2] === start + length - 1 &&
    Number(match[3]) >= start + length && !/text\/html/i.test(type) &&
    (!response.headers.has('Content-Length') || Number(response.headers.get('Content-Length')) === length);
  const reader = response.body?.getReader();
  if (!validHeader || !reader) {
    await reader?.cancel();
    return { ok: false, status: response.status, bytes: 0, contentRange, type, headerMs, firstByteMs: null };
  }
  let bytes = 0, firstByteMs = null;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      firstByteMs ??= performance.now() - began;
      bytes += value.byteLength;
      if (bytes > length) { await reader.cancel(); break; }
    }
  } finally { reader.releaseLock(); }
  return { ok: bytes === length, status: response.status, bytes, contentRange, type, headerMs, firstByteMs };
}

async function run() {
  const options = args();
  const config = environment(options);
  if (!['local', 'cf-test', 'cf-prod', 'vercel-prod'].includes(config.target)) throw new Error('Carga só em local, Worker de teste ou amostra limitada em produção.');
  const readers = Number(options.readers ?? (config.production ? 3 : 20));
  if (!Number.isInteger(readers) || readers < 1 || readers > (config.production ? 3 : 20)) throw new Error('Quantidade de leitores inválida para o alvo.');
  const get = client(config);
  let film;
  if (options.fixture) {
    if (config.target !== 'local' || !/^\/media_cache\/[\w/-]+\.mp4$/.test(options.fixture)) throw new Error('Fixture disponível exclusivamente em loopback.');
    const head = await get(new URL(options.fixture, config.base), { method: 'HEAD' });
    film = { path: options.fixture, size: Number(head.headers.get('Content-Length')) };
    if (!head.ok) throw new Error('Fixture HTTP ' + head.status);
  } else film = await smallestMovie(config, get);
  const stream = new URL(film.path, config.vercel ? config.base : config.api);
  const metadata = await readRange(get, stream, 0, 1);
  if (!metadata.ok) throw new Error('Não foi possível confirmar tamanho do filme: HTTP ' + metadata.status);
  const actualSize = Number(metadata.contentRange.split('/')[1]);
  const length = Math.min(65536, Math.floor(actualSize / readers));
  if (!Number.isSafeInteger(length) || length < 1) throw new Error('Tamanho de mídia inválido.');
  const step = readers === 1 ? 0 : Math.floor((actualSize - length) / (readers - 1));
  const results = await Promise.all(Array.from({ length: readers }, (_, index) => {
    const start = step * index;
    return readRange(get, stream, start, length)
      .then(data => ({ reader: index + 1, start, ...data })).catch(error =>
        ({ reader: index + 1, start, ok: false, error: error.name }));
  }));
  const firstBytes = results.flatMap(result => result.firstByteMs == null ? [] : [result.firstByteMs]);
  console.log(JSON.stringify({ target: config.target, simulated: config.simulated, branchPreview: config.branchPreview, path: film.path, readers,
    catalogSize: film.size, actualSize, succeeded: results.filter(result => result.ok).length, firstByteP95Ms: percentile(firstBytes, .95),
    bytes: results.reduce((total, result) => total + (result.bytes || 0), 0), results }, null, 2));
  if (results.some(result => !result.ok)) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
