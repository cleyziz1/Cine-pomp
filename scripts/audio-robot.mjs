#!/usr/bin/env node
// ============================================================================
// CINE POMPEIA — ROBÔ DE ÁUDIO EM PORTUGUÊS (roda no GitHub Actions)
//
// Para cada filme do catálogo cujo português o navegador não consegue tocar
// (AC-3/E-AC-3/DTS, ou faixa PT que não é a primeira num MP4), o robô:
//   1. baixa o arquivo do Google Drive (link público, igual ao Worker);
//   2. extrai a faixa PT para AAC estéreo .m4a (copia sem recodificar se já for AAC);
//   3. pede ao Worker uma sessão de upload (autenticado por OIDC do GitHub);
//   4. envia o .m4a direto para o Drive do dono (privado).
// O Worker passa a entregar esse .m4a como faixa PT do filme, sem trabalho manual.
//
// Uso: node scripts/audio-robot.mjs [--file <driveFileId>] [--max 3] [--dry-run]
// Variáveis: CINE_BACKEND_URL (padrão: Worker de produção),
//            ACTIONS_ID_TOKEN_REQUEST_URL / ACTIONS_ID_TOKEN_REQUEST_TOKEN (Actions).
// ============================================================================

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BACKEND = (process.env.CINE_BACKEND_URL || 'https://cine-pomp.cz-santosf.workers.dev').replace(/\/+$/, '');
const AUDIENCE = 'cine-pompeia-audio-robot';
const BROWSER_CODECS = new Set(['aac', 'opus', 'vorbis', 'mp3', 'flac']);

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const ONLY_FILE = argValue('--file') || process.env.AUDIO_ROBOT_FILE_ID || '';
const MAX_PER_RUN = Math.max(1, Number(argValue('--max') || process.env.AUDIO_ROBOT_MAX || 3));
const DRY_RUN = args.includes('--dry-run');
let lastProbeError = '';
const FRESH = args.includes('--fresh') || process.env.AUDIO_ROBOT_FRESH === '1';

const log = (...m) => console.log('[audio-robot]', ...m);
const warn = (msg) => console.log(`::warning::${msg}`);

