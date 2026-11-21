// ============================================================================
// CINE POMPEIA — MOTOR AUTORITATIVO DE SALAS SINCRONIZADAS ("ASSISTIR OUTROS CONTEÚDOS")
// • Compartilhado entre Localhost (server.js + Socket.IO) e Cloudflare Workers (REST + WebSockets/DO)
// • Estado autoritativo, versões sequenciais, deduplicação de eventId, controle de permissões,
//   proteção contra spam/abuso, cálculo de posição esperada e recuperação pós-queda.
// ============================================================================

const ROOM_ID_RE = /^WT-[A-Z0-9]{4,12}$/;
const DEFAULT_MAX_PARTICIPANTS = 12;
const HARD_MAX_PARTICIPANTS = 30;
const MAX_CHAT_MESSAGES = 80;
const MAX_SEEN_EVENTS = 250;
const PARTICIPANT_STALE_MS = 45 * 1000;
const ROOM_IDLE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas sem atividade

function randomAlnum(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i++) out += chars[bytes[i] % chars.length];
    return out;
  }
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function randomSecretToken() {
  return `${randomAlnum(12)}_${randomAlnum(12)}`;
}

export function sanitizeDisplayName(raw, fallback = 'Convidado') {
  const clean = String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 26);
  return clean || fallback;
}

export function sanitizeAvatar(raw, fallback = '🎬') {
  const clean = String(raw || '').trim().slice(0, 8);
  return clean || fallback;
}

export function sanitizeChatText(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 320);
}

export function normalizeWatchTogetherRoomId(raw) {
  const upper = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
  if (!upper) return '';
  const prefixed = upper.startsWith('WT-') ? upper : `WT-${upper}`;
  return ROOM_ID_RE.test(prefixed) ? prefixed : '';
}

/**
 * Calcula a posição temporal esperada de uma sala no instante `nowMs` usando
 * o timestamp autoritativo do servidor.
 */
export function computeExpectedPlaybackPosition(playback, nowMs = Date.now()) {
  if (!playback) return 0;
  const base = Number(playback.basePositionSec) || 0;
  if (playback.status !== 'playing') {
    return Math.max(0, base);
  }
  const refTs = Number(playback.serverTimestampMs) || nowMs;
  const rate = Number(playback.playbackRate) || 1;
  const elapsedSec = Math.max(0, (nowMs - refTs) / 1000);
  const expected = base + elapsedSec * rate;
  const dur = Number(playback.durationSec) || 0;
  if (dur > 0) {
    return Math.min(dur, Math.max(0, expected));
  }
  return Math.max(0, expected);
}

export class WatchTogetherManager {
  constructor(options = {}) {
    this.rooms = new Map(); // roomId -> roomRecord
    this.rateLimits = new Map(); // key -> { count, windowStart }
    this.defaultMaxParticipants = Math.min(
      HARD_MAX_PARTICIPANTS,
      Math.max(2, Number(options.defaultMaxParticipants) || DEFAULT_MAX_PARTICIPANTS)
    );
  }

  checkRateLimit(key, maxRequests, windowMs) {
    const now = Date.now();
    const rec = this.rateLimits.get(key);
    if (!rec || now - rec.windowStart > windowMs) {
      this.rateLimits.set(key, { count: 1, windowStart: now });
      return true;
    }
    if (rec.count >= maxRequests) {
      return false;
    }
    rec.count += 1;
    return true;
  }

  cleanupIdleRooms(now = Date.now()) {
    for (const [roomId, room] of this.rooms.entries()) {
      if (now - room.lastActivityAt > ROOM_IDLE_TTL_MS) {
        this.rooms.delete(roomId);
      }
    }
  }

  pruneStaleParticipants(room, now = Date.now()) {
    let changed = false;
    for (const [pid, p] of room.participants.entries()) {
      // Participantes com WebSocket/Socket ativo são mantidos; REST sem heartbeat após STALE são marcados/removidos
      if (!p.socketConnected && now - p.lastSeenAt > PARTICIPANT_STALE_MS * 2) {
        room.participants.delete(pid);
        changed = true;
      } else if (!p.socketConnected && now - p.lastSeenAt > PARTICIPANT_STALE_MS) {
        if (p.connectionState !== 'reconnecting') {
          p.connectionState = 'reconnecting';
          changed = true;
        }
      }
    }
    if (changed) {
      this.ensureHostAssigned(room, now);
    }
    return changed;
  }

