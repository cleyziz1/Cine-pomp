import { execFile } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
let videoPromise;
async function fixture(seconds) {
  const directory = new URL('./reports/fixtures/', import.meta.url);
  await mkdir(directory, { recursive: true });
  const file = new URL('sample-' + seconds + '.mp4', directory);
  if (!(await stat(file).catch(() => null))?.size) {
    await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-b:v', '160k', '-g', '15', '-movflags', '+faststart', fileURLToPath(file)]);
  }
  return readFile(file);
}

export async function installFixture(context, duration) {
  const bytes = await (videoPromise ??= fixture(duration));
  await context.route(/\/api\/videos\/[^/]+\/diagnostics(?:\?|$)/, route => route.fulfill({ json: {
    duration, container: 'mp4', videoCodecs: ['h264'], audioCodecs: [], browserVideoSupported: true,
    browserAudioSupported: true, requiresSidecarAudio: false, requiresAudioFallbackOrRemux: false, audioTracks: []
  } }));
  await context.route(/\/api\/(?:videos\/[^/]+\/stream|gdrive\/stream\/[^/?]+|media\/[^/?]+)/, route => {
    const request = route.request();
    const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range || '');
    if (request.method() === 'HEAD') return route.fulfill({ headers: { ...headers, 'Content-Length': String(bytes.length) } });
    if (!match) return route.fulfill({ headers, body: bytes });
    const start = Number(match[1]);
    const end = Math.min(match[2] ? Number(match[2]) : bytes.length - 1, bytes.length - 1);
    if (start > end) return route.fulfill({ status: 416, headers: { 'Content-Range': 'bytes */' + bytes.length } });
    return route.fulfill({ status: 206, headers: { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length },
      body: bytes.subarray(start, end + 1) });
  });
}
