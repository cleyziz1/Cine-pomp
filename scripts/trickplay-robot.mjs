#!/usr/bin/env node
// ============================================================================
// CINE POMPEIA — ROBÔ DE TRICKPLAY: PRÉVIAS DENSAS DA BARRA (roda no GitHub Actions)
//
// Para cada filme do catálogo que ainda não tem prévias, o robô:
//   1. baixa o arquivo pelo Worker (/stream?raw=1, a mesma rota do robô de áudio);
//   2. tira uma miniatura a cada 10 s (5 s em vídeos de até 30 min) com o FFmpeg;
//   3. junta tudo num pacote único (formato em src/shared/trickplay.mjs);
//   4. pede ao Worker uma sessão de upload (OIDC do GitHub) e envia o pacote
//      direto para o Drive do dono (privado).
// O player baixa esse pacote ao abrir o filme e mostra a cena na hora do hover.
//
// Complementa o storyboard leve do robô de previews (preview-storyboards.yml, até 144
// quadros 160x90): este gera 1 quadro a cada 10 s em 320 px, como a Netflix.
//
// Uso: node scripts/trickplay-robot.mjs [--file <driveFileId>] [--max 4] [--fresh] [--dry-run]
//      node scripts/trickplay-robot.mjs --local <video> --out <pacote>   (teste local, sem rede)
// ============================================================================

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sparseHeadTail, downloadFull } from './audio-robot.mjs';
import {
  encodeTrickplayPack, decodeTrickplayPack, coarseToFineOrder, trickplayInterval, TRICKPLAY_ROBOT_AUDIENCE
} from '../src/shared/trickplay.mjs';

const BACKEND = (process.env.CINE_BACKEND_URL || 'https://cine-pomp.cz-santosf.workers.dev').replace(/\/+$/, '');
export const TILE_WIDTH = 320;
const JPEG_QUALITY = '6'; // escala do FFmpeg (2 = melhor, 31 = pior); 6 fica ~6-9 KB por quadro em 320 px.
const PARALLEL = Math.max(2, Math.min(8, os.cpus().length || 2));

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const ONLY_FILE = argValue('--file') || process.env.TRICKPLAY_ROBOT_FILE_ID || '';
const MAX_PER_RUN = Math.max(1, Number(argValue('--max') || process.env.TRICKPLAY_ROBOT_MAX || 4));
const PREFER = argValue('--prefer') || process.env.TRICKPLAY_ROBOT_PREFER || '';
const DRY_RUN = args.includes('--dry-run');
const FRESH = args.includes('--fresh') || process.env.TRICKPLAY_ROBOT_FRESH === '1';

const log = (...m) => console.log('[trickplay-robot]', ...m);
const warn = (msg) => console.log(`::warning::${msg}`);

