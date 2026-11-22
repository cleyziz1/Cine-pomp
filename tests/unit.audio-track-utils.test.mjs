import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeAudioLangCode,
  selectPreferredAudioTrackIndex,
  formatAudioTrackDisplayLabel,
  findMatchingNativeAudioTrackIndex
} from '../src/shared/audio-track-utils.mjs';

test('selectPreferredAudioTrackIndex prioriza pt-BR sobre inglês mesmo quando inglês é faixa 0', () => {
  const tracks = [
    { trackIndex: 0, language: 'en', languageLabel: 'Inglês (Original)', codec: 'aac', browserSupported: true },
    { trackIndex: 1, language: 'pt-BR', languageLabel: 'Português (Brasil)', codec: 'aac', browserSupported: true }
  ];
  assert.equal(selectPreferredAudioTrackIndex(tracks), 1);
});

test('selectPreferredAudioTrackIndex usa fallback para português genérico (pt/por) quando não há pt-BR', () => {
  const tracks = [
    { trackIndex: 0, language: 'eng', codec: 'aac', browserSupported: true },
    { trackIndex: 1, language: 'por', codec: 'aac', browserSupported: true }
  ];
  assert.equal(selectPreferredAudioTrackIndex(tracks), 1);
});

test('selectPreferredAudioTrackIndex respeita escolha manual salva e trata índice inválido com segurança', () => {
  const tracks = [
    { trackIndex: 0, language: 'pt-BR', codec: 'aac', browserSupported: true },
    { trackIndex: 1, language: 'en', codec: 'aac', browserSupported: true }
  ];
  assert.equal(selectPreferredAudioTrackIndex(tracks, { savedTrackIndex: 1 }), 1);
  assert.equal(selectPreferredAudioTrackIndex(tracks, { savedTrackIndex: 99 }), 0);
});

test('normalizeAudioLangCode e formatAudioTrackDisplayLabel tratam faixas sem metadados sem rotular como inglês', () => {
  assert.equal(normalizeAudioLangCode('und', '', 'Filme.Qualquer.mp4'), 'und');
  assert.equal(normalizeAudioLangCode('und', '', 'ACCELERACERS 1.0 - IGNIÇÃO DUBLADO PT-BR.webm'), 'pt-BR');

  const label = formatAudioTrackDisplayLabel({ trackIndex: 0, language: 'und', codec: 'opus' }, 0, 'Video.webm');
  assert.match(label, /Idioma não informado/);
  assert.doesNotMatch(label, /Inglês/i);
});

test('findMatchingNativeAudioTrackIndex localiza faixa pt-BR em HTMLMediaElement.audioTracks fora de ordem', () => {
  const nativeTracks = [
    { language: 'en', label: 'English', enabled: true },
    { language: 'pt-BR', label: 'Português', enabled: false }
  ];
  const idx = findMatchingNativeAudioTrackIndex(nativeTracks, { language: 'pt-BR' }, 0);
  assert.equal(idx, 1);
});
