import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
let videoPromise;
async function fixture(seconds, bitrate = '96k') {
  const hd = bitrate !== '96k';
  const directory = new URL('./reports/fixtures/', import.meta.url);
  await mkdir(directory, { recursive: true });
  const file = new URL('sample-aac-v2-' + seconds + (hd ? '-' + bitrate : '') + '.mp4', directory);
  if (!(await stat(file).catch(() => null))?.size) {
    const temporary = new URL(randomUUID() + '.mp4', directory);
    try {
      await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', hd ? 'testsrc2=size=640x360:rate=24' : 'testsrc2=size=160x90:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      ...(hd ? ['-b:v', bitrate, '-minrate', bitrate, '-maxrate', bitrate, '-bufsize', bitrate, '-x264-params', 'nal-hrd=cbr', '-g', '48'] : ['-b:v', '96k', '-g', '15']), '-c:a', 'aac', '-b:a', '48k', '-movflags', '+faststart', fileURLToPath(temporary)]);
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  return readFile(file);
}

let originPromise;
// Origem HTTP real para que a limitação de banda do Chromium (CDP) valha também para a mídia.
// Imita o proxy do Worker: primeiro byte atrasado (latência do Google Drive) e respostas de até 8 MB.
function startOrigin(bytes, latencyMs) {
  return new Promise(resolve => {
    const server = createServer((req, res) => {
      const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*' };
      const reply = () => {
        if (req.method === 'HEAD') { res.writeHead(200, { ...headers, 'Content-Length': bytes.length }); return res.end(); }
        const start = match ? Number(match[1]) : 0;
        // Igual ao Worker: ?chunkMB=N (1-64, padrão 8) define o tamanho máximo de cada resposta.
        const chunkMB = Math.min(64, Math.max(1, Number(new URL(req.url, 'http://lab').searchParams.get('chunkMB')) || 8));
        const end = Math.min(match && match[2] ? Number(match[2]) : bytes.length - 1, bytes.length - 1, start + chunkMB * 1024 * 1024 - 1);
        if (start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + bytes.length }); return res.end(); }
        res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length });
        res.end(bytes.subarray(start, end + 1));
      };
      // SYNC_ORIGIN_SPIKE="0.3:12000": 30% das respostas demoram 12 s a mais (picos reais do Google Drive).
      const [spikeP, spikeMs] = String(process.env.SYNC_ORIGIN_SPIKE || '0:0').split(':').map(Number);
      const spike = Math.random() < (spikeP || 0) ? spikeMs || 0 : 0;
      setTimeout(reply, spike + latencyMs * (0.75 + Math.random() * 0.5));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: 'http://127.0.0.1:' + server.address().port }));
  });
}

export async function installFixture(context, duration, { bitrate = '96k', latencyMs = 0 } = {}) {
  const bytes = await (videoPromise ??= fixture(duration, bitrate));
  const origin = latencyMs > 0 ? await (originPromise ??= startOrigin(bytes, latencyMs)) : null;
  await context.route(/\/api\/videos\/[^/]+\/diagnostics(?:\?|$)/, route => route.fulfill({ json: {
    duration, container: 'mp4', videoCodecs: ['h264'], audioCodecs: ['aac'], browserVideoSupported: true,
    browserAudioSupported: true, requiresSidecarAudio: false, requiresAudioFallbackOrRemux: false,
    audioTracks: [{ trackIndex: 0, language: 'pt-BR', codec: 'aac', browserSupported: true }]
  } }));
  await context.route(/\/api\/(?:videos\/[^/]+\/stream|gdrive\/stream\/[^/?]+|media\/[^/?]+)/, async route => {
    if (origin) return route.continue({ url: origin.origin + '/fixture.mp4' + new URL(route.request().url()).search });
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

export function stopOrigin() {
  return originPromise?.then(({ server }) => server.close());
}

// Serve a mídia sintética num endereço HTTPS público fictício, para a sala "Assistir junto" (vídeo direto).
export async function installDirectMedia(context, mediaUrl, duration, { bitrate = '96k', latencyMs = 0 } = {}) {
  const bytes = await (videoPromise ??= fixture(duration, bitrate));
  await context.route(mediaUrl, async route => {
    if (latencyMs > 0) await new Promise(r => setTimeout(r, latencyMs * (0.75 + Math.random() * 0.5)));
    const request = route.request();
    const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range || '');
    if (request.method() === 'HEAD') return route.fulfill({ headers: { ...headers, 'Content-Length': String(bytes.length) } });
    if (!match) return route.fulfill({ headers, body: bytes });
    const start = Number(match[1]);
    const end = Math.min(match[2] ? Number(match[2]) : bytes.length - 1, bytes.length - 1, start + 2 * 1024 * 1024 - 1);
    if (start > end) return route.fulfill({ status: 416, headers: { 'Content-Range': 'bytes */' + bytes.length } });
    return route.fulfill({ status: 206, headers: { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length },
      body: bytes.subarray(start, end + 1) });
  });
}
