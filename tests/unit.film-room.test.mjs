import test from 'node:test';
import assert from 'node:assert/strict';
import { FilmRoom } from '../src/film-room.mjs';

test('filmes mantêm uma presença por identidade e projetam somente o relógio do anfitrião', async () => {
  const records = new Map();
  const sockets = [];
  const storage = {
    get: key => structuredClone(records.get(key)),
    put: (key, value) => records.set(key, structuredClone(value)),
    delete: key => records.delete(key),
    setAlarm: () => {}
  };
  const state = { storage, getWebSockets: () => sockets };
  const film = new FilmRoom(state, () => ({ id: 'filme' }));
  const action = (socket, event, payload) => film.message(socket, JSON.stringify({ event, payload, ackId: 'ack' }));
  async function join(clientId, password = 'sala') {
    const socket = {
      attachment: { id: 'TESTE', expires: Date.now() + 15000 }, readyState: 1, messages: [],
      serializeAttachment(value) { this.attachment = structuredClone(value); },
      deserializeAttachment() { return structuredClone(this.attachment); },
      close() { this.readyState = 3; },
      send(raw) { this.messages.push(JSON.parse(raw)); }
    };
    sockets.push(socket);
    await action(socket, 'join_room', { roomId: 'TESTE', clientId, password });
    return socket;
  }
  const ids = Array.from({ length: 4 }, () => crypto.randomUUID());
  const host = await join(ids[0]);
  const guest = await join(ids[1]);
  await join(ids[2]);
  await join(ids[3]);
  assert.equal(film.members().length, 4);
  assert.ok((await join(ids[1], 'incorreta')).messages[0].data.error);
  const replacement = await join(ids[1]);
  await film.reap(guest);
  assert.equal(guest.readyState, 3);
  assert.equal(replacement.attachment.seat.seatIndex, 1);
  assert.equal(film.members().length, 4);
  await action(replacement, 'host_time_heartbeat', { currentTime: 99, status: 'playing' });
  assert.equal(storage.get('filmRoom').clock.currentTime, 0);
  await action(host, 'host_time_heartbeat', { currentTime: 20, playbackRate: 2, status: 'playing', sampledAt: Date.now() - 500 });
  await action(replacement, 'request_sync', {});
  const { playback } = replacement.messages.at(-1).data;
  assert.ok(playback.currentTime >= 21 && playback.currentTime < 21.3);
  await action(host, 'host_time_heartbeat', { currentTime: 18, playbackRate: 1, status: 'playing', isBuffering: true });
  await action(replacement, 'request_sync', {});
  assert.equal(replacement.messages.at(-1).data.playback.currentTime, 18);
  replacement.attachment.expires = Date.now() - 1;
  await film.reap();
  assert.equal(film.snapshot(storage.get('filmRoom')).participantCount, 3);
  host.close();
  await film.reap(host);
  assert.equal(film.members().length, 2);
  const returnedHost = await join(ids[0]);
  assert.equal(returnedHost.attachment.seat.seatIndex, 0);
  assert.equal(storage.get('filmRoom').host, returnedHost.attachment.seat.socketId);
  assert.equal(JSON.stringify(film.snapshot(storage.get('filmRoom'))).includes(ids[0]), false);
});

test('o Worker encaminha filmes ao objeto da sala e recusa origens não permitidas', async () => {
  const { default: worker } = await import('../src/worker.js');
  const roomPath = 'https://cine-pomp.cz-santosf.workers.dev/api/rooms/filme_teste/ws';
  let roomName;
  const env = {
    WATCH_TOGETHER_ROOMS: {
      idFromName(name) { roomName = name; return name; },
      get() { return { fetch: () => Response.json({ forwarded: true }) }; }
    }
  };
  const ordinary = await worker.fetch(new Request(roomPath), env);
  assert.equal(ordinary.status, 426);
  const request = origin => new Request(roomPath, { headers: { Upgrade: 'websocket', Origin: origin } });
  const forbidden = await worker.fetch(request('https://example.com'), env);
  assert.equal(forbidden.status, 403);
  assert.equal(roomName, undefined);
  const allowed = await worker.fetch(request('https://cine-pomp.vercel.app'), env);
  assert.equal(roomName, 'film:FILME_TESTE');
  assert.deepEqual(await allowed.json(), { forwarded: true });
});
