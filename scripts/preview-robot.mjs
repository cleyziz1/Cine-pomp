#!/usr/bin/env node
// ============================================================================
// CINE POMPEIA — ROBÔ DE STORYBOARDS DE PREVIEW (ESTILO NETFLIX / PRIME VIDEO)
//
// Gera 1 único sprite JPEG de alta densidade (até 144 quadros 160x90, ~250 KB)
// para cada filme do catálogo e envia ao Google Drive via OIDC do GitHub Actions.
//
// Estratégia de alta velocidade e baixo uso de cota do Drive:
//   1. Baixa apenas início (4 MiB) + fim (4 MiB) para descobrir duração e manter
//      os headers/índice (MKV SeekHead+Cues ou MP4 moov) em RAM;
//   2. Sobe um proxy Range local em 127.0.0.1 que atende header/tail em 0.1 ms
//      e encaminha apenas os trechos do meio (chunkMB=2) para o Worker;
//   3. Extrai os quadros em paralelo (8 workers FFmpeg) usando ~120 MB em vez
//      de baixar 3 GB do filme inteiro (~18-25 s por filme!);
//   4. Monta a grade JPEG (12x12) e sobe via /api/preview-robot/:id/upload-session.
//
// Uso: node scripts/preview-robot.mjs [--file <driveFileId>] [--max 15] [--fresh] [--dry-run]
// ============================================================================

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = (process.env.CINE_BACKEND_URL || 'https://cine-pomp.cz-santosf.workers.dev').replace(/\/+$/, '');
const AUDIENCE = 'cine-pompeia-preview-robot';

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const ONLY_FILE = argValue('--file') || process.env.PREVIEW_ROBOT_FILE_ID || '';
const PRIORITY_FILE = argValue('--priority') || process.env.PREVIEW_ROBOT_PRIORITY_FILE_ID || '';
const MAX_PER_RUN = Math.max(1, Number(argValue('--max') || process.env.PREVIEW_ROBOT_MAX || 15));
const FRESH = args.includes('--fresh') || process.env.PREVIEW_ROBOT_FRESH === '1';
const DRY_RUN = args.includes('--dry-run');
const CONCURRENCY = Math.max(1, Math.min(10, Number(process.env.PREVIEW_ROBOT_CONCURRENCY || 8)));

const TILE_W = 160;
const TILE_H = 90;
const MAX_TILES = 144; // 12x12 = 1920x1080 (~250-350 KB JPEG)
const HEAD_TAIL_BYTES = 8 * 1024 * 1024;
const MID_CHUNK_BYTES = 2 * 1024 * 1024;
const STATE_PATH = process.env.PREVIEW_ROBOT_STATE || path.join(process.cwd(), '.preview-robot-state.json');

const log = (...m) => console.log('[preview-robot]', ...m);
const warn = (msg) => console.log(`::warning::${msg}`);

/**
 * Calcula a grade ideal (cols x rows, até 144 quadros) conforme a duração do filme.
 * Filmes curtos: 1 quadro a cada 10s; longos: até 144 quadros igualmente espaçados.
 */
export function computeStoryboardPlan(durationSec) {
  const dur = Math.max(10, Number(durationSec) || 0);
  const desired = dur <= 1440 ? Math.max(24, Math.min(MAX_TILES, Math.round(dur / 10))) : MAX_TILES;
  const count = Math.min(MAX_TILES, Math.max(24, desired));
  const cols = count >= 120 ? 12 : count >= 64 ? 10 : 8;
  const rows = Math.ceil(count / cols);
  const intervalSec = Number((dur / count).toFixed(2));
  const timestamps = [];
  for (let i = 0; i < count; i += 1) {
    const t = Math.min(Math.max(0.5, (i + 0.5) * (dur / count)), Math.max(0.5, dur - 1));
    timestamps.push(Number(t.toFixed(2)));
  }
  return { cols, rows, count, width: TILE_W, height: TILE_H, durationSec: dur, intervalSec, timestamps };
}

