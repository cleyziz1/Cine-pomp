#!/usr/bin/env node
// ============================================================================
// CINE POMPEIA — ROBÔ DE VÍDEO COMPATÍVEL (roda no GitHub Actions)
//
// Filmes em H.265/HEVC (ex.: 4K HDR/Dolby Vision em MKV) tocam o áudio mas ficam
// com TELA PRETA em muitos navegadores. Para cada filme assim, o robô:
//   1. lê o cabeçalho pelo Worker (/stream?raw=1) e escolhe a faixa em português;
//   2. baixa o original em sequência e entrega direto ao FFmpeg (sem guardar os
//      ~30 GB no disco), que converte para H.264 1080p SDR (tone-mapping do HDR)
//      com o português em AAC, num MP4 "faststart";
//   3. pede ao Worker uma sessão de upload (OIDC do GitHub) e envia o MP4 em
//      partes para o Drive do dono (privado).
// O Worker passa a mandar o player tocar esse MP4 (src/shared/compat-video.mjs).
//
// Uso: node scripts/compat-video-robot.mjs [--file <driveFileId>] [--max 1] [--fresh] [--dry-run]
//      node scripts/compat-video-robot.mjs --local <video> --out <saida.mp4>   (teste local, sem rede)
// ============================================================================

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fetchRange, sparseHeadTail, streamLanguage } from './audio-robot.mjs';
import { COMPAT_ROBOT_AUDIENCE } from '../src/shared/compat-video.mjs';

const BACKEND = (process.env.CINE_BACKEND_URL || 'https://cine-pomp.cz-santosf.workers.dev').replace(/\/+$/, '');
export const MAX_WIDTH = 1920;
export const MAX_HEIGHT = 1080;
const DOWNLOAD_CHUNK = 16 * 1024 * 1024;
// Múltiplo de 256 KiB, exigido pelo upload resumable do Drive (variável só para testes).
const UPLOAD_CHUNK = (Number(process.env.COMPAT_ROBOT_UPLOAD_CHUNK_KIB) || 65536) * 1024;

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const ONLY_FILE = argValue('--file') || process.env.COMPAT_ROBOT_FILE_ID || '';
const PREFER = argValue('--prefer') || process.env.COMPAT_ROBOT_PREFER || '';
const MAX_PER_RUN = Math.max(1, Number(argValue('--max') || process.env.COMPAT_ROBOT_MAX || 1));
const DRY_RUN = args.includes('--dry-run');
const FRESH = args.includes('--fresh') || process.env.COMPAT_ROBOT_FRESH === '1';
const PRESET = process.env.COMPAT_ROBOT_PRESET || 'veryfast';

const log = (...m) => console.log('[compat-robot]', ...m);
const warn = (msg) => console.log(`::warning::${msg}`);

function run(cmd, cmdArgs, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'] });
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

export async function probeStreams(input) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries',
    'format=duration,format_name:stream=index,codec_type,codec_name,width,height,sample_aspect_ratio,pix_fmt,color_transfer,color_primaries,channels:stream_tags=language,title:stream_side_data=dv_profile',
    '-of', 'json', input], { capture: true });
  return JSON.parse(out);
}

/** Tamanho de saída: no máximo 1920x1080, mantendo a proporção (já corrigida pelo SAR) e lados pares. */
export function targetSize(width, height, sar = '1:1') {
  let w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return null;
  const [sn, sd] = String(sar || '1:1').split(':').map(Number);
  if (sn > 0 && sd > 0 && sn !== sd) w = Math.round((w * sn) / sd);
  const scale = Math.min(1, MAX_WIDTH / w, MAX_HEIGHT / h);
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  return { width: even(w * scale), height: even(h * scale) };
}

export function isHdrStream(stream = {}) {
  const trc = String(stream.color_transfer || '').toLowerCase();
  return trc === 'smpte2084' || trc === 'arib-std-b67';
}

/** Filtro de vídeo: reduz primeiro (mais barato) e, se for HDR, converte para SDR BT.709 com tone-mapping. */
export function videoFilter({ width, height }, hdr) {
  if (!hdr) return `scale=${width}:${height}:flags=bicubic,setsar=1,format=yuv420p`;
  return [
    `zscale=w=${width}:h=${height}:filter=bilinear`,
    'zscale=t=linear:npl=100',
    'format=gbrpf32le',
    'zscale=p=bt709',
    'tonemap=tonemap=hable:desat=0',
    'zscale=t=bt709:m=bt709:r=tv',
    'setsar=1',
    'format=yuv420p'
  ].join(',');
}

