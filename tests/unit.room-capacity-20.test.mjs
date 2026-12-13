import test from 'node:test';
import assert from 'node:assert/strict';
import { FilmRoom } from '../src/film-room.mjs';
import { WatchTogetherManager } from '../src/shared/watch-together-engine.mjs';

function filmHarness() {
  const records = new Map();
  const sockets = [];
  const storage = {
    get: key => structuredClone(records.get(key)),
    put: (key, value) => records.set(key, structuredClone(value)),
    delete: key => records.delete(key),
    setAlarm: () => {},
    getAlarm: () => null
  };
  const film = new FilmRoom({ storage, getWebSockets: () => sockets }, () => ({ id: 'filme' }));
  async function join(clientId) {
    const socket = {
      attachment: { id: 'CHEIA', expires: Date.now() + 15000 }, readyState: 1, messages: [],
      serializeAttachment(value) { this.attachment = structuredClone(value); },
      deserializeAttachment() { return structuredClone(this.attachment); },
      close() { this.readyState = 3; },
      send(raw) { this.messages.push(JSON.parse(raw)); }
    };
    sockets.push(socket);
    await film.message(socket, JSON.stringify({ event: 'join_room', payload: { roomId: 'CHEIA', clientId }, ackId: 'a' }));
    return socket;
  }
  return { film, join };
}

test('sala de filme com 20 pessoas: quem chega logo após uma saída recebe quando tentar de novo', async () => {
  const { film, join } = filmHarness();
  const members = [];
  for (let i = 0; i < 20; i++) members.push(await join(crypto.randomUUID()));
  assert.equal(film.members().length, 20);
  const leaving = members[7];
  leaving.close();
  await film.reap(leaving);
  assert.equal(film.members().length, 19);
  const newcomer = await join(crypto.randomUUID());
  const ack = newcomer.messages.at(-1).data;
  assert.equal(ack.error, 'Sala lotada.');
  assert.ok(ack.retryAfterMs > 0 && ack.retryAfterMs <= 15500, 'informa quando o lugar guardado vence');
  // Sem lugar guardado e com 20 presentes não há o que esperar.
  const full = filmHarness();
  for (let i = 0; i < 20; i++) await full.join(crypto.randomUUID());
  const extra = await full.join(crypto.randomUUID());
  assert.equal(extra.messages.at(-1).data.error, 'Sala lotada.');
  assert.equal(extra.messages.at(-1).data.retryAfterMs, undefined);
});

test('sala de outros conteúdos aceita 20 pessoas por padrão', () => {
  const manager = new WatchTogetherManager();
  const created = manager.createRoom({ hostName: 'Anfitrião', media: { provider: 'direct_media', videoId: 'direct_x', title: 'Teste' } });
  assert.equal(created.ok, true);
  assert.equal(created.state.maxParticipants, 20);
});
