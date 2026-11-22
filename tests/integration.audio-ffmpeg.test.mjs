import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { audioTracksFromProbe, resolveAudioTrack, selectedAudioMapArgs, compatibleAudioCodecArgs } from '../src/shared/audio-policy.mjs';
const require = createRequire(import.meta.url);
const ffmpeg = process.env.CINE_TEST_FFMPEG || require('ffmpeg-static');
const ffprobe = require('ffprobe-static').path;

test('real FFmpeg: MKV/MP4 dual audio + subtitles, preferred/manual mapping and lossless AAC copy',
  { skip: !ffmpeg || !fs.existsSync(ffmpeg) ? 'FFmpeg binary unavailable; set CINE_TEST_FFMPEG' : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cine-audio-fixture-'));
  const subtitle = path.join(dir, 'sample.srt');
  fs.writeFileSync(subtitle, '1\n00:00:00,000 --> 00:00:01,500\nSynthetic subtitle\n');
  const run = args => execFileSync(ffmpeg, ['-v', 'error', '-nostdin', ...args], { timeout: 30000 });
  const probe = target => JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', target], { encoding: 'utf8', timeout: 10000 }));
  const packets = (target, stream) => JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-select_streams', stream,
    '-show_packets', '-show_data_hash', 'sha256', '-show_entries', 'packet=data_hash', '-of', 'json', target], { encoding: 'utf8' })).packets.map(p => p.data_hash);
  for (const format of ['mkv', 'mp4']) {
    const source = path.join(dir, `source.${format}`);
    run(['-f', 'lavfi', '-i', 'color=black:s=160x90:r=10:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2',
      '-i', subtitle, '-map', '0:v', '-map', '1:a', '-map', '3:s', '-map', '2:a',
      '-c:v', 'libx264', '-c:a', 'aac', '-c:s', format === 'mkv' ? 'srt' : 'mov_text',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=por',
      '-metadata:s:a:1', 'title=PT-BR', '-disposition:a:0', 'default', '-disposition:a:1', '0', source]);
    const before = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const sourceProbe = probe(source);
    const tracks = audioTracksFromProbe(sourceProbe, format);
    assert.equal(tracks.length, 2);
    assert.equal(sourceProbe.streams.filter(s => s.codec_type === 'subtitle').length, 1);
    assert.equal(resolveAudioTrack(tracks).trackIndex, 1);
    for (const requested of [undefined, '0']) {
      const selected = resolveAudioTrack(tracks, requested);
      const out = path.join(dir, `${format}-selected-${selected.trackIndex}.mp4`);
      run(['-i', source, '-map', '0:v:0', ...selectedAudioMapArgs(selected), '-c:v', 'copy',
        ...compatibleAudioCodecArgs(selected), '-movflags', '+faststart', out]);
      const output = audioTracksFromProbe(probe(out), 'mp4');
      assert.equal(output.length, 1);
      assert.equal(output[0].rawLanguage, selected.rawLanguage);
      assert.deepEqual(packets(out, 'a:0'), packets(source, `a:${selected.trackIndex}`), 'AAC packets must remain byte identical');
    }
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'), before);
    assert.equal(audioTracksFromProbe(probe(source)).length, 2);
  }
  console.log(`Synthetic media evidence retained: ${dir}`);
});
