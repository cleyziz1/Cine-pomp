import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

async function mount(media, options = {}) {
  const calls = [];
  let events;
  class Player {
    constructor(id, config) {
      events = config.events;
      queueMicrotask(events.onReady);
    }
    setVolume(value) { calls.push(value); }
    mute() { calls.push('mute'); }
    unMute() { calls.push('unmute'); }
    playVideo() { calls.push('play'); }
    loadVideoById() { calls.push('next'); }
  }
  const Adapter = vm.runInNewContext(
    section('const YOUTUBE_DEFAULT_VOLUME', 'class VimeoPlayerAdapter') + '\nYouTubePlayerAdapter',
    {
      loadYouTubeIframeApi: async () => ({ Player }),
      document: { createElement: () => ({ appendChild() {} }) },
      window: { location: {} }
    }
  );
  const adapter = new Adapter({ appendChild() {} }, {
    onReady: () => adapter.play(),
    onAutoplayBlocked: () => calls.push('blocked')
  });
  adapter._watchMountSize = adapter.applyRenderScale = () => {};
  await adapter.load({ videoId: 'abcdefghijk', ...media }, options);
  return { adapter, calls, events };
}

test('Live e vídeo em clientes independentes iniciam com som a 50% antes do play', async () => {
  for (const type of ['live', 'video']) {
    for (const customPlayerMode of [false, true]) {
      const { calls, events } = await mount({ contentType: type }, { customPlayerMode });
      assert.deepEqual(calls, [50, 'unmute', 'play']);
      events.onAutoplayBlocked();
      assert.deepEqual(calls, [50, 'unmute', 'play', 'blocked']);
    }
  }
});

test('Remontar e avançar a fila preservam o ajuste manual', async () => {
  const { adapter, calls } = await mount({}, { volume: 28, muted: true });
  await adapter.load({ videoId: 'lmnopqrstuv' }, { autoplay: true });
  assert.deepEqual(calls, [28, 'mute', 'play', 'next']);
});

test('Atraso de rede no YouTube não aciona o fallback mudo em live ou vídeo', () => {
  const calls = [];
  const noop = () => {};
  vm.runInNewContext(section('function startLivePlayback()', 'function applyPlaybackSnapshotToAdapter') +
    'startLivePlayback(); attemptSynchronizedPlay();', {
    adapter: { provider: 'youtube', ready: true, play: () => calls.push('play') },
    roomState: { playback: { status: 'playing' } }, roomClosedPermanently: false,
    hasLiveClock: () => true, clearPauseReinforceTimers: noop, setRemoteGuard: noop,
    autoplayCheckTimer: null, setTimeout: () => calls.push('timer')
  });
  assert.deepEqual(calls, ['play', 'play']);
});
