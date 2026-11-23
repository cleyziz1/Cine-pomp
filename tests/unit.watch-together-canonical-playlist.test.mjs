import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { WatchTogetherRoomDO } from '../src/worker.js';
import { WatchTogetherManager } from '../src/shared/watch-together-engine.mjs';
import { parseAndValidateExternalUrl, prepareWatchTogetherMedia } from '../src/shared/watch-together-providers.mjs';

const playlistId = 'PLabcdefghijklmnopqrstu';
const playlist = 'https://www.youtube.com/playlist?list=' + playlistId;
const videos = ['M7lc1UVf-VE', 'dQw4w9WgXcQ', 'aqz-KE-bpKQ', 'jNQXAC9IVRw'];
const videoLink = id => 'https://youtu.be/' + id;
const playlistItem = (position, videoId, privacyStatus = 'public') => ({
  snippet: { position, title: 'Video ' + position }, contentDetails: { videoId }, status: { privacyStatus }
});
function officialPlaylist(url, options) {
  assert.equal(url.hostname, 'www.googleapis.com');
  assert.equal(url.pathname, '/youtube/v3/playlistItems');
  assert.equal(url.searchParams.get('playlistId'), playlistId);
  assert.equal(options.headers['X-Goog-Api-Key'], 'fixture');
  assert.equal(url.searchParams.has('key'), false);
  return Response.json(url.searchParams.has('pageToken')
    ? { items: [playlistItem(3, videos[2]), playlistItem(4, videos[1])] }
    : { items: [playlistItem(2, videos[3], 'private'), playlistItem(1, videos[1]), playlistItem(0, videos[0])], nextPageToken: 'second' });
}
const credentials = user => ({ participantId: user.participantId, participantToken: user.participantToken });
const canonicalState = state => ({
  videoId: state.media.videoId, playlistId: state.media.sourcePlaylistId, queueItemId: state.currentQueueItemId,
  queueVersion: state.queueVersion, version: state.version, timestamp: state.playback.serverTimestampMs,
  state: state.playback.status, position: state.playback.basePositionSec,
  queue: state.queue.map(item => [item.id, item.media.videoId])
});

test('official pages are sorted, private items skipped and an explicit opening video is verified', async () => {
  const link = `https://www.youtube.com/watch?v=${videos[1]}&list=${playlistId}&index=5&t=12`;
  const parsed = parseAndValidateExternalUrl(link);
  const prepared = await prepareWatchTogetherMedia(parsed, { youtubeApiKey: 'fixture', fetchImpl: officialPlaylist });
  assert.equal(prepared.media.mediaKind, 'VIDEO');
  assert.equal(prepared.media.videoId, videos[1]);
  assert.equal(prepared.media.sourcePlaylistId, playlistId);
  assert.equal(prepared.media.startSeconds, 12);
  assert.deepEqual(prepared.followingItems, []);
  const unavailable = await prepareWatchTogetherMedia(parseAndValidateExternalUrl(link.replace(videos[1], videos[3])),
    { youtubeApiKey: 'fixture', fetchImpl: officialPlaylist });
  assert.equal(unavailable.code, 'YOUTUBE_START_ITEM_UNAVAILABLE');
  assert.equal((await prepareWatchTogetherMedia(parseAndValidateExternalUrl(playlist))).code, 'YOUTUBE_IMPORT_UNCONFIGURED');
});

test('simultaneous imports share one fetch and one ordered queue without disturbing playback', async () => {
  const manager = new WatchTogetherManager();
  const host = manager.createRoom({ hostName: 'A', media: parseAndValidateExternalUrl(videoLink(videos[3])), controlMode: 'everyone' });
  const guest = manager.joinRoom(host.roomId, { name: 'B' });
  const options = { youtubeApiKey: 'fixture', fetchImpl: async (...args) => {
    calls += 1;
    await new Promise(resolve => setImmediate(resolve));
    return officialPlaylist(...args);
  } };
  let calls = 0;
  const send = (user, action, extra) => manager.applyRoomCommand(host.roomId, { ...credentials(user), action, ...extra }, options);
  const playing = (await send(host, 'play', { currentTime: 38 })).state;
  const [a, b] = await Promise.all([
    send(host, 'queue_add', { eventId: 'list-a', url: playlist }),
    send(guest, 'queue_add', { eventId: 'list-b', url: playlist })
  ]);
  assert.equal(calls, 2);
  assert.equal([a, b].filter(item => item.duplicate).length, 1);
  assert.deepEqual(canonicalState(a.state), canonicalState(b.state));
  assert.deepEqual(a.state.queue.map(item => item.media.videoId), [videos[0], videos[1], videos[2], videos[1]]);
  assert.equal(new Set(a.state.queue.map(item => item.id)).size, 4);
  assert.equal(a.state.playback.serverTimestampMs, playing.playback.serverTimestampMs);
  assert.equal(a.state.playback.basePositionSec, 38);
});

