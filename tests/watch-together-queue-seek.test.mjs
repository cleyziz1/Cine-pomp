import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WatchTogetherManager, SESSION_STATES } from '../src/shared/watch-together-engine.mjs';
import { resolveYouTubePlaylistItems } from '../src/shared/watch-together-providers.mjs';

function makeVideo(id, title) {
  return {
    provider: 'youtube',
    providerLabel: 'YouTube',
    mediaKind: 'VIDEO',
    contentType: 'video',
    videoId: id,
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube.com/embed/${id}?enablejsapi=1`,
    title: title || `Video ${id}`,
    author: 'Canal Teste',
    thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    durationSec: 180
  };
}

test('WatchTogether Queue: seek preserves playing/paused status, deduplicates eventId, and rejects stale media identity', () => {
  const manager = new WatchTogetherManager();
  const created = manager.createRoom({
    hostName: 'Anfitrião',
    media: makeVideo('dQw4w9WgXcQ', 'Video A')
  });
  assert.equal(created.ok, true);
  const { roomId, participantId, participantToken } = created;
  const activeItemId = created.state.currentQueueItemId;
  assert.ok(activeItemId);
  assert.equal(created.state.queue.length, 1);

  const playRes = manager.applyCommand(roomId, {
    action: 'play',
    participantId,
    participantToken,
    currentTime: 80
  });
  assert.equal(playRes.state.playback.status, 'playing');

  // Seek while playing (1:20 -> 1:25) keeps status 'playing'
  const seekRes = manager.applyCommand(roomId, {
    action: 'seek',
    participantId,
    participantToken,
    currentTime: 85,
    baseVersion: playRes.state.version,
    videoId: 'dQw4w9WgXcQ',
    currentQueueItemId: activeItemId,
    eventId: 'seek_evt_1'
  });
  assert.equal(seekRes.ok, true);
  assert.equal(seekRes.state.playback.status, 'playing');
  assert.equal(seekRes.state.playback.basePositionSec, 85);

  // Duplicate eventId is ignored
  const dupSeek = manager.applyCommand(roomId, {
    action: 'seek',
    participantId,
    participantToken,
    currentTime: 10,
    eventId: 'seek_evt_1'
  });
  assert.equal(dupSeek.duplicate, true);
  assert.equal(dupSeek.state.playback.basePositionSec, 85);

  // Stale seek with wrong videoId is ignored
  const staleSeek = manager.applyCommand(roomId, {
    action: 'seek',
    participantId,
    participantToken,
    currentTime: 5,
    videoId: 'OLDVIDEO123',
    eventId: 'seek_evt_stale'
  });
  assert.equal(staleSeek.staleIgnored, true);
  assert.equal(staleSeek.state.playback.basePositionSec, 85);
});

test('WatchTogether Queue: queue_add appends without interrupting current playback, dedupes, reorders, removes, and auto-advances', () => {
  const manager = new WatchTogetherManager();
  const created = manager.createRoom({
    hostName: 'Anfitrião',
    media: makeVideo('AAAAAAAAAAA', 'Video A')
  });
  const { roomId, participantId, participantToken } = created;
  const playRes = manager.applyCommand(roomId, {
    action: 'play',
    participantId,
    participantToken,
    currentTime: 80
  });
  assert.equal(playRes.state.playback.status, 'playing');

  // Adding Video B and Video C must NOT interrupt Video A!
  const addB = manager.applyCommand(roomId, {
    action: 'queue_add',
    participantId,
    participantToken,
    media: makeVideo('BBBBBBBBBBB', 'Video B')
  });
  assert.equal(addB.ok, true);
  assert.equal(addB.addedCount, 1);
  assert.equal(addB.state.media.videoId, 'AAAAAAAAAAA');
  assert.equal(addB.state.playback.status, 'playing');
  assert.equal(addB.state.queue.length, 2);

  // Adding duplicate Video B is skipped
  const addDupB = manager.applyCommand(roomId, {
    action: 'queue_add',
    participantId,
    participantToken,
    media: makeVideo('BBBBBBBBBBB', 'Video B')
  });
  assert.equal(addDupB.addedCount, 0);
  assert.equal(addDupB.skippedDuplicates, 1);

  // Adding a playlist expands items into queue without interrupting Video A
  const addPl = manager.applyCommand(roomId, {
    action: 'queue_add',
    participantId,
    participantToken,
    media: {
      provider: 'youtube',
      mediaKind: 'PLAYLIST',
      contentType: 'playlist',
      playlistId: 'PL1234567890',
      playlistItems: [
        { index: 0, videoId: 'CCCCCCCCCCC', title: 'Video C' },
        { index: 1, videoId: 'DDDDDDDDDDD', title: 'Video D' }
      ]
    }
  });
  assert.equal(addPl.addedCount, 2);
  assert.equal(addPl.state.queue.length, 4);
  assert.equal(addPl.state.media.videoId, 'AAAAAAAAAAA');

  // Reorder: move Video D up before Video C
  const itemD = addPl.state.queue[3];
  const reordered = manager.applyCommand(roomId, {
    action: 'queue_reorder',
    participantId,
    participantToken,
    itemId: itemD.id,
    direction: 'up'
  });
  assert.equal(reordered.ok, true);
  assert.equal(reordered.state.queue[2].media.videoId, 'DDDDDDDDDDD');
  assert.equal(reordered.state.queue[3].media.videoId, 'CCCCCCCCCCC');

  // Remove Video C
  const itemC = reordered.state.queue[3];
  const removed = manager.applyCommand(roomId, {
    action: 'queue_remove',
    participantId,
    participantToken,
    itemId: itemC.id
  });
  assert.equal(removed.ok, true);
  assert.equal(removed.state.queue.length, 3);

  // Cannot remove currently playing Video A
  const remActive = manager.applyCommand(roomId, {
    action: 'queue_remove',
    participantId,
    participantToken,
    itemId: removed.state.currentQueueItemId
  });
  assert.equal(remActive.ok, false);
  assert.equal(remActive.code, 'CANNOT_REMOVE_ACTIVE');

  // Auto-advance from A -> B
  const nextB = manager.applyCommand(roomId, {
    action: 'playback_next',
    participantId,
    participantToken,
    reason: 'auto_advance',
    expectedCurrentQueueItemId: removed.state.currentQueueItemId
  });
  assert.equal(nextB.ok, true);
  assert.equal(nextB.state.media.videoId, 'BBBBBBBBBBB');
  assert.equal(nextB.state.playback.status, 'playing');

  // Duplicate auto_advance for Video A is ignored
  const dupNext = manager.applyCommand(roomId, {
    action: 'playback_next',
    participantId,
    participantToken,
    reason: 'auto_advance',
    expectedCurrentQueueItemId: removed.state.currentQueueItemId
  });
  assert.equal(dupNext.duplicate, true);
  assert.equal(dupNext.state.media.videoId, 'BBBBBBBBBBB');

  // playback_failed on B skips to D
  const failB = manager.applyCommand(roomId, {
    action: 'playback_failed',
    participantId,
    participantToken,
    itemId: nextB.state.currentQueueItemId,
    expectedCurrentQueueItemId: nextB.state.currentQueueItemId,
    errorReason: 'Incorporação desativada'
  });
  assert.equal(failB.ok, true);
  assert.equal(failB.state.media.videoId, 'DDDDDDDDDDD');

  // Auto-advance after D (last item) ends queue cleanly without looping
  const endRes = manager.applyCommand(roomId, {
    action: 'playback_next',
    participantId,
    participantToken,
    reason: 'auto_advance',
    expectedCurrentQueueItemId: failB.state.currentQueueItemId
  });
  assert.equal(endRes.ok, true);
  assert.equal(endRes.queueEnded, true);
  assert.equal(endRes.state.sessionState, SESSION_STATES.ENDED);
  assert.equal(endRes.state.playback.status, 'paused');
});

test('resolveYouTubePlaylistItems parses Atom RSS feed and skips duplicates', async () => {
  const xmlFeed = `<?xml version="1.0" encoding="UTF-8"?>
  <feed>
    <title>Playlist Demo</title>
    <entry>
      <yt:videoId>vid11111111</yt:videoId>
      <title>Primeiro Vídeo &amp; Teste</title>
      <author><name>Canal One</name></author>
    </entry>
    <entry>
      <yt:videoId>vid22222222</yt:videoId>
      <title>Segundo Vídeo</title>
      <author><name>Canal Two</name></author>
    </entry>
    <entry>
      <yt:videoId>vid11111111</yt:videoId>
      <title>Duplicado</title>
      <author><name>Canal One</name></author>
    </entry>
  </feed>`;
  const mockFetch = async (url) => {
    if (String(url).includes('feeds/videos.xml')) {
      return { ok: true, status: 200, text: async () => xmlFeed };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  const resolved = await resolveYouTubePlaylistItems('PLTest123456789', mockFetch);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.playlistTitle, 'Playlist Demo');
  assert.equal(resolved.items.length, 2);
  assert.equal(resolved.items[0].videoId, 'vid11111111');
  assert.equal(resolved.items[0].title, 'Primeiro Vídeo & Teste');
  assert.equal(resolved.items[1].videoId, 'vid22222222');
});

test('Frontend HTML & JS expose lateral queue UI and native YouTube seek detection hooks', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(process.cwd(), 'public', 'watch-together.js'), 'utf8');
  assert.match(html, /id="wtQueuePanel"/);
  assert.match(html, /id="wtQueueList"/);
  assert.match(html, /id="wtAddToQueueBtn"/);
  assert.match(html, /id="wtPlayNowBtn"/);
  assert.match(js, /_checkNativeSeek/);
  assert.match(js, /onUserSeek/);
  assert.match(js, /queue_add/);
  assert.match(js, /queue_remove/);
  assert.match(js, /queue_reorder/);
  assert.match(js, /playback_next/);
  assert.match(js, /playback_failed/);
});
