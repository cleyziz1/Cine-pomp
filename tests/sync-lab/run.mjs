import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { installFixture, stopOrigin } from './media.mjs';
import { summarize, writeReport } from './report.mjs';

const { values: args } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:3000' },
  bots: { type: 'string', default: '4' },
  minutes: { type: 'string', default: '5' },
  movie: { type: 'string' },
  backend: { type: 'string' },
  fixture: { type: 'boolean' },
  continuous: { type: 'boolean' },
  'normal-network': { type: 'boolean' },
  'max-drift': { type: 'string' },
  'host-map': { type: 'string' },
  'origin-latency': { type: 'string', default: '0' },
  bitrate: { type: 'string', default: '96k' },
  profiles: { type: 'string' }
} });
const url = new URL(args.url);
const count = Number(args.bots);
const durationMs = Number(args.minutes) * 60_000;
const limit = Number(args['max-drift'] ?? (args.continuous ? '0.3' : '0.5'));
assert.ok(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
assert.ok(Number.isInteger(count) && count >= 4 && count <= 20, 'Use entre 4 e 20 bots');
assert.ok(Number.isFinite(durationMs) && durationMs >= 60_000, 'Use pelo menos um minuto');
assert.ok(Number.isFinite(limit) && limit > 0 && limit <= 0.5, 'Limite de drift inválido');
assert.ok(!args.movie || /^drive_[\w-]+$/.test(args.movie), 'Use o ID drive_ do catálogo');
const room = 'SYNC-LAB-' + randomUUID().slice(0, 8).toUpperCase();
const report = { startedAt: new Date().toISOString(), url: url.origin, room, fixture: Boolean(args.fixture),
  durationMs, limit, continuous: Boolean(args.continuous), bots: [], events: [], samples: [], failures: [] };
const record = (message, failure = false) => {
  const entry = { at: new Date().toISOString(), message };
  report[failure ? 'failures' : 'events'].push(entry);
  if (!failure || report.failures.length <= 10) console.log(entry.at, message);
};
const fail = message => record(message, true);
const bots = new Map();
const expected = new Set();
const pending = new Set();
let start = 0;
let phase = 'setup';
let countGraceUntil = 0;
const profiles = {
  normal: { latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'other' },
  'Fast 3G': { latency: 150, downloadThroughput: 1_600_000 / 8, uploadThroughput: 750_000 / 8, connectionType: 'cellular3g' },
  'Slow 3G': { latency: 400, downloadThroughput: 500_000 / 8, uploadThroughput: 500_000 / 8, connectionType: 'cellular3g' }
};
// Perfis extras em Mbps, por exemplo --profiles=normal,10mbps,5mbps,4mbps
const mbps = name => /^(\d+(?:\.\d+)?)mbps$/.exec(name);
const profileOf = name => profiles[name] ?? (mbps(name) ? { latency: 40, downloadThroughput: Number(mbps(name)[1]) * 125_000,
  uploadThroughput: 1_000_000 / 8, connectionType: 'wifi' } : profiles.normal);
const customProfiles = args.profiles ? args.profiles.split(',') : null;
const transition = () => { countGraceUntil = Date.now() + 1500; };
const hostMap = args['host-map'] ? ['--host-resolver-rules=MAP ' + args['host-map'] + ' 127.0.0.1', '--proxy-server=direct://'] : [];
const browser = await chromium.launch({ args: [...hostMap, '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const target = new URL('/filmes', url);
target.searchParams.set('room', room);
if (args.backend) target.searchParams.set('api', new URL(args.backend).origin);
const native = page => page.locator('#nativeVideo');

async function network(bot, offline = false) {
  await bot.cdp.send('Network.emulateNetworkConditions', { offline, ...profileOf(bot.profile === 'offline 10s' ? 'normal' : bot.profile) });
}

function watchTransport(bot, page) {
  page.on('websocket', ws => {
    if (!/\/(api\/rooms\/[^/]+\/ws|socket\.io\/)/.test(ws.url())) return;
    bot.roomSocket = ws;
    ws.on('close', () => {
      if (bot.roomSocket === ws && phase === 'offline' && bot.offline) {
        bot.transportDropped = true;
        expected.delete(bot.id);
        transition();
      }
    });
  });
}

let socketIoClient;
async function loadPage(bot, page) {
  watchTransport(bot, page);
  // Sem acesso à CDN, o cliente Socket.IO vem do próprio servidor Express local.
  if (['localhost', '127.0.0.1'].includes(url.hostname)) {
    await page.route(/cdn\.socket\.io\//, async route => {
      socketIoClient ??= await fetch(new URL('/socket.io/socket.io.min.js', url)).then(res => res.text());
      return route.fulfill({ contentType: 'application/javascript', body: socketIoClient });
    });
  }
  if (args['host-map']) await page.addInitScript(origin => { window.__CINE_TEST_API_URL__ = origin; }, url.origin);
  if (process.env.SYNC_DEBUG) {
    await page.addInitScript(() => { window.__CINE_SYNC_DEBUG__ = true; });
    page.on('console', msg => { if (msg.text().startsWith('[sync]')) console.log('  ' + bot.name + ' ' + msg.text()); });
  }
  await page.addInitScript(() => {
    const lab = window.syncLabStalls = { count: 0, ms: 0, since: 0, armed: false };
    const isVideo = e => e.target && e.target.id === 'nativeVideo';
    document.addEventListener('playing', e => {
      if (!isVideo(e)) return;
      lab.armed = true;
      if (lab.since) { lab.ms += performance.now() - lab.since; lab.since = 0; }
    }, true);
    document.addEventListener('waiting', e => {
      if (!isVideo(e) || !lab.armed || e.target.paused || e.target.seeking || lab.since) return;
      lab.count += 1; lab.since = performance.now();
    }, true);
    document.addEventListener('pause', e => {
      if (isVideo(e) && lab.since) { lab.ms += performance.now() - lab.since; lab.since = 0; }
    }, true);
  });
  await page.addInitScript(() => {
    const BrowserSocket = window.WebSocket;
    window.WebSocket = class extends BrowserSocket {
      constructor(...args) {
        super(...args);
        if (/\/(api\/rooms\/[^/]+\/ws|socket\.io\/)/.test(String(args[0]))) window.syncLabSocket = this;
      }
    };
  });
  await page.goto(target.href, { waitUntil: 'domcontentloaded' });
  const userName = page.locator('#userNameInput');
  await page.waitForFunction(() => document.querySelector('#seatRowsContainer .mine') ||
    document.getElementById('userNameInput')?.getClientRects().length > 0, {}, { timeout: 60_000 });
  if (await userName.isVisible()) {
    await userName.fill(bot.name);
    await page.locator('#roomIdInput').fill(room);
    transition();
    await page.locator('#joinForm button[type=submit]').click();
  }
  try {
    await page.locator('#seatRowsContainer .mine').waitFor({ state: 'attached', timeout: 30_000 });
  } catch (error) {
    const message = await page.locator('#lobbyError').textContent().catch(() => '');
    throw new Error(bot.name + ' não entrou na sala' + (message?.trim() ? ' · ' + message.trim() : ''), { cause: error });
  }
  assert.equal((await page.locator('#roomNameDisplay').textContent()).trim(), room);
}

async function open(id) {
  const profile = customProfiles ? customProfiles[(id - 1) % customProfiles.length] :
    args.continuous || args['normal-network'] || id === 1 ? 'normal' : ['Fast 3G', 'Slow 3G', 'offline 10s', 'normal'][(id - 2) % 4];
  const bot = { id, name: 'Bot ' + id, profile, context: await browser.newContext({ reducedMotion: 'reduce' }) };
  if (!report.bots.some(entry => entry.id === id)) report.bots.push({ id, name: bot.name, profile });
  if (args.fixture) await installFixture(bot.context, Math.ceil(durationMs / 1000) + 120,
    { bitrate: args.bitrate, latencyMs: Number(args['origin-latency']) || 0 });
  bot.page = await bot.context.newPage();
  bot.cdp = await bot.context.newCDPSession(bot.page);
  await network(bot);
  pending.add(id);
  try {
    await loadPage(bot, bot.page);
  } finally {
    pending.delete(id);
  }
  bots.set(id, bot);
  expected.add(id);
  transition();
  record(bot.name + ' entrou · ' + profile);
  return bot;
}

async function read(bot) {
  const sentAt = Date.now();
  try {
    const result = await bot.page.evaluate(() => {
      const video = document.getElementById('nativeVideo');
      if (!video) return null;
      const state = video.seeking ? 'seeking' : video.paused ? 'pause' : video.readyState < 3 ? 'buffering' : 'play';
      return { at: performance.timeOrigin + performance.now(), time: video.currentTime, state,
        rate: video.playbackRate, ready: video.readyState, frames: video.getVideoPlaybackQuality().totalVideoFrames,
        width: video.videoWidth, indicator: document.getElementById('syncModeIndicator')?.textContent?.trim(),
        count: parseInt(document.getElementById('onlineFriendsCount')?.textContent, 10),
        stalls: window.syncLabStalls?.count ?? 0,
        stallMs: Math.round((window.syncLabStalls?.ms ?? 0) + (window.syncLabStalls?.since ? performance.now() - window.syncLabStalls.since : 0)) };
    });
    return result && { ...result, id: bot.id, rttMs: Date.now() - sentAt };
  } catch { return null; }
}

const isPlaying = row => row?.state === 'play';
const atEpoch = (row, epoch) => row.time + (isPlaying(row) ? (epoch - row.at) / 1000 * row.rate : 0);

async function snapshot(second) {
  const sampledPhase = phase;
  let previousSteady;
  for (let index = report.samples.length - 1; index >= 0; index--) {
    const earlier = report.samples[index];
    if (earlier.phase !== 'steady') break;
    if (second - earlier.second >= 3) {
      previousSteady = earlier;
      break;
    }
  }
  const expectedCount = expected.size;
  const pendingCount = pending.size;
  const observed = (await Promise.all([...bots.values()].map(read))).filter(Boolean);
  const host = observed.find(row => row.id === 1);
  const epoch = observed.length ? Math.max(...observed.map(row => row.at)) : Date.now();
  const validHost = host && host.ready >= 2 && host.width > 0;
  const players = observed.map(row => ({
    ...row, phase: sampledPhase,
    drift: validHost && row.ready >= 2 && row.width > 0 ? atEpoch(row, epoch) - atEpoch(host, epoch) : null
  }));
  const validTimes = players.filter(row => row.drift !== null).map(row => row.drift);
  const pairwise = validTimes.length > 1 ? Math.max(...validTimes) - Math.min(...validTimes) : null;
  const sample = { pairwise, at: new Date(epoch).toISOString(), second, phase: sampledPhase, expectedCount, players };
  report.samples.push(sample);
  const inTransition = Date.now() <= countGraceUntil || expected.size !== expectedCount;
  for (const row of players) {
    if (expected.has(row.id) && row.count !== expectedCount) {
      const msg = 'Bot ' + row.id + ' mostra ' + row.count + ' participantes, esperados ' + expectedCount;
      if (inTransition || (row.count > expectedCount && row.count <= expectedCount + pendingCount)) report.events.push({ at: sample.at, message: msg + ' durante transição' });
      else fail(msg);
    }
    if (row.id === 1 || row.drift === null) continue;
    if (/^✅\s*Sincronizado$/i.test(row.indicator ?? '') && Math.abs(row.drift) >= 0.3) {
      fail('Bot ' + row.id + ' indica sincronia com desvio medido de ' + row.drift.toFixed(3) + ' s');
    }
    if (sampledPhase === 'steady' && Math.abs(row.drift) >= limit) {
      fail('Bot ' + row.id + ' excedeu ' + limit + ' s em regime normal: ' + row.drift.toFixed(3) + ' s');
    }
  }
  if (sampledPhase === 'steady' && players.filter(row => row.drift !== null).length !== expectedCount) {
    fail('Quantidade insuficiente de players mensuráveis');
  }
  if (sampledPhase === 'steady') {
    const nonPlaying = players.filter(row => expected.has(row.id) && !isPlaying(row));
    if (nonPlaying.length || players.length !== expectedCount) {
      fail('Reprodução interrompida em regime normal · ' + nonPlaying.map(row => 'Bot ' + row.id + ': ' + row.state).join(', '));
    }
    if (previousSteady) {
      for (const row of players.filter(isPlaying)) {
        const before = previousSteady.players.find(item => item.id === row.id);
        if (isPlaying(before) && (row.time <= before.time || row.frames <= before.frames)) {
          fail('Bot ' + row.id + ' não avançou o tempo ou os quadros em três segundos');
        }
      }
    }
  }
  return sample;
}

// Usa os mesmos botões da interface que o anfitrião usa (play/pause, -10 s, +10 s).
const ui = (page, id) => page.evaluate(selector => document.getElementById(selector)?.click(), id);

async function startHost(bot) {
  const deadline = Date.now() + 45_000;
  let clickedAt = 0;
  while (Date.now() < deadline) {
    const before = await read(bot);
    if (isPlaying(before)) {
      await sleep(900);
      const after = await read(bot);
      if (isPlaying(after) && after.time > before.time && after.frames > before.frames) {
        if (clickedAt) record('Play até a sala começar · ' + (Date.now() - clickedAt - 900) + ' ms');
        return;
      }
    } else if (before?.ready >= 1 && Date.now() - clickedAt > 15_000) {
      clickedAt = Date.now();
      await ui(bot.page, 'nativePlayPauseBtn');
    } else {
      await sleep(250);
    }
  }
  throw new Error('O anfitrião não conseguiu iniciar a reprodução do catálogo');
}

async function waitCount(n) {
  await bots.get(1).page.waitForFunction(value =>
    parseInt(document.getElementById('onlineFriendsCount')?.textContent, 10) === value, n, { timeout: 5000 });
}

async function align(ids, label, { paused = false, timeout = 5000 } = {}) {
  const began = Date.now();
  const deadline = began + timeout;
  while (Date.now() < deadline) {
    const [host, ...guests] = await Promise.all([read(bots.get(1)), ...ids.map(id => read(bots.get(id)))]);
    if (host && guests.every(row => row && row.width > 0 && row.frames > 0 &&
      row.state === (paused ? 'pause' : 'play') && Math.abs(atEpoch(row, row.at) - atEpoch(host, row.at)) < 0.3)) {
      record(label + ' · alinhado em ' + (Date.now() - began) + ' ms');
      return;
    }
    await sleep(125);
  }
  fail(label + ' · convidados não voltaram a menos de 0,3 s em ' + timeout / 1000 + ' s');
}

async function scenarios() {
  const host = bots.get(1);
  const baseGuests = () => [...bots.keys()].filter(id => id !== 1);
  await sleep(5000);
  phase = 'late-join';
  await open(count);
  await waitCount(count);
  await align([count], 'Entrada tardia com quadro decodificado');
  phase = 'reload';
  const reload = bots.get(2);
  const seat = await reload.page.locator('.cinema-seat.mine').getAttribute('data-seat-index');
  expected.delete(2);
  pending.add(2);
  transition();
  try {
    await reload.page.reload({ waitUntil: 'domcontentloaded' });
    await reload.page.locator('.cinema-seat.mine').waitFor({ state: 'attached' });
    expected.add(2);
  } finally {
    pending.delete(2);
  }
  transition();
  assert.equal(await reload.page.locator('.cinema-seat.mine').getAttribute('data-seat-index'), seat);
  await waitCount(count);
  await align([2], 'Recarga e retomada');
  phase = 'duplicate-tab';
  const tab = await reload.context.newPage();
  await loadPage(reload, tab);
  assert.equal(await tab.locator('.cinema-seat.mine').getAttribute('data-seat-index'), seat);
  await reload.page.close();
  reload.page = tab;
  reload.cdp = await reload.context.newCDPSession(tab);
  await network(reload);
  await waitCount(count);
  await align([2], 'Duas abas do mesmo UUID');
  phase = 'close';
  const leaving = bots.get(count);
  transition();
  expected.delete(count);
  bots.delete(count);
  await leaving.context.close();
  await waitCount(count - 1);
  record('Bot ' + count + ' saiu · contador caiu');
  const returning = await open(count);
  await waitCount(count);
  await align([returning.id], 'Nova entrada após saída');
  phase = 'offline';
  const offline = [...bots.values()].find(bot => bot.profile === 'offline 10s') ?? bots.get(3);
  offline.transportDropped = false;
  offline.offline = true;
  const oldSocket = await offline.page.evaluateHandle(() => window.syncLabSocket);
  const closeRequested = await oldSocket.evaluate(socket => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.close();
    return true;
  }).catch(() => false);
  if (!closeRequested) fail('Socket da sala indisponível antes da queda de rede');
  await network(offline, true);
  record(offline.name + ' sem rede por 10 s');
  await sleep(10000);
  if (!offline.transportDropped) fail('O transporte não registrou a desconexão');
  const deadline = Date.now() + 5000;
  await network(offline);
  try {
    await offline.page.waitForFunction(socket => window.syncLabSocket !== socket &&
      window.syncLabSocket?.readyState === WebSocket.OPEN, oldSocket, { timeout: Math.max(1, deadline - Date.now()) });
    expected.add(offline.id);
    transition();
    await align([offline.id], 'Reconexão', { timeout: Math.max(1, deadline - Date.now()) });
    await waitCount(count);
  } catch {
    fail('Reconexão · não foi possível confirmar novo socket e presença');
  } finally {
    offline.offline = false;
    await oldSocket.dispose();
  }
  for (const [action, value] of [['seek', 30], ['seek', -20], ['seek', 10], ['seek', -10], ['pause', 2], ['play', 0], ['pause', 8], ['play', 0]]) {
    phase = action;
    if (action === 'seek') {
      for (let click = 0; click < Math.abs(value) / 10; click++) await ui(host.page, value > 0 ? 'nativeForwardBtn' : 'nativeRewindBtn');
    } else {
      await ui(host.page, 'nativePlayPauseBtn');
    }
    record('Anfitrião · ' + action + (value ? ' ' + value + ' s' : ''));
    await align([1, ...baseGuests()].filter((id, i, all) => all.indexOf(id) === i && id !== 1), 'Propagação ' + action,
      { paused: action === 'pause', timeout: action === 'seek' || action === 'play' ? 12000 : 5000 });
    if (action === 'pause') await sleep(value * 1000);
  }
  phase = 'steady';
}

try {
  const host = await open(1);
  // O primeiro cliente fixa a sala. Os convidados iniciais entram em paralelo.
  await Promise.all(Array.from({ length: count - (args.continuous ? 1 : 2) }, (_, index) => open(index + 2)));
  await waitCount(expected.size);
  if (args.movie) {
    const card = host.page.locator('.stream-card[data-id="' + args.movie + '"] .card-quick-play-btn').first();
    await card.waitFor({ state: 'attached', timeout: 20_000 });
    await card.evaluate(button => button.click());
    await Promise.all([...bots.values()].map(bot => bot.page.waitForFunction(id =>
      document.getElementById('nativeVideo')?.currentSrc.includes(id), args.movie.slice(6), { timeout: 35_000 })));

  }
  report.title = (await host.page.locator('#roomNowPlayingBanner').textContent()).trim();
  await startHost(host);
  const starters = args.continuous ? [host] : [...bots.values()];
  await Promise.all(starters.map(bot => bot.page.waitForFunction(() => {
    const video = document.getElementById('nativeVideo');
    return video && !video.paused && video.readyState >= 3 && video.videoWidth && video.getVideoPlaybackQuality().totalVideoFrames > 0;
  }, {}, { timeout: 90_000 })));
  record('Início da medição · ' + report.title);
  start = Date.now();
  phase = 'steady';
  let actionsFinishedAt = args.continuous ? start : null;
  const actions = (args.continuous ? Promise.resolve() : scenarios())
    .catch(error => fail('Cenário: ' + error.message))
    .finally(() => { actionsFinishedAt = Date.now(); });
  for (let tick = 0; actionsFinishedAt === null || Date.now() < Math.max(start + durationMs, actionsFinishedAt + 10_000); tick++) {
    await snapshot((Date.now() - start) / 1000);
    await sleep(Math.max(0, start + (tick + 1) * 1000 - Date.now()));
  }
  await actions;
  const last = report.samples.at(-1);
  if (!args.continuous && !report.samples.some(sample => sample.phase === 'steady' && sample.second >= (actionsFinishedAt - start) / 1000)) {
    fail('A última janela não teve amostras em regime normal');
  }
  if (!last || last.second < durationMs / 1000 - 2) fail('Duração observada insuficiente');
  report.summary = summarize(report);
  report.maxPairwise = Math.max(0, ...report.samples.map(sample => sample.pairwise ?? 0));
  if (args.continuous && report.maxPairwise >= limit) fail('Desvio máximo entre pares: ' + report.maxPairwise.toFixed(3) + ' s');
  const lastMinute = report.samples.at(-1)?.second ?? 0;
  for (const row of report.summary.filter(bot => bot.id !== 1)) {
    if (Number.isFinite(row.firstMinute) && Number.isFinite(row.lastMinute) && lastMinute >= 119 &&
        row.lastMinute - row.firstMinute > 0.05) fail(row.name + ' apresentou crescimento médio de drift acima de 0,05 s');
  }
} catch (error) {
  fail(error.message);
  if (!report.samples.length) await snapshot(0);
} finally {
  report.summary ??= summarize(report);
  const finalRows = (await Promise.all([...bots.values()].map(read))).filter(Boolean);
  report.stalls = finalRows.map(row => ({ id: row.id, stalls: row.stalls, stallMs: row.stallMs }));
  console.table(report.stalls);
  await browser.close();
  await stopOrigin();
  const output = await writeReport(report);
  console.table(report.summary);
  console.log(report.failures.length ? 'FALHOU' : 'PASSOU', output);
  process.exitCode = report.failures.length ? 1 : 0;
}
