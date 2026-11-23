// ============================================================================
// CINE POMPEIA — MOTOR AUTORITATIVO DE SALAS SINCRONIZADAS (STREAMING 5.0)
// • Máquina de Estados Consistente: INITIALIZING | READY | PLAYING | PAUSED | BUFFERING | ENDED | CLOSED
// • Compartilhado entre Localhost (server.js + Socket.IO) e Cloudflare Durable Objects SQLite
// • Encerramento (close_room) 100% idempotente + proteção contra eventos obsoletos sobrescrevendo PAUSED
// • Exportação/hidratação de snapshot para persistência transacional em Durable Object SQLite
// ============================================================================

import { parseAndValidateExternalUrl, prepareWatchTogetherMedia, resolveYouTubeQueueLink } from './watch-together-providers.mjs';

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
    sourcePlaylistId: String(media.sourcePlaylistId || '').slice(0, 64),
    videoId,
    canonicalUrl: media.canonicalUrl || '',
    embedUrl: media.embedUrl || '',
    streamUrl: media.streamUrl || '',
    title: String(media.title || (isPlaylist ? `Playlist (${playlistId})` : `Vídeo (${videoId})`)).slice(0, 180),
    author: String(media.author || media.providerLabel || 'Externo').slice(0, 120),
    thumbnailUrl: media.thumbnailUrl || '',
    durationSec: Number(media.durationSec) || 0,
    startSeconds: Math.max(0, Number(media.startSeconds) || 0),
    capabilities: media.capabilities || null
  };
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
    this.pendingPlaylistImports = new WeakMap();
    this.closedRoomTombstones = new Map(); // roomId -> closedAtMs
    this.connections = new WeakMap(); // sockets are process-local, never restored from SQLite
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
    this.rooms.set(restored.roomId, restored);
    if (restored.closed || restored.sessionState === SESSION_STATES.CLOSED) {
      this.closedRoomTombstones.set(restored.roomId, restored.closedAt || Date.now());
    }
    return restored;
  }

  pruneStaleParticipants(room, now = Date.now()) {
    if (room.closed) return false;
    let changed = false;
    for (const [pid, participant] of room.participants) {
      const age = now - participant.lastSeenAt;
      if (age > PARTICIPANT_STALE_MS && participant.connectionState !== 'offline') {
        participant.connectionState = 'offline';
        this.connections.delete(participant);
        this.pushSystemMessage(room, `${participant.name} saiu da sala.`, now);
        changed = true;
      }
      if (pid !== room.hostId && age > PARTICIPANT_PRUNE_TTL_MS) room.participants.delete(pid);
    }
    if (changed) room.version += 1;
    return changed;
  }

  touchParticipant(room, participant, now = Date.now()) {
    if (participant.connectionState !== 'connected') {
      participant.connectionState = 'connected';
      room.version += 1;
    }
    participant.lastSeenAt = now;
    room.lastActivityAt = now;
  }

  trackConnection(participant, connectionId) {
    if (!connectionId) return;
    if (!this.connections.has(participant)) this.connections.set(participant, new Set());
    this.connections.get(participant).add(connectionId);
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
    followingItems = [],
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
      lastEventId: `init_${now}`,
      lastPauseVersion: 1,
      seenEventIds: new Set(),
      media: buildNormalizedRoomMedia(media),
      queue: followingItems.map((item, index) => ({
        id: `${roomId}:1:${index}`, media: item, addedBy: participantId
      })),
      queueVersion: followingItems.length ? 1 : 0,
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
    payload = {},
    connectionId = null
  ) {
    const { name, avatar, participantId: existingPid, participantToken: existingToken, joinKey } = payload;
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
    const unpruned = this.rooms.get(normId);
    const priorVersion = unpruned?.version;
    const room = this.getRoom(normId);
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
    const key = typeof joinKey === 'string' && /^[a-f0-9]{64}$/.test(joinKey) ? joinKey : null;
    const existing = existingPid || existingToken
      ? room.participants.get(existingPid)
      : key && Array.from(room.participants.values()).find(p => p.joinKey === key);

    if ((existingPid || existingToken) && (!existing?.token || existing.token !== existingToken)) {
      return { ok: false, status: 403, code: 'INVALID_SESSION', error: 'Sessão de participante inválida ou expirada.' };
    }

    const presentCount = Array.from(room.participants.values()).filter(p => p.connectionState !== 'offline').length;
    const offlineHost = room.participants.get(room.hostId)?.connectionState === 'offline';
    const reservedHostSlot = offlineHost && existing?.participantId !== room.hostId ? 1 : 0;
    if ((!existing || existing.connectionState === 'offline') && presentCount + reservedHostSlot >= room.maxParticipants) {
      return { ok: false, status: 409, code: 'ROOM_FULL', error: `Sala lotada (limite de ${room.maxParticipants} participantes).` };
    }

    if (existing) {
      this.touchParticipant(room, existing, now);
      this.trackConnection(existing, connectionId);
      return {
        ok: true, status: 200, reconnected: true, presenceChanged: room.version !== priorVersion,
        roomId: room.roomId, participantId: existing.participantId, participantToken: existing.token,
        state: this.serializeRoomState(room, now)
      };
    }

    const participantId = `p_${randomAlnum(10)}`;
    const participantToken = randomSecretToken();
    const cleanName = sanitizeDisplayName(name, `Convidado ${presentCount + 1}`);
    const cleanAvatar = sanitizeAvatar(avatar, '🍿');
    const isFirst = room.participants.size === 0;

    room.participants.set(participantId, {
      participantId,
      token: participantToken,
      name: cleanName,
      avatar: cleanAvatar,
      isHost: isFirst,
      connectionState: 'connected',
      joinKey: key,
      joinedAt: now,
      lastSeenAt: now
    });

    this.trackConnection(room.participants.get(participantId), connectionId);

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
      presenceChanged: true,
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
    if (!p.token || p.token !== participantToken) return null;
    if (p.connectionState === 'offline' && participantId !== room.hostId) {
      const reserved = Array.from(room.participants.values()).filter(member => member.connectionState !== 'offline' || member.participantId === room.hostId).length;
      if (reserved >= room.maxParticipants) return null;
    }
    this.touchParticipant(room, p);
    return p;
  }

  canParticipantControl(room, participant) {
    if (!room || !participant || room.closed) return false;
    if (room.controlMode === 'everyone') return true;
    return participant.participantId === room.hostId;
  }

  async applyRoomCommand(roomId, payload = {}, { youtubeApiKey, fetchImpl } = {}) {
    if (['playlist_item_change', 'playlist_metadata'].includes(payload.action)) {
      return { ok: false, status: 409, code: 'PLAYLIST_REIMPORT_REQUIRED',
        error: 'Reimporte a playlist para que todos recebam a mesma sequência.' };
    }
    if (payload.action !== 'queue_add' && payload.action !== 'change_video') return this.applyCommand(roomId, payload);
    const room = this.getRoom(roomId);
    const participant = room && this.authenticateParticipant(room, payload.participantId, payload.participantToken);
    if (!room || !participant || room.closed) {
      return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Sala ativa e participação autorizada são necessárias.' };
    }
    if (payload.action === 'change_video') {
      if (!this.canParticipantControl(room, participant)) {
        return { ok: false, status: 403, code: 'HOST_ONLY', error: 'Sem permissão para trocar o vídeo.' };
      }
      if (payload.eventId && room.seenEventIds.has(payload.eventId)) {
        return { ok: true, status: 200, duplicate: true, state: this.serializeRoomState(room) };
      }
      const baseVersion = payload.baseVersion || room.version;
      const currentQueueItemId = payload.currentQueueItemId ?? this.getCurrentQueueItemId(room);
      const prepared = await prepareWatchTogetherMedia(parseAndValidateExternalUrl(payload.url), { youtubeApiKey, fetchImpl });
      if (!prepared.ok) return prepared;
      return this.applyCommand(roomId, { ...payload, baseVersion, currentQueueItemId, media: prepared.media }, prepared.followingItems);
    }
    if (!payload.eventId || typeof payload.eventId !== 'string' || payload.eventId.length > 80) {
      return { ok: false, status: 400, code: 'EVENT_ID_REQUIRED', error: 'Informe um identificador único de evento.' };
    }
    if (room.seenEventIds.has(payload.eventId)) {
      return { ok: true, status: 200, duplicate: true, state: this.serializeRoomState(room) };
    }
    if (!this.checkRateLimit(`queue-add:${room.roomId}:${participant.participantId}`, 12, 10000)) {
      return { ok: false, status: 429, code: 'RATE_LIMITED', error: 'Aguarde antes de adicionar novos links.' };
    }
    const parsed = parseAndValidateExternalUrl(payload.url);
    if (!(parsed.ok && parsed.mediaKind === 'PLAYLIST')) {
      const resolved = await resolveYouTubeQueueLink(parsed, { youtubeApiKey, fetchImpl });
      return resolved.ok ? this.applyCommand(roomId, payload, resolved.items) : resolved;
    }
    if (this.hasQueuedPlaylist(room, parsed.playlistId)) {
      this.recordEventId(room, payload.eventId);
      return { ok: true, status: 200, duplicate: true, replayRecorded: true, state: this.serializeRoomState(room) };
    }
    if (!this.pendingPlaylistImports.has(room)) this.pendingPlaylistImports.set(room, new Map());
    const pending = this.pendingPlaylistImports.get(room);
    let request = pending.get(parsed.playlistId);
    if (!request) {
      request = resolveYouTubeQueueLink(parsed, { youtubeApiKey, fetchImpl }).finally(() => pending.delete(parsed.playlistId));
      pending.set(parsed.playlistId, request);
    }
    const resolved = await request;
    if (!resolved.ok) return resolved;
    return this.applyCommand(roomId, payload, resolved.items);
  }

  hasQueuedPlaylist(room, playlistId) {
    return (!room.playback.ended && room.media.sourcePlaylistId === playlistId) ||
      (room.queue || []).some(item => item.media.sourcePlaylistId === playlistId);
  }

  getCurrentQueueItemId(room) {
    return room.currentQueueItemId || `${room.roomId}:initial`;
  }

  advanceQueue(room, participant, now) {
    const [next, ...remaining] = room.queue || [];
    if (!next) return false;
    room.queue = remaining;
    room.queueVersion = (room.queueVersion || 0) + 1;
    room.currentQueueItemId = next.id;
    room.media = buildNormalizedRoomMedia(next.media);
    room.sessionState = SESSION_STATES.PLAYING;
    room.playback = {
      status: 'playing', ended: false, basePositionSec: room.media.startSeconds || 0,
      serverTimestampMs: now, playbackRate: 1, durationSec: room.media.durationSec || 0,
      updatedBy: participant.name
    };
    return true;
  }

  applyCommand(roomId, payload = {}, resolvedQueueItems = null) {
    const normId = normalizeWatchTogetherRoomId(roomId);
    const action = String(payload.action || '').trim();
    if (normId && this.closedRoomTombstones.has(normId) && !this.rooms.has(normId)) {
      return { ok: false, status: 410, code: 'ROOM_CLOSED', error: 'Esta sala já foi encerrada.' };
    }
    const priorVersion = this.rooms.get(normId)?.version;
    const room = this.getRoom(normId);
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
    if (eventId && action !== 'heartbeat' && (room.seenEventIds.has(eventId) ||
        (!action.startsWith('queue_') && action !== 'change_video' && !this.recordEventId(room, eventId)))) {
      return {
        ok: true,
        status: 200,
        duplicate: true,
        state: this.serializeRoomState(room)
      };
    }

    const now = Date.now();

    const playbackAction = ['play', 'pause', 'seek', 'ended', 'change_video', 'playback_next', 'playback_failed'].includes(action);
    const currentItemId = this.getCurrentQueueItemId(room);
    const baseVersion = Number(payload.baseVersion);
    if (playbackAction && (
      (payload.currentQueueItemId != null && payload.currentQueueItemId !== currentItemId) ||
      (Number.isSafeInteger(baseVersion) && baseVersion > 0 && baseVersion < (room.lastPlaybackVersion || 0)) ||
      (['ended', 'playback_failed', 'playback_next'].includes(action) &&
        (room.queueVersion || action !== 'ended') && payload.currentQueueItemId !== currentItemId)
    )) {
      return { ok: true, status: 200, staleIgnored: true, state: this.serializeRoomState(room, now) };
    }

    if (action === 'queue_add') {
      if (!eventId) return { ok: false, status: 400, code: 'EVENT_ID_REQUIRED', error: 'Identificador do evento obrigatório.' };
      if (!resolvedQueueItems?.length) return { ok: false, status: 400, code: 'INVALID_QUEUE_MEDIA', error: 'Link da fila não resolvido.' };
      const currentQueue = room.queue || [];
      const playlistId = resolvedQueueItems[0].sourcePlaylistId;
      if (playlistId && this.hasQueuedPlaylist(room, playlistId)) {
        this.recordEventId(room, eventId);
        return { ok: true, status: 200, duplicate: true, replayRecorded: true, state: this.serializeRoomState(room, now) };
      }
      if (currentQueue.length + resolvedQueueItems.length > MAX_PLAYLIST_ITEMS) {
        return { ok: false, status: 409, code: 'QUEUE_FULL', error: 'A fila comporta até 200 itens.' };
      }
      this.recordEventId(room, eventId);
      const nextVersion = room.version + 1;
      room.queue = [...currentQueue, ...resolvedQueueItems.map((media, index) => ({
        id: `${room.roomId}:${nextVersion}:${index}`, media, addedBy: participant.participantId
      }))];
      room.queueVersion = (room.queueVersion || 0) + 1;
      room.version = nextVersion;
      if (room.sessionState === SESSION_STATES.ENDED && this.canParticipantControl(room, participant)) {
        this.advanceQueue(room, participant, now);
        room.lastPlaybackVersion = room.version;
        room.lastPlaybackAction = action;
      }
      room.lastEventId = eventId;
      room.lastActivityAt = now;
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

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
      return { ok: true, status: 200, heartbeat: true, presenceChanged: room.version !== priorVersion, state: this.serializeRoomState(room, now) };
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

    if (action === 'queue_remove' || action === 'queue_reorder') {
      const queue = room.queue || [];
      if (!Number.isInteger(payload.queueVersion) || payload.queueVersion !== (room.queueVersion || 0)) {
        return { ok: false, status: 409, code: 'STALE_QUEUE', error: 'A fila mudou. Atualize antes de editar.', state: this.serializeRoomState(room, now) };
      }
      const from = queue.findIndex(item => item.id === payload.queueItemId);
      if (from < 0 || (action === 'queue_reorder' &&
          (!Number.isInteger(payload.toIndex) || payload.toIndex < 0 || payload.toIndex >= queue.length))) {
        return { ok: false, status: 400, code: 'INVALID_QUEUE_EDIT', error: 'Item ou posição inválida.' };
      }
      const next = [...queue];
      const [item] = next.splice(from, 1);
      if (action === 'queue_reorder') next.splice(payload.toIndex, 0, item);
      this.recordEventId(room, eventId);
      room.queue = next;
      room.queueVersion = (room.queueVersion || 0) + 1;
      room.version += 1;
      room.lastEventId = eventId;
      room.lastActivityAt = now;
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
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

    if ((action === 'play' && room.playback.status === 'playing') ||
        (action === 'pause' && room.playback.status === 'paused')) {
      return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
    }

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
      room.lastPlaybackVersion = room.version;
      room.lastPlaybackAction = action;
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
      room.lastPlaybackVersion = room.version;
      room.lastPlaybackAction = action;
      room.lastEventId = eventId || `pause_${now}`;
      room.lastActivityAt = now;
      this.pushSystemMessage(room, `${participant.name} pausou a reprodução.`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'ended' || action === 'playback_next' || action === 'playback_failed') {
      if (action === 'playback_failed' && participant.participantId !== room.hostId) {
        return { ok: false, status: 403, code: 'HOST_ONLY', error: 'Somente o anfitrião pode avançar por erro do player.' };
      }
      if (action === 'playback_failed' && ![2, 100, 101, 150].includes(payload.errorCode)) {
        return { ok: false, status: 400, code: 'INVALID_PLAYBACK_FAILURE', error: 'Falha permanente de reprodução não confirmada.' };
      }
      if (room.playback.ended && action !== 'playback_next') {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }
      if (action === 'playback_failed') {
        this.pushSystemMessage(room, `O YouTube não conseguiu reproduzir o item atual (código ${payload.errorCode}).`, now);
      }
      const preservePause = action === 'playback_failed' && room.playback.status === 'paused';
      if (this.advanceQueue(room, participant, now)) {
        room.version += 1;
        if (preservePause) {
          room.playback.status = 'paused';
          room.sessionState = SESSION_STATES.PAUSED;
          room.lastPauseVersion = room.version;
        }
        room.lastPlaybackVersion = room.version;
        room.lastPlaybackAction = action;
        room.lastActivityAt = now;
        room.lastEventId = eventId;
        return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
      }
      if (action === 'playback_next') {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }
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
      room.lastPlaybackVersion = room.version;
      room.lastPlaybackAction = action;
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
        basePositionSec: requestedPos,
        serverTimestampMs: now,
        playbackRate: requestedRate,
        durationSec: requestedDuration,
        updatedBy: participant.name
      };
      room.version += 1;
      if (nextStatus === 'paused') room.lastPauseVersion = room.version;
      room.lastPlaybackVersion = room.version;
      room.lastPlaybackAction = action;
      room.lastEventId = eventId || `seek_${now}`;
      room.lastActivityAt = now;
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
    }

    if (action === 'change_video') {
      const nextMedia = payload.media;
      if (!nextMedia || !nextMedia.provider || (!nextMedia.videoId && !nextMedia.playlistId)) {
        return { ok: false, status: 400, code: 'INVALID_MEDIA', error: 'Novo conteúdo inválido.' };
      }
      if (nextMedia.sourcePlaylistId && Array.isArray(resolvedQueueItems)) {
        const remaining = (room.queue || []).filter(item => item.media.sourcePlaylistId !== nextMedia.sourcePlaylistId);
        if (remaining.length + resolvedQueueItems.length > MAX_PLAYLIST_ITEMS) {
          return { ok: false, status: 409, code: 'QUEUE_FULL', error: 'A fila comporta até 200 itens.' };
        }
        room.queue = [...resolvedQueueItems.map((media, index) => ({
          id: `${room.roomId}:${room.version + 1}:${index}`, media, addedBy: participant.participantId
        })), ...remaining];
        room.queueVersion = (room.queueVersion || 0) + 1;
      }
      this.recordEventId(room, eventId);
      room.sessionState = SESSION_STATES.PAUSED;
      // Substitui integralmente o conteúdo e limpa qualquer estado residual de playlist anterior se o novo for VIDEO
      room.media = buildNormalizedRoomMedia(nextMedia);
      room.currentQueueItemId = `${room.roomId}:manual:${room.version + 1}`;
      room.playback = {
        status: 'paused',
        ended: false,
        basePositionSec: Math.max(0, Number(nextMedia.startSeconds) || 0),
        serverTimestampMs: now,
        playbackRate: 1,
        durationSec: Number(nextMedia.durationSec) || 0,
        updatedBy: participant.name
      };
      room.version += 1;
      room.lastPauseVersion = room.version;
      room.lastPlaybackVersion = room.version;
      room.lastPlaybackAction = action;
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
    const room = this.getRoom(roomId);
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

  disconnectParticipant(roomId, participantId, connectionId) {
    const room = this.getRoom(roomId);
    const participant = room?.participants.get(participantId);
    const connections = participant && this.connections.get(participant);
    if (!connections?.delete(connectionId) || connections.size || participant.connectionState !== 'connected' || room.closed) {
      return null;
    }
    participant.connectionState = 'reconnecting';
    room.version += 1;
    return this.serializeRoomState(room);
  }

  serializeRoomState(room, now = Date.now()) {
    const expectedPositionSec = computeExpectedPlaybackPosition(room.playback, now);
    const participants = Array.from(room.participants.values()).filter(p => p.connectionState !== 'offline').map((p) => ({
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
      lastPauseVersion: room.lastPauseVersion || 0,
      lastPlaybackVersion: room.lastPlaybackVersion || 0,
      lastPlaybackAction: room.lastPlaybackAction || null,
      queueVersion: room.queueVersion || 0,
      currentQueueItemId: this.getCurrentQueueItemId(room),
      queue: (room.queue || []).map(({ id, media, addedBy }) => ({ id, media: { ...media }, addedBy })),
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