function run(cmd, cmdArgs, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let out = '';
    let err = '';
    if (capture) {
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
    }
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

export function driveDownloadUrl(fileId) {
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
}

// Downloads go through the Worker (/stream?raw=1), which already authenticates with Drive.
// The public Google link returns an HTML page instead of the video for many files.
const CHUNK = 8 * 1024 * 1024;
const workerStreamUrl = (fileId) => `${BACKEND}/api/videos/${encodeURIComponent(fileId)}/stream?raw=1`;

export async function fetchRange(fileId, start, end, attempt = 0) {
  try {
    const res = await fetch(workerStreamUrl(fileId), { headers: { Range: `bytes=${start}-${end}` } });
    if (res.status !== 206 && !(res.status === 200 && start === 0)) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    const total = Number((res.headers.get('content-range') || '').split('/')[1]) || Number(res.headers.get('content-length')) || 0;
    return { bytes: Buffer.from(await res.arrayBuffer()), total };
  } catch (error) {
    if (attempt >= 4) throw new Error(`falha ao baixar bytes ${start}-${end}: ${error.message}`);
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    return fetchRange(fileId, start, end, attempt + 1);
  }
}

/** Builds a sparse local copy holding only the first and last 8 MiB (enough for MKV headers and an MP4 moov at the end). */
export async function sparseHeadTail(fileId, target) {
  const head = await fetchRange(fileId, 0, CHUNK - 1);
  const total = head.total || head.bytes.length;
  const fd = fs.openSync(target, 'w');
  try {
    fs.writeSync(fd, head.bytes, 0, head.bytes.length, 0);
    if (total > head.bytes.length) {
      const tailStart = Math.max(head.bytes.length, total - CHUNK);
      let pos = tailStart;
      while (pos < total) {
        const part = await fetchRange(fileId, pos, Math.min(total - 1, pos + CHUNK - 1));
        if (!part.bytes.length) break;
        fs.writeSync(fd, part.bytes, 0, part.bytes.length, pos);
        pos += part.bytes.length;
      }
      fs.ftruncateSync(fd, total);
    }
  } finally {
    fs.closeSync(fd);
  }
  return total;
}

export async function downloadFull(fileId, target, total) {
  const fd = fs.openSync(target, 'w');
  try {
    const starts = [];
    for (let pos = 0; pos < total; pos += CHUNK) starts.push(pos);
    let next = 0;
    const worker = async () => {
      while (next < starts.length) {
        let pos = starts[next++];
        const end = Math.min(total - 1, pos + CHUNK - 1);
        while (pos <= end) {
          const part = await fetchRange(fileId, pos, end);
          if (!part.bytes.length) throw new Error(`resposta vazia em ${pos}`);
          fs.writeSync(fd, part.bytes, 0, part.bytes.length, pos);
          pos += part.bytes.length;
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  } finally {
    fs.closeSync(fd);
  }
}

// Decisions are cached between runs (actions/cache) so the same films are not re-read every 30 min.
const STATE_PATH = process.env.AUDIO_ROBOT_STATE || path.join(process.cwd(), '.audio-robot-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (_) { return {}; }
}
function saveState(state) {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch (_) {}
}
export function shouldSkipByState(entry, movie, now = Date.now()) {
  if (!entry) return false;
  if (movie.size && entry.size && Number(movie.size) !== Number(entry.size)) return false;
  if (entry.decision === 'not_needed') return true;
  if (entry.decision === 'probe_failed') return now - Number(entry.at || 0) < 30 * 60 * 1000;
  return false;
}

export function streamLanguage(stream = {}) {
  const tag = String(stream.tags?.language || '').toLowerCase();
  const title = String(stream.tags?.title || '').toLowerCase();
  const brazil = /\b(pt-?br|brasil|brazil|dublad[oa]|nacional)\b/.test(title);
  const portugal = /portugal|pt-?pt|europeu/.test(title);
  if (tag === 'pob' || tag === 'pt-br') return 'pt-BR';
  if (tag === 'por' || tag === 'pt' || tag.startsWith('pt-')) return portugal ? 'pt-PT' : 'pt-BR';
  if (brazil || /portugu[eê]s|portuguese/.test(title)) return portugal ? 'pt-PT' : 'pt-BR';
  if (tag === 'eng' || tag === 'en') return 'en';
  return tag && tag !== 'und' ? tag : 'und';
}

/**
 * Decide se o filme precisa de conversão. Devolve null (não precisa) ou
 * { audioIndex, codec, copy, language }. audioIndex é a posição entre as faixas de áudio (0:a:N).
 */
export function planConversion(probe, { container = '' } = {}) {
  const audio = (probe?.streams || []).filter((s) => s.codec_type === 'audio');
  if (audio.length === 0) return null;
  const withLang = audio.map((s, audioIndex) => ({ s, audioIndex, lang: streamLanguage(s), codec: String(s.codec_name || '').toLowerCase() }));
  const pt = withLang.filter((t) => t.lang === 'pt-BR').concat(withLang.filter((t) => t.lang === 'pt-PT'));
  if (pt.length === 0) return null;
  const playablePt = pt.find((t) => BROWSER_CODECS.has(t.codec));
  const isMatroska = /matroska|webm|mkv/.test(String(container || probe?.format?.format_name || '').toLowerCase());
  if (playablePt) {
    // MKV/WebM: o Worker esconde as outras faixas e o PT toca direto. MP4: só se o PT for a 1ª faixa tocável.
    const firstPlayable = withLang.find((t) => BROWSER_CODECS.has(t.codec));
    if (isMatroska || firstPlayable === playablePt) return null;
    return { audioIndex: playablePt.audioIndex, codec: playablePt.codec, copy: playablePt.codec === 'aac', language: playablePt.lang };
  }
  const best = pt[0];
  return { audioIndex: best.audioIndex, codec: best.codec, copy: false, language: best.lang };
}

export function needsInspection(diag) {
  if (!diag || diag.error) return false;
  if (diag.preparedAudio || diag.portugueseStatus === 'prepared') return false;
  // Já tem faixa convertida no cache antigo (media_cache) completa.
  if (diag.requiresSidecarAudio && diag.hasSidecarAudio0 && diag.sidecarAudioComplete !== false) return false;
  if (diag.portugueseStatus === 'native' || diag.portugueseStatus === 'absent') return false;
  return true;
}

async function oidcToken() {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer) throw new Error('Sem token OIDC: rode pelo GitHub Actions com permissions.id-token: write.');
  const data = await getJson(`${url}&audience=${encodeURIComponent(AUDIENCE)}`, { headers: { Authorization: `Bearer ${bearer}` } });
  if (!data?.value) throw new Error('Resposta OIDC sem token.');
  return data.value;
}

async function ffprobeJson(target) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries',
    'format=duration,format_name:stream=index,codec_type,codec_name,channels:stream_tags=language,title', '-of', 'json', target], { capture: true });
  return JSON.parse(out);
}

