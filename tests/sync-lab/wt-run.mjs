// Laboratório de sincronia da sala "Assistir junto" (outros conteúdos) com até 20 pessoas.
// Usa um vídeo direto (MP4) servido aos bots num endereço HTTPS fictício: o YouTube não é acessível daqui,
// mas o relógio da sala, a calibração e a correção de desvio são as mesmas para todos os players.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { installDirectMedia } from './media.mjs';

const { values: args } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:3000' },
  bots: { type: 'string', default: '20' },
  minutes: { type: 'string', default: '3' },
  'host-map': { type: 'string' },
  'origin-latency': { type: 'string', default: '300' },
  bitrate: { type: 'string', default: '1M' },
  profiles: { type: 'string', default: 'normal,10mbps,5mbps,4mbps' },
  'max-drift': { type: 'string', default: '0.3' }
} });
const base = new URL(args.url);
const count = Number(args.bots);
const durationMs = Number(args.minutes) * 60_000;
const limit = Number(args['max-drift']);
assert.ok(Number.isInteger(count) && count >= 2 && count <= 20, 'Use entre 2 e 20 bots');
const MEDIA = 'https://media.cine-sync-lab.example/sincronia-lab.mp4';
const report = { startedAt: new Date().toISOString(), url: base.origin, bots: count, limit, events: [], failures: [], samples: [] };
const log = (m, failure = false) => {
  const e = { at: new Date().toISOString(), message: m };
  report[failure ? 'failures' : 'events'].push(e);
  console.log(e.at, failure ? 'FALHA ' + m : m);
};
const mbps = name => /^(\d+(?:\.\d+)?)mbps$/.exec(name);
const profileOf = name => mbps(name) ? { offline: false, latency: 40, downloadThroughput: Number(mbps(name)[1]) * 125_000,
  uploadThroughput: 125_000, connectionType: 'wifi' } : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
