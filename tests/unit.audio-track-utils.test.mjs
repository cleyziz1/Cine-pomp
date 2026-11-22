import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeAudioLangCode,
  selectPreferredAudioTrackIndex,
  formatAudioTrackDisplayLabel,
  findMatchingNativeAudioTrackIndex
} from '../src/shared/audio-track-utils.mjs';

test('selectPreferredAudioTrackIndex prioriza pt-BR e respeita audioSelection v1 do backend', () => {
  const diagV1 = {
    audioSelection: { version: 1, preferredAudioTrackIndex: 1, fallbackAudioTrackIndex: 0 },
    audioTracks: [
      { trackIndex: 0, language: 'en', languageLabel: 'Inglês', codec: 'aac', browserSupported: true, delivery: { mode: 'native' } },
      { trackIndex: 1, language: 'pt-BR', languageLabel: 'Português (Brasil)', codec: 'ac3', browserSupported: false, delivery: { mode: 'sidecar', url: '/media_cache/x/audio_1.m4a' } }
    ]
  };
  assert.equal(selectPreferredAudioTrackIndex(diagV1), 1);
});

test('selectPreferredAudioTrackIndex usa fallback para português genérico (pt/por) quando não há pt-BR', () => {
  const tracks = [
    { trackIndex: 0, language: 'eng', codec: 'aac', browserSupported: true },
    { trackIndex: 1, language: 'por', codec: 'aac', browserSupported: true }
  ];
  assert.equal(selectPreferredAudioTrackIndex(tracks), 1);
});

test('selectPreferredAudioTrackIndex valida preferência salva contra inventário e trata índice inválido', () => {
  const tracks = [
    { trackIndex: 0, language: 'pt-BR', codec: 'aac', browserSupported: true },
    { trackIndex: 1, language: 'en', codec: 'aac', browserSupported: true }
  ];
  assert.equal(selectPreferredAudioTrackIndex(tracks, { savedTrackIndex: 1, savedLanguage: 'en' }), 1);
  assert.equal(selectPreferredAudioTrackIndex(tracks, { savedTrackIndex: 99 }), 0);
  // Se o inventário mudou de idioma no mesmo índice, ignora preferência obsoleta
  assert.equal(selectPreferredAudioTrackIndex(tracks, { savedTrackIndex: 1, savedLanguage: 'es' }), 0);
});

test('normalizeAudioLangCode não infere idioma pelo nome do arquivo e trata und honestamente', () => {
  assert.equal(normalizeAudioLangCode('und', ''), 'und');
  assert.equal(normalizeAudioLangCode('', ''), 'und');

  const label = formatAudioTrackDisplayLabel({ trackIndex: 0, language: 'und', codec: 'opus' }, 0);
  assert.match(label, /Idioma não confirmado/);
  assert.doesNotMatch(label, /Inglês/i);
});

test('findMatchingNativeAudioTrackIndex exige correspondência de idioma confirmado (sem fallback posicional cego)', () => {
  const nativeTracks = [
    { language: 'en', label: 'English', enabled: true },
    { language: 'pt-BR', label: 'Português', enabled: false }
  ];
  assert.equal(findMatchingNativeAudioTrackIndex(nativeTracks, { language: 'pt-BR' }), 1);
  assert.equal(findMatchingNativeAudioTrackIndex(nativeTracks, { language: 'und' }), -1);
});
