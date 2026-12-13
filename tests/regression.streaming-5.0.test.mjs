import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  SUPPORTED_EXTERNAL_PROVIDERS,
  parseAndValidateExternalUrl,
  verifyExternalMediaEmbed
} from '../src/shared/watch-together-providers.mjs';

import {
  SESSION_STATES,
  WatchTogetherManager,
  computeExpectedPlaybackPosition,
  generateWatchTogetherRoomId
} from '../src/shared/watch-together-engine.mjs';

import { isAllowedCorsOrigin } from '../src/shared/media-utils.mjs';
import { auditSingleMovieRecord } from '../src/shared/audiovisual-audit.mjs';
import worker, { WatchTogetherRoomDO } from '../src/worker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeMedia(overrides = {}) {
  return {
    provider: 'youtube',
    providerLabel: 'YouTube',
    videoId: 'M7lc1UVf-VE',
    canonicalUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
    embedUrl: 'https://www.youtube.com/embed/M7lc1UVf-VE',
    title: 'YouTube Developers Live',
    author: 'YouTube',
    thumbnailUrl: 'https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg',
    durationSec: 1360,
    capabilities: SUPPORTED_EXTERNAL_PROVIDERS.youtube.capabilities,
    ...overrides
  };
}

// ============================================================================
// 1. PAUSE STATE MACHINE & STALE-PLAY PROTECTION (PRIORIDADE MÁXIMA)
// ============================================================================

test('Streaming 5.0: pause stays strictly PAUSED across seek, heartbeats, late joiners, and stale play events', () => {
  const mgr = new WatchTogetherManager();
  const created = mgr.createRoom({
    hostName: 'Anfitrião',
    media: makeMedia(),
    controlMode: 'host_only'
  });
  assert.equal(created.ok, true);
  const { roomId, participantId: hostId, participantToken: hostToken } = created;

  // Host plays -> version 2
  const played = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'play',
    currentTime: 42,
    durationSec: 1360
  });
  assert.equal(played.ok, true);
  assert.equal(played.state.sessionState, SESSION_STATES.PLAYING);
  assert.equal(played.state.playback.status, 'playing');
  const playingVersion = played.state.version;

  // Host pauses -> version 3 (lastPauseVersion = 3)
  const paused = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'pause',
    currentTime: 55.5,
    durationSec: 1360
  });
  assert.equal(paused.ok, true);
  assert.equal(paused.state.sessionState, SESSION_STATES.PAUSED);
  assert.equal(paused.state.playback.status, 'paused');
  assert.equal(paused.state.lastPauseVersion, paused.state.version);

  // Delayed/stale play event with baseVersion < lastPauseVersion MUST BE IGNORED
  const stalePlay = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'play',
    baseVersion: playingVersion,
    currentTime: 56
  });
  assert.equal(stalePlay.ok, true);
  assert.equal(stalePlay.staleIgnored, true);
  assert.equal(stalePlay.state.playback.status, 'paused');
  assert.equal(stalePlay.state.sessionState, SESSION_STATES.PAUSED);

  // Seek while paused MUST strictly preserve PAUSED (never auto-resume!)
  const seekWhilePaused = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'seek',
    currentTime: 120
  });
  assert.equal(seekWhilePaused.ok, true);
  assert.equal(seekWhilePaused.state.playback.status, 'paused');
  assert.equal(seekWhilePaused.state.sessionState, SESSION_STATES.PAUSED);
  assert.equal(seekWhilePaused.state.playback.basePositionSec, 120);

  // Heartbeat while paused preserves PAUSED
  const hb = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'heartbeat',
    durationSec: 1360
  });
  assert.equal(hb.ok, true);
  assert.equal(hb.heartbeat, true);
  assert.equal(hb.state.playback.status, 'paused');

  // Late joiner entering paused room receives PAUSED and frozen position even 90s later
  const joined = mgr.joinRoom(roomId, { inviteCode: mgr.currentInviteCode(roomId), name: 'Convidado', avatar: '🎧' });
  assert.equal(joined.ok, true);
  assert.equal(joined.state.playback.status, 'paused');
  assert.equal(joined.state.sessionState, SESSION_STATES.PAUSED);

  const pos90sLater = computeExpectedPlaybackPosition(
    joined.state.playback,
    joined.state.playback.serverTimestampMs + 90_000
  );
  assert.equal(pos90sLater, 120, 'Paused playback position must remain frozen after 90 seconds');

  // Explicit user resume with current version works normally
  const resumed = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'play',
    baseVersion: joined.state.version,
    currentTime: 120
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.staleIgnored, undefined);
  assert.equal(resumed.state.playback.status, 'playing');
  assert.equal(resumed.state.sessionState, SESSION_STATES.PLAYING);
});

