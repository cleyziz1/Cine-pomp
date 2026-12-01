import assert from 'node:assert/strict';
import test from 'node:test';
import { WatchTogetherManager } from '../src/shared/watch-together-engine.mjs';
import { parseAndValidateExternalUrl, resolveYouTubeQueueLink } from '../src/shared/watch-together-providers.mjs';
import { WatchTogetherRoomDO } from '../src/worker.js';

const urls = ['https://youtu.be/M7lc1UVf-VE', 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
  'https://youtube.com/live/aqz-KE-bpKQ', 'https://youtube.com/watch?v=jNQXAC9IVRw&t=10'];
function fixture(controlMode = 'everyone') {
  const manager = new WatchTogetherManager();
  const a = manager.createRoom({ hostName: 'A', media: parseAndValidateExternalUrl(urls[0]), controlMode });
  const b = manager.joinRoom(a.roomId, { name: 'B' });
  let sequence = 0;
  return { manager, a, b, command: (user, action, fields = {}) => manager.applyRoomCommand(a.roomId, {
    action, participantId: user.participantId, participantToken: user.participantToken,
    eventId: `test-${++sequence}`, ...fields
  }) };
}

test('appends atomically without altering playback, restores queue and advances once per item', async () => {
  const { a, b, command, manager } = fixture();
  const playing = (await command(a, 'play', { currentTime: 80 })).state;
  const adds = await Promise.all([
    command(a, 'queue_add', { url: urls[1], eventId: 'add-1' }),
    command(b, 'queue_add', { url: urls[2] }),
    command(a, 'queue_add', { url: urls[3] })
  ]);
  assert.ok(adds.every(item => item.ok));
  const current = manager.serializeRoomState(manager.getRoom(a.roomId));
  assert.equal(current.media.videoId, playing.media.videoId);
  assert.equal(current.playback.serverTimestampMs, playing.playback.serverTimestampMs);
  assert.deepEqual(current.queue.map(item => item.media.videoId), ['dQw4w9WgXcQ', 'aqz-KE-bpKQ', 'jNQXAC9IVRw']);
  assert.ok((await command(a, 'queue_add', { url: urls[1], eventId: 'add-1' })).duplicate);
  const joined = manager.joinRoom(a.roomId, { name: 'C' });
  assert.equal(joined.state.queue.length, 3);
  const restored = new WatchTogetherManager();
  restored.importRoomRecord(JSON.parse(JSON.stringify(manager.exportRoomRecord(a.roomId))));
  const rejoined = restored.joinRoom(a.roomId, { participantId: b.participantId, participantToken: b.participantToken, name: 'B' });
  assert.equal(rejoined.state.queueVersion, current.queueVersion);
  assert.deepEqual(rejoined.state.queue, current.queue);

  const next1 = await command(a, 'ended', { currentQueueItemId: current.currentQueueItemId });
  const next2 = await command(b, 'ended', { currentQueueItemId: current.currentQueueItemId });
  assert.equal(next1.state.media.videoId, 'dQw4w9WgXcQ');
  assert.ok(next2.staleIgnored);
  assert.equal(next2.state.queue.length, 2);
  assert.equal((await command(a, 'playback_failed', {
    currentQueueItemId: next1.state.currentQueueItemId, errorCode: 5
  })).status, 400);
  const failed = await command(a, 'playback_failed', { currentQueueItemId: next1.state.currentQueueItemId, errorCode: 100 });
  assert.equal(failed.state.media.videoId, 'aqz-KE-bpKQ');
});

test('serializes seek conflicts by playback version and queue edits by queue version', async () => {
  const { a, b, command } = fixture();
  let current = (await command(a, 'play', { currentTime: 80 })).state;
  const identity = current.currentQueueItemId;
  const forward = await command(a, 'seek', { currentTime: 85, baseVersion: current.version, currentQueueItemId: identity });
  assert.equal(forward.state.playback.basePositionSec, 85);
  assert.equal(forward.state.playback.status, 'playing');
  const stale = await command(b, 'seek', { currentTime: 40, baseVersion: current.version, currentQueueItemId: identity });
  assert.ok(stale.staleIgnored);
  const backward = await command(b, 'seek', { currentTime: 70, baseVersion: forward.state.version, currentQueueItemId: identity });
  assert.equal(backward.state.playback.basePositionSec, 70);
  current = (await command(a, 'queue_add', { url: urls[1] })).state;
  current = (await command(b, 'queue_add', { url: urls[2] })).state;
  const [first, second] = current.queue;
  const reordered = await command(a, 'queue_reorder', { queueVersion: current.queueVersion, queueItemId: second.id, toIndex: 0 });
  assert.deepEqual(reordered.state.queue.map(item => item.id), [second.id, first.id]);
  const remove = { eventId: 'remove-retry', queueItemId: first.id };
  assert.equal((await command(b, 'queue_remove', { ...remove, queueVersion: current.queueVersion })).status, 409);
  const removed = await command(b, 'queue_remove', { ...remove, queueVersion: reordered.state.queueVersion });
  assert.deepEqual(removed.state.queue.map(item => item.id), [second.id]);
  assert.equal(removed.state.playback.serverTimestampMs, backward.state.playback.serverTimestampMs);
  const duplicate = await command(b, 'queue_remove', { ...remove, queueVersion: reordered.state.queueVersion });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.state.queueVersion, removed.state.queueVersion);
});

