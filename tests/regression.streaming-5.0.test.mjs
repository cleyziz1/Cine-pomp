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
  const joined = mgr.joinRoom(roomId, { name: 'Convidado', avatar: '🎧' });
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
  const guest = mgr.joinRoom(created.roomId, { name: 'Guest' });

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
  const lateJoin = mgr.joinRoom(created.roomId, { name: 'Atrasado' });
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
  const rehydratedJoin = mgr2.joinRoom(created.roomId, { name: 'Outro' });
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
      body: JSON.stringify({ name: 'GuestDO' })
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
  assert.deepEqual(health.capabilities.multiProviderEmbed, ['youtube', 'vimeo', 'dailymotion', 'direct_media']);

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
