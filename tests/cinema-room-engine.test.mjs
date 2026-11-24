import assert from 'node:assert/strict';
import test from 'node:test';
import { cinemaDisplayName, cinemaPlayback, cinemaRateAllowed, cinemaSeatIndex, cinemaSeatLabel,
  MAX_SEATS, publicCinemaSeat, RECONNECT_GRACE_MS, validCinemaIdentity } from '../src/shared/cinema-room-engine.mjs';

test('20 seats and public participant snapshots remain compatible', () => {
  assert.equal(MAX_SEATS, 20);
  assert.equal(RECONNECT_GRACE_MS, 20_000);
  assert.equal(cinemaSeatLabel(0), 'A1');
  assert.equal(cinemaSeatLabel(19), 'D5');
  for (const bad of [null, NaN, Infinity, -1, 20, '']) assert.equal(cinemaSeatIndex(bad), -1);
  assert.equal(cinemaSeatIndex('19'), 19);
  assert.equal(cinemaDisplayName('Convidado', [{ name: 'convidado' }]), 'Convidado (2)');
  assert.equal(validCinemaIdentity('abc'), false);
  const seat = publicCinemaSeat({ clientId: 'private-token', publicId: 'public', connected: false, socketId: 'legacy' });
  assert.equal(seat.connected, false);
  assert.equal(seat.socketId, 'legacy');
  assert.equal(Object.hasOwn(seat, 'clientId'), false);
});

test('effective playback, stale clock and fixed per-person notice limit', () => {
  const playing = { currentTime: 30, playbackRate: 2, updatedAt: 1000, lastHeartbeatAt: 1000, stateVersion: 2, status: 'playing' };
  assert.deepEqual(cinemaPlayback(playing, 2500), {
    currentTime: 33, playbackRate: 2, stateVersion: 2, serverTimestamp: 2500, stale: false, status: 'playing'
  });
  assert.equal(cinemaPlayback(playing, 7001).stale, true);
  assert.equal(cinemaPlayback({ ...playing, updatedAt: 3500 }, 2500).currentTime, 30);
  const participant = { eventTimes: Object.create(null) };
  assert.equal(cinemaRateAllowed(participant, 'seatNotice', 3000, 1, 1000), true);
  assert.equal(cinemaRateAllowed(participant, 'seatNotice', 3000, 1, 2600), false);
  assert.equal(cinemaRateAllowed(participant, 'seatNotice', 3000, 1, 4000), true);
});
