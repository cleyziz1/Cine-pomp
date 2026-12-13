import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, readFile, rename, stat, unlink, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { preparedObjectKey } from '../src/shared/prepared-media.mjs';

const [manifestName, id, option] = process.argv.slice(2);
const account = process.env.R2_ACCOUNT_ID || '';
const bucket = process.env.R2_BUCKET || '';
const key = preparedObjectKey(id);
if (!manifestName || !key || (option && option !== '--apply-catalog') || !/^[a-f0-9]{32}$/i.test(account) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
  throw new Error('Uso: R2_ACCOUNT_ID e R2_BUCKET no ambiente, node scripts/upload-to-r2.mjs prepared_media/manifest.json DRIVE_ID [--apply-catalog]');
}
const manifest = JSON.parse(await readFile(manifestName, 'utf8'));
const film = manifest.files.find(entry => entry.driveFileId === id);
if (!film || film.file !== basename(film.file)) throw new Error('Filme ausente no manifesto.');
const input = resolve(dirname(manifestName), film.file);
const size = (await stat(input)).size;
if (size !== film.size || !size) throw new Error('Tamanho local difere do manifesto.');
const hash = createHash('sha256');
for await (const chunk of createReadStream(input)) hash.update(chunk);
const fingerprint = hash.digest('hex');
const checkpoint = input + '.r2.json';
const partSize = 8 * 1024 * 1024;
if (Math.ceil(size / partSize) > 10000) throw new Error('O arquivo excede o limite de partes.');
const endpoint = 'https://' + account + '.r2.cloudflarestorage.com';
function aws(action, args = [], optional = false) {
  const result = spawnSync('aws', ['--endpoint-url', endpoint, '--region', 'auto', '--no-cli-pager', 's3api', action,
    '--bucket', bucket, '--key', key, ...args, '--output', 'json'], {
    encoding: 'utf8', env: { ...process.env, AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
      AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' }, stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error) throw new Error('AWS CLI v2 indisponível.');
  if (result.status !== 0) {
    if (optional && /(?:\(404\)|NoSuchKey|Not Found)/i.test(result.stderr)) return null;
    throw new Error('R2 não concluiu ' + action + '. Confira acesso e configuração.');
  }
  return JSON.parse(result.stdout || '{}');
}

let remote = aws('head-object', [], true);
if (!remote) {
  let saved = await readFile(checkpoint, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (saved && (saved.fingerprint !== fingerprint || saved.bucket !== bucket || saved.account !== account || saved.key !== key)) {
    throw new Error('O checkpoint pertence a outro conteúdo ou destino.');
  }
  if (!saved) {
    const created = aws('create-multipart-upload', ['--content-type', 'video/mp4', '--metadata', 'sha256=' + fingerprint]);
    saved = { account, bucket, key, fingerprint, uploadId: created.UploadId, etags: {} };
    await writeFile(checkpoint, JSON.stringify(saved), { flag: 'wx' });
  }
  const args = ['--upload-id', saved.uploadId];
  const listed = aws('list-parts', args).Parts || [];
  const byNumber = new Map(listed.map(part => [part.PartNumber, part]));
  const work = await mkdtemp(join(tmpdir(), 'cine-r2-part-'));
  const temporary = join(work, 'part.bin');
  const fd = await open(input, 'r');
  const parts = [];
  try {
    for (let offset = 0, number = 1; offset < size; offset += partSize, number += 1) {
      const length = Math.min(partSize, size - offset);
      const remotePart = byNumber.get(number);
      if (remotePart?.Size === length && remotePart.ETag === saved.etags[number]) {
        parts.push({ PartNumber: number, ETag: remotePart.ETag });
        continue;
      }
      const bytes = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const result = await fd.read(bytes, read, length - read, offset + read);
        if (!result.bytesRead) throw new Error('Arquivo local alterado durante o upload.');
        read += result.bytesRead;
      }
      await writeFile(temporary, bytes);
      const checksum = createHash('md5').update(bytes).digest('base64');
      const uploaded = aws('upload-part', [...args, '--part-number', String(number), '--content-md5', checksum, '--body', temporary]);
      if (!uploaded.ETag) throw new Error('R2 não devolveu ETag da parte.');
      saved.etags[number] = uploaded.ETag;
      await writeFile(checkpoint + '.partial', JSON.stringify(saved));
      await rename(checkpoint + '.partial', checkpoint);
      parts.push({ PartNumber: number, ETag: uploaded.ETag });
    }
    const completion = join(work, 'complete.json');
    await writeFile(completion, JSON.stringify({ Parts: parts }));
    try {
      const completed = aws('complete-multipart-upload', [...args, '--if-none-match', '*', '--multipart-upload', 'file://' + completion]);
      remote = aws('head-object');
      if (remote.ETag !== completed.ETag) throw new Error('ETag final diverge do resultado da finalização.');
    } finally { await unlink(completion); }
  } finally {
    await fd.close();
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(work);
  }
}
if (Number(remote.ContentLength) !== size || remote.Metadata?.sha256 !== fingerprint || !remote.ETag) {
  throw new Error('Objeto existente ou tamanho final diverge do manifesto. O objeto foi preservado.');
}
if (option === '--apply-catalog') {
  for (const path of ['drive_catalog.json', 'public/drive_catalog.json']) {
    const catalog = JSON.parse(await readFile(path, 'utf8'));
    const movie = catalog.movies.find(entry => entry.driveFileId === id);
    if (!movie) throw new Error('Filme não está no catálogo: ' + path);
    Object.assign(movie, { mediaObjectKey: key, mediaUrl: '/api/media/' + id,
      audioTracks: film.audioTracks, defaultAudioTrack: film.defaultAudioTrack });
    const pending = path + '.' + process.pid;
    await writeFile(pending, JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' });
    await rename(pending, path);
  }
}
console.log(JSON.stringify({ key, size, etag: remote.ETag }));