// ============================================================================
// 2. CLOSE ROOM IDEMPOTENCY, PERMISSIONS & PERMANENT 410 INVALIDATION
// ============================================================================

test('Streaming 5.0: close_room is host-only, idempotent, persists CLOSED, and invalidates invites with 410', () => {
  const mgr = new WatchTogetherManager();
  const created = mgr.createRoom({ hostName: 'Host', media: makeMedia() });
  const guest = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'Guest' });

  // Non-host cannot close room
  const denied = mgr.applyCommand(created.roomId, {
    participantId: guest.participantId,
    participantToken: guest.participantToken,
    action: 'close_room'
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.equal(denied.code, 'HOST_ONLY');

  // Host closes room
  const closed = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'close_room'
  });
  assert.equal(closed.ok, true);
  assert.equal(closed.status, 200);
  assert.equal(closed.closed, true);
  assert.equal(closed.state.closed, true);
  assert.equal(closed.state.sessionState, SESSION_STATES.CLOSED);
  assert.equal(closed.state.playback.status, 'paused');

  // Repeat host close_room is idempotent (200 alreadyClosed: true)
  const retryClose = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'close_room'
  });
  assert.equal(retryClose.ok, true);
  assert.equal(retryClose.status, 200);
  assert.equal(retryClose.closed, true);
  assert.equal(retryClose.alreadyClosed, true);

  // New invite / join attempt returns 410 ROOM_CLOSED
  const lateJoin = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'Atrasado' });
  assert.equal(lateJoin.ok, false);
  assert.equal(lateJoin.status, 410);
  assert.equal(lateJoin.code, 'ROOM_CLOSED');

  // Further playback commands return 410 ROOM_CLOSED
  const playAfterClose = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'play',
    currentTime: 0
  });
  assert.equal(playAfterClose.ok, false);
  assert.equal(playAfterClose.status, 410);
  assert.equal(playAfterClose.code, 'ROOM_CLOSED');

  // Export/Import roundtrip preserves CLOSED state
  const exported = mgr.exportRoomRecord(created.roomId);
  const mgr2 = new WatchTogetherManager();
  mgr2.importRoomRecord(exported);
  const rehydratedJoin = mgr2.joinRoom(created.roomId, { inviteCode: mgr2.currentInviteCode(created.roomId), name: 'Outro' });
  assert.equal(rehydratedJoin.ok, false);
  assert.equal(rehydratedJoin.status, 410);
});

// ============================================================================
// 3. MULTIPLATFORM PROVIDERS, CAPABILITIES & SECURITY VALIDATION
// ============================================================================

