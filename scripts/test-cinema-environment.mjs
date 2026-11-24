import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { args, client, environment, percentile } from './environment-target.mjs';

const options = args();
const target = environment(options);
const get = client(target);
const rounds = Number(options.rounds ?? 2);
if (![1, 2].includes(rounds)) throw new Error('Informe uma ou duas rodadas.');
const limit = target.production ? 3 : 20;
const clients = new Set();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const roomId = () => 'TESTE-' + Date.now() + '-' + randomUUID().slice(0, 8).toUpperCase();
const payload = (room, name, identity = randomUUID()) => ({
  roomId: room, roomName: room, userName: name, clientId: identity, avatar: '🍿'
});
const check = (condition, message) => { if (!condition) throw new Error(message); };
const results = [];

async function report(id, run) {
  try { results.push({ id, status: 'PASSOU', details: await run() }); }
  catch (error) { results.push({ id, status: 'FALHOU', details: error.message }); }
}

function open(namespace = '/', destination = target.base) {
  return new Promise((resolve, reject) => {
    const socket = io(destination + namespace, { forceNew: true, transports: ['websocket'], timeout: 4500,
      reconnection: false, extraHeaders: { Origin: target.base } });
    clients.add(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', error => { socket.disconnect(); reject(new Error('Socket.IO: ' + error.message)); });
  });
}

async function close(socket) {
  if (!socket) return;
  if (socket.connected) socket.emit('leave_room');
  socket.disconnect();
}

async function send(socket, event, data) {
  return socket.timeout(2600).emitWithAck(event, data).catch(() => ({ error: 'Ack ausente: ' + event }));
}

async function accept(socket, body) {
  const ack = await send(socket, 'join_room', body);
  check(ack?.success, ack?.error || 'join_room sem confirmação.');
  return ack;
}

async function availability() {
  const id = roomId();
  const socket = await open();
  try {
    const join = await accept(socket, payload(id, 'Listagem'));
    check(join.room.id === id, 'Servidor criou a sala errada.');
    const response = await get(new URL('/api/rooms', target.base));
    check(response.ok, 'Listagem HTTP ' + response.status);
    const listed = await response.json();
    check(Array.isArray(listed) && !listed.some(room => String(room.id).startsWith('TESTE-')), 'Sala TESTE- vazou na listagem.');
    return { id, listedTestRooms: 0 };
  } finally { await close(socket); }
}

async function capacityAndLatency() {
  if (target.production) {
    results.push({ id: 'AC1/AC12', status: 'BLOQUEADO', details: 'Carga de 20 só é permitida no ambiente isolado.' });
    return;
  }
  const id = roomId();
  const sockets = await Promise.all(Array.from({ length: limit }, () => open()));
  let rejected = 0;
  let joined = [];
  try {
    const joins = await Promise.all(sockets.map((socket, index) => send(socket, 'join_room', payload(id, 'Cliente ' + index))));
    joined = sockets.filter((socket, index) => joins[index]?.success);
    rejected = joins.length - joined.length;
    await report('AC1', async () => {
      const lastRoom = joins.find(ack => ack?.success && ack.room?.participantCount === 20)?.room;
      check(joined.length === 20 && lastRoom?.maxSeats === 20, 'Entraram ' + joined.length + '/20. Recusados: ' + rejected + '.');
      const label = lastRoom.seatLayout?.rows?.map(row => row.label);
      const layoutSeats = lastRoom.seatLayout?.rows?.flatMap(row => row.seats.map(seat => seat.label));
      const expectedSeats = ['A', 'B', 'C', 'D'].flatMap(row => [1, 2, 3, 4, 5].map(column => row + column));
      const seatIds = lastRoom.seats.filter(Boolean).map(seat => seat.publicId);
      check(JSON.stringify(label) === JSON.stringify(['A', 'B', 'C', 'D']) &&
        JSON.stringify(layoutSeats) === JSON.stringify(expectedSeats) &&
        seatIds.every(Boolean) && new Set(seatIds).size === 20, 'Mapa ou lugares duplicados.');
      const extra = await open();
      try {
        const ack = await send(extra, 'join_room', payload(id, 'Cliente 21'));
        check(!ack?.success && /lotad|chei|poltrona/i.test(ack?.error || ''), 'O 21º não recebeu rejeição explícita.');
        return { joined: joined.length, refused: 1, layout: label };
      } finally { await close(extra); }
    });
    await report('AC12', async () => {
      const latencies = [], seen = new Map(), times = new Map();
      for (const socket of joined) socket.on('seat_reaction', message => {
        if (!times.has(message.socketId)) return;
        const key = socket.id + ':' + message.socketId;
        seen.set(key, (seen.get(key) || 0) + 1);
        latencies.push(performance.now() - times.get(message.socketId));
      });
      for (const socket of joined) { times.set(socket.id, performance.now()); socket.emit('send_reaction', { emoji: '🍿' }); }
      // Janela fixa de observação inclui duplicatas tardias; o limite de aceite continua em 500 ms.
      await pause(950);
      const p95 = percentile(latencies, .95);
      const duplicates = [...seen.values()].filter(count => count > 1).length;
      const summary = { joined: joined.length, rejected, expectedEvents: 400, events: latencies.length, duplicates, p95 };
      check(joined.length === 20 && latencies.length === 400 && !duplicates && p95 < 500, JSON.stringify(summary));
      return summary;
    });
  } finally { await Promise.all(sockets.map(close)); }
}

async function identity() {
  const first = await open();
  const guest = await open();
  const id = roomId();
  const person = payload(id, 'Visitante');
  let next, duplicate;
  try {
    await accept(first, payload(id, 'Anfitrião'));
    const initial = await accept(guest, person);
    const initialSeat = initial.room.seats.findIndex(seat => seat?.socketId === initial.mySocketId);
    guest.disconnect();
    next = await open();
    const reloaded = await accept(next, person);
    let replaced = false;
    next.on('session_replaced', () => { replaced = true; });
    duplicate = await open();
    const moved = await accept(duplicate, person);
    const movedSeat = moved.room.seats.findIndex(seat => seat?.socketId === moved.mySocketId);
    await pause(300);
    check(initial.myPublicId && reloaded.resumed && moved.resumed && replaced && initialSeat === movedSeat &&
      moved.room.participantCount === 2 && initial.myPublicId === moved.myPublicId && !JSON.stringify(moved).includes(person.clientId),
    JSON.stringify({ resumed: reloaded.resumed ?? null, duplicateResumed: moved.resumed ?? null,
      replaced, participantCount: moved.room.participantCount, initialSeat, movedSeat }));
    return { resumed: true, replaced, participantCount: moved.room.participantCount, seat: movedSeat };
  } finally { await Promise.all([first, guest, next, duplicate].map(close)); }
}

async function grace() {
  const host = await open(), guest = await open();
  const id = roomId();
  const states = [];
  const notices = [];
  host.on('room_state', state => states.push({ state, at: performance.now() }));
  host.on('room_notice', notice => notices.push(notice));
  try {
    await accept(host, payload(id, 'Host'));
    await accept(guest, payload(id, 'Ausente'));
    const began = performance.now();
    guest.disconnect();
    await pause(300);
    const reserved = [...states].reverse().find(entry => entry.at >= began)?.state;
    if (reserved?.participantCount === 1) throw new Error('A saída liberou a poltrona imediatamente, sem carência de 20 s.');
    await pause(20_250);
    const expired = [...states].reverse().find(entry => entry.at >= began && entry.state.participantCount === 1);
    const leaves = notices.filter(notice => notice.kind === 'leave').length;
    const elapsedMs = expired ? Math.round(expired.at - began) : null;
    check(elapsedMs >= 19_500 && elapsedMs <= 20_800 && leaves === 1, JSON.stringify({ elapsedMs, leaves }));
    return { elapsedMs, leaves };
  } finally { await Promise.all([host, guest].map(close)); }
}

async function ephemeral() {
  const host = await open();
  const other = await open();
  const state = [];
  const notices = [];
  const messages = [];
  const id = roomId();
  const hostIdentity = payload(id, 'Host');
  host.on('room_state', value => state.push(value));
  host.on('room_notice', value => notices.push(value));
  host.on('chat_message', value => messages.push(value));
  try {
    await accept(host, hostIdentity);
    await accept(other, payload(id, 'Amigo'));
    await send(other, 'select_seat', { seatIndex: 3 });
    await pause(1600);
    await send(other, 'select_seat', { seatIndex: 4 });
    other.emit('send_chat', { text: 'Mensagem humana de teste' });
    host.emit('toggle_room_setting', { setting: 'lights' });
    await pause(300);
    const snapshot = await accept(host, hostIdentity);
    const history = snapshot.room.chatHistory || state.at(-1)?.chatHistory || [];
    const system = history.filter(item => item.type !== 'user').length;
    const seats = notices.filter(item => item.kind === 'seat').length;
    const legacy = messages.filter(item => item.type === 'system').length;
    check(system === 0 && legacy === 0 && seats === 1 && notices.some(item => item.kind === 'join') &&
      notices.some(item => item.kind === 'lights') && history.some(item => item.text === 'Mensagem humana de teste'),
    JSON.stringify({ history: history.length, system, legacy, seatNotices: seats, noticeKinds: notices.map(item => item.kind) }));
    return { system, legacy, seatNotices: seats, userMessages: history.length };
  } finally { await Promise.all([host, other].map(close)); }
}

async function lateJoin() {
  const host = await open(), guest = await open();
  const id = roomId();
  try {
    const initial = await accept(host, payload(id, 'Host'));
    const ping = await send(host, 'clock_ping', {});
    check(Number.isFinite(ping.serverNow), 'clock_ping não retornou o relógio do servidor.');
    const command = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('playback_sync ausente.')), 2500);
      host.once('playback_sync', state => { clearTimeout(timeout); resolve(state); });
    });
    host.emit('playback_command', { action: 'play', currentTime: 120, playbackRate: 1 });
    const playing = await command;
    await pause(300);
    const joining = await accept(guest, payload(id, 'Entrante'));
    const sync = await send(guest, 'request_sync', {});
    const expected = playing.currentTime + (sync.playback?.serverTimestamp - playing.serverTimestamp) / 1000;
    const drift = Math.abs(sync.playback?.currentTime - expected);
    check(drift < 0.5 && sync.playback.stateVersion > initial.room.playback.stateVersion &&
      joining.room.media.driveFileId === initial.room.media.driveFileId &&
      sync.media?.driveFileId === initial.room.media.driveFileId, JSON.stringify({ drift, ack: sync.error }));
    return { driftSeconds: Math.round(drift * 1000) / 1000, version: sync.playback.stateVersion,
      effectiveTime: sync.playback.currentTime };
  } finally { await Promise.all([host, guest].map(close)); }
}

for (let round = 1; round <= rounds; round++) {
  results.push({ round, target: target.target });
  await report('TESTE-hidden', availability);
  try { await capacityAndLatency(); } catch (error) {
    results.push(...['AC1', 'AC12'].map(id => ({ id, status: 'BLOQUEADO', details: error.message })));
  }
  await report('AC2', identity);
  await report('AC3', grace);
  await report('AC6-server', ephemeral);
  await report('AC4-server', lateJoin);
  for (const socket of clients) socket.disconnect();
  clients.clear();
}
console.log(JSON.stringify(results, null, 2));
if (results.some(item => item.status && item.status !== 'PASSOU')) process.exitCode = 1;
