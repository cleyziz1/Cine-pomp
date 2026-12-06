import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
let videoPromise;
async function fixture(seconds) {
  const directory = new URL('./reports/fixtures/', import.meta.url);
  await mkdir(directory, { recursive: true });
  const file = new URL('sample-aac-v2-' + seconds + '.mp4', directory);
  if (!(await stat(file).catch(() => null))?.size) {
    const temporary = new URL(randomUUID() + '.mp4', directory);
    try {
      await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-b:v', '96k', '-g', '15', '-c:a', 'aac', '-b:a', '48k', '-movflags', '+faststart', fileURLToPath(temporary)]);
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  return readFile(file);
}

export async function installFixture(context, duration) {
  const bytes = await (videoPromise ??= fixture(duration));
  await context.route(/\/api\/videos\/[^/]+\/diagnostics(?:\?|$)/, route => route.fulfill({ json: {
    duration, container: 'mp4', videoCodecs: ['h264'], audioCodecs: ['aac'], browserVideoSupported: true,
    browserAudioSupported: true, requiresSidecarAudio: false, requiresAudioFallbackOrRemux: false,
    audioTracks: [{ trackIndex: 0, language: 'pt-BR', codec: 'aac', browserSupported: true }]
  } }));
  await context.route(/\/api\/(?:videos\/[^/]+\/stream|gdrive\/stream\/[^/?]+|media\/[^/?]+)/, route => {
    const request = route.request();
    const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range || '');
    if (request.method() === 'HEAD') return route.fulfill({ headers: { ...headers, 'Content-Length': String(bytes.length) } });
    if (!match) return route.fulfill({ headers, body: bytes });
    const start = Number(match[1]);
    const end = Math.min(match[2] ? Number(match[2]) : bytes.length - 1, bytes.length - 1, start + 262143);
    if (start > end) return route.fulfill({ status: 416, headers: { 'Content-Range': 'bytes */' + bytes.length } });
    return route.fulfill({ status: 206, headers: { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length },
      body: bytes.subarray(start, end + 1) });
  });
}