test('Streaming 5.0: multiplatform provider parsing declares exact capabilities and blocks DRM/XSS/SSRF', async () => {
  // YouTube (full sync)
  const yt = parseAndValidateExternalUrl('https://youtu.be/M7lc1UVf-VE?t=30');
  assert.equal(yt.ok, true);
  assert.equal(yt.provider, 'youtube');
  assert.equal(yt.startSeconds, 30);
  assert.equal(yt.capabilities.syncLevel, 'full');
  assert.equal(yt.capabilities.pause, true);

  // Vimeo (full sync via official Player postMessage API)
  const vimeo = parseAndValidateExternalUrl('https://vimeo.com/76979871');
  assert.equal(vimeo.ok, true);
  assert.equal(vimeo.provider, 'vimeo');
  assert.equal(vimeo.videoId, '76979871');
  assert.equal(vimeo.embedUrl.startsWith('https://player.vimeo.com/video/76979871'), true);
  assert.equal(vimeo.capabilities.syncLevel, 'full');
  assert.equal(vimeo.capabilities.events, true);

  // Dailymotion (embed_only with honest limitation notice)
  const dm = parseAndValidateExternalUrl('https://www.dailymotion.com/video/x8abcde');
  assert.equal(dm.ok, true);
  assert.equal(dm.provider, 'dailymotion');
  assert.equal(dm.videoId, 'x8abcde');
  assert.equal(dm.capabilities.syncLevel, 'embed_only');
  assert.equal(dm.capabilities.sync, false);
  assert.ok(dm.capabilities.limitationNote);

  // Direct Authorized Media MP4 & HLS (full sync)
  const mp4 = parseAndValidateExternalUrl(
    'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4'
  );
  assert.equal(mp4.ok, true);
  assert.equal(mp4.provider, 'direct_media');
  assert.equal(mp4.contentType, 'video');
  assert.equal(mp4.capabilities.syncLevel, 'full');

  const hls = parseAndValidateExternalUrl('https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8');
  assert.equal(hls.ok, true);
  assert.equal(hls.provider, 'direct_media');
  assert.equal(hls.contentType, 'hls');

  // Verify direct_media resolves cleanly without oEmbed failure
  const verifiedMp4 = await verifyExternalMediaEmbed(mp4);
  assert.equal(verifiedMp4.ok, true);
  assert.equal(verifiedMp4.media.provider, 'direct_media');

  // DRM / non-embeddable hosts rejected with friendly PROVIDER_EMBED_RESTRICTED
  for (const drmUrl of [
    'https://www.crunchyroll.com/watch/G12345/demo',
    'https://www.netflix.com/watch/80057281',
    'https://www.primevideo.com/detail/0ABC',
    'https://www.disneyplus.com/video/123',
    'https://play.max.com/video/watch/123',
    'https://globoplay.globo.com/v/12345/'
  ]) {
    const res = parseAndValidateExternalUrl(drmUrl);
    assert.equal(res.ok, false, `Expected DRM URL to be rejected: ${drmUrl}`);
    assert.equal(res.code, 'PROVIDER_EMBED_RESTRICTED');
  }

  // XSS & insecure HTTP direct media blocked
  assert.equal(parseAndValidateExternalUrl('javascript:alert(1)').code, 'UNSAFE_SCHEME');
  assert.equal(parseAndValidateExternalUrl('http://example.com/video.mp4').ok, false);
  assert.equal(parseAndValidateExternalUrl('http://example.com/video.mp4').code, 'UNSUPPORTED_PROVIDER');

  // Private / localhost SSRF hosts blocked
  assert.equal(parseAndValidateExternalUrl('https://127.0.0.1/video.mp4').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(parseAndValidateExternalUrl('https://192.168.1.10/video.mp4').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(parseAndValidateExternalUrl('https://localhost:3000/video.mp4').code, 'PRIVATE_HOST_BLOCKED');
});

// ============================================================================
// 4. CLOUDFLARE DURABLE OBJECT SQLITE PERSISTENCE (WatchTogetherRoomDO)
// ============================================================================

test('Streaming 5.0: WatchTogetherRoomDO persists room state across cold restarts and closes globally', async () => {
  const sqliteStore = new Map();
  const mockState = {
    storage: {
      async get(key) {
        const val = sqliteStore.get(key);
        return val ? JSON.parse(JSON.stringify(val)) : undefined;
      },
      async put(key, val) {
        sqliteStore.set(key, JSON.parse(JSON.stringify(val)));
      }
    }
  };

  const roomId = generateWatchTogetherRoomId();

  // Instance #1 creates room, joins guest, pauses
  const do1 = new WatchTogetherRoomDO(mockState, {});
  const createRes = await do1.fetch(
    new Request('https://do.internal/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId, hostName: 'HostDO', media: makeMedia() })
    })
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.roomId, roomId);

  const joinRes = await do1.fetch(
    new Request('https://do.internal/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'GuestDO', inviteCode: created.inviteCode })
    })
  );
  assert.equal(joinRes.status, 200);
  const joined = await joinRes.json();
  assert.equal(joined.ok, true);
  assert.equal(joined.state.participants.length, 2);

  // Instance #2 (fresh cold start reading same SQLite storage!)
  const do2 = new WatchTogetherRoomDO(mockState, {});
  const stateRes = await do2.fetch(new Request('https://do.internal/state'));
  assert.equal(stateRes.status, 200);
  const stateJson = await stateRes.json();
  assert.equal(stateJson.ok, true);
  assert.equal(stateJson.state.roomId, roomId);
  assert.equal(stateJson.state.participants.length, 2);
  assert.equal(stateJson.state.playback.status, 'paused');

  // Close room on Instance #2
  const closeRes = await do2.fetch(
    new Request('https://do.internal/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participantId: created.participantId,
        participantToken: created.participantToken,
        action: 'close_room'
      })
    })
  );
  assert.equal(closeRes.status, 200);
  const closed = await closeRes.json();
  assert.equal(closed.ok, true);
  assert.equal(closed.closed, true);

  // Instance #3 (fresh cold start after closure) MUST reject new join with 410
  const do3 = new WatchTogetherRoomDO(mockState, {});
  const lateJoinRes = await do3.fetch(
    new Request('https://do.internal/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'LateGuest' })
    })
  );
  assert.equal(lateJoinRes.status, 410);
  const lateJoinJson = await lateJoinRes.json();
  assert.equal(lateJoinJson.code, 'ROOM_CLOSED');
});

