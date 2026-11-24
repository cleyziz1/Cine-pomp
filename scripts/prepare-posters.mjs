import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const paths = ['drive_catalog.json', 'public/drive_catalog.json'];
const apply = process.argv.includes('--apply');
const inputsArg = process.argv.find(arg => arg.startsWith('--inputs='))?.slice(9);
const inputs = inputsArg ? JSON.parse(await readFile(inputsArg, 'utf8')) : {};
const catalog = JSON.parse(await readFile(paths[0], 'utf8'));
const other = apply ? JSON.parse(await readFile(paths[1], 'utf8')) : null;
let fallbackFFmpeg;
try { fallbackFFmpeg = require('ffmpeg-static'); } catch { /* Optional executable. */ }
const ffmpeg = process.env.FFMPEG_BIN || fallbackFFmpeg || 'ffmpeg';

function compactJpeg(data) {
  const result = spawnSync(ffmpeg, [
    '-v', 'error', '-nostdin', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0',
    '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '15', '-threads', '1', '-f', 'image2pipe', 'pipe:1'
  ], { input: data });
  return result.status === 0 && result.stdout.length > 0 && result.stdout.length < data.length
    ? result.stdout : data;
}

function tmdbVariant(raw, width) {
  if (typeof raw !== 'string') return null;
  const path = /^https:\/\/image\.tmdb\.org\/t\/p\/(?:w\d+|original)(\/[a-zA-Z0-9_-]+\.jpg)$/.exec(raw)?.[1];
  return path ? 'https://image.tmdb.org/t/p/' + width + path : null;
}
async function still(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      const length = Number(response.headers.get('Content-Length'));
      if (response.ok && length <= 2 * 1024 * 1024 && /image\/jpeg/i.test(response.headers.get('Content-Type') || '')) {
        const data = Buffer.from(await response.arrayBuffer());
        return data.length <= 2 * 1024 * 1024 ? data : null;
      }
      await response.body?.cancel();
      if (response.status !== 429 && response.status < 500) return null;
    } catch { /* The next request or local frame can supply a fallback. */ }
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 350));
  }
  return null;
}
async function publish(movie, kind, data) {
  if (data[0] !== 0xff || data[1] !== 0xd8) return null;
  const digest = createHash('sha256').update(data).digest('hex').slice(0, 16);
  const relative = '/posters/' + movie.driveFileId + '/' + kind + '-' + digest + '.jpg';
  if (apply) {
    await mkdir(join('public', 'posters', movie.driveFileId), { recursive: true });
    await writeFile('public' + relative, data, { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  }
  return relative;
}

let changed = 0;
let unavailable = 0;
for (const movie of catalog.movies) {
  if (!/^[a-zA-Z0-9_-]{15,80}$/.test(movie.driveFileId || '')) continue;
  const variants = {};
  for (const [label, width, original] of [['w342', 'w342', movie.poster], ['w500', 'w500', movie.poster], ['backdrop', 'w780', movie.backdrop]]) {
    const url = tmdbVariant(original, width);
    const image = url ? await still(url) : null;
    if (image) variants[label] = await publish(movie, label, compactJpeg(image));
  }
  if (!variants.w342 && !variants.w500 && typeof inputs[movie.driveFileId] === 'string') {
    const input = resolve(inputs[movie.driveFileId]);
    const temporary = join(process.env.TEMP || process.env.TMPDIR || '.', 'cine-poster-' + crypto.randomUUID() + '.jpg');
    try {
      const result = spawnSync(ffmpeg,
        ['-v', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file,pipe', '-ss', '1', '-i', input,
          '-frames:v', '1', '-vf', 'scale=500:-1', temporary], { stdio: 'ignore' });
      if (result.status !== 0) throw new Error('FFmpeg não gerou o frame local.');
      variants.w500 = await publish(movie, 'frame', await readFile(temporary));
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  const posterLocal = variants.w342 || variants.w500;
  if (!posterLocal) { unavailable += 1; continue; }
  const values = { posterLocal, posterLocalVariants: { ...movie.posterLocalVariants, ...variants } };
  if (JSON.stringify(movie.posterLocalVariants) !== JSON.stringify(values.posterLocalVariants) || movie.posterLocal !== posterLocal) changed += 1;
  Object.assign(movie, values);
  const publicMovie = other?.movies.find(item => item.driveFileId === movie.driveFileId);
  if (publicMovie) Object.assign(publicMovie, values);
}
if (apply && changed) {
  for (const [path, record] of [[paths[0], catalog], [paths[1], other]]) {
    const next = path + '.' + process.pid;
    await writeFile(next, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    await rename(next, path);
  }
}
console.log(JSON.stringify({ changed, unavailable, applied: apply }));
