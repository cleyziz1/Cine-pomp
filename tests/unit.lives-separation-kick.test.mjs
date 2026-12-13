import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WatchTogetherManager, buildNormalizedRoomMedia } from '../src/shared/watch-together-engine.mjs';
import { parseAndValidateExternalUrl, verifyExternalMediaEmbed } from '../src/shared/watch-together-providers.mjs';
import { fetchKickPlaylist, parseKickMasterUrl, parseKickVariantUrl } from '../src/shared/kick-live.mjs';

const noNetwork = async () => {
  throw new Error('network disabled in test');
};

async function media(url) {
  const parsed = parseAndValidateExternalUrl(url);
  assert.equal(parsed.ok, true, url);
  const verified = await verifyExternalMediaEmbed(parsed, noNetwork);
  if (verified.ok) return buildNormalizedRoomMedia(verified.media);
  return buildNormalizedRoomMedia(parsed);
}

const video = {
  provider: 'youtube',
  providerLabel: 'YouTube',
  videoId: 'M7lc1UVf-VE',
  canonicalUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  embedUrl: 'https://www.youtube.com/embed/M7lc1UVf-VE',
  title: 'Vídeo',
  author: 'YouTube',
  durationSec: 600
};

function host(created) {
  return { participantId: created.participantId, participantToken: created.participantToken };
}

test('Lives: sala de live só aceita live, não tem fila e mantém o tipo no estado', async () => {
  const mgr = new WatchTogetherManager();
  const kick = await media('https://kick.com/sheviii2k');
  const created = mgr.createRoom({ hostName: 'Cley', media: kick, roomKind: 'live' });
  assert.equal(created.ok, true);
  assert.equal(created.state.roomKind, 'live');
  const h = host(created);

  // Fila não existe em sala de live (nem resolvendo o link)
  const queued = await mgr.applyRoomCommand(created.roomId, { action: 'queue_add', url: 'https://youtu.be/M7lc1UVf-VE', eventId: 'q1', ...h });
  assert.equal(queued.ok, false);
  assert.equal(queued.code, 'LIVE_ROOM_NO_QUEUE');

  // Trocar para um vídeo comum é recusado
  const toVideo = mgr.applyCommand(created.roomId, { action: 'change_video', media: video, ...h });
  assert.equal(toVideo.ok, false);
  assert.equal(toVideo.code, 'LIVE_ROOM_ONLY');

  // Trocar para outra live funciona ("Reproduzir agora")
  const twitch = await media('https://www.twitch.tv/gabrio');
  const toLive = mgr.applyCommand(created.roomId, { action: 'change_video', media: twitch, ...h });
  assert.equal(toLive.ok, true);
  assert.equal(toLive.state.media.provider, 'twitch');
  assert.equal(toLive.state.roomKind, 'live');
  assert.match(toLive.state.messages.at(-1).text, /trocou para a live/);
});

test('Outros conteúdos: sala de vídeos não aceita live da Twitch/Kick e aba Lives não cria sala de vídeo', async () => {
  const mgr = new WatchTogetherManager();
  const created = mgr.createRoom({ hostName: 'Cley', media: video, roomKind: 'video' });
  assert.equal(created.state.roomKind, 'video');
  const kick = await media('https://kick.com/sheviii2k');
  const res = mgr.applyCommand(created.roomId, { action: 'change_video', media: kick, ...host(created) });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'VIDEO_ROOM_ONLY');

  const liveInVideoTab = mgr.createRoom({ hostName: 'Cley', media: kick, roomKind: 'video' });
  assert.equal(liveInVideoTab.ok, false);
  assert.equal(liveInVideoTab.code, 'VIDEO_ROOM_ONLY');

  const videoInLivesTab = mgr.createRoom({ hostName: 'Cley', media: video, roomKind: 'live' });
  assert.equal(videoInLivesTab.ok, false);
  assert.equal(videoInLivesTab.code, 'LIVE_ROOM_ONLY');

  // Sem roomKind (clientes antigos): deduz pelo conteúdo
  const legacy = mgr.createRoom({ hostName: 'Cley', media: kick });
  assert.equal(legacy.state.roomKind, 'live');
});

