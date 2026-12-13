export const filmSyncPolicy = Object.freeze({
  tolerance: 0.3, seekThreshold: 2, catchUpRate: 1.05, slowDownRate: 0.95,
  // Barreira de prontidão: no play e no seek com o filme rodando, a sala segura o relógio
  // até todos terem o trecho carregado e então começa no mesmo instante para todos.
  readyBarrier: 1, prebufferSec: 5, seekPrebufferSec: 2.5, stallPrebufferSec: 4, startHoldMs: 10000, stallHoldMs: 6000, stallCooldownMs: 45000, startLeadMs: 350
});
const LEASE_MS = 15000;
const MAX_SEATS = 20;
const roomKey = 'filmRoom';
const emptyClock = () => ({ currentTime: 0, status: 'paused', playbackRate: 1, serverTimestamp: Date.now() });

// Relógio projetado para "agora". Com espera ativa ou início agendado no futuro o tempo não avança.
export function clockTarget(clock, now = Date.now(), nameOf = null) {
  const running = clock.status === 'playing' && !clock.isBuffering && !clock.hold;
  const elapsed = running ? Math.max(0, now - clock.serverTimestamp) / 1000 : 0;
  const out = { ...clock, sampledAt: clock.serverTimestamp, currentTime: clock.currentTime + elapsed * clock.playbackRate,
    serverTimestamp: running ? Math.max(now, clock.serverTimestamp) : now };
  delete out.lockUntil;
  delete out.startAt;
  delete out.startInMs;
  if (running && clock.serverTimestamp > now) {
    out.startAt = clock.serverTimestamp;
    out.startInMs = clock.serverTimestamp - now;
  }
  if (clock.hold) {
    out.isBuffering = true;
    out.hold = { reason: clock.hold.reason, deadline: clock.hold.deadline, prebufferSec: clock.hold.prebufferSec,
      waiting: nameOf ? clock.hold.waitingFor.filter(id => !clock.hold.ready?.includes(id)).map(nameOf).filter(Boolean) : [] };
  }
  return out;
}
const target = clockTarget;

// Começa a esperar por todos (play/seek) ou por quem travou (stall). O relógio fica parado em position.
// reason: 'play' (sair do pause), 'seek' (pulo com o filme rodando) ou 'stall' (alguém travou).
export function beginHold(clock, now, { position, waitingFor, reason = 'play', policy = filmSyncPolicy }) {
  clock.currentTime = Math.max(0, position);
  clock.status = 'playing';
  clock.isBuffering = false;
  clock.serverTimestamp = now;
  delete clock.lockUntil;
  clock.hold = { reason, since: now, deadline: now + (reason === 'stall' ? policy.stallHoldMs : policy.startHoldMs),
    waitingFor: [...new Set(waitingFor)], ready: [],
    prebufferSec: reason === 'seek' ? policy.seekPrebufferSec : reason === 'stall' ? policy.stallPrebufferSec : policy.prebufferSec };
  return clock;
}

export function clearHold(clock) {
  delete clock.hold;
  delete clock.lockUntil;
  return clock;
}

// Registra o estado de buffer de um participante. Retorna true se a sala precisa ser avisada.
export function noteBufferState(clock, userId, report, now, { stalls, policy = filmSyncPolicy } = {}) {
  const position = Number(report?.position);
  if (clock.hold) {
    const near = Number.isFinite(position) && Math.abs(position - clock.currentTime) <= 1.2;
    const ready = clock.hold.ready.filter(id => id !== userId);
    if (report?.ready && near) ready.push(userId);
    const changed = ready.length !== clock.hold.ready.length;
    clock.hold.ready = ready;
    return changed;
  }
  if (!report?.stalled || clock.status !== 'playing' || clock.isBuffering || clock.serverTimestamp > now) return false;
  if (stalls) {
    if ((stalls.get(userId) || 0) > now) return false;
    stalls.set(userId, now + policy.stallCooldownMs);
  }
  const frozen = clockTarget(clock, now).currentTime;
  beginHold(clock, now, { position: frozen, waitingFor: [userId], reason: 'stall', policy });
  return true;
}

// Solta a espera quando todos os aguardados (ainda presentes) estão prontos ou o prazo acabou.
// O início fica alguns centésimos no futuro para que todos recebam a ordem antes de tocar.
export function settleHold(clock, activeIds, now, policy = filmSyncPolicy) {
  if (!clock.hold) return false;
  const active = new Set(activeIds);
  const pending = clock.hold.waitingFor.filter(id => active.has(id) && !clock.hold.ready.includes(id));
  if (pending.length && clock.hold.deadline > now) return false;
  delete clock.hold;
  clock.status = 'playing';
  clock.isBuffering = false;
  clock.serverTimestamp = now + policy.startLeadMs;
  clock.lockUntil = clock.serverTimestamp + 1500;
  return true;
}