test('Streaming 5.0: Worker routes requests through WATCH_TOGETHER_ROOMS Durable Object binding and exposes v5 health', async () => {
  const doMap = new Map();
  const mockEnv = {
    WATCH_TOGETHER_ROOMS: {
      idFromName(name) {
        return `id:${name}`;
      },
      get(id) {
        if (!doMap.has(id)) {
          const store = new Map();
          doMap.set(
            id,
            new WatchTogetherRoomDO(
              {
                storage: {
                  async get(k) {
                    return store.get(k);
                  },
                  async put(k, v) {
                    store.set(k, v);
                  }
                }
              },
              {}
            )
          );
        }
        return doMap.get(id);
      }
    }
  };

  const healthRes = await worker.fetch(new Request('https://cine-pomp.cz-santosf.workers.dev/api/health'), mockEnv);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.apiVersion, '5.0.0');
  assert.equal(health.capabilities.streaming5, true);
  assert.equal(health.capabilities.watchTogetherDurableObjects, true);
  assert.deepEqual(health.capabilities.multiProviderEmbed, ['youtube', 'vimeo', 'dailymotion', 'direct_media', 'twitch', 'kick']);

  // Create direct_media room via Worker -> routed to DO -> GET state succeeds via DO
  const createRes = await worker.fetch(
    new Request('https://cine-pomp.cz-santosf.workers.dev/api/watch-together/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://cine-pomp.vercel.app' },
      body: JSON.stringify({
        url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
        hostName: 'WorkerDOHost'
      })
    }),
    mockEnv
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.ok(created.roomId);

  const getRes = await worker.fetch(
    new Request(`https://cine-pomp.cz-santosf.workers.dev/api/watch-together/rooms/${created.roomId}`),
    mockEnv
  );
  assert.equal(getRes.status, 200);
  const stateData = await getRes.json();
  assert.equal(stateData.ok, true);
  assert.equal(stateData.state.roomId, created.roomId);
});

// ============================================================================
// 5. INFRASTRUCTURE, FRONTEND GUARDS & DOMAIN AUTOMATION SCRIPT
// ============================================================================

test('Streaming 5.0: wrangler.jsonc, vercel.json, watch-together.js and domain automation script match contracts', () => {
  const wranglerRaw = fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8');
  assert.match(wranglerRaw, /"WATCH_TOGETHER_ROOMS"/);
  assert.match(wranglerRaw, /"WatchTogetherRoomDO"/);
  assert.match(wranglerRaw, /"new_sqlite_classes":\s*\[\s*"WatchTogetherRoomDO"\s*\]/);

  const vercelRaw = fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8');
  assert.match(vercelRaw, /player\.vimeo\.com/);
  assert.match(vercelRaw, /geo\.dailymotion\.com/);
  assert.match(vercelRaw, /object-src 'none'/);

  const wtClient = fs.readFileSync(path.join(ROOT, 'public', 'watch-together.js'), 'utf8');
  assert.match(wtClient, /schedulePauseEnforcement/);
  assert.match(wtClient, /enforcePausedUntil/);
  assert.match(wtClient, /pendingLocalPauseUntil/);
  assert.match(wtClient, /finalizeClosedRoomUi/);
  assert.match(wtClient, /class VimeoPlayerAdapter/);
  assert.match(wtClient, /class DailymotionEmbedAdapter/);
  assert.match(wtClient, /class DirectMediaPlayerAdapter/);
  assert.match(wtClient, /visibilitychange/);

  // Domain automation script dry-run works cleanly without touching files
  const out = execFileSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'update-public-domains.mjs'), '--dry-run', '--json'],
    { encoding: 'utf8' }
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.mode, 'DRY_RUN');
  assert.ok(Array.isArray(parsed.auditedReferences) && parsed.auditedReferences.length >= 5);
  assert.ok(parsed.fileUpdates.every((u) => u.applied === false));
});

// ============================================================================
// 6. POMPEIA2GETHER 6.0 — REPEATED VIDEO SWITCH, SELF-HEALING & BRAND/UX SEPARATION
// ============================================================================