test('host-only playback, authenticated queue append and ordered official playlist import', async () => {
  const { a, b, command } = fixture('host_only');
  assert.equal((await command(b, 'seek', { currentTime: 85 })).status, 403);
  assert.equal((await command(b, 'queue_add', { url: urls[1], participantToken: 'invalid' })).status, 403);
  assert.equal((await command(b, 'queue_add', { url: urls[1] })).ok, true);
  const playlist = parseAndValidateExternalUrl('https://youtube.com/playlist?list=PL123456789012');
  assert.equal((await resolveYouTubeQueueLink(playlist)).code, 'YOUTUBE_IMPORT_UNCONFIGURED');
  let requests = 0;
  const imported = await resolveYouTubeQueueLink(playlist, { youtubeApiKey: 'fixture', fetchImpl: async (url, options) => {
    assert.equal(url.hostname, 'www.googleapis.com');
    assert.equal(url.searchParams.get('key'), null);
    assert.equal(options.headers['X-Goog-Api-Key'], 'fixture');
    requests += 1;
    const item = (videoId, position) => ({ contentDetails: { videoId }, snippet: { title: videoId, position } });
    return Response.json(requests === 1
      ? { items: [item('aqz-KE-bpKQ', 2)], nextPageToken: 'next' }
      : { items: [item('dQw4w9WgXcQ', 0), item('jNQXAC9IVRw', 1)] });
  } });
  assert.equal(requests, 2);
  assert.deepEqual(imported.items.map(item => item.videoId), ['dQw4w9WgXcQ', 'jNQXAC9IVRw', 'aqz-KE-bpKQ']);
  assert.ok(imported.items.every(item => item.mediaKind === 'VIDEO'));
});

test('Durable Object restores playlist and deduplication before processing concurrent requests', async () => {
  const records = new Map();
  const storage = {
    async get(key) { await new Promise(resolve => setTimeout(resolve, 5)); return structuredClone(records.get(key)); },
    async put(key, value) { records.set(key, structuredClone(value)); }
  };
  const request = (object, route, body) => object.fetch(new Request('https://wt-do.invalid' + route, body
    ? { method: 'POST', body: JSON.stringify(body) } : undefined));
  const original = new WatchTogetherRoomDO({ storage }, {});
  const created = await (await request(original, '/create', {
    hostName: 'Host', media: parseAndValidateExternalUrl(urls[0])
  })).json();
  const command = { roomId: created.roomId, participantId: created.participantId,
    participantToken: created.participantToken, action: 'queue_add', eventId: 'first-add', url: urls[1] };
  assert.equal((await request(original, '/command', command)).status, 200);
  const replacement = new WatchTogetherRoomDO({ storage }, {});
  const [snapshot, retry] = await Promise.all([
    request(replacement, '/state'), request(replacement, '/command', command)
  ]);
  assert.equal(snapshot.status, 200);
  assert.equal((await snapshot.json()).state.queue.length, 1);
  assert.equal((await retry.json()).duplicate, true);
});

test('host navigation uses the server clock and a unique identity for each visit', async () => {
  const { a, b, command, manager } = fixture();
  const item = state => ({ currentQueueItemId: state.currentQueueItemId });
  let state = (await command(a, 'queue_add', { url: urls[3] })).state;
  assert.deepEqual([state.currentIndex, state.total, state.hasPrev, state.hasNext], [0, 2, false, true]);
  assert.equal((await command(a, 'prev', item(state))).unchanged, true);
  assert.equal((await command(b, 'next', item(state))).status, 403);
  assert.equal((await command(b, 'prev', item(state))).status, 403);
  assert.equal((await command(b, 'playback_prev', item(state))).status, 403);
  const origin = item(state);
  state = (await command(a, 'next', origin)).state;
  assert.equal(state.playback.basePositionSec, 0);
  assert.equal((await command(a, 'next', origin)).staleIgnored, true);
  assert.equal((await command(a, 'ended', origin)).staleIgnored, true);
  assert.equal((await command(a, 'next', item(state))).unchanged, true);
  const second = item(state);
  await command(a, 'pause', { ...second, currentTime: 5.01 });
  state = (await command(a, 'playback_prev', second)).state;
  assert.equal((await command(a, 'prev', second)).staleIgnored, true);
  assert.equal(state.currentIndex, 1);
  assert.equal(state.playback.basePositionSec, 0);
  assert.equal((await command(a, 'ended', second)).staleIgnored, true);
  await command(a, 'pause', { ...item(state), currentTime: 5 });
  state = (await command(a, 'prev', item(state))).state;
  assert.deepEqual([state.currentIndex, state.total, state.hasPrev, state.hasNext], [0, 2, false, true]);
  assert.equal((await command(a, 'next', origin)).staleIgnored, true);
  state = (await command(a, 'ended', item(state))).state;
  assert.deepEqual([state.currentIndex, state.total, state.hasPrev, state.hasNext], [1, 2, true, false]);
  const restored = new WatchTogetherManager();
  restored.importRoomRecord(structuredClone(manager.exportRoomRecord(a.roomId)));
  const late = restored.joinRoom(a.roomId, { name: 'C' }).state;
  assert.equal(late.currentQueueItemId, state.currentQueueItemId);
  assert.equal(late.playback.serverTimestampMs, state.playback.serverTimestampMs);
  assert.equal(late.participantCount, 3);
  const back = restored.applyCommand(a.roomId, { participantId: a.participantId,
    participantToken: a.participantToken, action: 'prev', ...item(late) });
  assert.equal(back.state.media.videoId, a.state.media.videoId);
});