function run(cmd, cmdArgs, { capture = false, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let out = '';
    let err = '';
    let killed = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          killed = true;
          try { child.kill('SIGKILL'); } catch (_) {}
        }, timeoutMs)
      : null;
    if (capture) {
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
    }
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0 && !killed) return resolve(out);
      reject(new Error(killed ? `${cmd} timeout (${timeoutMs}ms)` : `${cmd} exit ${code}: ${err.slice(-300)}`));
    });
  });
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${init?.method || 'GET'} ${url.split('?')[0]} -> HTTP ${res.status} ${body.slice(0, 300)}`);
  }
  return res.json();
}

const workerStreamUrl = (fileId, chunkMB = 2) =>
  `${BACKEND}/api/videos/${encodeURIComponent(fileId)}/stream?raw=1&chunkMB=${chunkMB}`;

async function fetchRange(fileId, start, end, chunkMB = 4, attempt = 0) {
  try {
    const res = await fetch(workerStreamUrl(fileId, chunkMB), { headers: { Range: `bytes=${start}-${end}` } });
    if (res.status !== 206 && !(res.status === 200 && start === 0)) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    const cr = res.headers.get('content-range') || '';
    const total = Number(cr.split('/')[1]) || Number(res.headers.get('content-length')) || 0;
    const contentType = res.headers.get('content-type') || 'video/mp4';
    return { bytes: Buffer.from(await res.arrayBuffer()), total, contentType };
  } catch (error) {
    if (attempt >= 3) throw new Error(`range ${start}-${end}: ${error.message}`);
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return fetchRange(fileId, start, end, chunkMB, attempt + 1);
  }
}

/** Baixa início (8 MiB) + fim (8 MiB) para cache em RAM do proxy local (cobre MKV Cues e MP4 moov completos). */
async function loadHeadTailCache(fileId) {
  const head = await fetchRange(fileId, 0, HEAD_TAIL_BYTES - 1, 8);
  const total = head.total || head.bytes.length;
  let tailStart = total;
  let tailBytes = Buffer.alloc(0);

  if (total > head.bytes.length) {
    tailStart = Math.max(head.bytes.length, total - HEAD_TAIL_BYTES);
    const tail = await fetchRange(fileId, tailStart, total - 1, 8);
    tailBytes = tail.bytes;
  }

  return { total, contentType: head.contentType, headBytes: head.bytes, tailStart, tailBytes };
}

/**
 * Proxy HTTP Range local que serve head/tail completos da RAM em <1ms (evitando truncar
 * átomo moov de MP4s) e encaminha apenas os trechos intermediários ao Worker (?chunkMB=2).
 */
function startCachedRangeProxy(fileId, cache) {
  const { total, contentType, headBytes, tailStart, tailBytes } = cache;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes'
        });
        return res.end();
      }

      const range = req.headers.range;
      let start = 0;
      let end = total - 1;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (m) {
          if (m[1] === '' && m[2] !== '') {
            const suffix = parseInt(m[2], 10);
            start = Math.max(0, total - suffix);
            end = total - 1;
          } else {
            start = parseInt(m[1], 10) || 0;
            end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
          }
        }
      }
      if (start >= total) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }

      // Hit no início (head — até 8 MiB completos, incluindo MP4 faststart moov)
      if (start < headBytes.length) {
        const sliceEnd = Math.min(end, headBytes.length - 1);
        const body = headBytes.subarray(start, sliceEnd + 1);
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${sliceEnd}/${total}`,
          'Content-Length': String(body.length),
          'Accept-Ranges': 'bytes'
        });
        return res.end(body);
      }

      // Hit no fim (tail — até 8 MiB completos até EOF, incluindo MP4 moov no fim e MKV Cues)
      if (tailBytes.length && start >= tailStart && start < tailStart + tailBytes.length) {
        const relStart = start - tailStart;
        const sliceEnd = Math.min(end, tailStart + tailBytes.length - 1);
        const relEnd = sliceEnd - tailStart;
        const body = tailBytes.subarray(relStart, relEnd + 1);
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${sliceEnd}/${total}`,
          'Content-Length': String(body.length),
          'Accept-Ranges': 'bytes'
        });
        return res.end(body);
      }

      // Trecho do meio: encaminha 2 MiB (ou até 8 MiB se estiver perto do fim lendo moov grande)
      const nearTail = total - start <= 16 * 1024 * 1024;
      const chunkBytes = nearTail ? HEAD_TAIL_BYTES : MID_CHUNK_BYTES;
      const chunkMB = nearTail ? 8 : 2;
      const part = await fetchRange(fileId, start, Math.min(end, start + chunkBytes - 1), chunkMB);
      const actualEnd = start + part.bytes.length - 1;
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Range': `bytes ${start}-${actualEnd}/${total}`,
        'Content-Length': String(part.bytes.length),
        'Accept-Ranges': 'bytes'
      });
      res.end(part.bytes);
    } catch (_) {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/video`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

async function probeDurationSec(filePath) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', filePath], {
    capture: true,
    timeoutMs: 20000
  });
  const parsed = JSON.parse(out);
  return Number(parsed?.format?.duration) || 0;
}