  ensureHostAssigned(room, now = Date.now()) {
    if (room.closed) return;
    if (room.hostId && room.participants.has(room.hostId)) return;
    const candidates = Array.from(room.participants.values()).sort((a, b) => a.joinedAt - b.joinedAt);
    if (candidates.length > 0) {
      const nextHost = candidates[0];
      room.hostId = nextHost.participantId;
      room.hostName = nextHost.name;
      nextHost.isHost = true;
      this.pushSystemMessage(room, `${nextHost.name} assumiu como anfitrião da sessão.`, now);
      room.version += 1;
    }
  }

  pushSystemMessage(room, text, now = Date.now()) {
    room.messages.push({
      id: `sys_${now}_${randomAlnum(4)}`,
      type: 'system',
      author: 'Sistema',
      avatar: '⚡',
      text,
      ts: now
    });
    if (room.messages.length > MAX_CHAT_MESSAGES) {
      room.messages.splice(0, room.messages.length - MAX_CHAT_MESSAGES);
    }
  }

  recordEventId(room, eventId) {
    if (!eventId) return true;
    const id = String(eventId).slice(0, 80);
    if (room.seenEventIds.has(id)) return false;
    room.seenEventIds.add(id);
    if (room.seenEventIds.size > MAX_SEEN_EVENTS) {
      const first = room.seenEventIds.values().next().value;
      room.seenEventIds.delete(first);
    }
    return true;
  }

  createRoom({ hostName, hostAvatar, media, maxParticipants, controlMode = 'host_only', clientIp = 'unknown' }) {
    this.cleanupIdleRooms();
    if (!this.checkRateLimit(`create:${clientIp}`, 20, 60 * 1000)) {
      return { ok: false, status: 429, error: 'Muitas salas criadas em pouco tempo. Aguarde um instante.' };
    }
    if (!media || !media.provider || !media.videoId) {
      return { ok: false, status: 400, error: 'Conteúdo inválido para criar a sala.' };
    }

    const now = Date.now();
    let roomId = `WT-${randomAlnum(6)}`;
    while (this.rooms.has(roomId)) {
      roomId = `WT-${randomAlnum(6)}`;
    }

    const participantId = `p_${randomAlnum(10)}`;
    const participantToken = randomSecretToken();
    const cleanHostName = sanitizeDisplayName(hostName, 'Anfitrião');
    const cleanAvatar = sanitizeAvatar(hostAvatar, '🎬');
    const clampedMax = Math.min(
      HARD_MAX_PARTICIPANTS,
      Math.max(2, Number(maxParticipants) || this.defaultMaxParticipants)
    );
    const validControlMode = controlMode === 'everyone' ? 'everyone' : 'host_only';

    const room = {
      roomId,
      hostId: participantId,
      hostName: cleanHostName,
      createdAt: now,
      lastActivityAt: now,
      maxParticipants: clampedMax,
      controlMode: validControlMode,
      closed: false,
      version: 1,
      lastEventId: `init_${now}`,
      seenEventIds: new Set(),
      media: {
        provider: media.provider,
        providerLabel: media.providerLabel || 'YouTube',
        videoId: media.videoId,
        contentType: media.contentType || 'video',
        canonicalUrl: media.canonicalUrl,
        embedUrl: media.embedUrl,
        title: String(media.title || `Vídeo (${media.videoId})`).slice(0, 180),
        author: String(media.author || media.providerLabel || 'Externo').slice(0, 120),
        thumbnailUrl: media.thumbnailUrl || '',
        durationSec: Number(media.durationSec) || 0
      },
      playback: {
        status: 'paused',
        basePositionSec: Math.max(0, Number(media.startSeconds) || 0),
        serverTimestampMs: now,
        playbackRate: 1,
        durationSec: Number(media.durationSec) || 0,
        updatedBy: cleanHostName
      },
      participants: new Map(),
      messages: []
    };

    room.participants.set(participantId, {
      participantId,
      token: participantToken,
      name: cleanHostName,
      avatar: cleanAvatar,
      isHost: true,
      connectionState: 'connected',
      socketConnected: false,
      joinedAt: now,
      lastSeenAt: now
    });

    this.pushSystemMessage(room, `${cleanHostName} criou a sala e carregou "${room.media.title}".`, now);
    this.rooms.set(roomId, room);

    return {
      ok: true,
      status: 201,
      roomId,
      participantId,
      participantToken,
      state: this.serializeRoomState(room, now)
    };
  }

