const GROUPS = {
  'pt-BR': ['Português (Brasil)', '🇧🇷'], 'pt-PT': ['Português (Portugal)', '🇵🇹'],
  en: ['Inglês', '🇺🇸'], es: ['Espanhol', '🇪🇸'], ja: ['Japonês', '🇯🇵'], und: ['Idioma não identificado', '🎧']
};
const TAGS = new Map(Object.entries({ por: 'pt-BR', pt: 'pt-BR', 'pt-br': 'pt-BR', 'pt-pt': 'pt-PT',
  eng: 'en', en: 'en', 'en-us': 'en', 'en-gb': 'en', spa: 'es', es: 'es', jpn: 'ja', ja: 'ja' }));

export function detectCatalogLanguage(raw, title = '') {
  const tag = String(raw || '').trim().toLowerCase().replaceAll('_', '-');
  const hint = String(title || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const named = /\b(?:pt[- ]br|portugues|dublado)\b/.test(hint) ? 'pt-BR'
    : /\b(?:english|ingles)\b/.test(hint) ? 'en'
    : /\b(?:espanol|espanhol)\b/.test(hint) ? 'es'
    : /\b(?:japanese|japones)\b/.test(hint) ? 'ja' : null;
  const code = TAGS.get(tag) || named || 'und';
  const [label, flag] = GROUPS[code];
  return { code, label, flag, confidence: TAGS.has(tag) ? 'tag' : named ? 'title' : 'unknown' };
}

export function catalogAudio(movie, fallback = []) {
  const inventory = Array.isArray(movie?.audioTracks) && movie.audioTracks.length ? movie.audioTracks : fallback;
  const audioTracks = (Array.isArray(inventory) ? inventory : []).map((track, index) => {
    const role = track.languageConfidence;
    const evidence = role === 'tag' || role === 'title';
    const detected = detectCatalogLanguage(track.rawLanguage, track.rawTitle);
    return { ...track, trackIndex: Number.isInteger(track.trackIndex) ? track.trackIndex : index,
      language: evidence ? track.language : detected.code,
      languageLabel: evidence ? track.languageLabel || GROUPS[track.language]?.[0] : detected.label,
      languageConfidence: evidence ? role : detected.confidence,
      browserSupported: track.browserSupported === true };
  });
  const manual = Number.isInteger(movie?.defaultAudioTrack)
    ? audioTracks.find(track => track.trackIndex === movie.defaultAudioTrack) : null;
  const preferred = audioTracks.find(track => track.language === 'pt-BR' && track.languageConfidence === 'tag')
    || audioTracks.find(track => track.language === 'pt-BR' && track.languageConfidence === 'title')
    || manual || audioTracks.find(track => track.browserSupported);
  const languages = Array.from(new Map(audioTracks.map(track => [track.language, {
    code: track.language, label: track.languageLabel
  }])).values());
  return { audioTracks, languages, defaultAudioTrack: manual?.trackIndex ?? null,
    audioSelection: { version: 1, preferredAudioTrackIndex: preferred?.trackIndex ?? null } };
}