const profiles = args.profiles.split(',');
const hostMap = args['host-map'] ? ['--host-resolver-rules=MAP ' + args['host-map'] + ' 127.0.0.1', '--proxy-server=direct://'] : [];
const browser = await chromium.launch({ args: [...hostMap, '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const bots = new Map();
let phase = 'setup';

async function newBot(id) {
  const profile = profiles[(id - 1) % profiles.length];
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  await installDirectMedia(context, MEDIA, Math.ceil(durationMs / 1000) + 180,
    { bitrate: args.bitrate, latencyMs: Number(args['origin-latency']) || 0 });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', profileOf(profile));
  const bot = { id, name: 'Bot ' + id, profile, context, page };
  bots.set(id, bot);
  return bot;
}

async function joinAsGuest(bot, roomUrl) {
  await bot.page.goto(roomUrl, { waitUntil: 'domcontentloaded' });
  const prompt = bot.page.locator('#wtGuestPrompt');
  await bot.page.waitForFunction(() => document.querySelector('#wtGuestNameInput')?.getClientRects().length > 0 ||
    document.querySelector('#wtPlayerMount video'), {}, { timeout: 60_000 });
  if (await prompt.isVisible().catch(() => false)) {
    await bot.page.fill('#wtGuestNameInput', bot.name);
    await bot.page.click('#wtGuestJoinForm button[type="submit"]');
  }
  await bot.page.waitForSelector('#wtPlayerMount video', { state: 'attached', timeout: 60_000 });
  log(bot.name + ' entrou · ' + bot.profile);
}

async function read(bot) {
  try {
    const r = await bot.page.evaluate(() => {
      const v = document.querySelector('#wtPlayerMount video');
      if (!v) return null;
      const recover = document.getElementById('wtPlayerRecoverPlayBtn');
      return { at: performance.timeOrigin + performance.now(), time: v.currentTime, paused: v.paused, seeking: v.seeking,
        ready: v.readyState, rate: v.playbackRate, frames: v.getVideoPlaybackQuality().totalVideoFrames,
        count: (document.getElementById('wtParticipantsCount')?.textContent || '').trim(),
        status: (document.getElementById('wtSyncStatusText')?.textContent || '').trim(),
        needsTap: Boolean(recover && recover.getClientRects().length) };
    });
    return r && { ...r, id: bot.id };
  } catch { return null; }
}
const playing = r => r && !r.paused && !r.seeking && r.ready >= 3;
const at = (r, epoch) => r.time + (playing(r) ? (epoch - r.at) / 1000 * r.rate : 0);

async function sample() {
  const rows = (await Promise.all([...bots.values()].map(read))).filter(Boolean);
  const host = rows.find(r => r.id === 1);
  if (!host) return null;
  const epoch = Math.max(...rows.map(r => r.at));
  const players = rows.map(r => ({ id: r.id, state: r.paused ? 'pause' : r.seeking ? 'seeking' : r.ready < 3 ? 'buffering' : 'play',
    drift: at(r, epoch) - at(host, epoch), rate: r.rate, needsTap: r.needsTap, count: r.count }));
  const drifts = players.map(p => p.drift);
  const s = { second: Math.round((Date.now() - startedAt) / 1000), phase, spread: Math.max(...drifts) - Math.min(...drifts), players };
  report.samples.push(s);
  if (phase === 'steady') {
    for (const p of players) {
      if (p.id !== 1 && Math.abs(p.drift) >= limit) log('Bot ' + p.id + ' a ' + p.drift.toFixed(3) + ' s do anfitrião em regime normal', true);
      if (p.state !== 'play') log('Bot ' + p.id + ' parado (' + p.state + ') em regime normal', true);
    }
  }
  // Convidado com autoplay bloqueado: toca como uma pessoa faria.
  for (const p of players) if (p.needsTap) await bots.get(p.id).page.click('#wtPlayerRecoverPlayBtn').catch(() => {});
  return s;
}

async function aligned(label, { paused = false, timeout = 10_000 } = {}) {
  const began = Date.now();
  while (Date.now() - began < timeout) {
    const rows = (await Promise.all([...bots.values()].map(read))).filter(Boolean);
    const host = rows.find(r => r.id === 1);
    const epoch = Math.max(...rows.map(r => r.at));
    const ok = host && rows.length === bots.size && rows.every(r => (paused ? r.paused : playing(r)) && Math.abs(at(r, epoch) - at(host, epoch)) < 0.3);
    if (ok) { log(label + ' · todos a menos de 0,3 s em ' + (Date.now() - began) + ' ms'); return true; }
    await sleep(150);
  }
  log(label + ' · não alinharam em ' + timeout / 1000 + ' s', true);
  return false;
}

const click = (bot, id) => bot.page.evaluate(sel => document.getElementById(sel)?.click(), id);
let startedAt = Date.now();
try {
  const host = await newBot(1);
  await host.page.goto(new URL('/assistir-junto', base).href, { waitUntil: 'domcontentloaded' });
  await host.page.fill('#wtUrlInput', MEDIA);
  await host.page.click('#wtSubmitBtn');
  await host.page.waitForURL(/\/assistir-junto\/WT-[A-Z0-9-]+/i, { timeout: 30_000 });
  const roomUrl = host.page.url();
  await host.page.waitForSelector('#wtPlayerMount video', { state: 'attached', timeout: 30_000 });
  log('Sala criada · ' + roomUrl);
  const guests = await Promise.all(Array.from({ length: count - 2 }, (_, i) => newBot(i + 2)));
  await Promise.all(guests.map(b => joinAsGuest(b, roomUrl)));
  await host.page.waitForFunction(n => parseInt(document.getElementById('wtParticipantsCount')?.textContent, 10) === n,
    count - 1, { timeout: 20_000 });
  log('Contador do anfitrião: ' + (count - 1));
  await sleep(2000);
  phase = 'play';
  await click(host, 'wtPlayPauseBtn');
  log('Anfitrião · play');
  await aligned('Início', { timeout: 20_000 });
  startedAt = Date.now();
  phase = 'steady';
  const sampler = (async () => { while (phase !== 'done') { await sample(); await sleep(1000); } })();
  await sleep(10_000);
  phase = 'late-join';
  const late = await newBot(count);
  await joinAsGuest(late, roomUrl);
  await aligned('Entrada tardia', { timeout: 15_000 });
  for (const [action, button] of [['+10 s', 'wtForwardBtn'], ['-10 s', 'wtRewindBtn'], ['pause', 'wtPlayPauseBtn'], ['play', 'wtPlayPauseBtn']]) {
    phase = action;
    await click(host, button);
    log('Anfitrião · ' + action);
    await aligned('Propagação ' + action, { paused: action === 'pause', timeout: 12_000 });
    await sleep(action === 'pause' ? 3000 : 1500);
  }
  phase = 'steady';
  const steadyFrom = Date.now();
  while (Date.now() - steadyFrom < durationMs) await sleep(1000);
  phase = 'done';
  await sampler;
} catch (error) {
  log('Cenário: ' + error.message, true);
} finally {
  phase = 'done';
  const steady = report.samples.filter(s => s.phase === 'steady');
  const abs = steady.flatMap(s => s.players.filter(p => p.id !== 1).map(p => Math.abs(p.drift))).sort((a, b) => a - b);
  const q = p => abs.length ? abs[Math.min(abs.length - 1, Math.floor(p * abs.length))] : NaN;
  const spreads = steady.map(s => s.spread).sort((a, b) => a - b);
  report.summary = { steadySamples: steady.length, driftP50: q(0.5), driftP95: q(0.95), driftP99: q(0.99), driftMax: abs.at(-1),
    spreadP50: spreads[Math.floor(spreads.length / 2)], spreadMax: spreads.at(-1), failures: report.failures.length };
  console.log('Resumo', JSON.stringify(report.summary));
  const dir = new URL('./reports/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const file = new URL('wt-' + report.startedAt.replace(/[:.]/g, '-') + '.json', dir);
  await writeFile(file, JSON.stringify(report, null, 1));
  console.log(report.failures.length ? 'FALHOU' : 'PASSOU', file.pathname);
  await browser.close();
  process.exitCode = report.failures.length ? 1 : 0;
}