// Durante a espera e logo após o início agendado o batimento do anfitrião (ainda pausado) não manda no relógio.
export function acceptsHostHeartbeat(clock, now) {
  return !clock.hold && !(clock.lockUntil > now);
}

function send(socket, event, data) {
  if (socket.readyState === 1) socket.send(JSON.stringify({ event, data }));
}

export class FilmRoom {
  constructor(state, findMovie) {
    this.state = state;
    this.findMovie = findMovie;
    this.stalls = new Map();
    this.holdTimer = null;
  }

  nameOf() {
    const names = new Map(this.members().map(m => [m.userId, m.seat.name]));
    return id => names.get(id);
  }

  playback(room, now = Date.now()) {
    return target(room.clock, now, this.nameOf());
  }

  // Confere o prazo/prontidão da espera. Se soltar, grava e avisa a sala.
  async settle(room, now = Date.now()) {
    if (!room?.clock?.hold) return false;
    if (!settleHold(room.clock, this.members().map(m => m.userId), now)) return false;
    await this.state.storage.put(roomKey, room);
    this.broadcast('playback_sync', { action: 'play', ...this.playback(room, now) });
    return true;
  }

  async armHoldTimer(room) {
    clearTimeout(this.holdTimer);
    if (!room?.clock?.hold) return;
    // O alarme cobre o caso de o Durable Object hibernar antes do prazo.
    const alarm = await this.state.storage.getAlarm?.();
    if (alarm == null || alarm > room.clock.hold.deadline + 50) await this.state.storage.setAlarm(room.clock.hold.deadline + 50);
    this.holdTimer = setTimeout(() => {
      const run = async () => this.settle(await this.state.storage.get(roomKey));
      (this.state.blockConcurrencyWhile ? this.state.blockConcurrencyWhile(run) : run()).catch(() => {});
    }, Math.max(0, room.clock.hold.deadline - Date.now()) + 50);
  }

