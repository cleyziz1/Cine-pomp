import { normalizeAudioLangCode } from '../src/shared/audio-track-utils.mjs';

const LABELS = { 'pt-BR': 'Português (Brasil)', 'pt-PT': 'Português (Portugal)', pt: 'Português', en: 'Inglês', es: 'Espanhol', und: 'Idioma não identificado' };

function normalizeLanguage(value, label = '') {
  const language = normalizeAudioLangCode(value, label);
  if (language === 'pt' && /\bpt[-_]pt\b|portugu[eê]s\s*\(portugal\)/i.test(label)) return 'pt-PT';
  return /^[a-z]{2,3}(?:-[a-z]{2})?$/i.test(language) ? language : 'und';
}

export function describeAudioTracks(tracks) {
  return tracks.map((track, index) => {
    const language = normalizeLanguage(track.language, track.label);
    return { index, language, label: String(track.label || LABELS[language] || language).slice(0, 100),
      codec: String(track.codec || ''), channels: Number(track.channels), default: track.default === true };
  });
}

export function recommendAudioTrack(tracks) {
  return tracks.find(track => track.language === 'pt-BR')?.index
    ?? tracks.find(track => track.language === 'pt')?.index
    ?? tracks.find(track => track.default)?.index
    ?? tracks[0]?.index
    ?? null;
}

export function audioFromProbe(probe) {
  return describeAudioTracks(probe.streams.filter(stream => stream.codec_type === 'audio').map(stream => ({
    language: stream.tags?.language, label: stream.tags?.title || stream.tags?.handler_name,
    codec: stream.codec_name, channels: stream.channels, default: stream.disposition?.default === 1
  })));
}
