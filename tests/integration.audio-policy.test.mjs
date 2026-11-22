import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { audioTracksFromProbe } from '../src/shared/audio-policy.mjs';

test('Worker diagnostics and preparation distinguish verified sidecar from unsupported/manual/error cases', async () => {
  const id = 'audio_policy_fixture_00001';
  const audioTracks = audioTracksFromProbe({ streams: [
    { index: 1, codec_type: 'audio', codec_name: 'aac', tags: { language: 'eng' } },
    { index: 3, codec_type: 'audio', codec_name: 'ac3', tags: { language: 'pob' } }
  ] });
  const url = `/media_cache/${id}/audio_1_verified/index.m3u8`;
  const entry = { fileName: 'fixture.mkv', container: 'mkv', audioTracks, audioRenditions: [
    { sourceAudioTrackIndex: 1, sourceStreamIndex: 3, metadataSource: 'ffprobe', complete: true, url }
  ] };
  const env = { ASSETS: { async fetch(req) {
    if (new URL(req.url).pathname === '/media_cache/registry.json') {
      return Response.json({ files: { [id]: entry } });
    }
    return new Response('Not found', { status: 404 });
  } } };
  const call = (suffix, options) => worker.fetch(new Request(`https://fixture.invalid/api/videos/${id}/${suffix}`, options), env, { waitUntil() {} });
  const diag = await (await call('diagnostics')).json();
  assert.equal(diag.preferredAudioTrackIndex, 1);
  assert.equal(diag.audioTracks[1].sidecarAudioHlsUrl, url);
  assert.equal(diag.audioTracks[0].delivery.mode, 'native');
  for (const [body, status] of [[{}, 200], [{ trackIndex: 1 }, 200], [{ trackIndex: 0 }, 409], [{ trackIndex: 99 }, 422]]) {
    const response = await call('prepare-audio', { method: 'POST', body: JSON.stringify(body) });
    assert.equal(response.status, status);
    const data = await response.json();
    assert.equal(data.success, status === 200);
    if (status === 200) assert.equal(data.sidecarAudioUrl, url);
  }
  assert.equal((await call('prepare-audio', { method: 'POST', body: '{' })).status, 400);
});
