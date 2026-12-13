// ============================================================================
// CINE POMPEIA — MOTOR AUTORITATIVO DE SALAS SINCRONIZADAS (STREAMING 5.0)
// • Máquina de Estados Consistente: INITIALIZING | READY | PLAYING | PAUSED | BUFFERING | ENDED | CLOSED
// • Compartilhado entre Localhost (server.js + Socket.IO) e Cloudflare Durable Objects SQLite
// • Encerramento (close_room) 100% idempotente + proteção contra eventos obsoletos sobrescrevendo PAUSED
// • Exportação/hidratação de snapshot para persistência transacional em Durable Object SQLite
// ============================================================================

import { parseAndValidateExternalUrl, resolveYouTubeQueueLink } from './watch-together-providers.mjs';

const ROOM_ID_RE = /^WT-[A-Z0-9]{4,12}$/;
const DEFAULT_MAX_PARTICIPANTS = 20;
const HARD_MAX_PARTICIPANTS = 30;
const MAX_CHAT_MESSAGES = 80;
const MAX_SEEN_EVENTS = 250;
const PARTICIPANT_STALE_MS = 45 * 1000;
// Convidado sem conexão em tempo real e sem heartbeat (a cada 12 s) por este tempo saiu de verdade
// (fechou a aba, perdeu a internet): sai da lista e precisa entrar de novo pelo convite.
export const PARTICIPANT_GONE_MS = 30 * 1000;
// Convidado cujo WebSocket fechou (aba/site fechado) e não voltou neste tempo sai na hora da lista.
export const PARTICIPANT_SOCKET_GONE_MS = 2000;
const MAX_INVITE_CODES = 100;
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

export function generateInviteCode() {
  return randomAlnum(8);
}

export function normalizeInviteCode(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  return /^[A-Z0-9]{6,16}$/.test(clean) ? clean : '';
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

// ===== Sincronia de lives (Twitch / Kick / YouTube ao vivo) =====
// Quem controla a sala aperta "Sincronizar live": todos reiniciam/ajustam o player no MESMO instante
// (applyAtMs, relógio do servidor). No YouTube ao vivo também levamos a posição do anfitrião (anchorSec)
// para alinhar ao segundo; Twitch/Kick não expõem tempo pelo embed, então todos recarregam juntos no ponto ao vivo.
export const LIVE_SYNC_LEAD_MS = 1500;
export const LIVE_SYNC_MIN_INTERVAL_MS = 2500;
export const LIVE_ANCHOR_DRIFT_SEC = 1;
export const LIVE_ANCHOR_CLOCK_DRIFT_SEC = 0.3;

export function isLiveRoomMedia(media) {
  if (!media) return false;
  if (media.capabilities && media.capabilities.live === true) return true;
  return media.contentType === 'live';
}

function defaultLiveSync() {
  return { seq: 0, auto: false, applyAtMs: 0, anchorSec: null, anchorServerMs: 0, by: '' };
}

function serializeLiveSync(room) {
  const ls = { ...defaultLiveSync(), ...(room.liveSync || {}) };
  return {
    seq: ls.seq,
    auto: Boolean(ls.auto),
    applyAtMs: ls.applyAtMs,
    // A âncora só vale para a mesma live em que foi medida (troca de canal zera)
    anchorSec:
      typeof ls.anchorSec === 'number' && ls.anchorMediaKey === liveMediaKey(room.media)
        ? Number(ls.anchorSec.toFixed(3))
        : null,
    anchorServerMs: ls.anchorServerMs,
    by: ls.by
  };
}

function liveMediaKey(media) {
  return media ? `${media.provider || ''}:${media.videoId || ''}` : '';
}

// liveTime: posição do player do anfitrião. YouTube ao vivo usa segundos desde o início da transmissão;
// o player próprio do Kick usa o relógio absoluto do vídeo (EXT-X-PROGRAM-DATE-TIME, segundos Unix).
function readLiveTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e10 ? value : null;
}

// Tipo da sala: 'live' (aba Lives) ou 'video' (Assistir outros conteúdos). Nunca mistura os dois:
// uma sala de live só troca para outra live e não tem fila; uma sala de vídeos não aceita lives.
export function normalizeRoomKind(value) {
  return value === 'live' || value === 'video' ? value : '';
}

