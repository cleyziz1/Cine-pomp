export const filmSyncPolicy = Object.freeze({ tolerance: 0.3, seekThreshold: 2, catchUpRate: 1.05, slowDownRate: 0.95 });
const LEASE_MS = 15000;
const MAX_SEATS = 20;
const roomKey = 'filmRoom';
const emptyClock = () => ({ currentTime: 0, status: 'paused', playbackRate: 1, serverTimestamp: Date.now() });

function target(clock, now = Date.now()) {
  const elapsed = clock.status === 'playing' && !clock.isBuffering ? Math.max(0, now - clock.serverTimestamp) / 1000 : 0;
  return { ...clock, sampledAt: clock.serverTimestamp, currentTime: clock.currentTime + elapsed * clock.playbackRate, serverTimestamp: now };
}

function send(socket, event, data) {
  if (socket.readyState === 1) socket.send(JSON.stringify({ event, data }));
}

export class FilmRoom {
  constructor(state, findMovie) {
    this.state = state;
    this.findMovie = findMovie;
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
      chatHistory: room.chatHistory, media: room.media, playback: target(room.clock) };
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
      if (!Number.isInteger(index)) return ack({ error: 'Sala lotada.' });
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
    if (event === 'request_sync') return ack({ media: room.media, playback: target(room.clock), serverNow: Date.now() });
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
      if (heartbeat) {
        if (!['playing','paused','seeking'].includes(p.status)) return;
        clock.status = p.status;
      } else {
        if (!['play','pause','seek'].includes(p.action)) return;
        if (p.action !== 'seek') clock.status = p.action === 'play' ? 'playing' : 'paused';
      }
      clock.currentTime = p.currentTime;
      clock.playbackRate = Number.isFinite(p.playbackRate) && p.playbackRate > 0 && p.playbackRate <= 16 ? p.playbackRate : 1;
      clock.isBuffering = heartbeat && Boolean(p.isBuffering);
      clock.serverTimestamp = Number.isFinite(p.sampledAt) ? Math.max(now - 2000, Math.min(now, p.sampledAt)) : now;
      await this.state.storage.put(roomKey, room);
      return this.broadcast(heartbeat ? 'playback_heartbeat' : 'playback_sync', target(clock));
    }
    if (event === 'change_media') {
      if (p.id || p.driveFileId) {
        const movie = await this.findMovie(p.id || p.driveFileId);
        if (!movie) return;
        room.media = movie;
        room.clock = emptyClock();
      }
      if (room.media && p.playerType === 'native') room.media.playerType = 'native';
      this.broadcast('media_changed', { media: room.media, playback: target(room.clock) });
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
      } else if (!members.some(m => m.seat.socketId === room.host) || changed || closedSocket) {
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
