#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, link, mkdir, mkdtemp, readdir, realpath, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { audioFromProbe, recommendAudioTrack } from '../server/media-audio.mjs';

const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg';
const ffprobe = process.env.FFPROBE_BIN || 'ffprobe';
const iso639 = { 'pt-BR': 'por', 'pt-PT': 'por', pt: 'por', en: 'eng', es: 'spa', fr: 'fra', de: 'deu', it: 'ita', ja: 'jpn' };
const isoLanguage = language => iso639[language] || (/^[a-z]{3}$/.test(language) ? language : 'und');

function run(command, args, capture = false) {
  const result = spawnSync(command, args, {
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', maxBuffer: 4 * 1024 * 1024
  });
  if (result.error?.code === 'ENOENT') throw new Error('Binário indisponível: ' + command);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Falha ao processar a mídia com ' + command);
  return result.stdout;
}

const probe = file => JSON.parse(run(ffprobe, [
  '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', file
], true));

async function assertAbsent(path) {
  try { await access(path, constants.F_OK); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Já existe um arquivo ou diretório em ' + path);
}

async function main() {
  const [input, output, ...options] = process.argv.slice(2);
  if (!input || !output?.toLowerCase().endsWith('.mp4') || options.some(arg => arg !== '--hls') || options.length > 1) {
    throw new Error('Uso: node scripts/prepare-media.mjs entrada.mkv saida.mp4 [--hls]');
  }
  const source = await realpath(input);
  if (!(await stat(source)).isFile()) throw new Error('A entrada precisa ser um arquivo local.');
  const target = resolve(output);
  const manifest = target + '.json';
  const hlsTarget = target.slice(0, -4) + '.hls';
  const withHls = options.includes('--hls');
  await assertAbsent(target);
  await assertAbsent(manifest);
  if (withHls) await assertAbsent(hlsTarget);
  const info = probe(source);
  const original = audioFromProbe(info);
  if (!original.length || original.length > 32) throw new Error('A entrada precisa ter de 1 a 32 faixas de áudio.');
  const preferred = recommendAudioTrack(original);
  const staging = await mkdtemp(join(dirname(target), '.cine-media-'));
  const prepared = join(staging, basename(target));
  const sidecar = join(staging, basename(manifest));
  const hls = join(staging, 'hls');
  try {
    const audioOptions = original.flatMap(track => {
      const language = track.language;
      const title = /^pt-(BR|PT)$/.test(language) && !track.label.toLowerCase().includes(language.toLowerCase())
        ? track.label + ' [' + language + ']' : track.label;
      return ['-metadata:s:a:' + track.index, 'language=' + isoLanguage(language),
        '-metadata:s:a:' + track.index, 'handler_name=' + title,
        '-disposition:a:' + track.index, track.index === preferred ? 'default' : '0'];
    });
    run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-n',
      '-protocol_whitelist', 'file,pipe', '-i', source, '-map', '0:V:0', '-map', '0:a',
      '-map_metadata', '-1', '-c:v', 'libx264', '-preset', 'medium', '-crf', '21',
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '160k', ...audioOptions, '-movflags', '+faststart', prepared]);
    const checked = probe(prepared);
    const tracks = audioFromProbe(checked);
    const duration = Number(checked.format?.duration);
    const inputDuration = Number(info.format?.duration);
    if (!checked.streams.some(stream => stream.codec_type === 'video' && stream.codec_name === 'h264') ||
        tracks.length !== original.length || !tracks.every(track => track.codec === 'aac' && track.channels === 2) ||
        tracks.filter(track => track.default).length !== 1 || !tracks[preferred]?.default ||
        (Number.isFinite(inputDuration) && duration + 1 < inputDuration)) {
      throw new Error('A saída falhou na validação de codec, faixas, duração ou faixa padrão.');
    }
    if (withHls) {
      await mkdir(hls);
      const groups = ['v:0,agroup:audio,name:video', ...tracks.map(track =>
        'a:' + track.index + ',agroup:audio,name:audio' + track.index + ',language:' + isoLanguage(track.language) +
        (track.default ? ',default:yes' : ''))].join(' ');
      run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-n', '-i', prepared,
        '-map', '0:v:0', '-map', '0:a', '-c', 'copy', '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'vod',
        '-hls_flags', 'independent_segments', '-master_pl_name', 'master.m3u8', '-var_stream_map', groups,
        '-hls_segment_filename', join(hls, 'segment_%v_%05d.ts'), join(hls, 'playlist_%v.m3u8')]);
    }
    await writeFile(sidecar, JSON.stringify({ size: (await stat(prepared)).size, duration,
      audioTracks: tracks, recommendedTrackIndex: preferred }, null, 2) + '\n', { flag: 'wx' });
    await link(prepared, target);
    await link(sidecar, manifest);
    if (withHls) await rename(hls, hlsTarget);
    console.log(JSON.stringify({ file: target, manifest, ...(withHls ? { hls: join(hlsTarget, 'master.m3u8') } : {}),
      originalAudio: original, recommendedTrackIndex: preferred }));
  } finally {
    for (const name of await readdir(staging)) {
      const path = join(staging, name);
      if (name === 'hls') {
        for (const item of await readdir(path)) await unlink(join(path, item));
        await rmdir(path);
      } else await unlink(path);
    }
    await rmdir(staging);
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
