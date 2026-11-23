// ============================================================================
// CINE POMPEIA — MOTOR AUTORITATIVO DE SALAS SINCRONIZADAS (STREAMING 5.0)
// • Máquina de Estados Consistente: INITIALIZING | READY | PLAYING | PAUSED | BUFFERING | ENDED | CLOSED
// • Compartilhado entre Localhost (server.js + Socket.IO) e Cloudflare Durable Objects SQLite
// • Encerramento (close_room) 100% idempotente + proteção contra eventos obsoletos sobrescrevendo PAUSED
// • Exportação/hidratação de snapshot para persistência transacional em Durable Object SQLite
// ============================================================================

const ROOM_ID_RE = /^WT-[A-Z0-9]{4,12}$/;
const DEFAULT_MAX_PARTICIPANTS = 12;
const HARD_MAX_PARTICIPANTS = 30;
const MAX_CHAT_MESSAGES = 80;
const MAX_SEEN_EVENTS = 250;
const PARTICIPANT_STALE_MS = 45 * 1000;
const PARTICIPANT_PRUNE_TTL_MS = 30 * 60 * 1000; // 30 min sem atividade antes de remover convidado desconectado
const ROOM_IDLE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas sem atividade

export const SESSION_STATES = Object.freeze({
  INITIALIZING: 'INITIALIZING',
  READY: 'READY',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  BUFFERING: 'BUFFERING',
  ENDED: 'ENDED',
  CLOSED: 'CLOSED'
});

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

export function generateWatchTogetherRoomId() {
  return `WT-${randomAlnum(6)}`;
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

const MAX_PLAYLIST_ITEMS = 200;

export function sanitizePlaylistItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  for (let i = 0; i < Math.min(rawItems.length, MAX_PLAYLIST_ITEMS); i++) {
    const item = rawItems[i];
    if (typeof item === 'string') {
      const vid = item.trim().slice(0, 32);
      if (vid) out.push({ index: i, videoId: vid, title: '' });
    } else if (item && typeof item === 'object') {
      const vid = String(item.videoId || '').trim().slice(0, 32);
      if (!vid) continue;
      out.push({
        index: Number.isFinite(Number(item.index)) ? Math.max(0, Math.floor(Number(item.index))) : i,
        videoId: vid,
        title: String(item.title || '').trim().slice(0, 180)
      });
    }
  }
  return out;
}

export function buildNormalizedRoomMedia(media = {}) {
  const isPlaylist =
    media.mediaKind === 'PLAYLIST' ||
    media.contentType === 'playlist' ||
    Boolean(media.playlistId && String(media.playlistId).trim());
  const playlistId = isPlaylist ? String(media.playlistId || '').trim().slice(0, 64) : '';
  const playlistItems = isPlaylist ? sanitizePlaylistItems(media.playlistItems) : [];
  const playlistIndex = isPlaylist ? Math.max(0, Math.floor(Number(media.playlistIndex) || 0)) : 0;
  const playlistTotalItems = isPlaylist
    ? Math.max(playlistItems.length, Math.max(0, Math.floor(Number(media.playlistTotalItems) || 0)))
    : 0;
  const videoId = String(media.videoId || playlistId || '').trim();

  return {
    provider: media.provider || 'youtube',
    providerLabel: media.providerLabel || (isPlaylist ? 'YouTube Playlist' : 'YouTube'),
    mediaKind: isPlaylist ? 'PLAYLIST' : 'VIDEO',
    contentType: isPlaylist ? 'playlist' : media.contentType || 'video',
    playlistId,
    playlistTitle: isPlaylist ? String(media.playlistTitle || '').trim().slice(0, 180) : '',
    playlistIndex,
    playlistTotalItems,
    playlistItems,
    initialVideoId: isPlaylist ? String(media.initialVideoId || '').trim() : '',
    videoId,
    canonicalUrl: media.canonicalUrl || '',
    embedUrl: media.embedUrl || '',
    streamUrl: media.streamUrl || '',
    title: String(media.title || (isPlaylist ? `Playlist (${playlistId})` : `Vídeo (${videoId})`)).slice(0, 180),
    author: String(media.author || media.providerLabel || 'Externo').slice(0, 120),
    thumbnailUrl: media.thumbnailUrl || '',
    durationSec: Number(media.durationSec) || 0,
    capabilities: media.capabilities || null
  };
}

export function buildQueueItem(media = {}, addedBy = null, now = Date.now(), status = 'queued') {
  const norm = buildNormalizedRoomMedia(media);
  return {
    id: `qi_${randomAlnum(10)}`,
    media: norm,
    addedBy: {
      participantId: addedBy && addedBy.participantId ? String(addedBy.participantId) : 'system',
      name: sanitizeDisplayName(addedBy && addedBy.name, 'Anfitrião'),
      avatar: sanitizeAvatar(addedBy && addedBy.avatar, '🎬')
    },
    addedAt: now,
    status: status === 'playing' || status === 'played' || status === 'unavailable' ? status : 'queued',
    unavailableReason: '',
    sourcePlaylistId: String(media.sourcePlaylistId || norm.playlistId || '').trim().slice(0, 64)
  };
}

