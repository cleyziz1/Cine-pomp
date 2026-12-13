import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogAudio, detectCatalogLanguage } from '../src/shared/catalog-audio.mjs';

test('audio language requires a tag or an explicit title, never the position or random bytes', () => {
  assert.equal(detectCatalogLanguage('por', 'English').code, 'pt-BR');
  assert.equal(detectCatalogLanguage('eng', 'Dublado').confidence, 'tag');
  assert.equal(detectCatalogLanguage('', 'BRRip original export length').code, 'und');
  assert.equal(detectCatalogLanguage('und', 'Português').confidence, 'title');
});

test('catalog selects Brazilian Portuguese by confidence, then manual and compatible fallback', () => {
  const tracks = [
    { trackIndex: 2, rawLanguage: 'eng', browserSupported: true },
    { trackIndex: 3, rawTitle: 'Dublado', browserSupported: true },
    { trackIndex: 5, rawLanguage: 'por', browserSupported: false },
    { trackIndex: 7, language: 'pt-BR', browserSupported: true }
  ];
  const choose = (values, manual) => catalogAudio({ audioTracks: values, defaultAudioTrack: manual });
  assert.equal(choose(tracks, 2).audioSelection.preferredAudioTrackIndex, 5);
  assert.equal(choose(tracks.filter(x => x.trackIndex !== 5), 2).audioSelection.preferredAudioTrackIndex, 3);
  assert.equal(choose([tracks[0], tracks[3]], 7).audioSelection.preferredAudioTrackIndex, 7);
  assert.equal(choose([tracks[0], tracks[3]], 9).audioSelection.preferredAudioTrackIndex, 2);
  assert.equal(choose(tracks).audioTracks[3].language, 'und');
});
