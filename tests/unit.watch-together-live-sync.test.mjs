import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  WatchTogetherManager,
  buildNormalizedRoomMedia,
  LIVE_SYNC_LEAD_MS,
  LIVE_SYNC_MIN_INTERVAL_MS
} from '../src/shared/watch-together-engine.mjs';
import { parseAndValidateExternalUrl, verifyExternalMediaEmbed } from '../src/shared/watch-together-providers.mjs';

const noNetwork = async () => {
  throw new Error('network disabled in test');
};

async function liveMedia(url) {
  const parsed = parseAndValidateExternalUrl(url);
  assert.equal(parsed.ok, true, url);
  const verified = await verifyExternalMediaEmbed(parsed, noNetwork);
  assert.equal(verified.ok, true, url);
  return buildNormalizedRoomMedia(verified.media);
}

const vodMedia = {
  provider: 'youtube',
  providerLabel: 'YouTube',
  videoId: 'M7lc1UVf-VE',
  canonicalUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  embedUrl: 'https://www.youtube.com/embed/M7lc1UVf-VE',
  title: 'Teste',
  author: 'YouTube',
  durationSec: 600
};

function setup(media, guests = 1) {
  const mgr = new WatchTogetherManager();
  const created = mgr.createRoom({ hostName: 'Cley', media });
  const host = { participantId: created.participantId, participantToken: created.participantToken };
  const others = [];
  for (let i = 0; i < guests; i += 1) {
    const g = mgr.joinRoom(created.roomId, { name: `Convidado ${i + 1}`, inviteCode: created.inviteCode });
    assert.equal(g.ok, true);
    others.push({ participantId: g.participantId, participantToken: g.participantToken });
  }
  return { mgr, roomId: created.roomId, host, guests: others, room: mgr.rooms.get(created.roomId) };
}

let eventSeq = 0;
const cmd = (mgr, roomId, who, action, extra = {}) =>
  mgr.applyCommand(roomId, { action, ...who, eventId: `e${++eventSeq}`, ...extra });

test('Twitch: anfitrião sincroniza a live e todos recebem o mesmo instante de aplicação', async () => {
  const { mgr, roomId, host, room } = setup(await liveMedia('https://www.twitch.tv/gaules'), 19);
  assert.equal(room.participants.size, 20);
  const initial = mgr.getRoom(roomId) && mgr.serializeRoomState(room);
  assert.deepEqual(
    { seq: initial.liveSync.seq, auto: initial.liveSync.auto, anchorSec: initial.liveSync.anchorSec },
    { seq: 0, auto: false, anchorSec: null }
  );

  const before = Date.now();
  const res = cmd(mgr, roomId, host, 'live_sync');
  assert.equal(res.ok, true);
  assert.equal(res.state.liveSync.seq, 1);
  assert.ok(res.state.liveSync.applyAtMs >= before + LIVE_SYNC_LEAD_MS);
  assert.equal(res.state.liveSync.anchorSec, null, 'Twitch não tem tempo: todos recarregam no ponto ao vivo');
  assert.equal(res.state.liveSync.by, 'Cley');
  assert.ok(room.messages.some((m) => m.text === '🔴 Cley sincronizou a live para todos.'));

  // Clique duplo não dispara duas recargas seguidas
  const again = cmd(mgr, roomId, host, 'live_sync');
  assert.equal(again.unchanged, true);
  assert.equal(again.state.liveSync.seq, 1);

  // Depois do intervalo mínimo pode sincronizar de novo
  room.liveSync.applyAtMs -= LIVE_SYNC_MIN_INTERVAL_MS + 10;
  assert.equal(cmd(mgr, roomId, host, 'live_sync').state.liveSync.seq, 2);
});

test('só quem controla a sala sincroniza; com "todos controlam" o convidado também pode', async () => {
  const { mgr, roomId, host, guests } = setup(await liveMedia('https://kick.com/casimiro'), 2);
  const denied = cmd(mgr, roomId, guests[0], 'live_sync');
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'HOST_ONLY');
  const deniedMode = cmd(mgr, roomId, guests[0], 'live_sync_mode', { auto: true });
  assert.equal(deniedMode.ok, false);

  cmd(mgr, roomId, host, 'set_control_mode', { controlMode: 'everyone' });
  const ok = cmd(mgr, roomId, guests[0], 'live_sync');
  assert.equal(ok.ok, true);
  assert.equal(ok.state.liveSync.by, 'Convidado 1');
});

test('sincronia de live é recusada em sala de vídeo comum', () => {
  const { mgr, roomId, host } = setup(vodMedia, 1);
  const res = cmd(mgr, roomId, host, 'live_sync');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NOT_LIVE');
});