test('Worker creates a canonical room, recovers missed events and advances exactly one item', async t => {
  t.mock.method(globalThis, 'fetch', officialPlaylist);
  const storage = new Map();
  const state = { storage: { get: async key => storage.get(key), put: async (key, value) => storage.set(key, structuredClone(value)) } };
  const env = { YOUTUBE_DATA_API_KEY: 'fixture' };
  let durable = new WatchTogetherRoomDO(state, env);
  env.WATCH_TOGETHER_ROOMS = { idFromName: id => id, get: () => ({ fetch: req => durable.fetch(req) }) };
  async function request(path, payload, status = 200) {
    const req = new Request('https://fixture.invalid/api/watch-together/rooms' + path, payload
      ? { method: 'POST', body: JSON.stringify(payload) } : undefined);
    const response = await worker.fetch(req, env, {});
    const data = await response.json();
    assert.equal(response.status, status, data.code || data.error);
    return data;
  }
  const host = await request('', { url: playlist, hostName: 'A', controlMode: 'everyone' }, 201);
  const path = '/' + host.roomId;
  const send = (user, fields, status) => request(path + '/command', { ...credentials(user), ...fields }, status);
  assert.equal(host.state.media.videoId, videos[0]);
  const started = await send(host, { action: 'play', eventId: 'start', currentTime: 22 });
  const guest = await request(path + '/join', { name: 'B' });
  assert.deepEqual(canonicalState({ ...guest.state, version: started.state.version }), canonicalState(started.state));
  const oldItem = started.state.currentQueueItemId;
  const [endA, endB] = await Promise.all([
    send(host, { action: 'ended', eventId: 'end-a', currentQueueItemId: oldItem }),
    send(guest, { action: 'ended', eventId: 'end-b', currentQueueItemId: oldItem })
  ]);
  assert.equal([endA, endB].filter(reply => reply.staleIgnored).length, 1);
  assert.deepEqual(canonicalState(endA.state), canonicalState(endB.state));
  assert.equal(endA.state.media.videoId, videos[1]);
  assert.equal((await send(guest, { action: 'seek', eventId: 'old-seek', currentQueueItemId: oldItem, currentTime: 60 })).staleIgnored, true);
  const mid = endA.state.currentQueueItemId;
  const sought = await send(host, { action: 'seek', eventId: 'new-seek', currentQueueItemId: mid, currentTime: 11 });
  assert.equal(sought.state.playback.basePositionSec, 11);
  await send(guest, { action: 'playback_failed', errorCode: 150, currentQueueItemId: mid }, 403);
  await send(host, { action: 'playback_failed', errorCode: 153, currentQueueItemId: mid }, 400);
  const failed = await send(host, { action: 'playback_failed', eventId: 'blocked', errorCode: 150, currentQueueItemId: mid });
  assert.equal(failed.state.media.videoId, videos[2]);
  durable = new WatchTogetherRoomDO(state, env);
  const reconnected = await request(path + '/join', credentials(guest));
  assert.deepEqual(canonicalState(reconnected.state), canonicalState(failed.state));
  assert.equal((await send(guest, { action: 'playlist_item_change', videoId: videos[3] }, 409)).code, 'PLAYLIST_REIMPORT_REQUIRED');
  const replaced = await send(host, { action: 'change_video', eventId: 'replace', url: playlist });
  assert.equal(replaced.state.media.videoId, videos[0]);
  assert.deepEqual(replaced.state.queue.map(item => item.media.videoId), [videos[1], videos[2], videos[1]]);
});