test('Kick: anfitrião com relógio absoluto vira âncora precisa no tempo real', async () => {
  const mgr = new WatchTogetherManager();
  const kick = await media('https://kick.com/sheviii2k');
  const created = mgr.createRoom({ hostName: 'Cley', media: kick, roomKind: 'live' });
  const h = host(created);
  const t0 = 1797092502.5;
  const on = mgr.applyCommand(created.roomId, { action: 'live_sync_mode', auto: true, liveTime: t0, ...h });
  assert.equal(on.ok, true);
  assert.equal(on.state.liveSync.anchorSec, t0);
  // Desvio de 0,5 s do anfitrião (> 0,3 s) é repassado
  const hb = mgr.applyCommand(created.roomId, { action: 'heartbeat', liveTime: t0 + 0.5, ...h });
  assert.equal(hb.ok, true);
  assert.ok(Math.abs(hb.state.liveSync.anchorSec - (t0 + 0.5)) < 0.01);
});

test('Kick: proxy só aceita playlists da Amazon IVS e devolve URLs absolutas', async () => {
  const master = 'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/us-west-2.196233775518.channel.f09CsGsW7P6W.m3u8?token=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzM4NCJ9.abc.def';
  assert.ok(parseKickMasterUrl(master));
  for (const bad of [
    'http://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/x.channel.m3u8?token=abcdefghijklmnopqrstuvwxyz',
    'https://evil.example.com/api/video/v1/us-west-2.1.channel.abc.m3u8?token=abcdefghijklmnopqrstuvwxyz',
    'https://fa723fc1b171.us-west-2.playback.live-video.net.evil.com/api/video/v1/a.m3u8?token=abcdefghijklmnopqrstuvwxyz',
    'https://user:pw@fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/us-west-2.1.channel.abc.m3u8?token=abcdefghijklmnopqrstuvwxyz',
    'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/us-west-2.1.channel.abc.m3u8'
  ]) {
    assert.equal(parseKickMasterUrl(bad), null, bad);
  }
  assert.ok(parseKickVariantUrl('https://fa723fc1b171.sae12.playlist.live-video.net/v1/playlist/CpcG5VIC93UPxpfumT50WmTPliv.m3u8'));
  assert.equal(parseKickVariantUrl('https://example.com/v1/playlist/CpcG5VIC93UPxpfumT50WmTPliv.m3u8'), null);

  let requested = '';
  const fakeFetch = async (u) => {
    requested = u;
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhttps://fa723fc1b171.sae12.playlist.live-video.net/v1/playlist/abc.m3u8\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI="sub/x.m3u8"\nrel/low.m3u8\n', { status: 200 });
  };
  const ok = await fetchKickPlaylist(master, 'master', fakeFetch);
  assert.equal(ok.ok, true);
  assert.equal(requested, master);
  assert.match(ok.body, /\nhttps:\/\/fa723fc1b171\.us-west-2\.playback\.live-video\.net\/api\/video\/v1\/rel\/low\.m3u8/);
  assert.match(ok.body, /URI="https:\/\/fa723fc1b171\.us-west-2\.playback\.live-video\.net\/api\/video\/v1\/sub\/x\.m3u8"/);

  const denied = await fetchKickPlaylist('https://evil.example.com/x.m3u8', 'master', fakeFetch);
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 400);
  const notHls = await fetchKickPlaylist(master, 'master', async () => new Response('<html>', { status: 200 }));
  assert.equal(notHls.ok, false);
  const gone = await fetchKickPlaylist(master, 'master', async () => new Response('', { status: 404 }));
  assert.equal(gone.status, 404);
});

test('Front: aba Lives sem fila, Kick com player próprio e CSP do player JS da Twitch', () => {
  const wt = fs.readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/watch-together.css', import.meta.url), 'utf8');
  const vercel = fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  assert.match(wt, /class KickHlsAdapter extends LiveEmbedAdapter/);
  assert.match(wt, /class TwitchLiveAdapter extends LiveEmbedAdapter/);
  assert.match(wt, /roomKind: entryMode === 'lives' \? 'live' : 'video'/);
  assert.match(wt, /parkedRoomBySection/);
  assert.match(html, /id="wtLiveQualityBtn"/);
  assert.match(css, /\.wt-view\.wt-live-room #wtQueuePanel/);
  assert.match(vercel, /script-src[^"]*https:\/\/player\.twitch\.tv/);
});