test('YouTube ao vivo: posição do anfitrião vira âncora e o modo tempo real acompanha a deriva', async () => {
  const { mgr, roomId, host, guests, room } = setup(await liveMedia('https://www.youtube.com/live/M7lc1UVf-VE'), 3);
  assert.equal(room.media.capabilities.live, true);

  const sync = cmd(mgr, roomId, host, 'live_sync', { liveTime: 1234.5 });
  assert.equal(sync.state.liveSync.anchorSec, 1234.5);

  const on = cmd(mgr, roomId, host, 'live_sync_mode', { auto: true, liveTime: 1240 });
  assert.equal(on.ok, true);
  assert.equal(on.state.liveSync.auto, true);
  assert.equal(on.state.liveSync.seq, 2, 'ligar o tempo real já sincroniza todos');
  assert.ok(room.messages.some((m) => m.text.includes('ligou a live em tempo real')));

  // Heartbeat do anfitrião dentro da previsão: nada muda, nada é transmitido
  const steady = cmd(mgr, roomId, host, 'heartbeat', { liveTime: room.liveSync.anchorSec + 0.2 });
  assert.equal(steady.heartbeat, true);

  // Anfitrião travou 3 s: a âncora é corrigida e a sala recebe o estado novo
  const v = room.version;
  const drift = cmd(mgr, roomId, host, 'heartbeat', { liveTime: room.liveSync.anchorSec - 3 });
  assert.equal(drift.heartbeat, false);
  assert.equal(drift.clockCorrected, true);
  assert.ok(room.version > v);

  // Heartbeat de convidado nunca mexe na âncora
  const anchor = room.liveSync.anchorSec;
  cmd(mgr, roomId, guests[0], 'heartbeat', { liveTime: 99999 });
  assert.equal(room.liveSync.anchorSec, anchor);

  const off = cmd(mgr, roomId, host, 'live_sync_mode', { auto: false });
  assert.equal(off.state.liveSync.auto, false);
  assert.equal(off.state.liveSync.seq, 2, 'desligar não recarrega ninguém');
});

test('âncora do YouTube some ao trocar de live', async () => {
  const { mgr, roomId, host, room } = setup(await liveMedia('https://www.youtube.com/live/M7lc1UVf-VE'), 1);
  cmd(mgr, roomId, host, 'live_sync', { liveTime: 500 });
  assert.equal(mgr.serializeRoomState(room).liveSync.anchorSec, 500);
  room.media = await liveMedia('https://www.youtube.com/live/dQw4w9WgXcQ');
  assert.equal(mgr.serializeRoomState(room).liveSync.anchorSec, null);
});

test('estado da sincronia sobrevive à persistência do Durable Object', async () => {
  const { mgr, roomId, host } = setup(await liveMedia('https://www.twitch.tv/gaules'), 1);
  cmd(mgr, roomId, host, 'live_sync_mode', { auto: true });
  const record = JSON.parse(JSON.stringify(mgr.exportRoomRecord(roomId)));
  const restored = new WatchTogetherManager();
  restored.importRoomRecord(record);
  const state = restored.serializeRoomState(restored.rooms.get(roomId));
  assert.equal(state.liveSync.auto, true);
  assert.equal(state.liveSync.seq, 1);
});

test('cliente: botões de sincronia só em sala de live e Twitch/Kick recarregam juntos', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/watch-together.css', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');
  assert.match(html, /id="wtLiveSyncBtn"[^>]*wt-live-only|wt-live-only[^>]*id="wtLiveSyncBtn"/);
  assert.match(html, /id="wtLiveAutoBtn"/);
  assert.match(css, /\.wt-view:not\(\.wt-live-room\) \.wt-live-only/);
  assert.match(js, /resyncLive\(\)/);
  assert.match(js, /sendRoomCommand\('live_sync'/);
  assert.match(js, /sendRoomCommand\('live_sync_mode'/);
});

test('Tempo real: ignora oscilações isoladas, confirma atraso e respeita o intervalo entre saltos', () => {
  const js = fs.readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');
  const constants = js.slice(js.indexOf('const LIVE_AUTO_TICK_MS'), js.indexOf('function isLiveState'));
  const correction = js.slice(js.indexOf('const LIVE_CLOCK_RATE_BAND_SEC'), js.indexOf('function liveAutoTick'));
  const seeks = [];
  const adapter = {
    provider: 'youtube',
    getCurrentTime: () => 100,
    getPlaybackState: () => 'playing',
    seek: goal => seeks.push(goal)
  };
  const correct = vm.runInNewContext(constants + correction + 'correctLiveClockDrift', { adapter });
  correct(106, 10000);
  correct(100.1, 12000);
  correct(95, 14000);
  correct(106, 16000);
  assert.deepEqual(seeks, []);
  correct(107, 18000);
  correct(108, 20000);
  correct(109, 22000);
  assert.deepEqual(seeks, [107]);
  correct(100.2, 24000);
  assert.deepEqual(seeks, [107]);
});
