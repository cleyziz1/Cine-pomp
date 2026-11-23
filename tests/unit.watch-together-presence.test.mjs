import assert from 'node:assert/strict';
import test from 'node:test';
import { WatchTogetherManager } from '../src/shared/watch-together-engine.mjs';
import { parseAndValidateExternalUrl } from '../src/shared/watch-together-providers.mjs';

const youtube = parseAndValidateExternalUrl('https://youtu.be/M7lc1UVf-VE');
const guestKey = 'a'.repeat(64);

function fixture(maxParticipants = 12) {
  const manager = new WatchTogetherManager();
  const host = manager.createRoom({ hostName: 'Host', media: youtube, maxParticipants });
  const { roomId } = host;
  const join = (fields, connectionId) => manager.joinRoom(roomId, fields, connectionId);
  const command = (user, action, fields) => manager.applyCommand(roomId, {
    participantId: user.participantId, participantToken: user.participantToken, action, ...fields
  });
  const state = () => manager.serializeRoomState(manager.getRoom(roomId));
  return { manager, host, roomId, join, command, state };
}

test('join retries and refresh retain the authenticated guest, but equal nicknames stay independent', () => {
  const { manager, host, roomId, join, state } = fixture();
  const first = join({ name: 'aiza', joinKey: guestKey });
  const retry = join({ name: 'aiza', joinKey: guestKey });
  assert.equal(retry.participantId, first.participantId);
  assert.equal(retry.participantToken, first.participantToken);
  assert.equal(retry.presenceChanged, false);
  assert.equal(state().participantCount, 2);
  const bad = join({ name: 'aiza', participantId: first.participantId, participantToken: 'wrong', joinKey: guestKey });
  assert.equal(bad.code, 'INVALID_SESSION');
  assert.equal(state().participantCount, 2);
  const second = join({ name: 'aiza', joinKey: 'b'.repeat(64) });
  assert.notEqual(second.participantId, first.participantId);
  assert.equal(state().participantCount, 3);
  assert.equal(state().messages.filter(message => message.text.includes('aiza entrou')).length, 2);
  assert.equal(JSON.stringify(state()).includes(first.participantToken), false);
  assert.equal(JSON.stringify(state()).includes(guestKey), false);

  const restored = new WatchTogetherManager();
  restored.importRoomRecord(structuredClone(manager.exportRoomRecord(roomId)));
  const reconnect = restored.joinRoom(roomId, { participantId: first.participantId, participantToken: first.participantToken });
  assert.equal(reconnect.participantId, first.participantId);
  assert.equal(reconnect.state.participantCount, 3);
  assert.equal(reconnect.state.hostId, host.participantId);
});

test('closing one of two transports preserves presence and expiry frees a seat without deleting its session', t => {
  const { manager, host, roomId, join, command, state } = fixture(2);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const guest = join({ name: 'aiza', joinKey: guestKey }, 'original');
  const credentials = { participantId: guest.participantId, participantToken: guest.participantToken };
  join(credentials, 'replacement');
  assert.equal(manager.disconnectParticipant(roomId, guest.participantId, 'original'), null);
  assert.equal(state().participants.find(p => p.participantId === guest.participantId).connectionState, 'connected');
  const dropping = manager.disconnectParticipant(roomId, guest.participantId, 'replacement');
  assert.equal(dropping.participantCount, 2);
  assert.equal(dropping.participants.find(p => p.participantId === guest.participantId).connectionState, 'reconnecting');
  assert.equal(manager.disconnectParticipant(roomId, guest.participantId, 'replacement'), null);
  now += 30_000;
  command(host, 'heartbeat');
  now += 16_000;
  const heartbeat = command(host, 'heartbeat');
  assert.equal(heartbeat.presenceChanged, true);
  assert.equal(heartbeat.state.participantCount, 1);
  assert.equal(heartbeat.state.messages.filter(message => message.text === 'aiza saiu da sala.').length, 1);
  const resumed = join(credentials, 'fresh');
  assert.equal(resumed.participantId, guest.participantId);
  assert.equal(resumed.state.participantCount, 2);
  assert.equal(resumed.state.messages.filter(message => message.text === 'aiza entrou na sessão.').length, 1);

  // A half-open connection expires too, even if no close event arrives.
  now += 30_000;
  command(host, 'heartbeat');
  now += 16_000;
  command(host, 'heartbeat');
  const replacement = join({ name: 'Another guest' });
  assert.equal(replacement.ok, true);
  assert.equal(replacement.state.participantCount, 2);
  assert.equal(join(credentials).code, 'ROOM_FULL');
});

test('duplicate players do not generate repeated play, pause or change notifications', () => {
  const { host, join, command } = fixture();
  const guest = join({ name: 'Remote' });
  assert.equal(guest.ok, true);
  const firstPlay = command(host, 'play', { eventId: 'start', currentTime: 10 });
  const echoPlay = command(host, 'play', { eventId: 'echo-start', currentTime: 11 });
  assert.equal(echoPlay.unchanged, true);
  assert.equal(echoPlay.state.version, firstPlay.state.version);
  const firstPause = command(host, 'pause', { eventId: 'pause' });
  const echoPause = command(host, 'pause', { eventId: 'echo-pause' });
  assert.equal(echoPause.unchanged, true);
  assert.equal(echoPause.state.version, firstPause.state.version);
  assert.equal(echoPause.state.messages.filter(message => message.text.includes('reprodução.')).length, 2);
  const payload = { eventId: 'switch', media: parseAndValidateExternalUrl('https://youtu.be/dQw4w9WgXcQ') };
  const switched = command(host, 'change_video', payload);
  const retry = command(host, 'change_video', payload);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.state.currentQueueItemId, switched.state.currentQueueItemId);
  assert.equal(retry.state.participantCount, 2);
});