export function expandMediaIntoQueueItems(media = {}, addedBy = null, now = Date.now()) {
  const norm = buildNormalizedRoomMedia(media);
  if (norm.mediaKind === 'PLAYLIST' && Array.isArray(norm.playlistItems) && norm.playlistItems.length > 0) {
    return norm.playlistItems.map((it, idx) => {
      const vid = String(it.videoId || '').trim();
      const itemTitle = String(it.title || '').trim() || `Vídeo ${idx + 1} (${vid})`;
      const itemAuthor = String(it.author || norm.author || 'YouTube').trim().slice(0, 120);
      const itemThumb = it.thumbnailUrl || (/^[A-Za-z0-9_-]{11}$/.test(vid) ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : '');
      return buildQueueItem(
        {
          provider: norm.provider || 'youtube',
          providerLabel: 'YouTube',
          mediaKind: 'VIDEO',
          contentType: 'video',
          videoId: vid,
          canonicalUrl: `https://www.youtube.com/watch?v=${vid}`,
          embedUrl: `https://www.youtube.com/embed/${vid}?enablejsapi=1&rel=0&modestbranding=1`,
          title: itemTitle,
          author: itemAuthor,
          thumbnailUrl: itemThumb,
          durationSec: Number(it.durationSec) || 0,
          sourcePlaylistId: norm.playlistId,
          capabilities: norm.capabilities
        },
        addedBy,
        now + idx,
        'queued'
      );
    });
  }
  return [buildQueueItem(norm, addedBy, now, 'queued')];
}