function run(cmd, cmdArgs, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'] });
    let out = '';
    let err = '';
    if (capture) child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} saiu com código ${code}: ${err.slice(-500)}`))));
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

export async function probeVideo(input) {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'format=duration:stream=width,height,sample_aspect_ratio', '-of', 'json', input], { capture: true });
  const data = JSON.parse(out);
  const stream = (data.streams || [])[0] || {};
  let width = Number(stream.width) || 0;
  const height = Number(stream.height) || 0;
  const sar = String(stream.sample_aspect_ratio || '1:1').split(':').map(Number);
  if (sar[0] > 0 && sar[1] > 0 && sar[0] !== sar[1]) width = Math.round((width * sar[0]) / sar[1]);
  return { duration: Number(data.format?.duration) || 0, width, height };
}

/** Instantes (s) de cada quadro: o início de cada janela; o primeiro evita o preto do 0 s. */
export function tileTimes(duration, interval) {
  const d = Number(duration) || 0;
  if (d <= 0) return [];
  const count = Math.max(1, Math.ceil(d / interval));
  const times = [];
  for (let i = 0; i < count; i += 1) {
    const t = i === 0 ? Math.min(1, d / 2) : i * interval;
    times.push(Math.min(t, Math.max(0, d - 0.5)));
  }
  return times;
}

async function extractTile(input, t, output, tileHeight) {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t.toFixed(3), '-i', input,
    '-an', '-sn', '-dn', '-frames:v', '1', '-vf', `scale=${TILE_WIDTH}:${tileHeight}:flags=bicubic,setsar=1,format=yuvj420p`,
    '-q:v', JPEG_QUALITY, '-f', 'image2', output]);
  const bytes = fs.readFileSync(output);
  fs.rmSync(output, { force: true });
  return bytes;
}

/** Gera o pacote de prévias de um arquivo de vídeo local. */
export async function buildTrickplayPack(input, { fileId = '', workDir = os.tmpdir() } = {}) {
  const info = await probeVideo(input);
  if (!(info.duration > 0) || !info.width || !info.height) throw new Error('Não consegui ler duração/dimensões do vídeo.');
  const interval = trickplayInterval(info.duration);
  const tileHeight = Math.max(2, Math.round((TILE_WIDTH * info.height) / info.width / 2) * 2);
  const times = tileTimes(info.duration, interval);
  const tiles = new Array(times.length).fill(null);
  let next = 0;
  let failures = 0;
  const worker = async (w) => {
    while (next < times.length) {
      const i = next++;
      const out = path.join(workDir, `tile-${w}-${i}.jpg`);
      try {
        tiles[i] = await extractTile(input, times[i], out, tileHeight);
      } catch (_) {
        // Perto do fim, o seek às vezes não acha quadro: tenta um pouco antes.
        try { tiles[i] = await extractTile(input, Math.max(0, times[i] - interval / 2), out, tileHeight); } catch (__) { failures += 1; }
      }
      if (tiles[i] && tiles[i].length < 200) tiles[i] = null;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, (_, w) => worker(w)));
  const ok = tiles.filter(Boolean).length;
  if (ok < Math.max(1, times.length * 0.8)) throw new Error(`Só ${ok} de ${times.length} quadros saíram (falhas: ${failures}).`);
  const ordered = coarseToFineOrder(times.length).filter((i) => tiles[i]).map((i) => ({ index: i, bytes: new Uint8Array(tiles[i]) }));
  const header = { fileId, duration: Math.round(info.duration * 1000) / 1000, interval, count: times.length, width: TILE_WIDTH, height: tileHeight, format: 'jpeg' };
  const pack = encodeTrickplayPack(header, ordered);
  decodeTrickplayPack(pack); // confere o formato antes de enviar
  return { pack, header, tilesOk: ok };
}

async function oidcToken() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer) throw new Error('Sem token OIDC: rode pelo GitHub Actions com permissions.id-token: write.');
  const data = await getJson(`${url}&audience=${encodeURIComponent(TRICKPLAY_ROBOT_AUDIENCE)}`, { headers: { Authorization: `Bearer ${bearer}` } });
  if (!data?.value) throw new Error('Resposta OIDC sem token.');
  return data.value;
}

async function hasPreviews(fileId) {
  const res = await fetch(`${BACKEND}/api/videos/${encodeURIComponent(fileId)}/trickplay.bin`, { method: 'HEAD' }).catch(() => null);
  return Boolean(res && res.ok);
}

async function processMovie(movie, workDir) {
  const fileId = movie.driveFileId;
  const label = `${movie.title || movie.fileName || fileId} (${fileId})`;
  const input = path.join(workDir, `${fileId}.src`);
  const started = Date.now();
  const total = await sparseHeadTail(fileId, input);
  if (DRY_RUN) {
    log(`Faria as prévias de ${label} (${(total / 1048576).toFixed(0)} MiB).`);
    return 'dry_run';
  }
  await downloadFull(fileId, input, total);
  const downloadedAt = Date.now();
  const { pack, header, tilesOk } = await buildTrickplayPack(input, { fileId, workDir });
  fs.rmSync(input, { force: true });
  const outPath = path.join(workDir, `${fileId}.cptp`);
  fs.writeFileSync(outPath, pack);

  const token = await oidcToken();
  const session = await getJson(`${BACKEND}/api/trickplay-robot/${encodeURIComponent(fileId)}/upload-session`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ size: pack.length, count: header.count, interval: header.interval, width: header.width, height: header.height, durationSec: header.duration })
  });
  if (!session?.uploadUrl) throw new Error('Worker não devolveu a URL de upload.');
  await run('curl', ['--fail', '--silent', '--show-error', '--retry', '3', '-X', 'PUT', '-H', 'Content-Type: application/octet-stream',
    '--upload-file', outPath, session.uploadUrl, '-o', '/dev/null']);
  fs.rmSync(outPath, { force: true });
  log(`Pronto: ${label} — ${tilesOk}/${header.count} quadros a cada ${header.interval}s, ${(pack.length / 1048576).toFixed(1)} MiB ` +
    `(download ${((downloadedAt - started) / 1000).toFixed(0)}s, quadros ${((Date.now() - downloadedAt) / 1000).toFixed(0)}s).`);
  return 'generated';
}

const STATE_PATH = process.env.TRICKPLAY_ROBOT_STATE || path.join(process.cwd(), '.trickplay-robot-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (_) { return {}; }
}
function saveState(state) {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch (_) {}
}
/** Depois de uma falha, espera 6 h antes de tentar o mesmo arquivo de novo (a cota do Drive é compartilhada). */
export function shouldSkipByState(entry, movie, now = Date.now()) {
  if (!entry || entry.decision !== 'failed') return false;
  if (movie.size && entry.size && Number(movie.size) !== Number(entry.size)) return false;
  return now - Number(entry.at || 0) < 6 * 60 * 60 * 1000;
}

/** O filme que alguém acabou de abrir vai para o começo da fila; o resto segue a ordem do catálogo (mais novos primeiro). */
export function preferFirst(movies, preferId) {
  const list = movies.slice();
  const idx = preferId ? list.findIndex((m) => m.driveFileId === preferId) : -1;
  if (idx > 0) list.unshift(list.splice(idx, 1)[0]);
  return list;
}

async function main() {
  const localInput = argValue('--local');
  if (localInput) {
    const t0 = Date.now();
    const { pack, header, tilesOk } = await buildTrickplayPack(localInput, { fileId: 'local' });
    const out = argValue('--out') || `${localInput}.cptp`;
    fs.writeFileSync(out, pack);
    log(`${tilesOk}/${header.count} quadros, ${header.width}x${header.height}, a cada ${header.interval}s, ` +
      `${(pack.length / 1024).toFixed(0)} KiB em ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${out}`);
    return;
  }

  const catalog = await getJson(`${BACKEND}/drive_catalog.json`);
  let movies = (catalog.movies || []).filter((m) => m && typeof m.driveFileId === 'string');
  if (ONLY_FILE) movies = movies.filter((m) => m.driveFileId === ONLY_FILE);
  movies = preferFirst(movies, PREFER);
  log(`${movies.length} filme(s) no catálogo.`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cine-trickplay-'));
  const state = loadState();
  const summary = {};
  let generated = 0;
  let failedInARow = 0;
  for (const movie of movies) {
    if (generated >= MAX_PER_RUN) break;
    if (failedInARow >= 3) {
      warn('3 filmes seguidos falharam; parando esta execução para não gastar a cota de download do Drive.');
      break;
    }
    if (!FRESH && (await hasPreviews(movie.driveFileId))) {
      summary.ready = (summary.ready || 0) + 1;
      continue;
    }
    if (!ONLY_FILE && !FRESH && shouldSkipByState(state[movie.driveFileId], movie)) {
      summary.cached_failure = (summary.cached_failure || 0) + 1;
      continue;
    }
    try {
      const result = await processMovie(movie, workDir);
      summary[result] = (summary[result] || 0) + 1;
      if (result === 'generated') generated += 1;
      failedInARow = 0;
      delete state[movie.driveFileId];
    } catch (error) {
      summary.failed = (summary.failed || 0) + 1;
      failedInARow += 1;
      state[movie.driveFileId] = { decision: 'failed', size: Number(movie.size) || null, at: Date.now(), error: String(error.message).slice(0, 200) };
      warn(`Falha em ${movie.title || movie.driveFileId}: ${error.message}`);
      if (/drive_not_configured|catalog_folder_missing|oidc_/.test(error.message)) break;
    } finally {
      saveState(state);
      for (const f of fs.readdirSync(workDir)) fs.rmSync(path.join(workDir, f), { force: true });
    }
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  const pending = movies.length - (summary.ready || 0) - (summary.generated || 0);
  log('Resumo:', JSON.stringify({ ...summary, pending }));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Robô de trickplay (prévias densas)\n\n\`\`\`json\n${JSON.stringify({ ...summary, pending }, null, 2)}\n\`\`\`\n`);
  }
  if (summary.failed && !summary.generated) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error('[trickplay-robot]', error.message);
    process.exitCode = 1;
  });
}
