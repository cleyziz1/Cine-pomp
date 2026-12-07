import test from 'node:test';
import assert from 'node:assert/strict';
import { requestAudioRobotRun, _resetAudioRobotDispatchMemory } from '../src/shared/audio-robot-dispatch.mjs';

function fakeFetch(status = 204) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => 'erro' };
  };
  return { calls, impl };
}

test('sem token não chama o GitHub', async () => {
  _resetAudioRobotDispatchMemory();
  const f = fakeFetch();
  const r = await requestAudioRobotRun({}, { fileId: 'abc', fetchImpl: f.impl, cache: null });
  assert.equal(r.status, 'no_token');
  assert.equal(f.calls.length, 0);
});

test('dispara o workflow do robô sem file_id e com o token no cabeçalho', async () => {
  _resetAudioRobotDispatchMemory();
  const f = fakeFetch();
  const r = await requestAudioRobotRun({ GITHUB_ROBOT_TOKEN: 'tok' }, { fileId: 'abc', fetchImpl: f.impl, cache: null, now: 1000 });
  assert.equal(r.status, 'dispatched');
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /\/repos\/cleyziz1\/Cine-pomp\/actions\/workflows\/audio-pt\.yml\/dispatches$/);
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer tok');
  const body = JSON.parse(f.calls[0].init.body);
  assert.equal(body.ref, 'main');
  assert.equal(body.inputs.file_id, undefined);
});

test('limita disparos repetidos do mesmo filme e em sequência', async () => {
  _resetAudioRobotDispatchMemory();
  const f = fakeFetch();
  const env = { GITHUB_ROBOT_TOKEN: 'tok' };
  const T = 1_800_000_000_000;
  await requestAudioRobotRun(env, { fileId: 'a', fetchImpl: f.impl, cache: null, now: T });
  assert.equal((await requestAudioRobotRun(env, { fileId: 'a', fetchImpl: f.impl, cache: null, now: T + 5 * 60 * 1000 })).status, 'throttled');
  assert.equal((await requestAudioRobotRun(env, { fileId: 'b', fetchImpl: f.impl, cache: null, now: T + 60 * 1000 })).status, 'throttled');
  assert.equal((await requestAudioRobotRun(env, { fileId: 'b', fetchImpl: f.impl, cache: null, now: T + 3 * 60 * 1000 })).status, 'throttled');
  assert.equal((await requestAudioRobotRun(env, { fileId: 'c', fetchImpl: f.impl, cache: null, now: T + 3 * 60 * 1000 })).status, 'dispatched');
  assert.equal((await requestAudioRobotRun(env, { fileId: 'a', fetchImpl: f.impl, cache: null, now: T + 21 * 60 * 1000 })).status, 'dispatched');
  assert.equal(f.calls.length, 3);
});

test('falha do GitHub libera nova tentativa', async () => {
  _resetAudioRobotDispatchMemory();
  const bad = fakeFetch(401);
  const env = { GITHUB_ROBOT_TOKEN: 'tok' };
  assert.equal((await requestAudioRobotRun(env, { fileId: 'a', fetchImpl: bad.impl, cache: null, now: 0 })).status, 'failed');
  const ok = fakeFetch();
  assert.equal((await requestAudioRobotRun(env, { fileId: 'a', fetchImpl: ok.impl, cache: null, now: 1000 })).status, 'dispatched');
});