export function ensureRoomQueueInitialized(room, now = Date.now()) {
  if (!room) return;
  if (!Array.isArray(room.queue)) {
    room.queue = [];
  }
  if (!Number.isFinite(Number(room.queueVersion)) || room.queueVersion < 1) {
    room.queueVersion = 1;
  }
  if (room.queue.length === 0 && room.media && (room.media.videoId || room.media.playlistId)) {
    const initialItem = buildQueueItem(
      room.media,
      { participantId: room.hostId, name: room.hostName, avatar: '🎬' },
      room.createdAt || now,
      'playing'
    );
    room.queue.push(initialItem);
    room.currentQueueItemId = initialItem.id;
  } else if (!room.currentQueueItemId && room.queue.length > 0) {
    const playingItem = room.queue.find((q) => q.status === 'playing') || room.queue[0];
    if (playingItem) {
      playingItem.status = 'playing';
      room.currentQueueItemId = playingItem.id;
    }
  }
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
 * o timestamp autoritativo do servidor. Quando PAUSED/ENDED/CLOSED, o tempo permanece congelado.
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
    this.closedRoomTombstones = new Map(); // roomId -> closedAtMs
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

  /**
   * Exporta um registro completo da sala (incluindo tokens internos) para persistência em Durable Object SQLite.
   */
  exportRoomRecord(roomId) {
    const room = this.rooms.get(normalizeWatchTogetherRoomId(roomId));
    if (!room) return null;
    return {
      ...room,
      seenEventIds: Array.from(room.seenEventIds),
      participants: Array.from(room.participants.entries())
    };
  }

  /**
   * Restaura uma sala persistida do Durable Object SQLite para a memória do manager.
   */
  importRoomRecord(snapshot) {
    if (!snapshot || !snapshot.roomId) return null;
    const restored = {
      ...snapshot,
      sessionState:
        snapshot.sessionState ||
        (snapshot.closed
          ? SESSION_STATES.CLOSED
          : snapshot.playback && snapshot.playback.status === 'playing'
          ? SESSION_STATES.PLAYING
          : SESSION_STATES.PAUSED),
      seenEventIds: new Set(Array.isArray(snapshot.seenEventIds) ? snapshot.seenEventIds : []),
      participants: new Map(Array.isArray(snapshot.participants) ? snapshot.participants : [])
    };
    ensureRoomQueueInitialized(restored);
    this.rooms.set(restored.roomId, restored);
    if (restored.closed || restored.sessionState === SESSION_STATES.CLOSED) {
      this.closedRoomTombstones.set(restored.roomId, restored.closedAt || Date.now());
    }
    return restored;
  }

  /**
   * Auto-recupera uma sala ativa em memória caso um comando chegue em um isolate frio ou após
   * reinício transitório do servidor enquanto a sessão continua aberta no cliente.
   * Nunca ressuscita uma sala encerrada (closedRoomTombstones).
   */
  ensureRoomOrRehydrate(roomId, payload = {}) {
    const norm = normalizeWatchTogetherRoomId(roomId);
    if (!norm) return null;
    const existing = this.getRoom(norm);
    if (existing) return existing;
    if (this.closedRoomTombstones.has(norm)) return null;

    const snap = payload && payload.recoverySnapshot;
    if (!snap || typeof snap !== 'object' || snap.closed) return null;
    const media = (payload.action === 'change_video' && payload.media) ? payload.media : snap.media;
    if (!media || !media.provider || !media.videoId) return null;

    const now = Date.now();
    const callerPid = String(payload.participantId || '').trim();
    const callerToken = String(payload.participantToken || '').trim();
    if (!callerPid || !callerToken) return null;

    const hostId = String(snap.hostId || callerPid).trim();
    const hostName = sanitizeDisplayName(snap.hostName, 'Anfitrião');
    const participantsMap = new Map();

    if (Array.isArray(snap.participants)) {
      for (const p of snap.participants) {
        if (!p || !p.participantId) continue;
        const pid = String(p.participantId).trim();
        participantsMap.set(pid, {
          participantId: pid,
          token: pid === callerPid ? callerToken : null,
          name: sanitizeDisplayName(p.name, pid === hostId ? hostName : 'Convidado'),
          avatar: sanitizeAvatar(p.avatar, '🎬'),
          isHost: pid === hostId || Boolean(p.isHost),
          connectionState: 'connected',
          socketConnected: false,
          joinedAt: Number(p.joinedAt) || now,
          lastSeenAt: now
        });
      }
    }

    if (!participantsMap.has(callerPid)) {
      participantsMap.set(callerPid, {
        participantId: callerPid,
        token: callerToken,
        name: callerPid === hostId ? hostName : sanitizeDisplayName(payload.name, 'Participante'),
        avatar: sanitizeAvatar(payload.avatar, '🎬'),
        isHost: callerPid === hostId,
        connectionState: 'connected',
        socketConnected: false,
        joinedAt: now,
        lastSeenAt: now
      });
    }

    const pb = snap.playback && typeof snap.playback === 'object' ? snap.playback : {};
    const status = pb.status === 'playing' ? 'playing' : 'paused';
    const baseVersion = Math.max(1, Number(snap.version) || 1);

    const rehydrated = {
      roomId: norm,
      hostId,
      hostName,
      createdAt: Number(snap.createdAt) || now,
      lastActivityAt: now,
      maxParticipants: Math.min(HARD_MAX_PARTICIPANTS, Math.max(2, Number(snap.maxParticipants) || this.defaultMaxParticipants)),
      controlMode: snap.controlMode === 'everyone' ? 'everyone' : 'host_only',
      sessionState: status === 'playing' ? SESSION_STATES.PLAYING : SESSION_STATES.PAUSED,
      closed: false,
      closedAt: null,
      version: baseVersion,
      lastEventId: `rehydrate_${now}`,
      lastPauseVersion: Math.max(1, Number(snap.lastPauseVersion) || baseVersion),
      seenEventIds: new Set(),
      media: buildNormalizedRoomMedia(media),
      playback: {
        status,
        basePositionSec: Math.max(0, Number(pb.basePositionSec) || 0),
        serverTimestampMs: Number(pb.serverTimestampMs) || now,
        playbackRate: Number(pb.playbackRate) || 1,
        durationSec: Number(pb.durationSec) || Number(media.durationSec) || 0,
        updatedBy: String(pb.updatedBy || hostName)
      },
      participants: participantsMap,
      messages: []
    };

    this.rooms.set(norm, rehydrated);
    return rehydrated;
  }

  pruneStaleParticipants(room, now = Date.now()) {
    let changed = false;
    for (const [pid, p] of room.participants.entries()) {
      const isHostParticipant = Boolean(p.isHost || pid === room.hostId);
      // Nunca remove o anfitrião enquanto a sala estiver ativa!
      if (!isHostParticipant && !p.socketConnected && now - p.lastSeenAt > PARTICIPANT_PRUNE_TTL_MS) {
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

  createRoom({
    roomId: forcedRoomId,
    hostName,
    hostAvatar,
    media,
    maxParticipants,
    controlMode = 'host_only',
    clientIp = 'unknown'
  }) {
    this.cleanupIdleRooms();
    if (!this.checkRateLimit(`create:${clientIp}`, 25, 60 * 1000)) {
      return { ok: false, status: 429, error: 'Muitas salas criadas em pouco tempo. Aguarde um instante.' };
    }
    if (!media || !media.provider || !media.videoId) {
      return { ok: false, status: 400, error: 'Conteúdo inválido para criar a sala.' };
    }

    const now = Date.now();
    let roomId = normalizeWatchTogetherRoomId(forcedRoomId) || generateWatchTogetherRoomId();
    while (!forcedRoomId && this.rooms.has(roomId)) {
      roomId = generateWatchTogetherRoomId();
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
      sessionState: SESSION_STATES.PAUSED,
      closed: false,
      closedAt: null,
      version: 1,
      queueVersion: 1,
      lastMediaChangeVersion: 1,
      lastEventId: `init_${now}`,
      lastPauseVersion: 1,
      seenEventIds: new Set(),
      media: buildNormalizedRoomMedia(media),
      queue: [],
      currentQueueItemId: null,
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
    ensureRoomQueueInitialized(room, now);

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

  joinRoom(
    roomId,
    payload = {}
  ) {
    const { name, avatar, participantId: existingPid, participantToken: existingToken, socketConnected = false } = payload;
    const normId = normalizeWatchTogetherRoomId(roomId);
    if (normId && this.closedRoomTombstones.has(normId)) {
      return {
        ok: false,
        status: 410,
        code: 'ROOM_CLOSED',
        closed: true,
        error: 'Esta sala foi encerrada pelo anfitrião e o convite foi invalidado.'
      };
    }
    const room = this.ensureRoomOrRehydrate(roomId, payload);
    if (!room) {
      return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada ou expirada.' };
    }
    if (room.closed || room.sessionState === SESSION_STATES.CLOSED) {
      this.closedRoomTombstones.set(room.roomId, room.closedAt || Date.now());
      return {
        ok: false,
        status: 410,
        code: 'ROOM_CLOSED',
        closed: true,
        error: 'Esta sala foi encerrada pelo anfitrião e o convite foi invalidado.'
      };
    }

    const now = Date.now();
    // Reentrada / Reconexão autenticada do mesmo participante (NUNCA altera o estado PAUSED/PLAYING!)
    if (existingPid && existingToken && room.participants.has(existingPid)) {
      const existing = room.participants.get(existingPid);
      if (!existing.token) existing.token = existingToken;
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
        code: 'ROOM_FULL',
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
    if (!p) return null;
    if (!p.token) {
      p.token = participantToken;
    }
    if (p.token !== participantToken) return null;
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
    const normId = normalizeWatchTogetherRoomId(roomId);
    const action = String(payload.action || '').trim();
    if (normId && this.closedRoomTombstones.has(normId) && !this.rooms.has(normId)) {
      return { ok: false, status: 410, code: 'ROOM_CLOSED', error: 'Esta sala já foi encerrada.' };
    }
    const room = this.ensureRoomOrRehydrate(roomId, payload);
    if (!room) {
      return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada.' };
    }
    const participant = this.authenticateParticipant(room, payload.participantId, payload.participantToken);
    if (!participant) {
      return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Participante não autorizado nesta sala.' };
    }

    // Encerramento idempotente: se o anfitrião enviar close_room novamente numa sala já encerrada, retorna 200 OK
    if (action === 'close_room' && (room.closed || room.sessionState === SESSION_STATES.CLOSED)) {
      if (participant.participantId !== room.hostId) {
        return { ok: false, status: 403, code: 'HOST_ONLY', error: 'Apenas o anfitrião pode encerrar a sala.' };
      }
      return {
        ok: true,
        status: 200,
        closed: true,
        alreadyClosed: true,
        state: this.serializeRoomState(room)
      };
    }

    if (room.closed || room.sessionState === SESSION_STATES.CLOSED) {
      return { ok: false, status: 410, code: 'ROOM_CLOSED', error: 'Esta sala já foi encerrada.' };
    }

    if (!this.checkRateLimit(`cmd:${room.roomId}:${participant.participantId}`, 45, 10 * 1000)) {
      return { ok: false, status: 429, code: 'RATE_LIMITED', error: 'Muitos comandos em sequência. Aguarde um segundo.' };
    }

    const eventId = payload.eventId ? String(payload.eventId).slice(0, 80) : '';
    if (eventId && !this.recordEventId(room, eventId)) {
      return {
        ok: true,
        status: 200,
        duplicate: true,
        state: this.serializeRoomState(room)
      };
    }

    const now = Date.now();

    // Proteção contra comandos obsoletos atrasados sobrescrevendo uma pausa recente!
    const expectedBaseVersion = Number(payload.baseVersion || 0);
    if (
      action === 'play' &&
      expectedBaseVersion > 0 &&
      room.sessionState === SESSION_STATES.PAUSED &&
      expectedBaseVersion < (room.lastPauseVersion || 0)
    ) {
      return {
        ok: true,
        status: 200,
        staleIgnored: true,
        state: this.serializeRoomState(room, now)
      };
    }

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
        return { ok: false, status: 403, code: 'HOST_ONLY', error: 'Apenas o anfitrião pode executar esta ação.' };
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
        const frozenPos = computeExpectedPlaybackPosition(room.playback, now);
        room.closed = true;
        room.closedAt = now;
        room.sessionState = SESSION_STATES.CLOSED;
        this.closedRoomTombstones.set(room.roomId, now);
        room.playback = {
          ...room.playback,
          status: 'paused',
          basePositionSec: frozenPos,
          serverTimestampMs: now,
          updatedBy: participant.name
        };
        room.version += 1;
        room.lastPauseVersion = room.version;
        room.lastEventId = eventId || `close_${now}`;
        room.lastActivityAt = now;
        this.pushSystemMessage(room, `${participant.name} encerrou a sala.`, now);
        return { ok: true, status: 200, closed: true, state: this.serializeRoomState(room, now) };
      }
    }

    if (!this.canParticipantControl(room, participant)) {
      return {
        ok: false,
        status: 403,
        code: 'HOST_ONLY',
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
      room.sessionState = SESSION_STATES.PLAYING;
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
      room.sessionState = SESSION_STATES.PAUSED;
      room.playback = {
        status: 'paused',
        basePositionSec: requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastPauseVersion = room.version;
      room.lastEventId = eventId || `pause_${now}`;
      room.lastActivityAt = now;
      this.pushSystemMessage(room, `${participant.name} pausou a reprodução.`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'ended') {
      room.sessionState = SESSION_STATES.ENDED;
      room.playback = {
        status: 'paused',
        ended: true,
        basePositionSec: requestedDuration > 0 ? requestedDuration : requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastPauseVersion = room.version;
      room.lastEventId = eventId || `ended_${now}`;
      room.lastActivityAt = now;
      if (room.media.mediaKind === 'PLAYLIST') {
        this.pushSystemMessage(
          room,
          `🏁 Playlist finalizada${room.media.playlistTotalItems ? ` (${room.media.playlistTotalItems} itens)` : ''}. Aguardando nova escolha do anfitrião.`,
          now
        );
      } else {
        this.pushSystemMessage(room, `🏁 Vídeo finalizado. Aguardando novo link do anfitrião.`, now);
      }
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'playlist_metadata') {
      if (room.media.mediaKind !== 'PLAYLIST') {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }
      let changed = false;
      const incomingItems = sanitizePlaylistItems(payload.playlistItems || payload.playlistVideoIds);
      if (incomingItems.length > 0) {
        // Mescla títulos já conhecidos com a nova lista de IDs
        const knownTitles = new Map();
        for (const oldItem of room.media.playlistItems || []) {
          if (oldItem && oldItem.videoId && oldItem.title) {
            knownTitles.set(oldItem.videoId, oldItem.title);
          }
        }
        const merged = incomingItems.map((it, idx) => ({
          index: idx,
          videoId: it.videoId,
          title: it.title || knownTitles.get(it.videoId) || ''
        }));
        const oldSig = JSON.stringify(room.media.playlistItems || []);
        const newSig = JSON.stringify(merged);
        if (oldSig !== newSig) {
          room.media.playlistItems = merged;
          changed = true;
        }
        if (room.media.playlistTotalItems !== merged.length) {
          room.media.playlistTotalItems = merged.length;
          changed = true;
        }
      } else if (Number(payload.playlistTotalItems) > 0 && room.media.playlistTotalItems !== Number(payload.playlistTotalItems)) {
        room.media.playlistTotalItems = Math.min(MAX_PLAYLIST_ITEMS, Math.floor(Number(payload.playlistTotalItems)));
        changed = true;
      }

      if (payload.playlistTitle && String(payload.playlistTitle).trim() && !room.media.playlistTitle) {
        room.media.playlistTitle = String(payload.playlistTitle).trim().slice(0, 180);
        changed = true;
      }

      const currentVid = String(payload.videoId || '').trim();
      if (currentVid && /^[A-Za-z0-9_-]{11}$/.test(currentVid) && room.media.videoId !== currentVid) {
        room.media.videoId = currentVid;
        room.media.thumbnailUrl = `https://i.ytimg.com/vi/${currentVid}/hqdefault.jpg`;
        changed = true;
      }

      const currentTitle = String(payload.title || '').trim().slice(0, 180);
      if (currentTitle && room.media.title !== currentTitle) {
        room.media.title = currentTitle;
        changed = true;
      }

      if (currentVid && currentTitle && Array.isArray(room.media.playlistItems)) {
        const matchItem = room.media.playlistItems.find((it) => it.videoId === currentVid);
        if (matchItem && matchItem.title !== currentTitle) {
          matchItem.title = currentTitle;
          changed = true;
        }
      }

      if (Number(payload.durationSec) > 0 && room.media.durationSec !== Number(payload.durationSec)) {
        room.media.durationSec = Number(payload.durationSec);
        room.playback.durationSec = Number(payload.durationSec);
        changed = true;
      }

      if (!changed) {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }

      room.version += 1;
      room.lastEventId = eventId || `plmeta_${now}`;
      room.lastActivityAt = now;
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'playlist_item_change') {
      if (room.media.mediaKind !== 'PLAYLIST') {
        return {
          ok: false,
          status: 400,
          code: 'NOT_A_PLAYLIST',
          error: 'O conteúdo atual da sala não é uma playlist.'
        };
      }

      const reason = String(payload.reason || 'auto_advance').trim();
      const isAutoAdvance = reason === 'auto_advance' || reason === 'skip_unavailable';

      // Quando a sala está PAUSED, o avanço automático não pode reiniciar a reprodução sozinho!
      if (isAutoAdvance && room.sessionState === SESSION_STATES.PAUSED && !payload.explicitUserAction) {
        return {
          ok: true,
          status: 200,
          staleIgnored: true,
          state: this.serializeRoomState(room, now)
        };
      }

      const requestedIndex = Number(payload.playlistIndex);
      const targetIndex = Number.isFinite(requestedIndex) && requestedIndex >= 0
        ? Math.floor(requestedIndex)
        : room.media.playlistIndex + 1;

      const totalItems = Number(room.media.playlistTotalItems) || (room.media.playlistItems ? room.media.playlistItems.length : 0);

      // Se ultrapassou o último item conhecido da playlist, encerra a reprodução sem reiniciar (sem loop!)
      if (totalItems > 0 && targetIndex >= totalItems) {
        room.sessionState = SESSION_STATES.ENDED;
        room.playback = {
          ...room.playback,
          status: 'paused',
          ended: true,
          basePositionSec: requestedDuration > 0 ? requestedDuration : requestedPos,
          serverTimestampMs: now,
          updatedBy: participant.name
        };
        room.version += 1;
        room.lastPauseVersion = room.version;
        room.lastEventId = eventId || `plend_${now}`;
        room.lastActivityAt = now;
        this.pushSystemMessage(
          room,
          `🏁 Playlist concluída (${totalItems} de ${totalItems}). Aguardando nova escolha do anfitrião.`,
          now
        );
        return { ok: true, status: 200, playlistEnded: true, state: this.serializeRoomState(room, now) };
      }

      const queueItem = Array.isArray(room.media.playlistItems)
        ? room.media.playlistItems[targetIndex] || null
        : null;
      const incomingVideoId = String(payload.videoId || (queueItem && queueItem.videoId) || '').trim();

      // Proteção anti-duplicidade: se outro evento já avançou a sala para este mesmo índice e vídeo, ignora sem bump de versão
      if (
        isAutoAdvance &&
        room.media.playlistIndex === targetIndex &&
        (!incomingVideoId || room.media.videoId === incomingVideoId)
      ) {
        return {
          ok: true,
          status: 200,
          duplicate: true,
          state: this.serializeRoomState(room, now)
        };
      }

      room.media.playlistIndex = targetIndex;
      if (incomingVideoId) {
        room.media.videoId = incomingVideoId;
        if (/^[A-Za-z0-9_-]{11}$/.test(incomingVideoId)) {
          room.media.thumbnailUrl = `https://i.ytimg.com/vi/${incomingVideoId}/hqdefault.jpg`;
        }
      }

      const incomingTitle = String(payload.title || (queueItem && queueItem.title) || '').trim().slice(0, 180);
      if (incomingTitle) {
        room.media.title = incomingTitle;
        if (queueItem) queueItem.title = incomingTitle;
      } else if (room.media.playlistTitle) {
        room.media.title = `${room.media.playlistTitle} — Item ${targetIndex + 1}`;
      } else {
        room.media.title = `Item ${targetIndex + 1} da Playlist${incomingVideoId ? ` (${incomingVideoId})` : ''}`;
      }

      const shouldPause = Boolean(payload.keepPaused);
      room.sessionState = shouldPause ? SESSION_STATES.PAUSED : SESSION_STATES.PLAYING;
      room.playback = {
        status: shouldPause ? 'paused' : 'playing',
        ended: false,
        basePositionSec: 0,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: Number(payload.durationSec) || 0,
        updatedBy: participant.name
      };
      room.version += 1;
      if (shouldPause) room.lastPauseVersion = room.version;
      room.lastEventId = eventId || `plitem_${targetIndex}_${now}`;
      room.lastActivityAt = now;

      const countSuffix = totalItems > 0 ? ` de ${totalItems}` : '';
      if (reason === 'skip_unavailable') {
        const failedIdx = Number.isFinite(Number(payload.unavailableIndex))
          ? Number(payload.unavailableIndex) + 1
          : targetIndex;
        const failReason = String(payload.unavailableReason || 'vídeo privado ou incorporação desativada').slice(0, 120);
        this.pushSystemMessage(
          room,
          `⚠️ Item ${failedIdx}${countSuffix} indisponível (${failReason}). Avançando para o item ${targetIndex + 1}${countSuffix}.`,
          now
        );
      } else if (reason === 'auto_advance') {
        this.pushSystemMessage(
          room,
          `⏭️ Playlist avançou automaticamente para o item ${targetIndex + 1}${countSuffix}: "${room.media.title}".`,
          now
        );
      } else {
        this.pushSystemMessage(
          room,
          `${participant.name} selecionou o item ${targetIndex + 1}${countSuffix} da playlist: "${room.media.title}".`,
          now
        );
      }

      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'seek') {
      ensureRoomQueueInitialized(room, now);
      // Proteção contra seek obsoleto de mídia anterior ou versão anterior à troca de vídeo
      if (
        (expectedBaseVersion > 0 && expectedBaseVersion < (room.lastMediaChangeVersion || 0)) ||
        (payload.videoId && room.media.videoId && String(payload.videoId).trim() !== String(room.media.videoId).trim()) ||
        (payload.currentQueueItemId &&
          room.currentQueueItemId &&
          String(payload.currentQueueItemId).trim() !== String(room.currentQueueItemId).trim())
      ) {
        return {
          ok: true,
          status: 200,
          staleIgnored: true,
          state: this.serializeRoomState(room, now)
        };
      }
      // Seek NUNCA altera PAUSED para PLAYING sozinho! Preserva estritamente o status atual salvo se explicitamente solicitado.
      const nextStatus =
        payload.keepStatus === 'paused'
          ? 'paused'
          : payload.keepStatus === 'playing'
          ? 'playing'
          : room.playback.status === 'playing'
          ? 'playing'
          : 'paused';
      room.sessionState = nextStatus === 'playing' ? SESSION_STATES.PLAYING : SESSION_STATES.PAUSED;
      room.playback = {
        status: nextStatus,
        ended: false,
        basePositionSec: requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      if (nextStatus === 'paused') room.lastPauseVersion = room.version;
      room.lastEventId = eventId || `seek_${now}`;
      room.lastActivityAt = now;
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'queue_add') {
      ensureRoomQueueInitialized(room, now);
      const rawInputs = Array.isArray(payload.items) && payload.items.length > 0
        ? payload.items
        : payload.media
        ? [payload.media]
        : [];
      if (rawInputs.length === 0) {
        return { ok: false, status: 400, code: 'INVALID_MEDIA', error: 'Conteúdo inválido para adicionar à fila.' };
      }

      const shouldDedupe = payload.dedupe !== false;
      const existingActiveKeys = new Set(
        room.queue
          .filter((q) => q && (q.status === 'playing' || q.status === 'queued'))
          .map((q) => `${q.media.provider}:${q.media.videoId || q.media.playlistId}`)
      );

      const addedItems = [];
      let skippedDuplicates = 0;
      for (const rawMedia of rawInputs) {
        if (!rawMedia || !rawMedia.provider || (!rawMedia.videoId && !rawMedia.playlistId)) continue;
        const expanded = expandMediaIntoQueueItems(rawMedia, participant, now);
        for (const item of expanded) {
          if (room.queue.length + addedItems.length >= MAX_PLAYLIST_ITEMS) break;
          const key = `${item.media.provider}:${item.media.videoId || item.media.playlistId}`;
          if (shouldDedupe && existingActiveKeys.has(key)) {
            skippedDuplicates += 1;
            continue;
          }
          existingActiveKeys.add(key);
          addedItems.push(item);
        }
      }

      if (addedItems.length === 0) {
        return {
          ok: true,
          status: 200,
          addedCount: 0,
          skippedDuplicates,
          unchanged: true,
          state: this.serializeRoomState(room, now)
        };
      }

      // Nunca interrompe ou recarrega o vídeo em reprodução! Apenas anexa à fila.
      room.queue.push(...addedItems);
      room.queueVersion = (room.queueVersion || 1) + 1;
      room.version += 1;
      room.lastEventId = eventId || `qadd_${now}`;
      room.lastActivityAt = now;

      if (addedItems.length === 1) {
        this.pushSystemMessage(room, `➕ ${participant.name} adicionou "${addedItems[0].media.title}" à fila.`, now);
      } else {
        this.pushSystemMessage(
          room,
          `➕ ${participant.name} adicionou ${addedItems.length} vídeos à fila${skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicado(s) ignorado(s))` : ''}.`,
          now
        );
      }

      return {
        ok: true,
        status: 200,
        addedCount: addedItems.length,
        skippedDuplicates,
        state: this.serializeRoomState(room, now)
      };
    }

    if (action === 'queue_remove') {
      ensureRoomQueueInitialized(room, now);
      const targetId = String(payload.itemId || '').trim();
      const idx = room.queue.findIndex((q) => q.id === targetId);
      if (idx === -1) {
        return { ok: false, status: 404, code: 'QUEUE_ITEM_NOT_FOUND', error: 'Item não encontrado na fila.' };
      }
      if (targetId === room.currentQueueItemId || room.queue[idx].status === 'playing') {
        return { ok: false, status: 400, code: 'CANNOT_REMOVE_ACTIVE', error: 'Não é possível remover o vídeo que está tocando agora.' };
      }
      const [removed] = room.queue.splice(idx, 1);
      room.queueVersion = (room.queueVersion || 1) + 1;
      room.version += 1;
      room.lastEventId = eventId || `qrem_${now}`;
      room.lastActivityAt = now;
      this.pushSystemMessage(room, `🗑️ ${participant.name} removeu "${removed.media.title}" da fila.`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'queue_reorder') {
      ensureRoomQueueInitialized(room, now);
      const targetId = String(payload.itemId || '').trim();
      const fromIdx = room.queue.findIndex((q) => q.id === targetId);
      if (fromIdx === -1) {
        return { ok: false, status: 404, code: 'QUEUE_ITEM_NOT_FOUND', error: 'Item não encontrado na fila.' };
      }
      if (targetId === room.currentQueueItemId || room.queue[fromIdx].status !== 'queued') {
        return { ok: false, status: 400, code: 'CANNOT_REORDER_ITEM', error: 'Apenas itens futuros na fila podem ser reordenados.' };
      }
      const activeIdx = room.queue.findIndex((q) => q.id === room.currentQueueItemId);
      const minIdx = activeIdx >= 0 ? activeIdx + 1 : 0;
      const maxIdx = room.queue.length - 1;
      let toIdx = fromIdx;
      if (payload.direction === 'up') toIdx = fromIdx - 1;
      else if (payload.direction === 'down') toIdx = fromIdx + 1;
      else if (Number.isFinite(Number(payload.targetIndex))) toIdx = Math.floor(Number(payload.targetIndex));
      toIdx = Math.max(minIdx, Math.min(maxIdx, toIdx));

      if (toIdx !== fromIdx) {
        const [moved] = room.queue.splice(fromIdx, 1);
        room.queue.splice(toIdx, 0, moved);
        room.queueVersion = (room.queueVersion || 1) + 1;
        room.version += 1;
        room.lastEventId = eventId || `qreord_${now}`;
        room.lastActivityAt = now;
      }
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'playback_next' || action === 'playback_failed') {
      ensureRoomQueueInitialized(room, now);
      const isFailure = action === 'playback_failed';
      const reason = isFailure ? 'skip_unavailable' : String(payload.reason || 'auto_advance').trim();
      const isAuto = reason === 'auto_advance' || reason === 'skip_unavailable';

      if (
        isAuto &&
        payload.expectedCurrentQueueItemId &&
        room.currentQueueItemId &&
        String(payload.expectedCurrentQueueItemId).trim() !== String(room.currentQueueItemId).trim()
      ) {
        return {
          ok: true,
          status: 200,
          duplicate: true,
          state: this.serializeRoomState(room, now)
        };
      }

      if (isAuto && !isFailure && room.sessionState === SESSION_STATES.PAUSED && !payload.explicitUserAction) {
        return {
          ok: true,
          status: 200,
          staleIgnored: true,
          state: this.serializeRoomState(room, now)
        };
      }

      const currentIdx = room.queue.findIndex((q) => q.id === room.currentQueueItemId);
      if (currentIdx >= 0) {
        room.queue[currentIdx].status = isFailure ? 'unavailable' : 'played';
        if (isFailure) {
          room.queue[currentIdx].unavailableReason = String(payload.errorReason || 'Vídeo indisponível ou privado').slice(0, 140);
        }
      }

      let nextItem = null;
      if (payload.itemId && !isFailure) {
        nextItem = room.queue.find((q) => q.id === String(payload.itemId).trim()) || null;
      } else {
        const searchStart = currentIdx >= 0 ? currentIdx + 1 : 0;
        for (let i = searchStart; i < room.queue.length; i++) {
          if (room.queue[i] && room.queue[i].status === 'queued') {
            nextItem = room.queue[i];
            break;
          }
        }
      }

      if (!nextItem) {
        room.sessionState = SESSION_STATES.ENDED;
        room.playback = {
          ...room.playback,
          status: 'paused',
          ended: true,
          basePositionSec: requestedDuration > 0 ? requestedDuration : requestedPos,
          serverTimestampMs: now,
          updatedBy: participant.name
        };
        room.queueVersion = (room.queueVersion || 1) + 1;
        room.version += 1;
        room.lastPauseVersion = room.version;
        room.lastEventId = eventId || `qend_${now}`;
        room.lastActivityAt = now;
        this.pushSystemMessage(
          room,
          isFailure
            ? `⚠️ Vídeo indisponível e não há mais itens na fila. Aguardando novo link do anfitrião.`
            : `🏁 Fila concluída. Aguardando novo link do anfitrião.`,
          now
        );
        return { ok: true, status: 200, queueEnded: true, state: this.serializeRoomState(room, now) };
      }

      // Itens anteriores ao próximo escolhido ficam marcados como 'played' caso tenha havido salto manual
      const nextIdx = room.queue.findIndex((q) => q.id === nextItem.id);
      for (let i = 0; i < nextIdx; i++) {
        if (room.queue[i].status === 'playing' || room.queue[i].status === 'queued') {
          room.queue[i].status = 'played';
        }
      }

      nextItem.status = 'playing';
      room.currentQueueItemId = nextItem.id;
      room.media = buildNormalizedRoomMedia(nextItem.media);
      room.sessionState = SESSION_STATES.PLAYING;
      room.playback = {
        status: 'playing',
        ended: false,
        basePositionSec: 0,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: Number(nextItem.media.durationSec) || 0,
        updatedBy: participant.name
      };
      room.queueVersion = (room.queueVersion || 1) + 1;
      room.version += 1;
      room.lastMediaChangeVersion = room.version;
      room.lastEventId = eventId || `qnext_${now}`;
      room.lastActivityAt = now;

      if (isFailure) {
        this.pushSystemMessage(
          room,
          `⚠️ Vídeo anterior indisponível. Avançando para "${room.media.title}".`,
          now
        );
      } else if (reason === 'auto_advance') {
        this.pushSystemMessage(room, `⏭️ Próximo da fila: "${room.media.title}".`, now);
      } else {
        this.pushSystemMessage(room, `▶ ${participant.name} iniciou "${room.media.title}" da fila.`, now);
      }

      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'change_video') {
      ensureRoomQueueInitialized(room, now);
      const nextMedia = payload.media;
      if (!nextMedia || !nextMedia.provider || (!nextMedia.videoId && !nextMedia.playlistId)) {
        return { ok: false, status: 400, code: 'INVALID_MEDIA', error: 'Novo conteúdo inválido.' };
      }
      room.sessionState = SESSION_STATES.PAUSED;
      // Substitui integralmente o conteúdo e limpa qualquer estado residual de playlist anterior se o novo for VIDEO
      room.media = buildNormalizedRoomMedia(nextMedia);
      const activeIdx = room.queue.findIndex((q) => q.id === room.currentQueueItemId);
      if (activeIdx >= 0) {
        room.queue[activeIdx].status = 'played';
      }
      const newItems = expandMediaIntoQueueItems(room.media, participant, now);
      if (newItems.length > 0) {
        newItems[0].status = 'playing';
        const insertAt = activeIdx >= 0 ? activeIdx + 1 : room.queue.length;
        room.queue.splice(insertAt, 0, ...newItems);
        room.currentQueueItemId = newItems[0].id;
        if (newItems.length > 1 && room.media.mediaKind !== 'PLAYLIST') {
          room.media = buildNormalizedRoomMedia(newItems[0].media);
        }
      }
      room.playback = {
        status: 'paused',
        ended: false,
        basePositionSec: Math.max(0, Number(nextMedia.startSeconds) || 0),
        serverTimestampMs: now,
        playbackRate: 1,
        durationSec: Number(nextMedia.durationSec) || 0,
        updatedBy: participant.name
      };
      room.queueVersion = (room.queueVersion || 1) + 1;
      room.version += 1;
      room.lastMediaChangeVersion = room.version;
      room.lastPauseVersion = room.version;
      room.lastEventId = eventId || `video_${now}`;
      room.lastActivityAt = now;
      const kindLabel = room.media.mediaKind === 'PLAYLIST' ? 'a playlist' : 'o vídeo';
      this.pushSystemMessage(room, `${participant.name} trocou para ${kindLabel} "${room.media.title}".`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    return { ok: false, status: 400, code: 'UNKNOWN_ACTION', error: `Comando desconhecido: ${action}` };
  }

  addChatMessage(roomId, payload = {}) {
    const { participantId, participantToken, text, eventId } = payload;
    const room = this.ensureRoomOrRehydrate(roomId, payload);
    if (!room) return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada.' };
    if (room.closed) return { ok: false, status: 410, code: 'ROOM_CLOSED', error: 'Esta sala foi encerrada.' };

    const participant = this.authenticateParticipant(room, participantId, participantToken);
    if (!participant) return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Participante não autorizado.' };

    if (!this.checkRateLimit(`chat:${room.roomId}:${participant.participantId}`, 15, 10 * 1000)) {
      return { ok: false, status: 429, code: 'RATE_LIMITED', error: 'Você está enviando mensagens rápido demais.' };
    }

    const cleanText = sanitizeChatText(text);
    if (!cleanText) return { ok: false, status: 400, code: 'EMPTY_MESSAGE', error: 'Mensagem vazia.' };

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
    if (!room) return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada.' };

    const participant = this.authenticateParticipant(room, participantId, participantToken);
    if (!participant) return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Participante não autorizado.' };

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
    ensureRoomQueueInitialized(room, now);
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
      sessionState: room.closed ? SESSION_STATES.CLOSED : room.sessionState || SESSION_STATES.PAUSED,
      closed: Boolean(room.closed),
      closedAt: room.closedAt || null,
      version: room.version,
      queueVersion: room.queueVersion || 1,
      currentQueueItemId: room.currentQueueItemId || null,
      lastPauseVersion: room.lastPauseVersion || 0,
      lastEventId: room.lastEventId,
      media: { ...room.media },
      queue: Array.isArray(room.queue) ? room.queue.map((q) => ({ ...q, media: { ...q.media } })) : [],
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
