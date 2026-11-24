import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const FIXTURE_DIR = path.join(ROOT, 'test-results', 'fixtures');
const METRICS_DIR = path.join(ROOT, 'test-results', 'metrics');

export function getTargetConfig() {
  const target = (process.env.E2E_TARGET || 'local').trim();
  const isProd = target === 'cf-prod' || target === 'vercel-prod';
  const baseURL = (
    process.env.E2E_BASE_URL ||
    (target === 'local' ? 'http://127.0.0.1:3200' : 'https://cine-pomp.vercel.app')
  ).replace(/\/+$/, '');
  const apiURL = (process.env.E2E_API_URL || baseURL).replace(/\/+$/, '');
  const wsURL = (process.env.E2E_WS_URL || apiURL).replace(/\/+$/, '');
  return { target, isProd, baseURL, apiURL, wsURL };
}

export function makeTestRoomId(tag = 'E2E') {
  const cleanTag = String(tag).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'E2E';
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `TESTE-${cleanTag}-${Date.now().toString(36).toUpperCase()}-${suffix}`;
}

export function ensureLocalTestVideo(durationSec = 65) {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const videoPath = path.join(FIXTURE_DIR, `cine-test-${durationSec}s.mp4`);
  if (fs.existsSync(videoPath) && fs.statSync(videoPath).size > 20_000) {
    return videoPath;
  }
  let ffmpegBin = 'ffmpeg';
  try {
    const staticBin = require('ffmpeg-static');
    if (staticBin && fs.existsSync(staticBin)) ffmpegBin = staticBin;
  } catch (_) {}

  execFileSync(
    ffmpegBin,
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc=size=320x180:rate=24:duration=${durationSec}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '24',
      '-keyint_min',
      '24',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      videoPath
    ],
    { stdio: 'ignore' }
  );
  return videoPath;
}

export async function installLocalMediaInterceptor(context, durationSec = 65) {
  const { target } = getTargetConfig();
  if (target !== 'local') return null;

  const videoPath = ensureLocalTestVideo(durationSec);
  const videoBuf = fs.readFileSync(videoPath);
  const totalSize = videoBuf.length;

  await context.route(/\/api\/videos\/[^/]+\/diagnostics/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        duration: durationSec,
        container: 'mp4',
        videoCodecs: ['h264'],
        audioCodecs: ['aac'],
        browserVideoSupported: true,
        browserAudioSupported: true,
        requiresSidecarAudio: false,
        requiresAudioFallbackOrRemux: false,
        hasCompatMp4: false,
        hasSidecarAudio0: false,
        audioTracks: [
          {
            trackIndex: 0,
            language: 'pt-BR',
            codec: 'aac',
            browserSupported: true,
            languageConfidence: 'tag'
          }
        ]
      })
    });
  });

  await context.route(/\/api\/(videos\/[^/]+\/stream|gdrive\/stream\/[^/?]+|media\/[^/?]+)/, async (route) => {
    const req = route.request();
    if (req.method() === 'HEAD') {
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store'
        },
        body: Buffer.alloc(0)
      });
      return;
    }
    const rangeHeader = req.headers()['range'] || '';
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : totalSize - 1;
      if (Number.isNaN(start) || start < 0) start = 0;
      if (Number.isNaN(end) || end >= totalSize) end = totalSize - 1;
      if (start >= totalSize || start > end) {
        await route.fulfill({
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` },
          body: ''
        });
        return;
      }
      const chunk = videoBuf.subarray(start, end + 1);
      await route.fulfill({
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store'
        },
        body: chunk
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      },
      body: videoBuf
    });
  });

  return { videoPath, totalSize, durationSec };
}

export async function joinCinemaRoomInBrowser(page, { roomId, userName, avatar = '🍿' }) {
  await page.goto(`/filmes?room=${encodeURIComponent(roomId)}`, { waitUntil: 'domcontentloaded' });
  const lobbyModal = page.locator('#lobbyModal');
  if (await lobbyModal.isVisible({ timeout: 3000 }).catch(() => false)) {
    await page.fill('#userNameInput', userName);
    await page.fill('#roomIdInput', roomId);
    const avatarBtn = page.locator(`#avatarPicker .avatar-btn[data-avatar="${avatar}"]`);
    if ((await avatarBtn.count()) > 0) {
      await avatarBtn.first().click();
    }
    await page.click('#joinForm button[type="submit"]');
  }
  await page.locator('#cinemaRoomView').waitFor({ state: 'visible', timeout: 15_000 });
}

export async function inspectVideoPlayback(page) {
  return page.evaluate(() => {
    const v = document.getElementById('nativeVideo');
    if (!v) return { exists: false };
    let maxLuma = 0;
    let nonBlackPixels = 0;
    if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
      try {
        const c = document.createElement('canvas');
        c.width = 32;
        c.height = 18;
        const ctx = c.getContext('2d');
        ctx.drawImage(v, 0, 0, 32, 18);
        const data = ctx.getImageData(0, 0, 32, 18).data;
        for (let i = 0; i < data.length; i += 4) {
          const luma = Math.max(data[i], data[i + 1], data[i + 2]);
          if (luma > maxLuma) maxLuma = luma;
          if (luma > 16) nonBlackPixels += 1;
        }
      } catch (_) {}
    }
    const audioDecodedBytes =
      typeof v.webkitAudioDecodedByteCount === 'number' ? v.webkitAudioDecodedByteCount : null;
    const mozHasAudio = typeof v.mozHasAudio === 'boolean' ? v.mozHasAudio : null;
    return {
      exists: true,
      readyState: v.readyState,
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      currentTime: v.currentTime,
      paused: v.paused,
      muted: v.muted,
      volume: v.volume,
      playbackRate: v.playbackRate,
      errorCode: v.error ? v.error.code : 0,
      maxLuma,
      nonBlackPixels,
      audioDecodedBytes,
      mozHasAudio
    };
  });
}

export function percentile(values, p = 95) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function recordMetricEntry(metricName, payload) {
  try {
    fs.mkdirSync(METRICS_DIR, { recursive: true });
    const { target } = getTargetConfig();
    const file = path.join(METRICS_DIR, `metrics-${target}.jsonl`);
    fs.appendFileSync(
      file,
      JSON.stringify({ timestamp: new Date().toISOString(), target, metricName, ...payload }) + '\n',
      'utf8'
    );
  } catch (_) {}
}
