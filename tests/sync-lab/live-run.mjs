// Laboratório da sincronia de lives (aba Lives) com até 20 pessoas na mesma sala.
// Twitch/Kick e YouTube não são alcançáveis do ambiente de teste, então os players são simulados:
//  - Twitch: uma página que avisa a hora em que carregou (cada recarga = entrar no ponto ao vivo).
//  - YouTube ao vivo: uma API IFrame falsa com relógio de transmissão compartilhado e atraso diferente por pessoa.
// O resto (botões, sala, Durable Object, relógio do servidor) é o código real.
// Duas abas no mesmo perfil local: node live-run.mjs --provider=youtube --bots=2
// Uso: node live-run.mjs --url=http://cine.test:8787 --host-map=cine.test --bots=20 --provider=youtube|twitch
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values: args } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:3000' },
  bots: { type: 'string', default: '20' },
  provider: { type: 'string', default: 'twitch' },
  'host-map': { type: 'string' }
} });
const base = new URL(args.url);
const count = Number(args.bots);
const provider = args.provider;
assert.ok(Number.isInteger(count) && (count >= 3 || (count === 2 && provider === 'youtube')) && count <= 20, 'Use 3 a 20 bots ou 2 abas no YouTube');
assert.ok(['twitch', 'kick', 'youtube'].includes(provider));
const LIVE_URL = {
  twitch: 'https://www.twitch.tv/gaules',
  kick: 'https://kick.com/casimiro',
  youtube: 'https://www.youtube.com/live/M7lc1UVf-VE'
}[provider];

const report = { startedAt: new Date().toISOString(), url: base.origin, provider, bots: count, events: [], failures: [], metrics: {} };
const log = (m, failure = false) => {
  const e = { at: new Date().toISOString(), message: m };
  report[failure ? 'failures' : 'events'].push(e);
  console.log(e.at, failure ? 'FALHA ' + m : m);
};

const EMBED_STUB = `<!doctype html><html><body style="margin:0;background:#111;color:#fff;font:14px sans-serif">
<p>player ao vivo simulado</p><script>parent.postMessage({ lab: 'embed-load', at: Date.now() }, '*');</script></body></html>`;

// API IFrame do YouTube simulada: transmissão começou em STREAM_EPOCH; cada pessoa entra com atraso diferente.
const FAKE_YT_API = `(() => {
  const STREAM_EPOCH = Math.floor(Date.now() / 86400000) * 86400000 - 3600 * 1000; // igual para todos
  const edge = () => (Date.now() - STREAM_EPOCH) / 1000;
  window.__ytPlayers = [];
  function Player(el, cfg) {
    this.cfg = cfg; this.state = -1; this.p0 = edge() - (window.__liveLag || 0); this.t0 = Date.now(); this.playing = false;
    const node = typeof el === 'string' ? document.getElementById(el) : el;
    const f = document.createElement('iframe'); f.src = 'about:blank'; node.replaceWith(f); this.f = f;
    window.__ytPlayers.push(this);
    setTimeout(() => {
      cfg.events && cfg.events.onReady && cfg.events.onReady({ target: this });
      if (cfg.playerVars && cfg.playerVars.autoplay) this.playVideo();
    }, 60);
  }
  Player.prototype._set = function (s) { this.state = s; this.cfg.events && this.cfg.events.onStateChange && this.cfg.events.onStateChange({ data: s, target: this }); };
  Player.prototype.getCurrentTime = function () {
    const run = this.playing && this.state === 1 ? Math.max(0, (Date.now() - this.t0) / 1000) : 0;
    return Math.min(edge(), this.p0 + run);
  };
  Player.prototype.getDuration = function () { return edge(); };
  Player.prototype.playVideo = function () { if (this.state === 1) return; this.p0 = this.getCurrentTime(); this.t0 = Date.now(); this.playing = true; this._set(1); };
  Player.prototype.pauseVideo = function () { this.p0 = this.getCurrentTime(); this.playing = false; this._set(2); };
  Player.prototype.seekTo = function (x) {
    // 250 ms de buffer depois do seek, como um player real
    this.p0 = Math.min(edge(), Math.max(0, x)); this.t0 = Date.now() + 250; const wasPlaying = this.playing || this.state !== 2;
    this.playing = wasPlaying; this.seeks = (this.seeks || 0) + 1; this._set(3);
    setTimeout(() => { if (this.state === 3) this._set(1); }, 250);
  };
  Player.prototype.getPlayerState = function () { return this.state; };
  Player.prototype.getIframe = function () { return this.f; };
  Player.prototype.mute = function () {}; Player.prototype.unMute = function () {};
  Player.prototype.isMuted = function () { return false; };
  Player.prototype.getVolume = function () { return 100; }; Player.prototype.setVolume = function () {};
  Player.prototype.getPlaybackRate = function () { return 1; }; Player.prototype.setPlaybackRate = function () {};
  Player.prototype.getAvailablePlaybackRates = function () { return [1]; };
  Player.prototype.getVideoData = function () { return { video_id: 'M7lc1UVf-VE', title: 'Live simulada' }; };
  Player.prototype.loadVideoById = function () { this.playVideo(); }; Player.prototype.cueVideoById = function () {};
  Player.prototype.getPlaylist = function () { return []; }; Player.prototype.getPlaylistIndex = function () { return -1; };
  Player.prototype.setLoop = function () {}; Player.prototype.destroy = function () {};
  window.YT = { Player, PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
  setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(), 0);
})();`;