  async open(id) {
    const pair = new WebSocketPair();
    const [client, socket] = Object.values(pair);
    this.state.acceptWebSocket(socket);
    socket.serializeAttachment({ id, expires: Date.now() + LEASE_MS });
    if (await this.state.storage.getAlarm() == null) await this.state.storage.setAlarm(Date.now() + LEASE_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  members() {
    return this.state.getWebSockets().map(socket => ({ socket, ...socket.deserializeAttachment() }))
      .filter(member => member.socket.readyState === 1 && member.userId && member.expires > Date.now());
  }

  snapshot(room) {
    const members = this.members();
    const seats = Array(MAX_SEATS).fill(null);
    for (const { seat } of members) seats[seat.seatIndex] = seat;
    return { id: room.id, name: room.id, hostSocketId: room.host, seats, participantCount: members.length,
      maxSeats: MAX_SEATS, syncPolicy: filmSyncPolicy, lightsOff: room.lightsOff, freeControl: false, hasPassword: Boolean(room.password),
      chatHistory: room.chatHistory, media: room.media, playback: this.playback(room) };
  }

  broadcast(event, data) {
    for (const { socket } of this.members()) send(socket, event, data);
  }

  async message(socket, raw) {
    if (typeof raw !== 'string' || raw.length > 16384) return socket.close(1009, 'Mensagem inválida');
    let msg;
    try { msg = JSON.parse(raw); } catch { return socket.close(1007, 'JSON inválido'); }
    if (!msg || typeof msg !== 'object') return;
    const { event, ackId } = msg;
    const p = msg.payload || {};
    const session = socket.deserializeAttachment();
    if (session.expires <= Date.now()) return socket.close(1000, 'Presença expirada');
    const ack = data => { if (ackId) socket.send(JSON.stringify({ ackId, data })); };
    let room = await this.state.storage.get(roomKey);
    if (event === 'join_room') {
      if (session.userId || !/^[a-z0-9_-]{16,96}$/i.test(String(p.clientId || '')) || session.id !== p.roomId) {
        return ack({ error: 'Identidade ou sala inválida.' });
      }
      const members = this.members();
      const previous = members.find(m => m.userId === p.clientId);
      const saved = room?.reservations?.find(r => r.until > Date.now() && r.userId === p.clientId);
      const token = previous?.resumeToken || saved?.resumeToken;
      if (room && room.password !== String(p.password || '') && !(token && token === p.resumeToken)) return ack({ error: 'Senha incorreta.' });
      if (!previous && members.length >= MAX_SEATS) return ack({ error: 'Sala lotada.' });
      if (!room) room = { id: session.id, password: String(p.password || ''), media: await this.findMovie(), clock: emptyClock(), chatHistory: [], lightsOff: false };
      delete room.emptyUntil;
      const reservations = (room.reservations || []).filter(r => r.until > Date.now());
      const reserved = reservations.find(r => r.userId === p.clientId);
      room.reservations = reservations.filter(r => r !== reserved);
      const used = new Set(members.map(m => m.seat.seatIndex));
      for (const r of room.reservations) used.add(r.seat.seatIndex);
      let index = previous?.seat.seatIndex ?? reserved?.seat.seatIndex ?? p.preferredSeat;
      if (!previous && (!Number.isInteger(index) || index < 0 || index >= MAX_SEATS || used.has(index))) {
        index = Array.from({ length: MAX_SEATS }, (_, i) => i).find(i => !used.has(i));
      }
      if (!Number.isInteger(index)) {
        // Lugares só guardados para quem acabou de sair: avisa quando o primeiro vence para o cliente tentar de novo.
        const soonest = Math.min(...room.reservations.map(r => r.until));
        return ack({ error: 'Sala lotada.', ...(Number.isFinite(soonest) ? { retryAfterMs: Math.max(250, soonest - Date.now() + 250) } : {}) });
      }
      const socketId = previous?.seat.socketId || reserved?.seat.socketId || crypto.randomUUID();
      if (previous) {
        send(previous.socket, 'session_replaced', { roomId: room.id });
        previous.socket.serializeAttachment({ id: room.id, expires: 0 });
        previous.socket.close(1000, 'Sessão retomada');
      }
      if (!members.some(m => m.seat.socketId === room.host) && !reservations.some(r => r.seat.socketId === room.host)) room.host = socketId;
      const seat = { socketId, connected: true, seatIndex: index, joinedAt: previous?.seat.joinedAt || Date.now(),
        name: String(p.userName || 'Convidado').slice(0, 22), avatar: String(p.avatar || '🍿').slice(0, 16) };
      const resumeToken = token || crypto.randomUUID();
      socket.serializeAttachment({ ...session, userId: p.clientId, resumeToken, seat, expires: Date.now() + LEASE_MS });
      await this.state.storage.put(roomKey, room);
      const snapshot = this.snapshot(room);
      ack({ success: true, resumeToken, room: snapshot, mySocketId: socketId, serverNow: Date.now() });
      this.broadcast('room_state', snapshot);
      return;
    }
    if (!session.userId || !room) return;
    const seat = session.seat;
    const host = room.host === seat.socketId;
    session.expires = Date.now() + LEASE_MS;
    socket.serializeAttachment(session);
    if (event === 'presence_ping' || event === 'presence_heartbeat') return;
    if (event === 'clock_ping') return ack({ serverNow: Date.now() });
    if (room.clock.hold && await this.settle(room)) room = await this.state.storage.get(roomKey);
    if (event === 'request_sync') return ack({ media: room.media, playback: this.playback(room), serverNow: Date.now() });
    if (event === 'buffer_state') {
      const now = Date.now();
      const wasHolding = Boolean(room.clock.hold);
      if (!noteBufferState(room.clock, session.userId, p, now, { stalls: this.stalls })) return;
      if (await this.settle(room, now)) return;
      await this.state.storage.put(roomKey, room);
      if (!wasHolding) {
        await this.armHoldTimer(room);
        return this.broadcast('playback_sync', { action: 'hold', ...this.playback(room, now) });
      }
      return this.broadcast('playback_heartbeat', this.playback(room, now));
    }
    if (event === 'send_reaction') return this.broadcast('seat_reaction', { ...seat, userName: seat.name, emoji: String(p.emoji || '🍿').slice(0, 16) });
    if (event === 'send_chat') {
      const msg = { type: 'user', id: crypto.randomUUID(), socketId: seat.socketId, userName: seat.name, avatar: seat.avatar,
        text: String(p.text || '').trim().slice(0, 400), timestamp: new Date().toLocaleTimeString('pt-BR', {timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit'}) };
      if (!msg.text) return;
      room.chatHistory = [...room.chatHistory.slice(-49), msg];
      await this.state.storage.put(roomKey, room);
      return this.broadcast('chat_message', msg);
    }
    if (event === 'select_seat') {
      if (!Number.isInteger(p.seatIndex) || p.seatIndex < 0 || p.seatIndex >= MAX_SEATS || (this.members().some(m => m.seat.seatIndex === p.seatIndex) || room.reservations?.some(r => r.until > Date.now() && r.seat.seatIndex === p.seatIndex))) return;
      seat.seatIndex = p.seatIndex;
      socket.serializeAttachment(session);
      return this.broadcast('room_state', this.snapshot(room));
    }
    if (!host) return;
    if (event === 'host_time_heartbeat' || event === 'playback_command') {
      if (!Number.isFinite(p.currentTime) || p.currentTime < 0) return;
      const heartbeat = event === 'host_time_heartbeat';
      const now = Date.now();
      const clock = room.clock;
      const rate = Number.isFinite(p.playbackRate) && p.playbackRate > 0 && p.playbackRate <= 16 ? p.playbackRate : 1;
      if (heartbeat) {
        if (!['playing','paused','seeking'].includes(p.status)) return;
        if (!acceptsHostHeartbeat(clock, now)) return;
        clock.status = p.status;
      } else {
        if (!['play','pause','seek'].includes(p.action)) return;
        // Play, ou seek com o filme rodando: todos carregam o trecho antes de começar juntos.
        if (p.action === 'play' || (p.action === 'seek' && clock.status === 'playing')) {
          clock.playbackRate = rate;
          beginHold(clock, now, { position: p.currentTime, waitingFor: this.members().map(m => m.userId), reason: p.action });
          await this.state.storage.put(roomKey, room);
          await this.armHoldTimer(room);
          return this.broadcast('playback_sync', { action: p.action, ...this.playback(room, now) });
        }
        clearHold(clock);
        if (p.action === 'pause') clock.status = 'paused';
      }
      clock.currentTime = p.currentTime;
      clock.playbackRate = rate;
      clock.isBuffering = heartbeat && Boolean(p.isBuffering);
      clock.serverTimestamp = Number.isFinite(p.sampledAt) ? Math.max(now - 2000, Math.min(now, p.sampledAt)) : now;
      await this.state.storage.put(roomKey, room);
      return this.broadcast(heartbeat ? 'playback_heartbeat' : 'playback_sync', { action: p.action, ...this.playback(room, now) });
    }
    if (event === 'change_media') {
      if (p.id || p.driveFileId) {
        const movie = await this.findMovie(p.id || p.driveFileId);
        if (!movie) return;
        room.media = movie;
        room.clock = emptyClock();
      }
      if (room.media && p.playerType === 'native') room.media.playerType = 'native';
      this.broadcast('media_changed', { media: room.media, playback: this.playback(room) });
    } else if (event === 'transfer_host' && this.members().some(m => m.seat.socketId === p.targetSocketId)) {
      room.host = p.targetSocketId;
    } else if (event === 'toggle_room_setting' && p.setting === 'lights') {
      room.lightsOff = !room.lightsOff;
    } else if (event === 'trigger_clapperboard' && Number.isFinite(p.targetTime)) {
      this.broadcast('clapperboard_countdown', { targetTime: p.targetTime, actorName: seat.name });
    } else return;
    await this.state.storage.put(roomKey, room);
    this.broadcast('room_state', this.snapshot(room));
  }

  async reap(closedSocket) {
    const now = Date.now();
    let changed = false;
    let next = Infinity;
    const room = await this.state.storage.get(roomKey);
    const reservations = (room?.reservations || []).filter(r => r.until > now);
    const sockets = new Set(this.state.getWebSockets());
    if (closedSocket) sockets.add(closedSocket);
    for (const socket of sockets) {
      const session = socket.deserializeAttachment();
      if (socket === closedSocket || session.expires <= now) {
        if (session.userId && !this.members().some(m => m.socket !== socket && m.userId === session.userId)) {
          reservations.push({ userId: session.userId, resumeToken: session.resumeToken, seat: session.seat, until: now + LEASE_MS });
        }
        changed ||= Boolean(session.userId);
        socket.serializeAttachment({ id: session.id, expires: 0 });
        if (socket.readyState < 3) socket.close(1000, 'Presença encerrada');
      } else {
        next = Math.min(next, session.expires);
      }
    }
    if (room) {
      room.reservations = reservations;
      for (const r of reservations) next = Math.min(next, r.until);
      const members = this.members();
      if (!members.length) {
        if (room.emptyUntil && room.emptyUntil <= now) await this.state.storage.delete(roomKey);
        else {
          room.emptyUntil ||= now + LEASE_MS;
          next = Math.min(next, room.emptyUntil);
          await this.state.storage.put(roomKey, room);
        }
      } else if ((room.clock?.hold && await this.settle(room, now)) || !members.some(m => m.seat.socketId === room.host) || changed || closedSocket) {
        if (!members.some(m => m.seat.socketId === room.host) && !reservations.some(r => r.seat.socketId === room.host)) {
          room.host = members[0].seat.socketId;
        }
        await this.state.storage.put(roomKey, room);
        this.broadcast('room_state', this.snapshot(room));
      }
    }
    if (Number.isFinite(next)) await this.state.storage.setAlarm(next);
  }
}