export function roomKindOf(room) {
  const kind = normalizeRoomKind(room && room.roomKind);
  if (kind) return kind;
  return isLiveRoomMedia(room && room.media) ? 'live' : 'video';
}

const LIVE_ONLY_PROVIDERS = new Set(['twitch', 'kick']);

function mediaKindMismatch(roomKind, media) {
  const live = isLiveRoomMedia(media);
  const realLive = live && (!media.contentType || media.contentType === 'live');
  if (roomKind === 'live' && !realLive) {
    return {
      ok: false,
      status: 409,
      code: 'LIVE_ROOM_ONLY',
      error: 'Esta é uma sala de live: cole o link de uma live (twitch.tv/canal, kick.com/canal ou YouTube ao vivo). Vídeos e playlists ficam em "Assistir outros conteúdos".'
    };
  }
  // Vídeos gravados do YouTube em /live/ continuam valendo em Outros conteúdos; Twitch/Kick ao vivo não
  if (roomKind === 'video' && live && LIVE_ONLY_PROVIDERS.has(media && media.provider) && (media.contentType === 'live' || !media.contentType)) {
    return {
      ok: false,
      status: 409,
      code: 'VIDEO_ROOM_ONLY',
      error: 'Lives ficam na aba Lives. Aqui em "Assistir outros conteúdos" só entram vídeos e playlists.'
    };
  }
  return null;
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
      roomKind: normalizeRoomKind(snap.roomKind) || (isLiveRoomMedia(snap.media) ? 'live' : 'video'),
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
      const socketGone = Boolean(p.socketDroppedAt) && now - p.socketDroppedAt >= PARTICIPANT_SOCKET_GONE_MS;
      if (!isHostParticipant && !p.socketConnected && (socketGone || now - p.lastSeenAt > PARTICIPANT_GONE_MS)) {
        room.participants.delete(pid);
        room.version += 1;
        room.membershipChanged = true;
        this.pushSystemMessage(room, `${p.name} saiu da sala.`, now);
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
    roomKind: requestedRoomKind = '',
    clientSessionId = '',
    clientIp = 'unknown'
  }) {
    this.cleanupIdleRooms();
    if (!this.checkRateLimit(`create:${clientIp}`, 25, 60 * 1000)) {
      return { ok: false, status: 429, error: 'Muitas salas criadas em pouco tempo. Aguarde um instante.' };
    }
    if (!media || !media.provider || !media.videoId) {
      return { ok: false, status: 400, error: 'Conteúdo inválido para criar a sala.' };
    }
    const roomKind = normalizeRoomKind(requestedRoomKind) || (isLiveRoomMedia(media) ? 'live' : 'video');
    const kindError = mediaKindMismatch(roomKind, media);
    if (kindError) return { ...kindError, status: 400 };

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
      roomKind,
      sessionState: SESSION_STATES.PAUSED,
      closed: false,
      closedAt: null,
      version: 1,
      lastEventId: `init_${now}`,
      lastPauseVersion: 1,
      seenEventIds: new Set(),
      media: buildNormalizedRoomMedia(media),
      playback: {
        status: 'paused',
        basePositionSec: Math.max(0, Number(media.startSeconds) || 0),
        serverTimestampMs: now,
        playbackRate: 1,
        durationSec: Number(media.durationSec) || 0,
        updatedBy: cleanHostName
      },
      participants: new Map(),
      messages: [],
      inviteRequired: true,
      inviteCodes: []
    };
    const inviteCode = this.addInviteCode(room, now);

    room.participants.set(participantId, {
      participantId,
      token: participantToken,
      clientSessionId: String(clientSessionId || '').trim().slice(0, 80),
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
      inviteCode,
      state: this.serializeRoomState(room, now)
    };
  }

  addInviteCode(room, now = Date.now()) {
    if (!Array.isArray(room.inviteCodes)) room.inviteCodes = [];
    let code = generateInviteCode();
    while (room.inviteCodes.some(([c]) => c === code)) code = generateInviteCode();
    room.inviteCodes.push([code, now]);
    if (room.inviteCodes.length > MAX_INVITE_CODES) room.inviteCodes.splice(0, room.inviteCodes.length - MAX_INVITE_CODES);
    return code;
  }

  isInviteCodeValid(room, rawCode) {
    if (!room || !room.inviteRequired) return true; // salas antigas (antes dos convites rotativos)
    const code = normalizeInviteCode(rawCode);
    return Boolean(code) && Array.isArray(room.inviteCodes) && room.inviteCodes.some(([c]) => c === code);
  }

  /**
   * Gera um link de convite novo para a sala. Cada cópia do convite usa um código diferente;
   * todos valem enquanto a sala estiver aberta e deixam de valer quando ela é encerrada.
   */
  issueInvite(roomId, { participantId, participantToken } = {}) {
    const room = this.getRoom(roomId);
    if (!room) return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada.' };
    if (room.closed) return { ok: false, status: 410, code: 'ROOM_CLOSED', closed: true, error: 'Sala encerrada.' };
    const participant = this.authenticateParticipant(room, participantId, participantToken);
    if (!participant) return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Participante não autorizado.' };
    const now = Date.now();
    const inviteCode = room.inviteRequired ? this.addInviteCode(room, now) : '';
    return { ok: true, status: 200, heartbeat: true, inviteCode, state: this.serializeRoomState(room, now) };
  }

  /** Código de convite mais recente da sala (o que a tela mostra antes da próxima cópia). */
  currentInviteCode(roomId) {
    const room = this.rooms.get(normalizeWatchTogetherRoomId(roomId));
    const codes = room && Array.isArray(room.inviteCodes) ? room.inviteCodes : [];
    return codes.length ? codes[codes.length - 1][0] : '';
  }

  /** Devolve o estado se alguém saiu sozinho (aba fechada) desde a última chamada, para avisar a sala. */
  takeMembershipChange(roomId) {
    const room = this.rooms.get(normalizeWatchTogetherRoomId(roomId));
    if (!room) return null;
    this.pruneStaleParticipants(room);
    if (!room.membershipChanged) return null;
    room.membershipChanged = false;
    return this.serializeRoomState(room);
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
    const {
      name,
      avatar,
      participantId: existingPid,
      participantToken: existingToken,
      clientSessionId: rawClientSessionId,
      socketConnected = false
    } = payload;
    const clientSessionId = String(rawClientSessionId || '').trim().slice(0, 80);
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
    this.pruneStaleParticipants(room, now);
    // Reentrada / Reconexão autenticada do mesmo participante (NUNCA altera o estado PAUSED/PLAYING!)
    if (existingPid && existingToken && room.participants.has(existingPid)) {
      const existing = room.participants.get(existingPid);
      if (!existing.token) existing.token = existingToken;
      if (existing.token === existingToken) {
        existing.lastSeenAt = now;
        existing.connectionState = 'connected';
        if (socketConnected) {
          existing.socketConnected = true;
          existing.socketDroppedAt = 0;
        }
        if (clientSessionId && !existing.clientSessionId) existing.clientSessionId = clientSessionId;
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

    // Reconciliação por clientSessionId estável do navegador (evita duplicação em refresh/nova aba)
    if (clientSessionId) {
      for (const existing of room.participants.values()) {
        if (existing.clientSessionId && existing.clientSessionId === clientSessionId) {
          existing.lastSeenAt = now;
          existing.connectionState = 'connected';
          if (socketConnected) {
            existing.socketConnected = true;
            existing.socketDroppedAt = 0;
          }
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
    }

    if (!this.isInviteCodeValid(room, payload.inviteCode)) {
      return {
        ok: false,
        status: 403,
        code: 'INVITE_INVALID',
        error: 'Link de convite inválido ou antigo. Peça um link novo para quem está na sala.'
      };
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
      clientSessionId: clientSessionId || '',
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
    // Continua falando com a sala por HTTP (WebSocket bloqueado/instável): volta à regra dos 30 s.
    if (!p.socketConnected) p.socketDroppedAt = 0;
    return p;
  }

  canParticipantControl(room, participant) {
    if (!room || !participant || room.closed) return false;
    if (room.controlMode === 'everyone') return true;
    return participant.participantId === room.hostId;
  }

  async applyRoomCommand(roomId, payload = {}, { youtubeApiKey, fetchImpl } = {}) {
    if (payload.action === 'invite_issue') return this.issueInvite(roomId, payload);
    if (payload.action !== 'queue_add') return this.applyCommand(roomId, payload);
    const room = this.rooms.get(normalizeWatchTogetherRoomId(roomId));
    const participant = room && this.authenticateParticipant(room, payload.participantId, payload.participantToken);
    if (!room || !participant || room.closed) {
      return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Sala ativa e participação autorizada são necessárias.' };
    }
    if (roomKindOf(room) === 'live') {
      return { ok: false, status: 409, code: 'LIVE_ROOM_NO_QUEUE', error: 'Sala de live não tem fila: use "Reproduzir agora" para trocar de live.' };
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
    const resolved = await resolveYouTubeQueueLink(parseAndValidateExternalUrl(payload.url), { youtubeApiKey, fetchImpl });
    if (!resolved.ok) return resolved;
    return this.applyCommand(roomId, payload, resolved.items);
  }

  getCurrentQueueItemId(room) {
    return room.currentQueueItemId || `${room.roomId}:initial`;
  }

  advanceQueue(room, participant, now) {
    const [next, ...remaining] = room.queue || [];
    if (!next) return false;
    if (room.media.provider === 'youtube') {
      const current = { media: room.media, addedBy: room.currentAddedBy || room.hostId };
      room.queueHistory = [...(room.queueHistory || []), current].slice(-MAX_PLAYLIST_ITEMS);
    }
    room.queue = remaining;
    room.queueVersion = (room.queueVersion || 0) + 1;
    this.startQueueItem(room, next, participant, now);
    return true;
  }

  startQueueItem(room, item, participant, now) {
    room.currentQueueItemId = item.id;
    room.currentAddedBy = item.addedBy;
    room.media = buildNormalizedRoomMedia(item.media);
    room.sessionState = SESSION_STATES.PLAYING;
    room.playback = {
      status: 'playing', ended: false, basePositionSec: 0,
      serverTimestampMs: now, playbackRate: 1, durationSec: room.media.durationSec || 0,
      updatedBy: participant.name
    };
  }

  previousQueueItem(room, participant, now) {
    const restart = computeExpectedPlaybackPosition(room.playback, now) > 5;
    if (!restart && !room.queueHistory?.length) return false;
    const visitId = `${room.roomId}:visit:${room.version + 1}`;
    let target = { media: room.media, addedBy: room.currentAddedBy || room.hostId };
    if (!restart) {
      const current = { ...target, id: visitId + ':forward' };
      room.queue = [current, ...(room.queue || [])];
      target = room.queueHistory.pop();
    }
    room.queueVersion = (room.queueVersion || 0) + 1;
    this.startQueueItem(room, { ...target, id: visitId }, participant, now);
    return true;
  }

  applyCommand(roomId, payload = {}, resolvedQueueItems = null) {
    const normId = normalizeWatchTogetherRoomId(roomId);
    const requestedAction = String(payload.action || '').trim();
    let action = requestedAction;
    if (action === 'next') action = 'playback_next';
    if (action === 'playback_prev') action = 'prev';
    const navigation = action === 'playback_next' || action === 'prev';
    if (normId && this.closedRoomTombstones.has(normId) && !this.rooms.has(normId)) {
      return { ok: false, status: 410, code: 'ROOM_CLOSED', error: 'Esta sala já foi encerrada.' };
    }
    const queueAction = action.startsWith('queue_') || navigation || action === 'playback_failed';
    const room = queueAction ? this.rooms.get(normId) : this.ensureRoomOrRehydrate(roomId, payload);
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

    if (navigation && participant.participantId !== room.hostId) {
      return { ok: false, status: 403, code: 'HOST_ONLY', error: 'Apenas o anfitrião pode navegar pela fila.' };
    }
    const eventId = payload.eventId ? String(payload.eventId).slice(0, 80) : '';
    if (eventId && (room.seenEventIds.has(eventId) || (action !== 'queue_add' && !this.recordEventId(room, eventId)))) {
      return {
        ok: true,
        status: 200,
        duplicate: true,
        state: this.serializeRoomState(room)
      };
    }

    const now = Date.now();

    const playbackAction = ['play', 'pause', 'seek', 'ended', 'change_video', 'playback_next', 'prev', 'playback_failed'].includes(action);
    const currentItemId = this.getCurrentQueueItemId(room);
    const baseVersion = Number(payload.baseVersion);
    if (playbackAction && (
      (payload.currentQueueItemId != null && payload.currentQueueItemId !== currentItemId) ||
      (Number.isSafeInteger(baseVersion) && baseVersion > 0 && baseVersion < (room.lastPlaybackVersion || 0)) ||
      (['ended', 'playback_failed', 'playback_next', 'prev'].includes(action) &&
        (room.queueVersion || action !== 'ended') && payload.currentQueueItemId !== currentItemId)
    )) {
      return { ok: true, status: 200, staleIgnored: true, state: this.serializeRoomState(room, now) };
    }

    if (action === 'queue_add') {
      if (roomKindOf(room) === 'live') {
        return { ok: false, status: 409, code: 'LIVE_ROOM_NO_QUEUE', error: 'Sala de live não tem fila: use "Reproduzir agora" para trocar de live.' };
      }
      for (const media of resolvedQueueItems || []) {
        const kindError = mediaKindMismatch('video', media);
        if (kindError) return kindError;
      }
      if (!eventId) return { ok: false, status: 400, code: 'EVENT_ID_REQUIRED', error: 'Identificador do evento obrigatório.' };
      if (!resolvedQueueItems?.length) return { ok: false, status: 400, code: 'INVALID_QUEUE_MEDIA', error: 'Link da fila não resolvido.' };
      const currentQueue = room.queue || [];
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
      let clockCorrected = false;
      if (
        participant.participantId === room.hostId &&
        room.playback.status === 'playing' &&
        !room.playback.ended &&
        typeof payload.currentTime === 'number' &&
        Number.isFinite(payload.currentTime) &&
        payload.currentTime >= 0 &&
        (!payload.currentQueueItemId || payload.currentQueueItemId === this.getCurrentQueueItemId(room))
      ) {
        const expected = computeExpectedPlaybackPosition(room.playback, now);
        if (Math.abs(payload.currentTime - expected) >= 0.35) {
          room.playback = {
            ...room.playback,
            basePositionSec: payload.currentTime,
            serverTimestampMs: now,
            playbackRate:
              typeof payload.playbackRate === 'number' && payload.playbackRate >= 0.25 && payload.playbackRate <= 2
                ? payload.playbackRate
                : room.playback.playbackRate || 1
          };
          room.version += 1;
          room.lastPlaybackVersion = room.version;
          room.lastPlaybackAction = 'heartbeat_sync';
          room.lastActivityAt = now;
          clockCorrected = true;
        }
      }
      const hostLiveTime = readLiveTime(payload.liveTime);
      if (
        hostLiveTime !== null &&
        participant.participantId === room.hostId &&
        isLiveRoomMedia(room.media) &&
        room.liveSync &&
        room.liveSync.auto
      ) {
        const ls = room.liveSync;
        const expected =
          typeof ls.anchorSec === 'number' && ls.anchorMediaKey === liveMediaKey(room.media) ? ls.anchorSec + Math.max(0, now - (ls.anchorServerMs || now)) / 1000 : null;
        // Relógio absoluto (player próprio do Kick, segundos Unix) é preciso: repassa desvios a partir de 0,3 s
        const driftLimit = hostLiveTime > 1e9 ? LIVE_ANCHOR_CLOCK_DRIFT_SEC : LIVE_ANCHOR_DRIFT_SEC;
        if (expected === null || Math.abs(hostLiveTime - expected) >= driftLimit) {
          room.liveSync = { ...ls, anchorSec: hostLiveTime, anchorServerMs: now, anchorMediaKey: liveMediaKey(room.media) };
          room.version += 1;
          clockCorrected = true;
        }
      }
      return { ok: true, status: 200, heartbeat: !clockCorrected, clockCorrected, state: this.serializeRoomState(room, now) };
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

    if (action === 'live_sync' || action === 'live_sync_mode') {
      if (!isLiveRoomMedia(room.media)) {
        return { ok: false, status: 400, code: 'NOT_LIVE', error: 'A sincronia de live só funciona com uma live na sala.' };
      }
      const ls = { ...defaultLiveSync(), ...(room.liveSync || {}) };
      if (action === 'live_sync_mode') {
        ls.auto = Boolean(payload.auto);
        if (ls.auto) {
          // Ligar o modo tempo real já dispara uma sincronia para todos
          ls.seq += 1;
          ls.applyAtMs = now + LIVE_SYNC_LEAD_MS;
          ls.anchorSec = readLiveTime(payload.liveTime);
          ls.anchorServerMs = now;
          ls.anchorMediaKey = liveMediaKey(room.media);
          ls.by = participant.name;
        }
        room.liveSync = ls;
        room.version += 1;
        room.lastEventId = eventId || `live_mode_${now}`;
        room.lastActivityAt = now;
        this.pushSystemMessage(
          room,
          ls.auto
            ? `🔴 ${participant.name} ligou a live em tempo real: todos ficam no mesmo ponto automaticamente.`
            : `${participant.name} desligou a sincronia automática da live.`,
          now
        );
        return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
      }
      if (ls.applyAtMs && now < ls.applyAtMs - LIVE_SYNC_LEAD_MS + LIVE_SYNC_MIN_INTERVAL_MS) {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }
      ls.seq += 1;
      ls.applyAtMs = now + LIVE_SYNC_LEAD_MS;
      ls.anchorSec = readLiveTime(payload.liveTime);
      ls.anchorServerMs = now;
      ls.anchorMediaKey = liveMediaKey(room.media);
      ls.by = participant.name;
      room.liveSync = ls;
      room.version += 1;
      room.lastEventId = eventId || `live_sync_${now}`;
      room.lastActivityAt = now;
      if (!payload.automatic) this.pushSystemMessage(room, `🔴 ${participant.name} sincronizou a live para todos.`, now);
      return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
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

    if (action === 'ended' || navigation || action === 'playback_failed') {
      if (navigation && requestedAction !== 'playback_next' && room.media.provider !== 'youtube') {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }
      if (action === 'playback_failed' && ![2, 100, 101, 150].includes(payload.errorCode)) {
        return { ok: false, status: 400, code: 'INVALID_PLAYBACK_FAILURE', error: 'Falha permanente de reprodução não confirmada.' };
      }
      if (room.playback.ended && !navigation) {
        return { ok: true, status: 200, unchanged: true, state: this.serializeRoomState(room, now) };
      }
      if (action === 'playback_failed') {
        this.pushSystemMessage(room, `O YouTube não conseguiu reproduzir o item atual (código ${payload.errorCode}).`, now);
      }
      const moved = action === 'prev' ? this.previousQueueItem(room, participant, now) : this.advanceQueue(room, participant, now);
      if (moved) {
        room.version += 1;
        room.lastPlaybackVersion = room.version;
        room.lastPlaybackAction = action;
        room.lastActivityAt = now;
        room.lastEventId = eventId;
        return { ok: true, status: 200, state: this.serializeRoomState(room, now) };
      }
      if (navigation) {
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
      const kindError = mediaKindMismatch(roomKindOf(room), nextMedia);
      if (kindError) return kindError;
      room.sessionState = SESSION_STATES.PAUSED;
      // Substitui integralmente o conteúdo e limpa qualquer estado residual de playlist anterior se o novo for VIDEO
      room.queueHistory = [];
      room.currentAddedBy = participant.participantId;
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
      const kindLabel = isLiveRoomMedia(room.media) ? 'a live' : room.media.mediaKind === 'PLAYLIST' ? 'a playlist' : 'o vídeo';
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
    p.socketDroppedAt = connected ? 0 : p.lastSeenAt;
    return this.serializeRoomState(room);
  }

  serializeRoomState(room, now = Date.now()) {
    this.pruneStaleParticipants(room, now);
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
      roomKind: roomKindOf(room),
      sessionState: room.closed ? SESSION_STATES.CLOSED : room.sessionState || SESSION_STATES.PAUSED,
      closed: Boolean(room.closed),
      closedAt: room.closedAt || null,
      version: room.version,
      lastPauseVersion: room.lastPauseVersion || 0,
      lastPlaybackVersion: room.lastPlaybackVersion || 0,
      lastPlaybackAction: room.lastPlaybackAction || null,
      hasNext: room.media.provider === 'youtube' && Boolean(room.queue?.length),
      hasPrev: room.media.provider === 'youtube' && (Boolean(room.queueHistory?.length) || expectedPositionSec > 5),
      currentIndex: room.queueHistory?.length || 0,
      total: (room.queueHistory?.length || 0) + 1 + (room.queue?.length || 0),
      queueVersion: room.queueVersion || 0,
      currentQueueItemId: this.getCurrentQueueItemId(room),
      queue: (room.queue || []).map(({ id, media, addedBy }) => ({ id, media: { ...media }, addedBy })),
      lastEventId: room.lastEventId,
      liveSync: serializeLiveSync(room),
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
