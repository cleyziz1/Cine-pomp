#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { computeFileVersionHash } from '../src/shared/audiovisual-audit.mjs';

const { values } = parseArgs({ options: { file: { type: 'string' }, 'drive-id': { type: 'string' } } });
if (!values.file || !/^[\w-]{8,80}$/.test(values['drive-id'] || '') || /^[a-z]+:\/\//i.test(values.file)) {
  throw new Error('Informe --file com um arquivo local autorizado e --drive-id com o ID correspondente.');
}
const file = isAbsolute(values.file) ? values.file : resolve(values.file);
const stat = statSync(file);
if (!stat.isFile() || stat.size < 1) throw new Error('O caminho deve apontar para um arquivo de mídia legível.');
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const checked = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file],
  { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 }));
const durationSec = Number(checked.format?.duration);
if (!Number.isFinite(durationSec) || durationSec < 0.1) throw new Error('O FFprobe não confirmou uma duração válida.');
const video = checked.streams.filter(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
const audio = checked.streams.filter(stream => stream.codec_type === 'audio');
const subtitles = checked.streams.filter(stream => stream.codec_type === 'subtitle');
const container = (checked.format.format_name || '').split(',')[0];
const registry = {
  size: stat.size, durationSec, container,
  videoCodecs: video.map(stream => stream.codec_name),
  audioCodecs: audio.map(stream => stream.codec_name),
  audioTracks: audio.map(stream => ({ index: stream.index, codec: stream.codec_name, language: stream.tags?.language || null })),
  subtitleTracks: subtitles.map(stream => ({ index: stream.index, codec: stream.codec_name, language: stream.tags?.language || null }))
};

function decodeSample(index, second) {
  try {
    const output = execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-xerror', '-ss', String(second),
      '-i', file, '-map', '0:' + index, '-t', '0.25', '-f', 'framemd5', '-'],
    { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    return output.split(/\r?\n/).some(line => /^\d+\s*,/.test(line));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ETIMEDOUT') throw error;
    return false;
  }
}

const seek = [10, 25, 33, 50, 75, 90].map(pct => {
  const second = Number((durationSec * pct / 100).toFixed(3));
  const tracks = audio.map(stream => ({ index: stream.index, decoded: decodeSample(stream.index, second) }));
  return { pct, second, videoDecoded: video.length > 0 && decodeSample(video[0].index, second),
    audioOk: tracks.length ? tracks.every(track => track.decoded) : null, tracks };
});
const evidence = {
  versionHash: computeFileVersionHash(values['drive-id'], registry),
  checkedAt: new Date().toISOString(),
  source: { status: 'verified', method: 'local_ffprobe' },
  video: { decoded: seek.every(point => point.videoDecoded) },
  seek
};
console.log(JSON.stringify({ fileId: values['drive-id'], ...registry, auditEvidence: evidence }, null, 2));
if (!evidence.video.decoded || seek.some(point => point.audioOk === false)) process.exitCode = 1;