async function processMovie(movie, workDir) {
  const fileId = movie.driveFileId;
  const label = `${movie.title || movie.fileName || fileId} (${fileId})`;
  const input = path.join(workDir, `${fileId}.src`);
  const output = path.join(workDir, `${fileId}.m4a`);
  let total = 0;
  const remoteProbe = await (async () => {
    total = await sparseHeadTail(fileId, input);
    return ffprobeJson(input);
  })().catch((e) => {
    lastProbeError = e.message;
    const hint = /HTTP 403/.test(e.message) ? ' (o Google bloqueou o link público; conecte a conta Google no painel admin para o site usar a API autenticada)' : '';
    warn(`Não consegui ler as faixas de ${label}: ${e.message}${hint}`);
    return null;
  });
  if (!remoteProbe) return 'probe_failed';
  const trackSummary = (remoteProbe.streams || []).filter((st) => st.codec_type === 'audio')
    .map((st, i) => `${i}:${st.codec_name}/${st.tags?.language || '-'}${st.tags?.title ? `/"${st.tags.title}"` : ''}`).join(' ');
  log(`Faixas de ${label}: ${trackSummary || 'nenhuma'}`);
  const plan = planConversion(remoteProbe, { container: movie.container || movie.fileName });
  if (!plan) {
    fs.rmSync(input, { force: true });
    log(`OK, sem conversão necessária: ${label}`);
    return 'not_needed';
  }
  log(`Convertendo ${label}: faixa de áudio ${plan.audioIndex} (${plan.codec}, ${plan.language}) -> ${plan.copy ? 'cópia AAC' : 'AAC estéreo 192k'}`);
  if (DRY_RUN) return 'dry_run';

  await downloadFull(fileId, input, total);
  const codecArgs = plan.copy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'];
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-map', `0:a:${plan.audioIndex}`,
    '-vn', '-sn', '-dn', ...codecArgs, '-movflags', '+faststart', output]);
  const srcDuration = Number(remoteProbe.format?.duration) || 0;
  const outProbe = await ffprobeJson(output);
  const outDuration = Number(outProbe.format?.duration) || 0;
  fs.rmSync(input, { force: true });
  if (srcDuration > 0 && Math.abs(outDuration - srcDuration) > Math.max(5, srcDuration * 0.01)) {
    throw new Error(`Duração do áudio (${outDuration}s) não bate com o filme (${srcDuration}s).`);
  }
  const size = fs.statSync(output).size;

  const token = await oidcToken();
  const session = await getJson(`${BACKEND}/api/audio-robot/${encodeURIComponent(fileId)}/upload-session`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ size, sourceAudioIndex: plan.audioIndex, sourceCodec: plan.codec, language: plan.language, durationSec: outDuration || srcDuration })
  });
  if (!session?.uploadUrl) throw new Error('Worker não devolveu a URL de upload.');
  await run('curl', ['--fail', '--silent', '--show-error', '--retry', '3', '-X', 'PUT', '-H', 'Content-Type: audio/mp4',
    '--upload-file', output, session.uploadUrl, '-o', '/dev/null']);
  fs.rmSync(output, { force: true });
  log(`Pronto: áudio em português de ${label} salvo no Drive (${(size / 1048576).toFixed(1)} MiB).`);
  return 'converted';
}

async function main() {
  const catalog = await getJson(`${BACKEND}/drive_catalog.json`);
  let movies = (catalog.movies || []).filter((m) => m && typeof m.driveFileId === 'string');
  if (ONLY_FILE) movies = movies.filter((m) => m.driveFileId === ONLY_FILE);
  log(`${movies.length} filme(s) no catálogo.`);

  const candidates = [];
  for (const movie of movies) {
    const diag = await getJson(`${BACKEND}/api/videos/${encodeURIComponent(movie.driveFileId)}/diagnostics`).catch(() => null);
    if (needsInspection(diag)) candidates.push({ ...movie, container: diag?.container || movie.container });
  }
  log(`${candidates.length} filme(s) para inspecionar.`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cine-audio-'));
  const state = loadState();
  const summary = {};
  let converted = 0;
  let blockedInARow = 0;
  for (const movie of candidates) {
    if (converted >= MAX_PER_RUN) break;
    if (blockedInARow >= 3) {
      // Não insistir: cada tentativa gasta a cota de download do Drive que os espectadores também usam.
      warn('O Drive recusou 3 filmes seguidos; parando esta execução para não gastar a cota de download.');
      break;
    }
    if (!ONLY_FILE && !FRESH && shouldSkipByState(state[movie.driveFileId], movie)) {
      summary.cached = (summary.cached || 0) + 1;
      continue;
    }
    try {
      const result = await processMovie(movie, workDir);
      summary[result] = (summary[result] || 0) + 1;
      if (result === 'converted') converted += 1;
      blockedInARow = result === 'probe_failed' && lastProbeError.includes('HTTP 403') ? blockedInARow + 1 : 0;
      if (result === 'not_needed' || result === 'probe_failed') {
        state[movie.driveFileId] = { decision: result, size: Number(movie.size) || null, at: Date.now() };
        saveState(state);
      }
    } catch (error) {
      summary.failed = (summary.failed || 0) + 1;
      warn(`Falha em ${movie.title || movie.driveFileId}: ${error.message}`);
      if (/drive_not_configured|catalog_folder_missing|oidc_/.test(error.message)) break;
    } finally {
      for (const f of fs.readdirSync(workDir)) fs.rmSync(path.join(workDir, f), { force: true });
    }
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  log('Resumo:', JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Robô de áudio em português\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n`);
  }
  if (summary.failed && !summary.converted) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error('[audio-robot]', error.message);
    process.exitCode = 1;
  });
}
