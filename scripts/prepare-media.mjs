import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { catalogAudio, detectCatalogLanguage } from '../src/shared/catalog-audio.mjs';

const require = createRequire(import.meta.url);
function optional(name) { try { return require(name); } catch { return null; } }
const ffmpeg = process.env.FFMPEG_BIN || optional('ffmpeg-static') || 'ffmpeg';
const ffprobe = process.env.FFPROBE_BIN || optional('ffprobe-static')?.path || 'ffprobe';
const codes = { 'pt-BR': 'por', 'pt-PT': 'por', en: 'eng', es: 'spa', ja: 'jpn' };
const [input, overridesPath] = process.argv.slice(2);
if (!input) throw new Error('Uso: node scripts/prepare-media.mjs pasta-origem [overrides.json]');
const overrides = overridesPath ? JSON.parse(await readFile(overridesPath, 'utf8')) : {};
const output = resolve(process.env.PREPARED_MEDIA_DIR || 'prepared_media');
const reportPath = join(output, 'manifest.json');
await mkdir(output, { recursive: true });
const manifest = await readFile(reportPath, 'utf8').then(JSON.parse).catch(error => {
  if (error.code === 'ENOENT') return { version: 1, files: [] };
  throw error;
});

function run(binary, args, capture = false) {
  const result = spawnSync(binary, args, { encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Falha ao executar ' + basename(binary));
  return result.stdout;
}
const probe = file => JSON.parse(run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', file], true));

for (const entry of await readdir(input, { withFileTypes: true })) {
  if (!entry.isFile() || !/\.(mkv|mp4|mov|avi|webm|m4v)$/i.test(entry.name)) continue;
  const source = resolve(input, entry.name);
  const config = overrides[entry.name] || {};
  const driveFileId = config.driveFileId || basename(entry.name, extname(entry.name));
  if (!/^[a-zA-Z0-9_-]{15,80}$/.test(driveFileId)) {
    throw new Error('Associe o ID Drive ao arquivo no JSON de overrides: ' + entry.name);
  }
  const target = join(output, driveFileId + '.mp4');
  if (source === target) throw new Error('A entrada e a saída precisam ser arquivos distintos.');
  const existing = manifest.files.find(file => file.driveFileId === driveFileId);
  if (existing) {
    const current = await stat(target).catch(() => null);
    if (!current || current.size !== existing.size || existing.source !== entry.name) {
      throw new Error('O manifesto já contém outro arquivo para ' + driveFileId);
    }
    continue;
  }
  const original = probe(source);
  const video = original.streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audioTracks = original.streams.filter(stream => stream.codec_type === 'audio').map((stream, trackIndex) => {
    const manual = config.languages?.[trackIndex];
    const rawLanguage = manual ?? stream.tags?.language;
    const rawTitle = stream.tags?.title || stream.tags?.handler_name;
    const found = detectCatalogLanguage(rawLanguage, rawTitle);
    return { trackIndex, language: found.code, languageConfidence: found.confidence,
      languageLabel: found.label, sourceCodec: stream.codec_name, codec: 'aac', browserSupported: true };
  });
  if (!video || !audioTracks.length) throw new Error('Arquivo sem vídeo ou áudio: ' + entry.name);
  const { audioSelection } = catalogAudio({ audioTracks });
  const audioFlags = audioTracks.flatMap(track => [
    '-metadata:s:a:' + track.trackIndex, 'language=' + (codes[track.language] || 'und'),
    '-metadata:s:a:' + track.trackIndex, 'handler_name=' + track.languageLabel,
    '-disposition:a:' + track.trackIndex, track.trackIndex === audioSelection.preferredAudioTrackIndex ? 'default' : '0'
  ]);
  const videoFlags = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' ? ['-c:v', 'copy']
    : ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2'];
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror', '-protocol_whitelist', 'file,pipe',
    '-i', source, '-map', '0:V:0', '-map', '0:a', ...videoFlags,
    '-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-movflags', '+faststart', ...audioFlags, target]);
  const check = probe(target);
  const preparedAudio = check.streams.filter(stream => stream.codec_type === 'audio');
  if (!check.streams.some(stream => stream.codec_name === 'h264') || preparedAudio.length !== audioTracks.length ||
      !preparedAudio.every(stream => stream.codec_name === 'aac' && stream.channels === 2) ||
      preparedAudio.findIndex(stream => stream.disposition?.default) !== audioSelection.preferredAudioTrackIndex ||
      Number(check.format?.duration) + 1 < Number(original.format?.duration)) throw new Error('O MP4 falhou na validação: ' + entry.name);
  manifest.files.push({ driveFileId, file: basename(target), source: entry.name, size: (await stat(target)).size,
    videoCodec: 'h264', audioTracks, defaultAudioTrack: audioSelection.preferredAudioTrackIndex });
  const temp = reportPath + '.' + process.pid;
  await writeFile(temp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  await rename(temp, reportPath);
  console.log('Preparado: ' + driveFileId);
}
