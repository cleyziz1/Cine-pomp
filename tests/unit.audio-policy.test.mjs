import test from 'node:test';
import assert from 'node:assert/strict';
import { audioTracksFromProbe, normalizeAudioLanguage, selectPreferredAudioTrack,
  resolveAudioTrack, selectedAudioMapArgs, compatibleAudioCodecArgs, withAudioSelection } from '../src/shared/audio-policy.mjs';

const audio = (index, language, codec_name = 'aac', title = '') =>
  ({ index, codec_type: 'audio', codec_name, tags: { language, title } });
const tracks = (...streams) => audioTracksFromProbe({ streams });

test('single Portuguese and single English retain the confirmed language', () => {
  for (const [tag, lang] of [['pob', 'pt-BR'], ['eng', 'en']]) {
    assert.equal(selectPreferredAudioTrack(tracks(audio(1, tag))).language, lang);
  }
});
test('pt-BR outranks generic pt and English default without reordering inventory', () => {
  const list = tracks({ ...audio(1, 'eng'), disposition: { default: 1 } }, audio(2, 'por'), audio(3, 'pob'));
  assert.equal(selectPreferredAudioTrack(list).trackIndex, 2);
  assert.equal(list[0].language, 'en');
  assert.equal(selectPreferredAudioTrack(list.slice(0, 2)).language, 'pt');
});
test('unknown/conflicting metadata never becomes Portuguese by filename or title alone', () => {
  for (const [tag, title] of [['', 'DUBLADO PT-BR'], ['und', 'Português'], ['eng', 'PT-BR'], ['por', 'English']]) {
    assert.equal(normalizeAudioLanguage(tag, title).code, 'und');
  }
  assert.equal(normalizeAudioLanguage('por', 'PT-BR 5.1').code, 'pt-BR');
});
test('subtitle and video stream indices never become audio ordinals; manual selection is strict', () => {
  const list = tracks({ index: 0, codec_type: 'video' }, audio(1, 'eng'),
    { index: 2, codec_type: 'subtitle' }, audio(3, 'por'));
  assert.deepEqual(selectedAudioMapArgs(resolveAudioTrack(list)), ['-map', '0:a:1']);
  assert.equal(resolveAudioTrack(list, '0').streamIndex, 1);
  for (const value of [-1, '0junk', '1.5', '', 4]) assert.equal(resolveAudioTrack(list, value), null);
  assert.deepEqual(compatibleAudioCodecArgs(list[0]), ['-c:a', 'copy']);
  assert.ok(compatibleAudioCodecArgs({ codec: 'ac3' }).includes('aac'));
});
test('delivery distinguishes desired unsupported track, compatible fallback and browser limitation', () => {
  const d = { fileId: 'fixture', audioTracks: tracks(audio(0, 'por', 'ac3'), audio(1, 'eng')) };
  const worker = withAudioSelection(d);
  assert.equal(worker.preferredAudioTrackIndex, 0);
  assert.equal(worker.audioSelection.fallbackAudioTrackIndex, 1);
  assert.equal(worker.audioSelection.limitation, 'preferred-track-unavailable');
  assert.equal(worker.audioTracks[1].delivery.selectionGuaranteed, false);
  assert.equal(worker.audioTracks[1].streamUrl, null);
  const node = withAudioSelection({ ...d, ffmpegAvailable: true }, { runtime: 'node' });
  assert.equal(node.audioTracks[0].delivery.url, '/api/videos/fixture/remux.mp4?audioTrack=0');
});
test('partial, legacy and wrong-source caches cannot claim a selected Portuguese sidecar', () => {
  const d = { fileId: 'fixture', audioTracks: tracks(audio(3, 'por')), hasSidecarAudio0: true,
    sidecarAudioUrl: '/media_cache/fixture/audio_0.m4a', sidecarAudioComplete: false };
  assert.equal(withAudioSelection(d).sidecarAudioUrl, null);
  const r = { sourceAudioTrackIndex: 0, sourceStreamIndex: 3, metadataSource: 'ffprobe', complete: true,
    url: '/media_cache/fixture/audio_0_new/index.m3u8' };
  assert.equal(withAudioSelection({ ...d, audioRenditions: [r] }).audioTracks[0].delivery.mode, 'sidecar');
  for (const bad of [{ ...r, complete: false }, { ...r, sourceStreamIndex: 1 }, { ...r, url: '/media_cache/fixture/../other.m4a' }]) {
    assert.equal(withAudioSelection({ ...d, audioRenditions: [bad] }).sidecarAudioUrl, null);
  }
  const legacy = withAudioSelection({ ...d, audioTracks: [{ language: 'pt-BR', codec: 'aac', browserSupported: true }] });
  assert.equal(legacy.audioTracks[0].language, 'und');
});

test('complete legacy playback stays active for incompatible originals without claiming a language', () => {
  const legacy = withAudioSelection({
    fileId: 'fixture', primaryTrackCompat: false, sidecarAudioComplete: true,
    sidecarAudioHlsUrl: '/media_cache/fixture/audio_0/index.m3u8',
    audioTracks: tracks(audio(1, 'por', 'ac3'))
  });
  assert.equal(legacy.requiresSidecarAudio, true);
  assert.equal(legacy.legacyAudioDelivery.language, 'und');
  assert.equal(legacy.audioTracks[0].delivery.mode, 'unavailable');

  const node = withAudioSelection({ fileId: 'fixture', primaryTrackCompat: false, ffmpegAvailable: true,
    audioTracks: tracks(audio(1, 'por', 'ac3')) }, { runtime: 'node' });
  assert.equal(node.requiresAudioFallbackOrRemux, true);
  assert.equal(node.recommendedCustomPlayerUrl, '/api/videos/fixture/remux.mp4?audioTrack=0');
});