test('Pompeia2gether 6.0: repeated change_video preserves room, participants, invite, and self-heals on cold isolate without Sala não encontrada', () => {
  const mgr = new WatchTogetherManager();
  const created = mgr.createRoom({
    hostName: 'Anfitrião 6.0',
    media: makeMedia({ videoId: 'M7lc1UVf-VE', title: 'Vídeo 1' })
  });
  const guest = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'Convidado 6.0' });
  assert.equal(guest.ok, true);
  assert.equal(guest.state.participantCount, 2);

  // Switch #1: YouTube -> YouTube #2
  const sw1 = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'change_video',
    media: makeMedia({ videoId: 'aqz-KE-bpKQ', title: 'Big Buck Bunny 60fps' })
  });
  assert.equal(sw1.ok, true);
  assert.equal(sw1.state.roomId, created.roomId);
  assert.equal(sw1.state.media.videoId, 'aqz-KE-bpKQ');
  assert.equal(sw1.state.participantCount, 2);

  // Switch #2: Cold isolate simulation! Brand-new manager without room in memory,
  // receiving change_video with recoverySnapshot from active client session -> MUST NOT return 404!
  const coldMgr = new WatchTogetherManager();
  const sw2 = coldMgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'change_video',
    media: makeMedia({
      provider: 'vimeo',
      providerLabel: 'Vimeo',
      videoId: '76979871',
      title: 'The New Vimeo Player'
    }),
    recoverySnapshot: {
      roomId: created.roomId,
      hostId: created.participantId,
      hostName: 'Anfitrião 6.0',
      controlMode: 'host_only',
      version: sw1.state.version,
      lastPauseVersion: sw1.state.lastPauseVersion,
      media: sw1.state.media,
      playback: sw1.state.playback,
      participants: sw1.state.participants
    }
  });
  assert.equal(sw2.ok, true, 'change_video on cold isolate must self-heal from recoverySnapshot');
  assert.equal(sw2.state.roomId, created.roomId);
  assert.equal(sw2.state.media.provider, 'vimeo');
  assert.equal(sw2.state.media.videoId, '76979871');
  assert.equal(sw2.state.participantCount, 2);

  // Guest token re-binds seamlessly on the self-healed room and invite remains valid for a 3rd participant
  const guestChat = coldMgr.addChatMessage(created.roomId, {
    participantId: guest.participantId,
    participantToken: guest.participantToken,
    text: 'Recebi o novo vídeo!'
  });
  assert.equal(guestChat.ok, true);

  const guest3 = coldMgr.joinRoom(created.roomId, { inviteCode: coldMgr.currentInviteCode(created.roomId), name: 'Convidado 3' });
  assert.equal(guest3.ok, true);
  assert.equal(guest3.state.participantCount, 3);

  // Once explicitly closed, recoverySnapshot MUST NOT resurrect a closed room (410 ROOM_CLOSED)
  const closed = coldMgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'close_room'
  });
  assert.equal(closed.ok, true);
  coldMgr.rooms.delete(created.roomId); // even if evicted from rooms map, tombstone blocks resurrection
  const blockedResurrect = coldMgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'change_video',
    media: makeMedia(),
    recoverySnapshot: sw2.state
  });
  assert.equal(blockedResurrect.ok, false);
  assert.equal(blockedResurrect.status, 410);
});