/** Escolhe vídeo e áudio (português primeiro; senão a primeira faixa) e monta o plano de conversão. */
export function planCompatEncode(probe) {
  const streams = probe?.streams || [];
  const video = streams.find((s) => s.codec_type === 'video' && !/^(mjpeg|png|bmp)$/i.test(String(s.codec_name || '')));
  if (!video) throw new Error('Arquivo sem faixa de vídeo.');
  const size = targetSize(video.width, video.height, video.sample_aspect_ratio);
  if (!size) throw new Error('Não consegui ler as dimensões do vídeo.');
  const audio = streams.filter((s) => s.codec_type === 'audio').map((s, audioIndex) => ({ s, audioIndex, lang: streamLanguage(s) }));
  const chosen = audio.find((a) => a.lang === 'pt-BR') || audio.find((a) => a.lang === 'pt-PT') || audio[0] || null;
  const hdr = isHdrStream(video);
  const dv = (video.side_data_list || []).find((d) => d && d.dv_profile !== undefined);
  let audioPlan = null;
  if (chosen) {
    const codec = String(chosen.s.codec_name || '').toLowerCase();
    const channels = Number(chosen.s.channels) || 2;
    const copy = codec === 'aac' && channels <= 6;
    audioPlan = {
      audioIndex: chosen.audioIndex,
      codec,
      channels,
      copy,
      language: chosen.lang === 'und' ? 'pt-BR' : chosen.lang,
      args: copy ? ['-c:a', 'copy'] : channels >= 6
        ? ['-c:a', 'aac', '-b:a', '384k', '-ac', '6']
        : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']
    };
  }
  return {
    sourceCodec: String(video.codec_name || '').toLowerCase(),
    sourceWidth: Number(video.width) || 0,
    sourceHeight: Number(video.height) || 0,
    duration: Number(probe?.format?.duration) || 0,
    hdr,
    dolbyVisionProfile: dv ? Number(dv.dv_profile) : null,
    size,
    filter: videoFilter(size, hdr),
    audio: audioPlan
  };
}

export function ffmpegArgs(plan, input, output, { preset = PRESET } = {}) {
  const out = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
    '-i', input, '-map', '0:v:0'];
  if (plan.audio) out.push('-map', `0:a:${plan.audio.audioIndex}`);
  out.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', plan.filter,
    '-c:v', 'libx264', '-preset', preset, '-crf', '20', '-maxrate', '9M', '-bufsize', '18M',
    '-profile:v', 'high', '-level:v', '4.1', '-pix_fmt', 'yuv420p',
    '-g', '120', '-keyint_min', '24',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
  if (plan.audio) {
    out.push(...plan.audio.args);
    out.push('-metadata:s:a:0', `language=${/^pt/.test(plan.audio.language) ? 'por' : plan.audio.language === 'en' ? 'eng' : 'und'}`);
  }
  out.push('-max_muxing_queue_size', '4096', '-movflags', '+faststart', output);
  return out;
}

/** Roda o FFmpeg alimentando a entrada por stdin (download em sequência) ou por arquivo. */
function encode(plan, { input, feed, output, label }) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ffmpegArgs(plan, feed ? 'pipe:0' : input, output), { stdio: [feed ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let err = '';
    let lastLog = 0;
    let buf = '';
    const started = Date.now();
    child.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    child.stdout.on('data', (d) => {
      buf += d;
      const blocks = buf.split('progress=');
      buf = blocks.pop();
      for (const block of blocks) {
        const t = Number((/out_time_us=(\d+)/.exec(block) || [])[1]) / 1e6;
        const speed = (/speed=\s*([\d.]+)x/.exec(block) || [])[1];
        if (Date.now() - lastLog > 5 * 60 * 1000 && t > 0) {
          lastLog = Date.now();
          const pct = plan.duration ? ((t / plan.duration) * 100).toFixed(1) + '%' : `${Math.round(t)}s`;
          log(`${label}: ${pct} convertido, velocidade ${speed || '?'}x, ${((Date.now() - started) / 60000).toFixed(0)} min.`);
        }
      }
    });
    child.on('error', reject);
    let feedError = null;
    child.on('close', (code) => {
      if (code === 0 && !feedError) resolve();
      else reject(new Error(feedError ? `download falhou: ${feedError.message}` : `ffmpeg saiu com código ${code}: ${err.slice(-600)}`));
    });
    if (feed) {
      child.stdin.on('error', () => {});
      feed(child.stdin).then(() => child.stdin.end(), (e) => { feedError = e; child.stdin.destroy(); child.kill('SIGKILL'); });
    }
  });
}

