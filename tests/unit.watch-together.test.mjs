import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseAndValidateExternalUrl,
  parseTimeParamToSeconds,
  verifyExternalMediaEmbed
} from '../src/shared/watch-together-providers.mjs';
import {
  WatchTogetherManager,
  computeExpectedPlaybackPosition,
  normalizeWatchTogetherRoomId
} from '../src/shared/watch-together-engine.mjs';
import worker from '../src/worker.js';

const root = process.cwd();

test('parseAndValidateExternalUrl recognizes all official YouTube URL formats and timestamps', () => {
  const validCases = [
    { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', id: 'dQw4w9WgXcQ', type: 'video', t: 0 },
    { url: 'https://youtu.be/M7lc1UVf-VE?t=1m30s', id: 'M7lc1UVf-VE', type: 'video', t: 90 },
    { url: 'https://www.youtube.com/shorts/aqz-KE-bpKQ', id: 'aqz-KE-bpKQ', type: 'short', t: 0 },
    { url: 'https://m.youtube.com/watch?v=jNQXAC9IVRw&t=45', id: 'jNQXAC9IVRw', type: 'video', t: 45 },
    { url: 'https://www.youtube.com/live/5qap5aO4i9A', id: '5qap5aO4i9A', type: 'live', t: 0 },
    { url: 'youtube.com/embed/M7lc1UVf-VE?start=120', id: 'M7lc1UVf-VE', type: 'video', t: 120 }
  ];

  for (const c of validCases) {
    const res = parseAndValidateExternalUrl(c.url);
    assert.equal(res.ok, true, `Should accept ${c.url}`);
    assert.equal(res.provider, 'youtube');
    assert.equal(res.videoId, c.id);
    assert.equal(res.contentType, c.type);
    assert.equal(res.startSeconds, c.t);
    assert.equal(res.canonicalUrl, `https://www.youtube.com/watch?v=${c.id}`);
  }

  assert.equal(parseTimeParamToSeconds('1h2m3s'), 3723);
  assert.equal(parseTimeParamToSeconds('invalid'), 0);
});

test('parseAndValidateExternalUrl blocks XSS schemes, credentials, invalid IDs, and unsupported hosts', () => {
  const blocked = [
    '',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'https://user:pass@youtube.com/watch?v=M7lc1UVf-VE',
    'https://www.youtube.com/watch?v=short',
    'https://evil.example.com/watch?v=M7lc1UVf-VE',
    'http://127.0.0.1:8080/internal'
  ];

  for (const u of blocked) {
    const res = parseAndValidateExternalUrl(u);
    assert.equal(res.ok, false, `Should reject ${u}`);
    assert.ok(res.error && res.error.length > 5);
  }
});

test('verifyExternalMediaEmbed queries only canonical YouTube oEmbed and handles 200/401/404', async () => {
  const parsed = parseAndValidateExternalUrl('https://youtu.be/M7lc1UVf-VE?t=15');
  let requestedUrl = '';

  const okRes = await verifyExternalMediaEmbed(parsed, async (u) => {
    requestedUrl = String(u);
    return new Response(
      JSON.stringify({
        title: 'YouTube Developers Live',
        author_name: 'Google for Developers',
        thumbnail_url: 'https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg'
      }),
      { status: 200 }
    );
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.embeddable, true);
  assert.ok(requestedUrl.startsWith('https://www.youtube.com/oembed?url='));
  assert.equal(okRes.media.title, 'YouTube Developers Live');
  assert.equal(okRes.media.startSeconds, 15);

  const disabledRes = await verifyExternalMediaEmbed(parsed, async () => new Response('Forbidden', { status: 401 }));
  assert.equal(disabledRes.ok, false);
  assert.equal(disabledRes.code, 'EMBED_DISABLED');

  const missingRes = await verifyExternalMediaEmbed(parsed, async () => new Response('Not Found', { status: 404 }));
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.code, 'VIDEO_NOT_FOUND');
});

test('WatchTogetherManager enforces authoritative state, RBAC, dedupe, drift math, host transfer, and close', () => {
  const mgr = new WatchTogetherManager({ defaultMaxParticipants: 3 });
  const mediaA = {
    provider: 'youtube',
    providerLabel: 'YouTube',
    videoId: 'M7lc1UVf-VE',
    canonicalUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
    embedUrl: 'https://www.youtube.com/embed/M7lc1UVf-VE',
    title: 'Demo Video A',
    author: 'Channel A',
    durationSec: 600
  };
  const mediaB = { ...mediaA, videoId: 'aqz-KE-bpKQ', title: 'Demo Video B' };

  const created = mgr.createRoom({ hostName: '<script>Alice</script>', media: mediaA, clientIp: '10.0.0.1' });
  assert.equal(created.ok, true);
  assert.ok(normalizeWatchTogetherRoomId(created.roomId));
  assert.equal(created.state.hostName.includes('<'), false, 'Display name must strip angle brackets');
  assert.equal(created.state.version, 1);

  // Guest joins
  const guest = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'Bob', avatar: '🍿' });
  assert.equal(guest.ok, true);
  assert.equal(guest.state.participantCount, 2);

  // Guest cannot play when controlMode === 'host_only'
  const denied = mgr.applyCommand(created.roomId, {
    participantId: guest.participantId,
    participantToken: guest.participantToken,
    action: 'play',
    currentTime: 10
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);

  // Host plays at t=30s
  const played = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'play',
    currentTime: 30,
    durationSec: 600,
    eventId: 'evt-play-1'
  });
  assert.equal(played.ok, true);
  assert.equal(played.state.playback.status, 'playing');

  // Duplicate eventId is ignored idempotently
  const dup = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'play',
    currentTime: 30,
    eventId: 'evt-play-1'
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.state.version, played.state.version);

  // Expected position advances by 5s when server time advances by 5000ms
  const expected = computeExpectedPlaybackPosition(
    played.state.playback,
    played.state.playback.serverTimestampMs + 5000
  );
  assert.equal(Math.round(expected), 35);

  // Host changes video
  const changed = mgr.applyCommand(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken,
    action: 'change_video',
    media: mediaB
  });
  assert.equal(changed.ok, true);
  assert.equal(changed.state.media.videoId, 'aqz-KE-bpKQ');
  assert.equal(changed.state.playback.status, 'paused');

  // Max participants cap (3)
  const p3 = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'Carol' });
  assert.equal(p3.ok, true);
  const p4 = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'Dave' });
  assert.equal(p4.ok, false);
  assert.equal(p4.status, 409);

  // Reconnect with same token succeeds even at capacity
  const reconn = mgr.joinRoom(created.roomId, {
    inviteCode: mgr.currentInviteCode(created.roomId),
    name: 'Bob',
    participantId: guest.participantId,
    participantToken: guest.participantToken
  });
  assert.equal(reconn.ok, true);
  assert.equal(reconn.reconnected, true);

  // Host leaves -> Bob inherits host
  const left = mgr.leaveRoom(created.roomId, {
    participantId: created.participantId,
    participantToken: created.participantToken
  });
  assert.equal(left.ok, true);
  assert.equal(left.state.hostId, guest.participantId);

  // New host closes room -> further commands return 410
  const closed = mgr.applyCommand(created.roomId, {
    participantId: guest.participantId,
    participantToken: guest.participantToken,
    action: 'close_room'
  });
  assert.equal(closed.ok, true);
  assert.equal(closed.state.closed, true);

  const afterClose = mgr.joinRoom(created.roomId, { inviteCode: mgr.currentInviteCode(created.roomId), name: 'LateUser' });
  assert.equal(afterClose.ok, false);
  assert.equal(afterClose.status, 410);
});