test('Pompeia2gether 6.0: Pompeia visual identity, favicon/logo assets, experience separation, CORS domains, and 33% seek audit', () => {
  // 1. Visual identity assets exist
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'favicon.svg')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'assets', 'pompeia-logo.svg')), true);
  // PWA removido em 2026-11-24 (docs/DECISIONS.md): o manifesto não pode voltar a ser publicado.
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'manifest.webmanifest')), false);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'), /rel="manifest"/);

  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /<title>Pompeia — Streaming &amp; Sessões Sincronizadas<\/title>/);
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
  // 2026-12-12: o dono pediu o nome POMPEIA estilizado como logo, sem ícone ao lado,
  // e o wordmark grande centralizado no portal no lugar de "BEM-VINDO AO POMPEIA".
  assert.match(html, /<span class="brand-logo-wordmark">POMPEIA<\/span>/);
  assert.match(html, /class="portal-wordmark" role="img" aria-label="Pompeia"/);
  assert.doesNotMatch(html, /BEM-VINDO AO POMPEIA/);
  assert.match(html, /id="portalFilmsShowcase"/);
  assert.match(html, /id="portalLiveCarousel"/);
  assert.match(html, /id="wtBackToPortalBtn"/);

  // 2. Experience separation rules in portal.css and app.js
  const portalCss = fs.readFileSync(path.join(ROOT, 'public', 'portal.css'), 'utf8');
  assert.match(portalCss, /body\.experience-movies #navWatchTogetherBtn/);
  assert.match(portalCss, /body\.experience-watch-together #navCatalogBtn/);
  assert.match(portalCss, /body\.experience-watch-together \.topbar-search/);
  assert.match(portalCss, /body\.experience-watch-together \.room-pill/);
  // 2026-12-12: em "Outros conteúdos" a aba Lives some (e vice-versa); o botão
  // "Voltar ao portal" acompanha a coluna visível (entrada 780px, convidado 440px, sala 1620px).
  assert.match(portalCss, /body\.experience-watch-together:not\(\.wt-section-lives\) #navLivesBtn/);
  assert.match(portalCss, /body\.experience-watch-together\.wt-section-lives #navWatchTogetherBtn/);
  assert.match(portalCss, /\.wt-view\[data-wt-stage='room'\] \.wt-portal-return-row/);

  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /experience-watch-together/);
  assert.match(appJs, /experience-movies/);

  // 3. CORS supports pompeia2gether.vercel.app & api.pompeia2gether.workers.dev alongside current domains
  assert.equal(isAllowedCorsOrigin('https://pompeia2gether.vercel.app'), true);
  assert.equal(isAllowedCorsOrigin('https://api.pompeia2gether.workers.dev'), true);
  assert.equal(isAllowedCorsOrigin('https://pompeia2gether.workers.dev'), true);
  assert.equal(isAllowedCorsOrigin('https://cine-pomp.vercel.app'), true);

  // 4. Audiovisual audit tests 10%, 25%, 33%, 50%, 75%, 90% timeline seek checkpoints
  const audited = auditSingleMovieRecord(
    { driveFileId: '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN', title: 'Teste', duration: 6000 },
    {
      fileId: '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      size: 500_000_000,
      durationSec: 6000,
      primaryTrackCompat: true,
      audioCodecs: ['AAC']
    }
  );
  assert.deepEqual(
    audited.seekAudioCheckpoints.map((c) => c.pct),
    [10, 25, 33, 50, 75, 90]
  );
  assert.ok(audited.seekAudioCheckpoints.every((c) => c.audioOk === true));

  const auditedPartial = auditSingleMovieRecord(
    { driveFileId: '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN', title: 'Parcial', duration: 6000 },
    {
      fileId: '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      size: 500_000_000,
      durationSec: 6000,
      primaryTrackCompat: false,
      audioCodecs: ['AC-3']
    }
  );
  assert.equal(auditedPartial.seekAudioOk, false);
  assert.ok(auditedPartial.seekAudioCheckpoints.every((c) => c.audioOk === false));
});

// ============================================================================
// 7. POMPEIA2GETHER — INTELLIGENT PLAYLISTS & VIDEOS (ALL 12 SCENARIOS)
// ============================================================================

test('Pompeia2gether Playlists: automatic VIDEO vs PLAYLIST detection, 25-item sequence, mid-playlist join (12 of 25), anti-duplicate advance, pause hold, VIDEO<->PLAYLIST switching, and non-looping end', async () => {
  // 1. URL Detection: Single Video vs Pure Playlist vs watch?v=...&list=...&index=3 vs Private WL/LL
  const single = parseAndValidateExternalUrl('https://www.youtube.com/watch?v=M7lc1UVf-VE');
  assert.equal(single.ok, true);
  assert.equal(single.mediaKind, 'VIDEO');
  assert.equal(single.playlistId, '');

  const purePl = parseAndValidateExternalUrl('https://www.youtube.com/playlist?list=PL590L5WQmH8eYTXiTTjzo4YnK7vkCqZTI');
  assert.equal(purePl.ok, true);
  assert.equal(purePl.mediaKind, 'PLAYLIST');
  assert.equal(purePl.contentType, 'playlist');
  assert.equal(purePl.playlistId, 'PL590L5WQmH8eYTXiTTjzo4YnK7vkCqZTI');
  assert.equal(purePl.playlistIndex, 0);

  const watchWithPl = parseAndValidateExternalUrl(
    'https://www.youtube.com/watch?v=M7lc1UVf-VE&list=PL590L5WQmH8eYTXiTTjzo4YnK7vkCqZTI&index=3&t=45s'
  );
  assert.equal(watchWithPl.ok, true);
  assert.equal(watchWithPl.mediaKind, 'PLAYLIST', 'watch?v=...&list=... must prioritize PLAYLIST mode');
  assert.equal(watchWithPl.playlistId, 'PL590L5WQmH8eYTXiTTjzo4YnK7vkCqZTI');
  assert.equal(watchWithPl.playlistIndex, 2, '1-based URL index=3 maps to 0-based playlistIndex=2');
  assert.equal(watchWithPl.initialVideoId, 'M7lc1UVf-VE');
  assert.equal(watchWithPl.startSeconds, 45);

  const privateWl = parseAndValidateExternalUrl('https://www.youtube.com/playlist?list=WL');
  assert.equal(privateWl.ok, false);
  assert.equal(privateWl.code, 'PRIVATE_YOUTUBE_PLAYLIST');

  // Verify playlist oEmbed handling (200 OK & 404 PLAYLIST_NOT_FOUND)
  const verifiedPl = await verifyExternalMediaEmbed(purePl, async () => ({
    status: 200,
    ok: true,
    async json() {
      return {
        title: 'Músicas para assistir junto',
        author_name: 'Pompeia Music',
        thumbnail_url: 'https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg'
      };
    }
  }));
  assert.equal(verifiedPl.ok, true);
  assert.equal(verifiedPl.media.mediaKind, 'PLAYLIST');
  assert.equal(verifiedPl.media.playlistTitle, 'Músicas para assistir junto');

  const notFoundPl = await verifyExternalMediaEmbed(purePl, async () => ({ status: 404, ok: false }));
  assert.equal(notFoundPl.ok, false);
  assert.equal(notFoundPl.code, 'PLAYLIST_NOT_FOUND');

  // Scenario 1: Single video plays, ends, and stays stopped waiting for a new link
  const mgr = new WatchTogetherManager();
  const roomRes = mgr.createRoom({
    hostName: 'Host Playlist',
    media: makeMedia({ mediaKind: 'VIDEO', videoId: 'M7lc1UVf-VE', title: 'Vídeo Individual' })
  });
  const { roomId, participantId: hostId, participantToken: hostToken } = roomRes;

  mgr.applyCommand(roomId, { participantId: hostId, participantToken: hostToken, action: 'play', currentTime: 0 });
  const singleEnded = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'ended',
    currentTime: 600,
    durationSec: 600
  });
  assert.equal(singleEnded.ok, true);
  assert.equal(singleEnded.state.sessionState, SESSION_STATES.ENDED);
  assert.equal(singleEnded.state.playback.status, 'paused');
  assert.equal(singleEnded.state.playback.ended, true);

  // Scenario 10: Switch from Single Video -> 25-item Playlist (preserving same room!)
  const swToPl = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'change_video',
    media: verifiedPl.media
  });
  assert.equal(swToPl.ok, true);
  assert.equal(swToPl.state.roomId, roomId);
  assert.equal(swToPl.state.media.mediaKind, 'PLAYLIST');
  assert.equal(swToPl.state.media.playlistId, 'PL590L5WQmH8eYTXiTTjzo4YnK7vkCqZTI');
  assert.equal(swToPl.state.media.playlistTitle, 'Músicas para assistir junto');

  // Scenario 3 & 5: Populate 25-item playlist sequence & add participants
  const items25 = Array.from({ length: 25 }, (_, i) => ({
    index: i,
    videoId: `vid_${String(i + 1).padStart(7, '0')}`,
    title: `Música ${i + 1}`
  }));
  const metaSync = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_metadata',
    playlistItems: items25,
    playlistTotalItems: 25,
    videoId: items25[0].videoId,
    title: items25[0].title,
    durationSec: 210
  });
  assert.equal(metaSync.ok, true);
  assert.equal(metaSync.state.media.playlistTotalItems, 25);
  assert.equal(metaSync.state.media.playlistItems.length, 25);

  const guest1 = mgr.joinRoom(roomId, { inviteCode: mgr.currentInviteCode(roomId), name: 'Convidado 1' });
  assert.equal(guest1.ok, true);
  assert.equal(guest1.state.media.playlistTotalItems, 25);

  // Scenario 2 & 4: Start playback & auto-advance with anti-duplicate protection
  mgr.applyCommand(roomId, { participantId: hostId, participantToken: hostToken, action: 'play', currentTime: 0 });
  const adv1 = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_item_change',
    playlistIndex: 1,
    videoId: items25[1].videoId,
    title: items25[1].title,
    reason: 'auto_advance'
  });
  assert.equal(adv1.ok, true);
  assert.equal(adv1.state.media.playlistIndex, 1);
  assert.equal(adv1.state.media.title, 'Música 2');
  const vAfterAdv1 = adv1.state.version;

  // Duplicate auto_advance to the same index=1 MUST NOT bump version or desynchronize
  const dupAdv1 = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_item_change',
    playlistIndex: 1,
    videoId: items25[1].videoId,
    reason: 'auto_advance'
  });
  assert.equal(dupAdv1.ok, true);
  assert.equal(dupAdv1.duplicate, true);
  assert.equal(dupAdv1.state.version, vAfterAdv1);

  // Scenario 8: Manual jump to item 12 of 25 (0-based index 11) + Scenario 6: Late joiner enters mid-sequence (12 of 25)
  const jump12 = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_item_change',
    playlistIndex: 11,
    videoId: items25[11].videoId,
    title: items25[11].title,
    reason: 'manual_select',
    explicitUserAction: true
  });
  assert.equal(jump12.ok, true);
  assert.equal(jump12.state.media.playlistIndex, 11);
  assert.equal(jump12.state.media.title, 'Música 12');

  mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'seek',
    currentTime: 75,
    durationSec: 240
  });

  const lateGuest = mgr.joinRoom(roomId, { inviteCode: mgr.currentInviteCode(roomId), name: 'Convidado Meio da Playlist' });
  assert.equal(lateGuest.ok, true);
  assert.equal(lateGuest.state.media.mediaKind, 'PLAYLIST');
  assert.equal(lateGuest.state.media.playlistIndex, 11, 'Late joiner receives item 12 of 25 (index 11)');
  assert.equal(lateGuest.state.media.videoId, items25[11].videoId);
  assert.ok(lateGuest.state.playback.expectedPositionSec >= 75);

  // Scenario 7: Host pauses playlist -> stale auto-advance MUST NOT restart playback while paused
  const pausedPl = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'pause',
    currentTime: 80
  });
  assert.equal(pausedPl.ok, true);
  assert.equal(pausedPl.state.sessionState, SESSION_STATES.PAUSED);

  const staleAutoAdv = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_item_change',
    playlistIndex: 12,
    reason: 'auto_advance'
  });
  assert.equal(staleAutoAdv.ok, true);
  assert.equal(staleAutoAdv.staleIgnored, true);
  assert.equal(staleAutoAdv.state.media.playlistIndex, 11, 'Paused playlist must not auto-advance on its own');
  assert.equal(staleAutoAdv.state.playback.status, 'paused');

  // Scenario 6 (Error Handling): Unavailable item logged explicitly when skipped
  const skipUnavail = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_item_change',
    playlistIndex: 13,
    videoId: items25[13].videoId,
    title: items25[13].title,
    reason: 'skip_unavailable',
    unavailableIndex: 12,
    unavailableReason: 'vídeo privado',
    explicitUserAction: true
  });
  assert.equal(skipUnavail.ok, true);
  assert.equal(skipUnavail.state.media.playlistIndex, 13);
  assert.ok(
    skipUnavail.state.messages.some((m) => m.text.includes('Item 13 de 25 indisponível')),
    'Unavailable playlist item must be explicitly logged in room messages'
  );

  // Scenario 11: Playlist reaches the end (item 25 of 25 -> index 25) and stops without looping
  const endOfPl = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'playlist_item_change',
    playlistIndex: 25,
    reason: 'auto_advance'
  });
  assert.equal(endOfPl.ok, true);
  assert.equal(endOfPl.playlistEnded, true);
  assert.equal(endOfPl.state.sessionState, SESSION_STATES.ENDED);
  assert.equal(endOfPl.state.playback.status, 'paused');
  assert.equal(endOfPl.state.playback.ended, true);

  // Scenario 9 & 12: Switch from Playlist -> Single Video clears playlist state and room remains 100% functional
  const swBackToSingle = mgr.applyCommand(roomId, {
    participantId: hostId,
    participantToken: hostToken,
    action: 'change_video',
    media: makeMedia({ mediaKind: 'VIDEO', videoId: 'aqz-KE-bpKQ', title: 'Big Buck Bunny Individual' })
  });
  assert.equal(swBackToSingle.ok, true);
  assert.equal(swBackToSingle.state.roomId, roomId);
  assert.equal(swBackToSingle.state.media.mediaKind, 'VIDEO');
  assert.equal(swBackToSingle.state.media.playlistId, '');
  assert.equal(swBackToSingle.state.media.playlistTotalItems, 0);
  assert.equal(swBackToSingle.state.media.playlistItems.length, 0);
  assert.equal(swBackToSingle.state.participantCount, 3);
});