  getRoom(roomId) {
    const norm = normalizeWatchTogetherRoomId(roomId);
    if (!norm) return null;
    const room = this.rooms.get(norm);
    if (!room) return null;
    this.pruneStaleParticipants(room);
    return room;
  }

  joinRoom(roomId, { name, avatar, participantId: existingPid, participantToken: existingToken, socketConnected = false }) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { ok: false, status: 404, error: 'Sala não encontrada ou expirada.' };
    }
    if (room.closed) {
      return { ok: false, status: 410, error: 'Esta sala foi encerrada pelo anfitrião.' };
    }

    const now = Date.now();
    // Reentrada / Reconexão autenticada do mesmo participante
    if (existingPid && existingToken && room.participants.has(existingPid)) {
      const existing = room.participants.get(existingPid);
      if (existing.token === existingToken) {
        existing.lastSeenAt = now;
        existing.connectionState = 'connected';
        if (socketConnected) existing.socketConnected = true;
        if (name) existing.name = sanitizeDisplayName(name, existing.name);
        if (avatar) existing.avatar = sanitizeAvatar(avatar, existing.avatar);
        room.lastActivityAt = now;
        return {
          ok: true,
          status: 200,
          reconnected: true,
          roomId: room.roomId,
          participantId: existing.participantId,
          participantToken: existing.token,
          state: this.serializeRoomState(room, now)
        };
      }
    }

    if (room.participants.size >= room.maxParticipants) {
      return {
        ok: false,
        status: 409,
        error: `Sala lotada (limite de ${room.maxParticipants} participantes).`
      };
    }

    const participantId = `p_${randomAlnum(10)}`;
    const participantToken = randomSecretToken();
    const cleanName = sanitizeDisplayName(name, `Convidado ${room.participants.size + 1}`);
    const cleanAvatar = sanitizeAvatar(avatar, '🍿');
    const isFirst = room.participants.size === 0;

    room.participants.set(participantId, {
      participantId,
      token: participantToken,
      name: cleanName,
      avatar: cleanAvatar,
      isHost: isFirst,
      connectionState: 'connected',
      socketConnected: Boolean(socketConnected),
      joinedAt: now,
      lastSeenAt: now
    });

    if (isFirst) {
      room.hostId = participantId;
      room.hostName = cleanName;
    }

    room.version += 1;
    room.lastActivityAt = now;
    this.pushSystemMessage(room, `${cleanName} entrou na sessão.`, now);

    return {
      ok: true,
      status: 200,
      reconnected: false,
      roomId: room.roomId,
      participantId,
      participantToken,
      state: this.serializeRoomState(room, now)
    };
  }

  authenticateParticipant(room, participantId, participantToken) {
    if (!room || !participantId || !participantToken) return null;
    const p = room.participants.get(participantId);
    if (!p || p.token !== participantToken) return null;
    p.lastSeenAt = Date.now();
    p.connectionState = 'connected';
    return p;
  }

  canParticipantControl(room, participant) {
    if (!room || !participant || room.closed) return false;
    if (room.controlMode === 'everyone') return true;
    return participant.participantId === room.hostId;
  }

  applyCommand(roomId, payload = {}) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { ok: false, status: 404, error: 'Sala não encontrada.' };
    }
    if (room.closed) {
      return { ok: false, status: 410, error: 'Esta sala já foi encerrada.' };
    }

    const participant = this.authenticateParticipant(room, payload.participantId, payload.participantToken);
    if (!participant) {
      return { ok: false, status: 403, error: 'Participante não autorizado nesta sala.' };
    }

    if (!this.checkRateLimit(`cmd:${room.roomId}:${participant.participantId}`, 45, 10 * 1000)) {
      return { ok: false, status: 429, error: 'Muitos comandos em sequência. Aguarde um segundo.' };
    }

    const eventId = payload.eventId ? String(payload.eventId).slice(0, 80) : '';
    if (eventId && !this.recordEventId(room, eventId)) {
      // Evento duplicado ignorado de forma idempotente
      return {
        ok: true,
        status: 200,
        duplicate: true,
        state: this.serializeRoomState(room)
      };
    }

    const action = String(payload.action || '').trim();
    const now = Date.now();

    if (action === 'heartbeat') {
      participant.lastSeenAt = now;
      participant.connectionState = 'connected';
      if (Number(payload.durationSec) > 0 && room.media.durationSec <= 0) {
        room.media.durationSec = Number(payload.durationSec);
        room.playback.durationSec = Number(payload.durationSec);
      }
      return { ok: true, status: 200, heartbeat: true, state: this.serializeRoomState(room, now) };
    }

    // Ações restritas estritamente ao Anfitrião
    if (action === 'set_control_mode' || action === 'close_room') {
      if (participant.participantId !== room.hostId) {
        return { ok: false, status: 403, error: 'Apenas o anfitrião pode executar esta ação.' };
      }
      if (action === 'set_control_mode') {
        room.controlMode = payload.controlMode === 'everyone' ? 'everyone' : 'host_only';
        room.version += 1;
        room.lastEventId = eventId || `mode_${now}`;
        room.lastActivityAt = now;
        this.pushSystemMessage(
          room,
          room.controlMode === 'everyone'
            ? `${participant.name} liberou o controle de reprodução para todos.`
            : `${participant.name} restringiu o controle apenas ao anfitrião.`,
          now
        );
        return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
      }
      if (action === 'close_room') {
        room.closed = true;
        room.playback.status = 'paused';
        room.playback.basePositionSec = computeExpectedPlaybackPosition(room.playback, now);
        room.playback.serverTimestampMs = now;
        room.version += 1;
        room.lastEventId = eventId || `close_${now}`;
        room.lastActivityAt = now;
        this.pushSystemMessage(room, `${participant.name} encerrou a sala.`, now);
        return { ok: true, status: 200, closed: true, state: this.serializeRoomState(room, now) };
      }
    }

    // Ações de controle de reprodução / troca de vídeo
    if (!this.canParticipantControl(room, participant)) {
      return {
        ok: false,
        status: 403,
        error: 'Apenas o anfitrião pode controlar a reprodução nesta sala.'
      };
    }

    const currentExpected = computeExpectedPlaybackPosition(room.playback, now);
    const requestedPos =
      typeof payload.currentTime === 'number' && Number.isFinite(payload.currentTime) && payload.currentTime >= 0
        ? payload.currentTime
        : currentExpected;
    const requestedRate =
      typeof payload.playbackRate === 'number' && payload.playbackRate >= 0.25 && payload.playbackRate <= 2
        ? payload.playbackRate
        : room.playback.playbackRate || 1;
    const requestedDuration =
      typeof payload.durationSec === 'number' && Number.isFinite(payload.durationSec) && payload.durationSec > 0
        ? payload.durationSec
        : room.playback.durationSec || 0;

    if (action === 'play') {
      room.playback = {
        status: 'playing',
        basePositionSec: requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastEventId = eventId || `play_${now}`;
      room.lastActivityAt = now;
      this.pushSystemMessage(room, `${participant.name} iniciou a reprodução.`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'pause') {
      room.playback = {
        status: 'paused',
        basePositionSec: requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastEventId = eventId || `pause_${now}`;
      room.lastActivityAt = now;
      this.pushSystemMessage(room, `${participant.name} pausou a reprodução.`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'seek') {
      room.playback = {
        status: payload.keepStatus === 'paused' ? 'paused' : payload.keepStatus === 'playing' ? 'playing' : room.playback.status,
        basePositionSec: requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastEventId = eventId || `seek_${now}`;
      room.lastActivityAt = now;
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'change_video') {
      const nextMedia = payload.media;
      if (!nextMedia || !nextMedia.provider || !nextMedia.videoId) {
        return { ok: false, status: 400, error: 'Novo vídeo inválido.' };
      }
      room.media = {
        provider: nextMedia.provider,
        providerLabel: nextMedia.providerLabel || 'YouTube',
        videoId: nextMedia.videoId,
        contentType: nextMedia.contentType || 'video',
        canonicalUrl: nextMedia.canonicalUrl,
        embedUrl: nextMedia.embedUrl,
        title: String(nextMedia.title || `Vídeo (${nextMedia.videoId})`).slice(0, 180),
        author: String(nextMedia.author || nextMedia.providerLabel || 'Externo').slice(0, 120),
        thumbnailUrl: nextMedia.thumbnailUrl || '',
        durationSec: Number(nextMedia.durationSec) || 0
      };
      room.playback = {
        status: 'paused',
        basePositionSec: Math.max(0, Number(nextMedia.startSeconds) || 0),
        serverTimestampMs: now,
        playbackRate: 1,
        durationSec: Number(nextMedia.durationSec) || 0,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastEventId = eventId || `video_${now}`;
      room.lastActivityAt = now;
      this.pushSystemMessage(room, `${participant.name} trocou o conteúdo para "${room.media.title}".`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    return { ok: false, status: 400, error: `Comando desconhecido: ${action}` };
  }

  addChatMessage(roomId, { participantId, participantToken, text, eventId }) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, status: 404, error: 'Sala não encontrada.' };
    if (room.closed) return { ok: false, status: 410, error: 'Esta sala foi encerrada.' };

    const participant = this.authenticateParticipant(room, participantId, participantToken);
    if (!participant) return { ok: false, status: 403, error: 'Participante não autorizado.' };

    if (!this.checkRateLimit(`chat:${room.roomId}:${participant.participantId}`, 15, 10 * 1000)) {
      return { ok: false, status: 429, error: 'Você está enviando mensagens rápido demais.' };
    }

    const cleanText = sanitizeChatText(text);
    if (!cleanText) return { ok: false, status: 400, error: 'Mensagem vazia.' };

    if (eventId && !this.recordEventId(room, eventId)) {
      return { ok: true, status: 200, duplicate: true, state: this.serializeRoomState(room) };
    }

    const now = Date.now();
    const msg = {
      id: `msg_${now}_${randomAlnum(4)}`,
      type: 'chat',
      participantId: participant.participantId,
      author: participant.name,
      avatar: participant.avatar,
      isHost: participant.participantId === room.hostId,
      text: cleanText,
      ts: now
    };
    room.messages.push(msg);
    if (room.messages.length > MAX_CHAT_MESSAGES) {
      room.messages.splice(0, room.messages.length - MAX_CHAT_MESSAGES);
    }
    room.version += 1;
    room.lastActivityAt = now;

    return { ok: true, status: 200, message: msg, state: this.serializeRoomState(room, now) };
  }

  leaveRoom(roomId, { participantId, participantToken }) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, status: 404, error: 'Sala não encontrada.' };

    const participant = this.authenticateParticipant(room, participantId, participantToken);
    if (!participant) return { ok: false, status: 403, error: 'Participante não autorizado.' };

    const now = Date.now();
    room.participants.delete(participantId);
    room.version += 1;
    room.lastActivityAt = now;
    this.pushSystemMessage(room, `${participant.name} saiu da sala.`, now);
    this.ensureHostAssigned(room, now);

    return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
  }

  markSocketState(roomId, participantId, connected) {
    const room = this.getRoom(roomId);
    if (!room) return null;
    const p = room.participants.get(participantId);
    if (!p) return null;
    p.socketConnected = Boolean(connected);
    p.connectionState = connected ? 'connected' : 'reconnecting';
    p.lastSeenAt = Date.now();
    return this.serializeRoomState(room);
  }

  serializeRoomState(room, now = Date.now()) {
    const expectedPositionSec = computeExpectedPlaybackPosition(room.playback, now);
    const participants = Array.from(room.participants.values()).map((p) => ({
      participantId: p.participantId,
      name: p.name,
      avatar: p.avatar,
      isHost: p.participantId === room.hostId,
      connectionState: p.connectionState,
      joinedAt: p.joinedAt
    }));

    return {
      roomId: room.roomId,
      hostId: room.hostId,
      hostName: room.hostName,
      createdAt: room.createdAt,
      lastActivityAt: room.lastActivityAt,
      serverNowMs: now,
      maxParticipants: room.maxParticipants,
      controlMode: room.controlMode,
      closed: Boolean(room.closed),
      version: room.version,
      lastEventId: room.lastEventId,
      media: { ...room.media },
      playback: {
        ...room.playback,
        expectedPositionSec: Number(expectedPositionSec.toFixed(3))
      },
      participantCount: participants.length,
      participants,
      messages: room.messages.slice(-50)
    };
  }
}
