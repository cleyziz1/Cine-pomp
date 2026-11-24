export const RECONNECT_GRACE_MS = 20_000;
export const MAX_SEATS = 20;
export const SEAT_LAYOUT = Object.freeze({
  rows: Object.freeze(['VIP', 'MASTER', 'C', 'D'].map((name, row) => {
    const label = String.fromCharCode(65 + row);
    return Object.freeze({ label, name, seats: Object.freeze(Array.from({ length: 5 }, (_, seat) => ({
      seatIndex: row * 5 + seat, label: label + (seat + 1)
    }))) });
  }))
});

const allowedReactions = new Set(['🍿', '😂', '😱', '🔥', '👏', '❤️', '❤']);
export const isAllowedCinemaReaction = emoji => allowedReactions.has(emoji);
export const validCinemaIdentity = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function cinemaSeatIndex(value) {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return -1;
  const index = Number(value);
  return Number.isInteger(index) && index >= 0 && index < MAX_SEATS ? index : -1;
}
export function cinemaSeatLabel(index) {
  return SEAT_LAYOUT.rows[Math.floor(index / 5)]?.seats[index % 5]?.label || '';
}
export function cinemaDisplayName(value, participants) {
  const name = String(value || '').trim().slice(0, 22) || 'Convidado';
  const used = new Set(Array.from(participants, participant => participant.name.toLocaleLowerCase('pt-BR')));
  if (!used.has(name.toLocaleLowerCase('pt-BR'))) return name;
  for (let index = 2; ; index++) {
    const suffix = ' (' + index + ')';
    const candidate = name.slice(0, 22 - suffix.length) + suffix;
    if (!used.has(candidate.toLocaleLowerCase('pt-BR'))) return candidate;
  }
}

export function cinemaRateAllowed(participant, event, interval, maximum = 1, now = Date.now()) {
  const active = (participant.eventTimes[event] || []).filter(at => now - at < interval);
  if (active.length >= maximum) return false;
  participant.eventTimes[event] = [...active, now];
  return true;
}

export function cinemaPlayback(playback, now = Date.now()) {
  const elapsed = playback.status === 'playing' ? Math.max(0, now - playback.updatedAt) / 1000 : 0;
  return { status: playback.status, currentTime: Math.max(0, playback.currentTime + elapsed * playback.playbackRate),
    playbackRate: playback.playbackRate, stateVersion: playback.stateVersion, serverTimestamp: now,
    stale: now - playback.lastHeartbeatAt > 6000 };
}

export function publicCinemaSeat(participant) {
  if (!participant) return null;
  const { publicId, name, avatar, seatIndex, connected, socketId, joinedAt } = participant;
  return { publicId, name, avatar, seatIndex, connected, socketId, joinedAt };
}
