import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WatchTogetherManager } from '../src/shared/watch-together-engine.mjs';

test('WatchTogether stability: a secure room key prevents duplicate participants in simultaneous tabs', () => {
  const manager = new WatchTogetherManager();
  const created = manager.createRoom({
    hostName: 'Anfitrião',
    media: {
      provider: 'youtube',
      mediaKind: 'VIDEO',
      videoId: 'M7lc1UVf-VE',
      title: 'Demo Video'
    }
  });
  assert.equal(created.ok, true);
  assert.equal(created.state.participantCount, 1);

  // Guest joins first time
  const guest1 = manager.joinRoom(created.roomId, {
    name: 'Convidado A',
    joinKey: 'f'.repeat(64)
  });
  assert.equal(guest1.ok, true);
  assert.equal(guest1.state.participantCount, 2);

  // Guest refreshes or reopens invite link in another tab (without participantId/token, only the secure room key)
  const guestRejoin = manager.joinRoom(created.roomId, {
    name: 'Convidado A',
    joinKey: 'f'.repeat(64)
  });
  assert.equal(guestRejoin.ok, true);
  assert.equal(guestRejoin.reconnected, true);
  assert.equal(guestRejoin.participantId, guest1.participantId);
  assert.equal(guestRejoin.state.participantCount, 2);
  assert.equal(guestRejoin.state.participants.length, 2);
});

test('WatchTogether stability: HTML/CSS/JS expose loading recovery, fullscreen, participant dedupe and ephemeral fade toasts', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(process.cwd(), 'public', 'watch-together.css'), 'utf8');
  const js = fs.readFileSync(path.join(process.cwd(), 'public', 'watch-together.js'), 'utf8');

  assert.match(html, /id="wtPlayerLoadingOverlay"/);
  assert.match(html, /id="wtEventToasts"/);
  assert.match(html, /id="wtFullscreenBtn"/);
  assert.match(html, /id="wtFsExitBtn"/);
  assert.match(css, /\.wt-event-toast\.visible/);
  assert.match(css, /\.wt-player-loading-overlay/);
  assert.match(css, /\.wt-ambient-backdrop\s*\{\s*display:\s*none;/);
  assert.match(css, /\.wt-player-shell:fullscreen \.wt-player-aspect[\s\S]*max-height:\s*none !important;/);
  assert.match(js, /showOperationalToast/);
  assert.match(js, /armPlayerRecoveryTimeout/);
  assert.match(js, /mediaRevision/);
  assert.match(js, /setPlayerUiState/);
  assert.match(js, /adapterVideoMismatch/);
  assert.match(js, /fullscreenerror/);
  assert.match(js, /uniqueParticipantsMap/);
  assert.match(js, /getRoomJoinKey/);
});