async function oidcToken() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer) throw new Error('Sem token OIDC: rode pelo GitHub Actions com permissions.id-token: write.');
  const data = await getJson(`${url}&audience=${encodeURIComponent(AUDIENCE)}`, {
    headers: { Authorization: `Bearer ${bearer}` }
  });
  if (!data?.value) throw new Error('Resposta OIDC sem token.');
  return data.value;
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (_) { return {}; }
}
function saveState(state) {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch (_) {}
}

async function extractSingleFrame(proxyUrl, sec, outPath) {
  await run(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-threads',
      '1',
      '-ss',
      String(sec),
      '-i',
      proxyUrl,
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-vf',
      `scale=${TILE_W}:${TILE_H}:force_original_aspect_ratio=increase,crop=${TILE_W}:${TILE_H}`,
      '-q:v',
      '6',
      outPath
    ],
    { capture: true, timeoutMs: 25000 }
  );
  return fs.existsSync(outPath) && fs.statSync(outPath).size > 200;
}

/** Preenche eventuais quadros ausentes copiando o quadro válido mais próximo. */
function healMissingFrames(framePaths) {
  const validIndexes = [];
  for (let i = 0; i < framePaths.length; i += 1) {
    if (fs.existsSync(framePaths[i]) && fs.statSync(framePaths[i]).size > 200) validIndexes.push(i);
  }
  if (validIndexes.length === 0) return 0;
  for (let i = 0; i < framePaths.length; i += 1) {
    if (fs.existsSync(framePaths[i]) && fs.statSync(framePaths[i]).size > 200) continue;
    let nearest = validIndexes[0];
    let bestDist = Math.abs(nearest - i);
    for (const v of validIndexes) {
      const d = Math.abs(v - i);
      if (d < bestDist) {
        bestDist = d;
        nearest = v;
      }
    }
    fs.copyFileSync(framePaths[nearest], framePaths[i]);
  }
  return validIndexes.length;
}

async function uploadStoryboardJpeg(uploadUrl, filePath) {
  const body = fs.readFileSync(filePath);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(body.length) },
        body
      });
      if (res.ok) return;
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${errText.slice(0, 200)}`);
    } catch (error) {
      if (attempt >= 2) throw new Error(`upload storyboard: ${error.message}`);
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}

async function processMovie(movie, workDir) {
  const fileId = movie.driveFileId;
  const label = `${movie.title || movie.fileName || fileId} (${fileId})`;
  const movieDir = path.join(workDir, fileId);
  fs.mkdirSync(movieDir, { recursive: true });
  const storyboardPath = path.join(movieDir, 'storyboard.jpg');
  const t0 = Date.now();

  try {
    const cache = await loadHeadTailCache(fileId);
    const proxy = await startCachedRangeProxy(fileId, cache);
    let plan;
    let framePaths;

    try {
      const durationSec =
        (await probeDurationSec(proxy.url).catch(() => 0)) ||
        (await probeDurationSec(workerStreamUrl(fileId, 8)).catch(() => 0)) ||
        Number(movie.duration) ||
        0;
      if (durationSec < 10) {
        warn(`Duração inválida para ${label} (${durationSec}s).`);
        return 'probe_failed';
      }

      plan = computeStoryboardPlan(durationSec);
      log(`Gerando storyboard ${plan.cols}x${plan.rows} (${plan.count} cenas, ~${plan.intervalSec}s/cena) para ${label}...`);
      if (DRY_RUN) return 'dry_run';

      framePaths = plan.timestamps.map((_, idx) => path.join(movieDir, `f_${String(idx + 1).padStart(4, '0')}.jpg`));
      let nextIdx = 0;
      const worker = async () => {
        while (nextIdx < plan.timestamps.length) {
          const idx = nextIdx++;
          const sec = plan.timestamps[idx];
          try {
            await extractSingleFrame(proxy.url, sec, framePaths[idx]);
          } catch (_) {
            // Tenta 1x em +2s caso o ponto caia numa borda ruim
            try {
              await extractSingleFrame(proxy.url, Math.min(durationSec - 1, sec + 2), framePaths[idx]);
            } catch (_) {}
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    } finally {
      await proxy.close();
    }

    const validCount = healMissingFrames(framePaths);
    if (validCount < Math.ceil(plan.count * 0.5)) {
      warn(`Poucos quadros válidos (${validCount}/${plan.count}) para ${label}.`);
      return 'extract_failed';
    }

    // Monta 1 única imagem sprite JPEG (cols x rows)
    await run(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-framerate',
        '1',
        '-i',
        path.join(movieDir, 'f_%04d.jpg'),
        '-vf',
        `tile=${plan.cols}x${plan.rows}:padding=0:margin=0`,
        '-frames:v',
        '1',
        '-q:v',
        '6',
        storyboardPath
      ],
      { capture: true, timeoutMs: 30000 }
    );

    const size = fs.statSync(storyboardPath).size;
    if (size < 2000) throw new Error(`Storyboard gerado pequeno demais (${size} bytes).`);

    const token = await oidcToken();
    const session = await getJson(`${BACKEND}/api/preview-robot/${encodeURIComponent(fileId)}/upload-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        size,
        cols: plan.cols,
        rows: plan.rows,
        count: plan.count,
        width: plan.width,
        height: plan.height,
        durationSec: plan.durationSec,
        intervalSec: plan.intervalSec
      })
    });
    if (!session?.uploadUrl) throw new Error('Worker não devolveu uploadUrl.');

    await uploadStoryboardJpeg(session.uploadUrl, storyboardPath);

    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
    log(`Pronto: storyboard de ${label} salvo no Drive (${(size / 1024).toFixed(0)} KB, ${validCount}/${plan.count} quadros reais em ${elapsedSec}s).`);
    return 'generated';
  } finally {
    fs.rmSync(movieDir, { recursive: true, force: true });
  }
}