test('Worker /api/watch-together/* endpoints, SPA route /assistir-junto, and vercel.json config work cleanly', async () => {
  const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));

  // Verifica rewrites SPA e CSP no vercel.json
  assert.ok(
    vercelCfg.rewrites.some((r) => r.source === '/assistir-junto' && r.destination === '/index.html'),
    'vercel.json must rewrite /assistir-junto to /index.html'
  );
  assert.ok(
    vercelCfg.rewrites.some((r) => r.source === '/assistir-junto/:path*' && r.destination === '/index.html'),
    'vercel.json must rewrite /assistir-junto/:path* to /index.html'
  );
  const cspHeader = vercelCfg.headers[0].headers.find((h) => h.key === 'Content-Security-Policy');
  assert.ok(cspHeader && cspHeader.value.includes('https://www.youtube.com'), 'CSP must allow official YouTube embed');

  const env = {
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/index.html') {
          return new Response(indexHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
        }
        return new Response('Not Found', { status: 404 });
      }
    }
  };

  // SPA route /assistir-junto
  const spaRes = await worker.fetch(new Request('https://cine-pomp.workers.dev/assistir-junto/WT-ABC123'), env);
  assert.equal(spaRes.status, 200);
  const spaHtml = await spaRes.text();
  assert.ok(spaHtml.includes('id="navWatchTogetherBtn"'));
  assert.ok(spaHtml.includes('id="watchTogetherView"'));

  // Providers endpoint
  const provRes = await worker.fetch(new Request('https://cine-pomp.workers.dev/api/watch-together/providers'), env);
  assert.equal(provRes.status, 200);
  const provData = await provRes.json();
  assert.equal(provData.providers[0].id, 'youtube');

  // Reject malicious URL on /validate
  const badVal = await worker.fetch(
    new Request('https://cine-pomp.workers.dev/api/watch-together/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'javascript:alert(1)' })
    }),
    env
  );
  assert.equal(badVal.status, 400);

  // Reject unauthorized WebSocket origin
  const badWs = await worker.fetch(
    new Request('https://cine-pomp.workers.dev/api/watch-together/rooms/WT-ABC123/ws', {
      headers: { Upgrade: 'websocket', Origin: 'https://malicious-site.example' }
    }),
    env
  );
  assert.equal(badWs.status, 403);
});
