import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WatchTogetherManager, PARTICIPANT_GONE_MS } from '../src/shared/watch-together-engine.mjs';

const media = {
  provider: 'youtube',
  providerLabel: 'YouTube',
  videoId: 'M7lc1UVf-VE',
  canonicalUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  embedUrl: 'https://www.youtube.com/embed/M7lc1UVf-VE',
  title: 'Teste',
  author: 'YouTube',
  durationSec: 600
};

function setup() {
  const mgr = new WatchTogetherManager();
  const created = mgr.createRoom({ hostName: 'Cley', media });
  const guest = mgr.joinRoom(created.roomId, { name: 'Aiza', inviteCode: created.inviteCode, socketConnected: true });
  assert.equal(guest.ok, true);
  return { mgr, created, guest, room: mgr.rooms.get(created.roomId) };
}

test('guest who closed the tab leaves the list instead of staying yellow', () => {
  const { mgr, created, guest, room } = setup();
  mgr.markSocketState(created.roomId, guest.participantId, false);
  // Logo após cair: continua na lista (pode ser só um refresh)
  assert.equal(mgr.getRoom(created.roomId).participants.size, 2);
  assert.equal(mgr.takeMembershipChange(created.roomId), null);

  room.participants.get(guest.participantId).lastSeenAt = Date.now() - PARTICIPANT_GONE_MS - 1000;
  const state = mgr.takeMembershipChange(created.roomId);
  assert.ok(state, 'mudança na lista deve ser avisada para a sala');
  assert.deepEqual(state.participants.map((p) => p.name), ['Cley']);
  assert.ok(room.messages.some((m) => m.text === 'Aiza saiu da sala.'));
  assert.equal(mgr.takeMembershipChange(created.roomId), null, 'aviso sai uma vez só');

  // Para voltar precisa entrar de novo (credenciais antigas não valem mais)
  const forbidden = mgr.applyCommand(created.roomId, {
    action: 'heartbeat',
    participantId: guest.participantId,
    participantToken: guest.participantToken
  });
  assert.equal(forbidden.status, 403);
  const back = mgr.joinRoom(created.roomId, { name: 'Aiza', inviteCode: created.inviteCode });
  assert.equal(back.ok, true);
  assert.notEqual(back.participantId, guest.participantId);
});

test('guest on HTTP fallback stays while heartbeats arrive; host is never dropped', () => {
  const { mgr, created, guest, room } = setup();
  mgr.markSocketState(created.roomId, guest.participantId, false);
  room.participants.get(guest.participantId).lastSeenAt = Date.now() - PARTICIPANT_GONE_MS + 5000;
  mgr.applyCommand(created.roomId, { action: 'heartbeat', participantId: guest.participantId, participantToken: guest.participantToken });
  assert.equal(mgr.takeMembershipChange(created.roomId), null);
  assert.equal(room.participants.size, 2);

  const host = room.participants.get(created.participantId);
  host.socketConnected = false;
  host.lastSeenAt = Date.now() - 10 * 60 * 1000;
  mgr.takeMembershipChange(created.roomId);
  assert.ok(room.participants.has(created.participantId));
  assert.equal(room.hostId, created.participantId);
});

test('invite links rotate: each copy is a new code, bare room id no longer lets strangers in', () => {
  const { mgr, created } = setup();
  assert.match(created.inviteCode, /^[A-Z0-9]{8}$/);

  const bare = mgr.joinRoom(created.roomId, { name: 'Estranho' });
  assert.equal(bare.ok, false);
  assert.equal(bare.code, 'INVITE_INVALID');
  const wrong = mgr.joinRoom(created.roomId, { name: 'Estranho', inviteCode: 'ZZZZZZZZ' });
  assert.equal(wrong.code, 'INVITE_INVALID');

  const a = mgr.issueInvite(created.roomId, { participantId: created.participantId, participantToken: created.participantToken });
  const b = mgr.issueInvite(created.roomId, { participantId: created.participantId, participantToken: created.participantToken });
  assert.equal(a.ok, true);
  assert.notEqual(a.inviteCode, b.inviteCode);
  assert.notEqual(a.inviteCode, created.inviteCode);
  assert.equal(mgr.joinRoom(created.roomId, { name: 'Amigo 1', inviteCode: a.inviteCode.toLowerCase() }).ok, true);
  assert.equal(mgr.joinRoom(created.roomId, { name: 'Amigo 2', inviteCode: b.inviteCode }).ok, true);

  const strangerIssue = mgr.issueInvite(created.roomId, { participantId: 'p_x', participantToken: 'nope' });
  assert.equal(strangerIssue.status, 403);

  // Codes survive Durable Object persistence
  const restored = new WatchTogetherManager();
  restored.importRoomRecord(JSON.parse(JSON.stringify(mgr.exportRoomRecord(created.roomId))));
  assert.equal(restored.joinRoom(created.roomId, { name: 'Amigo 3', inviteCode: a.inviteCode }).ok, true);
  assert.equal(restored.joinRoom(created.roomId, { name: 'Estranho' }).code, 'INVITE_INVALID');

  // Closing the room kills every link
  mgr.applyCommand(created.roomId, { action: 'close_room', participantId: created.participantId, participantToken: created.participantToken });
  assert.equal(mgr.joinRoom(created.roomId, { name: 'Tarde', inviteCode: a.inviteCode }).status, 410);
});