async function main() {
  const catalog = await getJson(`${BACKEND}/drive_catalog.json`);
  let movies = (catalog.movies || []).filter((m) => m && typeof m.driveFileId === 'string');
  if (ONLY_FILE) movies = movies.filter((m) => m.driveFileId === ONLY_FILE);
  log(`${movies.length} filme(s) no catálogo.`);

  const pending = [];
  for (const movie of movies) {
    const meta = await getJson(`${BACKEND}/api/videos/${encodeURIComponent(movie.driveFileId)}/thumbnails/meta`).catch(() => null);
    const hasDense = Boolean(meta && meta.dense === true && Number(meta.count || 0) >= 24);
    if (!hasDense || FRESH) pending.push(movie);
  }
  if (PRIORITY_FILE) {
    const pIdx = pending.findIndex((m) => m.driveFileId === PRIORITY_FILE);
    if (pIdx > 0) {
      const [prio] = pending.splice(pIdx, 1);
      pending.unshift(prio);
    }
  }
  log(`${pending.length} filme(s) sem storyboard denso estilo Netflix.`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cine-preview-'));
  const state = loadState();
  const summary = {};
  let generated = 0;
  let blockedInARow = 0;

  try {
    for (const movie of pending) {
      if (generated >= MAX_PER_RUN) break;
      if (blockedInARow >= 3) {
        warn('3 falhas seguidas de leitura no Drive; parando esta execução para preservar cota.');
        break;
      }
      const prev = state[movie.driveFileId];
      if (!ONLY_FILE && !FRESH && prev && prev.result === 'failed' && Date.now() - Number(prev.at || 0) < 30 * 60 * 1000) {
        summary.skipped_recent_fail = (summary.skipped_recent_fail || 0) + 1;
        continue;
      }
      try {
        const result = await processMovie(movie, workDir);
        summary[result] = (summary[result] || 0) + 1;
        if (result === 'generated') {
          generated += 1;
          blockedInARow = 0;
          delete state[movie.driveFileId];
        } else if (result === 'probe_failed' || result === 'extract_failed') {
          state[movie.driveFileId] = { result: 'failed', at: Date.now() };
        }
      } catch (err) {
        warn(`Erro em ${movie.title || movie.driveFileId}: ${err.message}`);
        summary.error = (summary.error || 0) + 1;
        if (/HTTP 403/.test(err.message)) blockedInARow += 1;
        state[movie.driveFileId] = { result: 'failed', at: Date.now(), error: err.message.slice(0, 160) };
      }
      saveState(state);
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  log('Resumo:', JSON.stringify(summary));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error('[preview-robot] Falha fatal:', err.message);
    process.exit(1);
  });
}
