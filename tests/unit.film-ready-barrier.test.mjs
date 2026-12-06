import test from 'node:test';
import assert from 'node:assert/strict';
import { FilmRoom, beginHold, clockTarget, noteBufferState, settleHold, acceptsHostHeartbeat, filmSyncPolicy } from '../src/film-room.mjs';

const playing = (now, currentTime = 10) => ({ currentTime, status: 'playing', playbackRate: 1, serverTimestamp: now });

test('barreira: play segura o relógio até todos ficarem prontos e agenda início comum', () => {
  const now = 1_000_000;
  const clock = beginHold(playing(now - 5000, 0), now, { position: 42, waitingFor: ['a', 'b'], reason: 'play' });
  const held = clockTarget(clock, now + 3000, id => ({ a: 'Ana', b: 'Bia' })[id]);
  assert.equal(held.currentTime, 42, 'o tempo não anda durante a espera');
  assert.equal(held.isBuffering, true);
  assert.deepEqual(held.hold.waiting, ['Ana', 'Bia']);
  assert.equal(held.hold.prebufferSec, filmSyncPolicy.prebufferSec);

  assert.equal(noteBufferState(clock, 'a', { ready: true, position: 42.1 }, now + 100), true);
  assert.equal(settleHold(clock, ['a', 'b'], now + 100), false, 'ainda falta b');
  assert.deepEqual(clockTarget(clock, now + 100, id => id).hold.waiting, ['b']);
  // posição longe do alvo não conta como pronto
  noteBufferState(clock, 'b', { ready: true, position: 30 }, now + 200);
  assert.equal(settleHold(clock, ['a', 'b'], now + 200), false);
  noteBufferState(clock, 'b', { ready: true, position: 42 }, now + 300);
  assert.equal(settleHold(clock, ['a', 'b'], now + 300), true);

  const start = clockTarget(clock, now + 300);
  assert.equal(start.hold, undefined);
  assert.equal(start.startAt, now + 300 + filmSyncPolicy.startLeadMs);
  assert.equal(start.currentTime, 42, 'antes do início agendado o tempo fica parado');
  assert.ok(Math.abs(clockTarget(clock, start.startAt + 1000).currentTime - 43) < 1e-9);
  assert.equal(acceptsHostHeartbeat(clock, start.startAt + 500), false, 'batimento do anfitrião ainda pausado é ignorado');
  assert.equal(acceptsHostHeartbeat(clock, start.startAt + 2000), true);
});

test('barreira: prazo máximo e saída de quem estava sendo esperado soltam a sala', () => {
  const now = 2_000_000;
  const clock = beginHold(playing(now), now, { position: 5, waitingFor: ['a', 'b'], reason: 'seek' });
  assert.equal(clockTarget(clock, now).hold.prebufferSec, filmSyncPolicy.seekPrebufferSec);
  noteBufferState(clock, 'a', { ready: true, position: 5 }, now);
  assert.equal(settleHold(clock, ['a'], now + 10), true, 'b saiu da sala');

  const other = beginHold(playing(now), now, { position: 5, waitingFor: ['a'] });
  assert.equal(settleHold(other, ['a'], now + filmSyncPolicy.startHoldMs - 1), false);
  assert.equal(settleHold(other, ['a'], now + filmSyncPolicy.startHoldMs), true);
});

test('barreira: travada no meio do filme segura a sala uma vez por janela de cooldown', () => {
  const now = 3_000_000;
  const stalls = new Map();
  const clock = playing(now - 4000, 100);
  assert.equal(noteBufferState(clock, 'a', { stalled: true, position: 103 }, now, { stalls }), true);
  assert.equal(clock.hold.reason, 'stall');
  assert.deepEqual(clock.hold.waitingFor, ['a']);
  assert.ok(Math.abs(clock.currentTime - 104) < 1e-9, 'congela no tempo da sala, não no de quem travou');
  noteBufferState(clock, 'a', { ready: true, position: 104 }, now + 2000, { stalls });
  assert.equal(settleHold(clock, ['a', 'b'], now + 2000), true);
  assert.equal(noteBufferState(clock, 'a', { stalled: true, position: 110 }, now + 10_000, { stalls }), false, 'cooldown');
  assert.equal(noteBufferState(clock, 'b', { stalled: true }, now + 2100, { stalls }), false, 'início agendado ainda não chegou');
});

test('sala de filmes (Durable Object): play do anfitrião vira espera, prontidão solta e convidados não comandam', async () => {
  const records = new Map();
  const sockets = [];
  const storage = {
    get: key => structuredClone(records.get(key)),
    put: (key, value) => records.set(key, structuredClone(value)),
    delete: key => records.delete(key),
    getAlarm: () => null,
    setAlarm: () => {}
  };
  const film = new FilmRoom({ storage, getWebSockets: () => sockets }, () => ({ id: 'filme' }));
  const action = (socket, event, payload) => film.message(socket, JSON.stringify({ event, payload }));
  async function join(clientId, userName) {
    const socket = {
      attachment: { id: 'SALA', expires: Date.now() + 15000 }, readyState: 1, messages: [],
      serializeAttachment(value) { this.attachment = structuredClone(value); },
      deserializeAttachment() { return structuredClone(this.attachment); },
      close() { this.readyState = 3; },
      send(raw) { this.messages.push(JSON.parse(raw)); }
    };
    sockets.push(socket);
    await action(socket, 'join_room', { roomId: 'SALA', clientId, userName });
    return socket;
  }
  const host = await join(crypto.randomUUID(), 'Anfitriã');
  const guest = await join(crypto.randomUUID(), 'Convidado');
  await action(guest, 'playback_command', { action: 'play', currentTime: 1 });
  assert.equal(storage.get('filmRoom').clock.hold, undefined, 'convidado não comanda');

  await action(host, 'playback_command', { action: 'play', currentTime: 12 });
  let sync = guest.messages.filter(m => m.event === 'playback_sync').at(-1).data;
  assert.equal(sync.hold.reason, 'play');
  assert.deepEqual(sync.hold.waiting.sort(), ['Anfitriã', 'Convidado']);
  await action(host, 'host_time_heartbeat', { currentTime: 12, status: 'paused' });
  assert.ok(storage.get('filmRoom').clock.hold, 'batimento pausado do anfitrião não desfaz a espera');

  await action(host, 'buffer_state', { ready: true, position: 12 });
  await action(guest, 'buffer_state', { ready: true, position: 12.05 });
  sync = guest.messages.filter(m => m.event === 'playback_sync').at(-1).data;
  assert.equal(sync.hold, undefined);
  assert.equal(sync.status, 'playing');
  assert.ok(sync.startAt > Date.now() && sync.startInMs > 0);
  assert.equal(JSON.stringify(sync).includes(host.attachment.userId), false, 'não vaza o identificador do cliente');

  await action(host, 'playback_command', { action: 'pause', currentTime: 13 });
  assert.equal(storage.get('filmRoom').clock.status, 'paused');
  assert.equal(storage.get('filmRoom').clock.hold, undefined);
  await action(host, 'playback_command', { action: 'seek', currentTime: 50 });
  assert.equal(storage.get('filmRoom').clock.hold, undefined, 'seek pausado não precisa de espera');
  clearTimeout(film.holdTimer);
});