/** Baixa o arquivo inteiro em ordem, com 2 pedaços adiantados, respeitando a velocidade do FFmpeg. */
function sequentialFeed(fileId, total) {
  return async (stdin) => {
    const pending = [];
    let next = 0;
    const queue = () => {
      while (pending.length < 3 && next < total) {
        const start = next;
        const end = Math.min(total - 1, start + DOWNLOAD_CHUNK - 1);
        next = end + 1;
        pending.push(fetchExact(fileId, start, end));
      }
    };
    queue();
    while (pending.length) {
      const bytes = await pending.shift();
      queue();
      if (!stdin.write(bytes)) await new Promise((resolve, reject) => {
        stdin.once('drain', resolve);
        stdin.once('close', () => reject(new Error('FFmpeg fechou a entrada antes do fim.')));
      });
    }
  };
}

async function fetchExact(fileId, start, end) {
  const parts = [];
  let pos = start;
  while (pos <= end) {
    const part = await fetchRange(fileId, pos, end);
    if (!part.bytes.length) throw new Error(`resposta vazia em ${pos}`);
    parts.push(part.bytes);
    pos += part.bytes.length;
  }
  return parts.length === 1 ? parts[0] : Buffer.concat(parts);
}

/** Envia o arquivo para a sessão resumable do Drive em partes de 64 MiB (retoma de onde parou). */
async function uploadResumable(uploadUrl, filePath, size) {
  const fd = fs.openSync(filePath, 'r');
  try {
    let offset = 0;
    let failures = 0;
    while (offset < size) {
      const end = Math.min(size, offset + UPLOAD_CHUNK) - 1;
      const chunk = Buffer.alloc(end - offset + 1);
      fs.readSync(fd, chunk, 0, chunk.length, offset);
      let res;
      try {
        res = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${offset}-${end}/${size}` }, body: chunk });
      } catch (error) {
        res = { status: 0, error };
      }
      if (res.status === 200 || res.status === 201) return;
      if (res.status === 308) {
        const range = res.headers.get('range');
        offset = range ? Number(range.split('-')[1]) + 1 : 0;
        failures = 0;
        continue;
      }
      failures += 1;
      if (failures > 6 || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)) {
        throw new Error(`upload falhou em ${offset}: HTTP ${res.status} ${res.error?.message || ''}`);
      }
      await new Promise((r) => setTimeout(r, 3000 * failures));
      // Pergunta ao Drive quanto já recebeu antes de continuar.
      const status = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } }).catch(() => null);
      if (status && (status.status === 200 || status.status === 201)) return;
      if (status && status.status === 308) {
        const range = status.headers.get('range');
        offset = range ? Number(range.split('-')[1]) + 1 : 0;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function oidcToken() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer) throw new Error('Sem token OIDC: rode pelo GitHub Actions com permissions.id-token: write.');
  const data = await getJson(`${url}&audience=${encodeURIComponent(COMPAT_ROBOT_AUDIENCE)}`, { headers: { Authorization: `Bearer ${bearer}` } });
  if (!data?.value) throw new Error('Resposta OIDC sem token.');
  return data.value;
}

/** Só filmes cujo vídeo o Worker marcou como incompatível (HEVC etc.) e que ainda não têm a versão pronta. */
export function needsCompat(diag) {
  if (!diag || diag.error) return false;
  if (diag.compatVideo && diag.compatVideo.status === 'ready') return false;
  return Boolean(diag.videoNeedsCompat);
}

async function processMovie(movie, workDir) {
  const fileId = movie.driveFileId;
  const label = `${movie.title || fileId} (${fileId})`;
  const head = path.join(workDir, `${fileId}.head`);
  const total = await sparseHeadTail(fileId, head);
  const probe = await probeStreams(head);
  fs.rmSync(head, { force: true });
  const plan = planCompatEncode(probe);
  log(`${label}: ${plan.sourceCodec} ${plan.sourceWidth}x${plan.sourceHeight}${plan.hdr ? ' HDR' : ''}` +
    `${plan.dolbyVisionProfile !== null ? ` Dolby Vision p${plan.dolbyVisionProfile}` : ''} → H.264 ${plan.size.width}x${plan.size.height}; ` +
    `áudio ${plan.audio ? `${plan.audio.language} ${plan.audio.codec} ${plan.audio.channels}ch (${plan.audio.copy ? 'cópia' : 'AAC'})` : 'nenhum'}; ` +
    `${(total / 1073741824).toFixed(1)} GiB.`);
  if (plan.dolbyVisionProfile === 5) warn(`${label}: Dolby Vision perfil 5 não tem camada HDR10; as cores podem sair erradas.`);
  if (DRY_RUN) return 'dry_run';

  const output = path.join(workDir, `${fileId}.compat.mp4`);
  const started = Date.now();
  await encode(plan, { feed: sequentialFeed(fileId, total), output, label });
  const outInfo = await probeStreams(output);
  const outDur = Number(outInfo?.format?.duration) || 0;
  if (plan.duration && outDur < plan.duration * 0.98) throw new Error(`saída curta: ${outDur.toFixed(0)}s de ${plan.duration.toFixed(0)}s`);
  const size = fs.statSync(output).size;
  log(`${label}: conversão pronta em ${((Date.now() - started) / 60000).toFixed(0)} min, ${(size / 1073741824).toFixed(2)} GiB.`);

  const token = await oidcToken();
  const session = await getJson(`${BACKEND}/api/compat-robot/${encodeURIComponent(fileId)}/upload-session`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      size, width: plan.size.width, height: plan.size.height, durationSec: outDur || plan.duration,
      sourceCodec: plan.sourceCodec, audioLanguage: plan.audio?.language || 'pt-BR', hdrToneMapped: plan.hdr
    })
  });
  if (!session?.uploadUrl) throw new Error('Worker não devolveu a URL de upload.');
  await uploadResumable(session.uploadUrl, output, size);
  fs.rmSync(output, { force: true });
  log(`Pronto: ${label} — versão compatível enviada ao Drive (${((Date.now() - started) / 60000).toFixed(0)} min no total).`);
  return 'generated';
}

const STATE_PATH = process.env.COMPAT_ROBOT_STATE || path.join(process.cwd(), '.compat-robot-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (_) { return {}; }
}
function saveState(state) {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch (_) {}
}
/** Depois de uma falha, espera 12 h antes de tentar o mesmo arquivo (cada tentativa custa horas de runner). */
export function shouldSkipByState(entry, movie, now = Date.now()) {
  if (!entry || entry.decision !== 'failed') return false;
  if (movie.size && entry.size && Number(movie.size) !== Number(entry.size)) return false;
  return now - Number(entry.at || 0) < 12 * 60 * 60 * 1000;
}

export function preferFirst(movies, preferId) {
  const list = movies.slice();
  const idx = preferId ? list.findIndex((m) => m.driveFileId === preferId) : -1;
  if (idx > 0) list.unshift(list.splice(idx, 1)[0]);
  return list;
}

async function main() {
  const localInput = argValue('--local');
  if (localInput) {
    const plan = planCompatEncode(await probeStreams(localInput));
    const out = argValue('--out') || `${localInput}.compat.mp4`;
    const t0 = Date.now();
    await encode(plan, { input: localInput, output: out, label: 'local' });
    log(`${plan.sourceCodec}${plan.hdr ? ' HDR' : ''} → ${plan.size.width}x${plan.size.height} em ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${out}`);
    return;
  }

  const catalog = await getJson(`${BACKEND}/drive_catalog.json`);
  let movies = (catalog.movies || []).filter((m) => m && typeof m.driveFileId === 'string');
  if (ONLY_FILE) movies = movies.filter((m) => m.driveFileId === ONLY_FILE);
  movies = preferFirst(movies, PREFER);
  log(`${movies.length} filme(s) no catálogo.`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cine-compat-'));
  const state = loadState();
  const summary = {};
  let generated = 0;
  for (const movie of movies) {
    if (generated >= MAX_PER_RUN) break;
    let diag = null;
    try {
      diag = await getJson(`${BACKEND}/api/videos/${encodeURIComponent(movie.driveFileId)}/diagnostics?robot=1`);
    } catch (error) {
      summary.diag_failed = (summary.diag_failed || 0) + 1;
      continue;
    }
    if (!needsCompat(diag) && !(FRESH && diag?.videoNeedsCompat)) {
      const key = diag?.compatVideo?.status === 'ready' ? 'ready' : 'compatible';
      summary[key] = (summary[key] || 0) + 1;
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
      delete state[movie.driveFileId];
    } catch (error) {
      summary.failed = (summary.failed || 0) + 1;
      state[movie.driveFileId] = { decision: 'failed', size: Number(movie.size) || null, at: Date.now(), error: String(error.message).slice(0, 200) };
      warn(`Falha em ${movie.title || movie.driveFileId}: ${error.message}`);
      if (/drive_not_configured|catalog_folder_missing|oidc_/.test(error.message)) break;
    } finally {
      saveState(state);
      for (const f of fs.readdirSync(workDir)) fs.rmSync(path.join(workDir, f), { force: true });
    }
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  log('Resumo:', JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Robô de vídeo compatível\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n`);
  }
  if (summary.failed && !summary.generated) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error('[compat-robot]', error.message);
    process.exitCode = 1;
  });
}