const hostMap = args['host-map'] ? ['--host-resolver-rules=MAP ' + args['host-map'] + ' 127.0.0.1', '--proxy-server=direct://'] : [];
const browser = await chromium.launch({ args: [...hostMap, '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const bots = new Map();

async function newBot(id) {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  const lag = 2 + ((id * 7919) % 100) / 10; // 2 a 12 s atrás do ao vivo, diferente por pessoa
  await context.addInitScript(l => {
    window.__liveLag = l;
    window.__embedLoads = [];
    addEventListener('message', e => { if (e.data && e.data.lab === 'embed-load') window.__embedLoads.push(e.data.at); });
  }, lag);
  await context.route('https://player.twitch.tv/**', r => r.fulfill({ contentType: 'text/html', body: EMBED_STUB }));
  await context.route('https://player.kick.com/**', r => r.fulfill({ contentType: 'text/html', body: EMBED_STUB }));
  await context.route('https://www.youtube.com/iframe_api', r => r.fulfill({ contentType: 'text/javascript', body: FAKE_YT_API }));
  await context.route(/https:\/\/(i\.ytimg\.com|www\.youtube\.com\/oembed|static-cdn\.jtvnw\.net)\/.*/, r => r.abort());
  if (count === 2 && ['localhost', '127.0.0.1'].includes(base.hostname)) {
    await context.addInitScript(() => localStorage.setItem('cp_account_token', 'local-lab'));
    await context.route(base.origin + '/api/account/me', route => route.fulfill({
      json: { ok: true, user: { username: 'lab', displayName: 'Lab', character: 'luna' } }
    }));
  }
  const page = await context.newPage();
  const bot = { id, name: 'Bot ' + id, context, page, lag };
  bots.set(id, bot);
  return bot;
}

const playerReady = provider === 'youtube'
  ? () => Boolean(window.__ytPlayers && window.__ytPlayers.length)
  : () => Boolean(window.__embedLoads && window.__embedLoads.length);

async function joinAsGuest(bot, roomUrl) {
  await bot.page.goto(roomUrl, { waitUntil: 'domcontentloaded' });
  await bot.page.waitForFunction(() => document.querySelector('#wtGuestNameInput')?.getClientRects().length > 0, {}, { timeout: 60_000 });
  await bot.page.fill('#wtGuestNameInput', bot.name);
  await bot.page.click('#wtGuestJoinForm button[type="submit"]');
  await bot.page.waitForFunction(playerReady, {}, { timeout: 60_000 });
}

async function positions() {
  return Promise.all([...bots.values()].map(async b => {
    const r = await b.page.evaluate(() => {
      const p = window.__ytPlayers && window.__ytPlayers.at(-1);
      return p ? { t: p.getCurrentTime(), at: Date.now(), state: p.state, seeks: p.seeks || 0 } : null;
    });
    return r && { id: b.id, ...r };
  }));
}
// Leituras projetadas para o mesmo instante (todos tocam a 1x)
async function ytSpread() {
  const rows = (await positions()).filter(Boolean);
  const epoch = Math.max(...rows.map(r => r.at));
  const vals = rows.map(r => r.t + (r.state === 1 ? (epoch - r.at) / 1000 : 0));
  return { spread: Math.max(...vals) - Math.min(...vals), n: rows.length, rows };
}
async function embedLoads() {
  return Promise.all([...bots.values()].map(async b => ({ id: b.id, loads: await b.page.evaluate(() => window.__embedLoads.slice()) })));
}
const click = (bot, id) => bot.page.evaluate(sel => document.getElementById(sel)?.click(), id);
const visible = (bot, id) => bot.page.evaluate(sel => {
  const el = document.getElementById(sel);
  return Boolean(el && el.getClientRects().length && !el.classList.contains('hidden'));
}, id);

async function measureEmbedSync(label, sinceMs, { timeout = 12_000 } = {}) {
  const began = Date.now();
  let rows = [];
  while (Date.now() - began < timeout) {
    rows = await embedLoads();
    if (rows.every(r => r.loads.some(t => t > sinceMs))) break;
    await sleep(200);
  }
  const firsts = rows.map(r => r.loads.find(t => t > sinceMs)).filter(Boolean);
  const reloadsPerBot = rows.map(r => r.loads.filter(t => t > sinceMs).length);
  if (firsts.length !== bots.size) {
    log(`${label}: só ${firsts.length}/${bots.size} recarregaram o player`, true);
    return null;
  }
  const spread = Math.max(...firsts) - Math.min(...firsts);
  const latency = Math.min(...firsts) - sinceMs;
  log(`${label}: ${firsts.length}/${bots.size} recarregaram · diferença entre o 1º e o último ${spread} ms · ${latency} ms depois do clique`);
  if (Math.max(...reloadsPerBot) > 1) log(`${label}: alguém recarregou mais de uma vez (${Math.max(...reloadsPerBot)})`, true);
  if (spread > 400) log(`${label}: diferença de ${spread} ms acima de 400 ms`, true);
  report.metrics[label] = { spreadMs: spread, firstAfterClickMs: latency, reloadsPerBot };
  return spread;
}

async function checkTwoTabs(host, roomUrl) {
  // Mesmo perfil e mesma sessão do anfitrião. Só uma aba pode definir o relógio.
  await host.page.waitForFunction(() => window.__ytPlayers.at(-1).playing);
  await click(host, 'wtLiveAutoBtn');
  await host.page.waitForSelector('#wtLiveAutoBtn.is-on', { state: 'attached' });
  await sleep(2000);
  const second = await host.context.newPage();
  await second.goto(roomUrl, { waitUntil: 'domcontentloaded' });
  await second.waitForFunction(playerReady);
  await second.waitForSelector('#wtLiveAutoBtn.is-on', { state: 'attached' });
  await second.waitForFunction(() => window.__ytPlayers.at(-1).playing);
  assert.equal(await second.evaluate(() => window.__cineWatchTogetherLive().clockLeader), false);
  const sample = page => page.evaluate(() => {
    const p = window.__ytPlayers.at(-1);
    return { time: p.getCurrentTime(), seeks: p.seeks || 0, players: window.__ytPlayers.length };
  });
  const initial = await sample(host.page);
  await second.evaluate(() => { window.__ytPlayers.at(-1).p0 -= 6; });
  await sleep(8500);
  const [a, b] = await Promise.all([sample(host.page), sample(second)]);
  report.metrics.gapSec = Math.abs(a.time - b.time);
  assert.ok(report.metrics.gapSec < 0.5, 'a segunda aba deve recuperar 6 s de atraso');
  assert.equal(a.seeks, initial.seeks);
  assert.equal(b.seeks, 1);
  await sleep(6500);
  for (const [page, before] of [[host.page, a], [second, b]]) {
    const after = await sample(page);
    assert.equal(after.players, 1);
    assert.equal(after.seeks, before.seeks, 'sem novos saltos em sincronia');
    assert.ok(after.time > before.time + 6);
  }
  await host.page.close();
  await second.waitForFunction(() => window.__cineWatchTogetherLive().clockLeader, {}, { timeout: 6000 });
}

try {
  const host = await newBot(1);
  await host.page.goto(new URL('/lives', base).href, { waitUntil: 'domcontentloaded' });
  await host.page.waitForSelector('#wtUrlInput', { state: 'visible', timeout: 30_000 });
  await host.page.fill('#wtUrlInput', LIVE_URL);
  await host.page.click('#wtSubmitBtn');
  await host.page.waitForURL(/\/assistir-junto\/WT-[A-Z0-9-]+/i, { timeout: 30_000 });
  await host.page.waitForFunction(playerReady, {}, { timeout: 30_000 });
  await host.page.waitForFunction(() => document.getElementById('watchTogetherView')?.classList.contains('wt-live-room'), {}, { timeout: 10_000 });
  await host.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const roomUrl = host.page.url();
  log('Sala de live criada · ' + provider + ' · ' + new URL(roomUrl).pathname);

  assert.equal(await visible(host, 'wtLiveSyncBtn'), true, 'anfitrião vê "Sincronizar live"');
  assert.equal(await visible(host, 'wtLiveAutoBtn'), true, 'anfitrião vê "Tempo real"');

  if (count === 2) await checkTwoTabs(host, roomUrl);
  else await checkGroup(host);
} catch (error) {
  log('Cenário: ' + error.message, true);
} finally {
  console.log('Métricas', JSON.stringify(report.metrics));
  const dir = new URL('./reports/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const file = new URL('live-' + provider + '-' + report.startedAt.replace(/[:.]/g, '-') + '.json', dir);
  await writeFile(file, JSON.stringify(report, null, 1));
  console.log(report.failures.length ? 'FALHOU' : 'PASSOU', file.pathname);
  await browser.close();
  process.exitCode = report.failures.length ? 1 : 0;
}

async function checkGroup(host) {
  // Convite rotativo: o anfitrião pede um código novo pela API do próprio cliente
  const inviteUrl = await host.page.evaluate(async () => {
    document.getElementById('wtCopyInviteBtn').click();
    await new Promise(r => setTimeout(r, 800));
    const input = document.getElementById('wtShareUrlInput');
    return input ? input.value : location.href;
  });
  log('Convite: ' + inviteUrl.replace(/convite=[^&]+/, 'convite=…'));

  const guests = [];
  for (let i = 2; i <= count - 1; i += 1) guests.push(await newBot(i));
  // Entram em levas de 5 (como pessoas chegando)
  for (let i = 0; i < guests.length; i += 5) await Promise.all(guests.slice(i, i + 5).map(b => joinAsGuest(b, inviteUrl)));
  await host.page.waitForFunction(n => parseInt(document.getElementById('wtParticipantsCount')?.textContent, 10) === n,
    count - 1, { timeout: 30_000 }).catch(() => log('contador do anfitrião não chegou a ' + (count - 1), true));
  log(`${count - 1} pessoas na sala`);

  const g = guests[0];
  report.metrics.guestUi = { syncBtnVisible: await visible(g, 'wtLiveSyncBtn'), autoBtnVisible: await visible(g, 'wtLiveAutoBtn'),
    autoBtnDisabled: await g.page.evaluate(() => document.getElementById('wtLiveAutoBtn').disabled) };
  if (report.metrics.guestUi.syncBtnVisible) log('convidado sem controle vê o botão de sincronizar', true);
  if (!report.metrics.guestUi.autoBtnVisible || !report.metrics.guestUi.autoBtnDisabled) log('convidado deveria ver o estado do tempo real (desabilitado)', true);

  await sleep(2500);
  if (provider === 'youtube') {
    const before = await ytSpread();
    log(`Antes de sincronizar: diferença entre o mais adiantado e o mais atrasado ${before.spread.toFixed(2)} s`);
    report.metrics.beforeSpreadSec = before.spread;
    await click(host, 'wtLiveSyncBtn');
    log('Anfitrião · Sincronizar live');
    await sleep(3500);
    const after = await ytSpread();
    log(`Depois de sincronizar: diferença ${after.spread.toFixed(3)} s`);
    report.metrics.afterSyncSpreadSec = after.spread;
    if (after.spread > 0.5) log('YouTube: sala não ficou a menos de 0,5 s depois do botão', true);

    await click(host, 'wtLiveAutoBtn');
    await host.page.waitForFunction(() => document.getElementById('wtLiveAutoBtn').classList.contains('is-on'), {}, { timeout: 8000 });
    await g.page.waitForFunction(() => document.getElementById('wtLiveAutoBtn').classList.contains('is-on'), {}, { timeout: 8000 });
    log('Anfitrião · Tempo real ligado (convidado vê "ligado")');
    await sleep(3000);
    // 5 convidados travam/voltam 6 s
    const stalled = guests.slice(0, 5);
    await Promise.all(stalled.map(b => b.page.evaluate(() => { const p = window.__ytPlayers.at(-1); p.seekTo(p.getCurrentTime() - 6); })));
    log('5 convidados ficaram 6 s atrasados');
    const t0 = Date.now();
    let s;
    do { await sleep(500); s = await ytSpread(); } while (s.spread > 0.5 && Date.now() - t0 < 12_000);
    log(`Tempo real: voltaram em ${Date.now() - t0} ms · diferença ${s.spread.toFixed(3)} s`);
    report.metrics.autoRecoverGuestsMs = Date.now() - t0;
    if (s.spread > 0.5) log('Tempo real não realinhou os convidados', true);

    // O anfitrião trava 4 s: a sala inteira acompanha o anfitrião
    await host.page.evaluate(() => { const p = window.__ytPlayers.at(-1); p.seekTo(p.getCurrentTime() - 4); });
    log('Anfitrião ficou 4 s atrasado');
    const t1 = Date.now();
    do { await sleep(500); s = await ytSpread(); } while (s.spread > 0.5 && Date.now() - t1 < 15_000);
    log(`Tempo real: sala acompanhou o anfitrião em ${Date.now() - t1} ms · diferença ${s.spread.toFixed(3)} s`);
    report.metrics.autoFollowHostMs = Date.now() - t1;
    if (s.spread > 0.5) log('Tempo real não seguiu o anfitrião', true);

    // Entrada tardia já cai no ponto do anfitrião
    const late = await newBot(count);
    await joinAsGuest(late, inviteUrl);
    const t2 = Date.now();
    do { await sleep(500); s = await ytSpread(); } while (s.spread > 0.5 && Date.now() - t2 < 12_000);
    log(`Entrada tardia: alinhada em ${Date.now() - t2} ms depois de entrar · diferença ${s.spread.toFixed(3)} s`);
    report.metrics.lateJoinAlignMs = Date.now() - t2;
    if (s.spread > 0.5) log('Entrada tardia não alinhou', true);

    // Estável por 20 s: sem seeks desnecessários
    const seeksBefore = (await positions()).reduce((a, r) => a + (r ? r.seeks : 0), 0);
    let worst = 0;
    for (let i = 0; i < 20; i += 1) { await sleep(1000); worst = Math.max(worst, (await ytSpread()).spread); }
    const seeksAfter = (await positions()).reduce((a, r) => a + (r ? r.seeks : 0), 0);
    log(`Regime estável 20 s: pior diferença ${worst.toFixed(3)} s · seeks extras ${seeksAfter - seeksBefore}`);
    report.metrics.steadyWorstSpreadSec = worst;
    report.metrics.steadyExtraSeeks = seeksAfter - seeksBefore;
    if (worst > 0.5) log('regime estável acima de 0,5 s', true);
    if (seeksAfter - seeksBefore > 0) log('seeks desnecessários em regime estável', true);
  } else {
    const loadsBefore = await embedLoads();
    const firstLoads = loadsBefore.map(r => r.loads[0]);
    log(`Antes: players carregados com ${((Math.max(...firstLoads) - Math.min(...firstLoads)) / 1000).toFixed(1)} s de diferença (cada um entrou numa hora)`);
    let since = Date.now();
    await click(host, 'wtLiveSyncBtn');
    log('Anfitrião · Sincronizar live');
    await measureEmbedSync(`Sincronizar live (${bots.size} pessoas)`, since);

    // Clique duplo rápido não recarrega duas vezes
    await sleep(3000);
    since = Date.now();
    await click(host, 'wtLiveSyncBtn');
    await sleep(300);
    await click(host, 'wtLiveSyncBtn');
    await measureEmbedSync('Clique duplo', since);
    await sleep(2500);
    const extra = (await embedLoads()).map(r => r.loads.filter(t => t > since).length);
    if (Math.max(...extra) > 1) log('clique duplo recarregou duas vezes', true);

    await sleep(1500);
    await click(host, 'wtLiveAutoBtn');
    await g.page.waitForFunction(() => document.getElementById('wtLiveAutoBtn').classList.contains('is-on'), {}, { timeout: 8000 });
    log('Anfitrião · Tempo real ligado');
    await sleep(4000);
    // Uma entrada tardia não deve interromper os players já abertos.
    since = Date.now();
    const late = await newBot(count);
    await joinAsGuest(late, inviteUrl);
    await sleep(7000);
    for (const item of await embedLoads()) {
      if (item.id !== count) assert.ok(item.loads.every(t => t < since));
    }
  }
}