test('invite_issue goes through applyRoomCommand without broadcasting', async () => {
  const { mgr, created } = setup();
  const res = await mgr.applyRoomCommand(created.roomId, {
    action: 'invite_issue',
    participantId: created.participantId,
    participantToken: created.participantToken
  });
  assert.equal(res.ok, true);
  assert.equal(res.heartbeat, true);
  assert.match(res.inviteCode, /^[A-Z0-9]{8}$/);
  assert.equal(mgr.currentInviteCode(created.roomId), res.inviteCode);
});

test('rooms created before rotating invites keep working with the bare link', () => {
  const { mgr, created } = setup();
  const record = JSON.parse(JSON.stringify(mgr.exportRoomRecord(created.roomId)));
  delete record.inviteRequired;
  delete record.inviteCodes;
  const legacy = new WatchTogetherManager();
  legacy.importRoomRecord(record);
  assert.equal(legacy.joinRoom(created.roomId, { name: 'Antigo' }).ok, true);
});

test('client: ended session unloads the player, live iframe unloads when leaving, menu above player', () => {
  const js = fs.readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');
  const finalize = js.slice(js.indexOf('function finalizeClosedRoomUi'), js.indexOf('async function applyAuthoritativeRoomState'));
  assert.match(finalize, /destroyAdapter\(\)/);
  assert.match(js, /suspend\(\) \{[\s\S]*?about:blank/);
  assert.match(js, /adapter\.suspend\(\)/);
  assert.match(js, /\?convite=/);
  const css = fs.readFileSync(new URL('../public/watch-together.css', import.meta.url), 'utf8');
  assert.match(css, /\.wt-controls-dock \{\s*position: relative;\s*z-index: 20;/);
});

test('Durable Object drops a guest who left and the next poll sees the shorter list', async () => {
  const { WatchTogetherRoomDO } = await import('../src/worker.js');
  const store = new Map();
  const state = {
    storage: {
      async get(k) { const v = store.get(k); return v ? JSON.parse(JSON.stringify(v)) : undefined; },
      async put(k, v) { store.set(k, JSON.parse(JSON.stringify(v))); }
    },
    blockConcurrencyWhile: (fn) => fn()
  };
  const room = new WatchTogetherRoomDO(state, {});
  const post = (path, body) => room.fetch(new Request(`https://do.internal${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }));
  const created = await (await post('/create', { roomId: 'WT-PRES01', hostName: 'Cley', media })).json();
  const bare = await post('/join', { name: 'Estranho' });
  assert.equal(bare.status, 403);
  const guest = await (await post('/join', { name: 'Aiza', inviteCode: created.inviteCode })).json();
  assert.equal(guest.state.participants.length, 2);

  room.manager.rooms.get('WT-PRES01').participants.get(guest.participantId).lastSeenAt = Date.now() - PARTICIPANT_GONE_MS - 1;
  const polled = await (await room.fetch(new Request('https://do.internal/state'))).json();
  assert.deepEqual(polled.state.participants.map((p) => p.name), ['Cley']);
  const persisted = store.get('room');
  assert.equal(persisted.participants.length, 1, 'removal is persisted for cold restarts');
});

test('guest whose connection closed leaves the list in about 2 seconds', async () => {
  const { PARTICIPANT_SOCKET_GONE_MS } = await import('../src/shared/watch-together-engine.mjs');
  assert.ok(PARTICIPANT_SOCKET_GONE_MS <= 2000);
  const { mgr, created, guest, room } = setup();
  mgr.markSocketState(created.roomId, guest.participantId, false);
  assert.equal(mgr.takeMembershipChange(created.roomId), null, 'um refresh rápido não tira da lista');
  room.participants.get(guest.participantId).socketDroppedAt = Date.now() - PARTICIPANT_SOCKET_GONE_MS;
  const state = mgr.takeMembershipChange(created.roomId);
  assert.ok(state);
  assert.deepEqual(state.participants.map((p) => p.name), ['Cley']);

  // Voltou a tempo pelo WebSocket: continua na sala
  const again = setup();
  again.mgr.markSocketState(again.created.roomId, again.guest.participantId, false);
  again.mgr.joinRoom(again.created.roomId, {
    participantId: again.guest.participantId, participantToken: again.guest.participantToken, socketConnected: true
  });
  again.room.participants.get(again.guest.participantId).lastSeenAt = Date.now() - 5000;
  assert.equal(again.mgr.takeMembershipChange(again.created.roomId), null);
  assert.equal(again.room.participants.size, 2);

  // Host fechou e voltou: nunca sai sozinho
  const hostCase = setup();
  hostCase.mgr.markSocketState(hostCase.created.roomId, hostCase.created.participantId, false);
  hostCase.room.participants.get(hostCase.created.participantId).socketDroppedAt = Date.now() - 10000;
  hostCase.mgr.takeMembershipChange(hostCase.created.roomId);
  assert.ok(hostCase.room.participants.has(hostCase.created.participantId));
});

test('room Durable Object flushes the list ~2 s after a socket closes; page close closes the socket', () => {
  const worker = fs.readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.match(worker, /PARTICIPANT_SOCKET_GONE_MS \+ 60/);
  const client = fs.readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');
  assert.match(client, /addEventListener\('pagehide'/);
  assert.match(client, /\[300, 1200, 2500\]/);
});
