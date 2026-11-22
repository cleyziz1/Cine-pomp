// ============================================================================
// CINE POMPEIA — UTILITÁRIOS DE SELEÇÃO DE ÁUDIO (CONTRATO v1)
// Módulo ESM puro alinhado ao contrato docs/AUDIO_LANGUAGE_CONTRACT.md
// ============================================================================

export function normalizeAudioLangCode(lang = '', labelOrTitle = '') {
  const raw = String(lang || '').trim().toLowerCase().replace(/_/g, '-');
  const text = String(labelOrTitle || '').toLowerCase();

  if (raw === 'pt-br' || raw === 'pob' || raw === 'pt-brasil') return 'pt-BR';
  if (raw === 'pt' || raw === 'por') {
    if (/\b(pt-br|ptbr|brasil|brazil)\b/i.test(text)) return 'pt-BR';
    return 'pt';
  }
  if (raw === 'pt-pt') return 'pt-PT';
  if (raw === 'en' || raw === 'eng' || raw === 'en-us' || raw === 'en-gb') return 'en';
  if (raw === 'es' || raw === 'spa') return 'es';
  if (raw === 'ja' || raw === 'jpn') return 'ja';

  if (!raw || raw === 'und' || raw === 'unknown') {
    return 'und';
  }

  return raw;
}

export function selectPreferredAudioTrackIndex(diagOrTracks = [], options = {}) {
  const isDiagObj = diagOrTracks && !Array.isArray(diagOrTracks) && typeof diagOrTracks === 'object';
  const tracks = isDiagObj
    ? (Array.isArray(diagOrTracks.audioTracks) ? diagOrTracks.audioTracks : [])
    : (Array.isArray(diagOrTracks) ? diagOrTracks : []);

  if (tracks.length === 0) return 0;

  const {
    savedTrackIndex = null,
    savedLanguage = null,
    preferredLang = 'pt-BR'
  } = options || {};

  // 1. Preferência manual explícita do usuário validada contra o inventário atual
  if (
    savedTrackIndex !== null &&
    savedTrackIndex !== undefined &&
    Number.isInteger(Number(savedTrackIndex))
  ) {
    const idxNum = Number(savedTrackIndex);
    const matchedByTrackIndex = tracks.findIndex((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === idxNum);
    if (matchedByTrackIndex >= 0) {
      const candidate = tracks[matchedByTrackIndex];
      const candLang = normalizeAudioLangCode(candidate.language || candidate.lang || '', candidate.languageLabel || '');
      if (!savedLanguage || savedLanguage === 'und' || candLang === savedLanguage) {
        return Number.isInteger(candidate.trackIndex) ? candidate.trackIndex : matchedByTrackIndex;
      }
    }
  }

  // 2. Política autoritativa do backend (audioSelection v1)
  if (isDiagObj && diagOrTracks.audioSelection && diagOrTracks.audioSelection.version === 1) {
    const backendPref = diagOrTracks.audioSelection.preferredAudioTrackIndex;
    if (Number.isInteger(backendPref) && tracks.some((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === backendPref)) {
      return backendPref;
    }
  }

  const normalized = tracks.map((t, idx) => {
    const ordinal = Number.isInteger(t.trackIndex) ? t.trackIndex : idx;
    const labelText = `${t.languageLabel || ''} ${t.rawTitle || ''} ${t.title || ''} ${t.label || ''}`;
    const deliveryMode = t.delivery && t.delivery.mode;
    return {
      ordinal,
      lang: normalizeAudioLangCode(t.language || t.lang || '', labelText),
      supported:
        deliveryMode === 'sidecar' ||
        deliveryMode === 'remux' ||
        (deliveryMode !== 'unavailable' && (t.browserSupported !== false || Boolean(t.sidecarAudioUrl || t.sidecarAudioHlsUrl || t.streamUrl)))
    };
  });

  const targetPref = normalizeAudioLangCode(preferredLang, '');

  if (targetPref && targetPref !== 'und') {
    const exactPref = normalized.find((t) => t.lang === targetPref && t.supported) || normalized.find((t) => t.lang === targetPref);
    if (exactPref) return exactPref.ordinal;
  }

  const ptBr = normalized.find((t) => t.lang === 'pt-BR' && t.supported) || normalized.find((t) => t.lang === 'pt-BR');
  if (ptBr) return ptBr.ordinal;

  const ptGeneric = normalized.find((t) => t.lang === 'pt' && t.supported) || normalized.find((t) => t.lang === 'pt');
  if (ptGeneric) return ptGeneric.ordinal;

  const firstSupported = normalized.find((t) => t.supported);
  if (firstSupported) return firstSupported.ordinal;

  return normalized[0].ordinal;
}

export function formatAudioTrackDisplayLabel(track = {}, idx = 0) {
  const rawLang = String(track.language || track.lang || '').toLowerCase();
  const resolvedLang = normalizeAudioLangCode(
    rawLang,
    `${track.languageLabel || ''} ${track.rawTitle || ''} ${track.title || ''}`
  );
  if (track.label && rawLang !== 'und' && track.languageEvidence !== 'unknown') {
    return track.label;
  }
  const langLabels = {
    'pt-BR': '🇧🇷 Português (Brasil)',
    pt: '🇧🇷 Português',
    'pt-PT': '🇵🇹 Português (Portugal)',
    en: '🇺🇸 Inglês',
    es: '🇪🇸 Espanhol',
    ja: '🇯🇵 Japonês',
    und: `🌐 Faixa ${idx + 1} (Idioma não confirmado)`
  };
  const baseLabel = langLabels[resolvedLang] || track.languageLabel || `🌐 ${resolvedLang.toUpperCase()}`;
  const codec = (track.codec || 'AAC').toUpperCase();
  const suffix = track.browserSupported === false ? ` • ${codec} → AAC-LC Estéreo` : ` • ${codec}`;
  return `${baseLabel}${suffix}`;
}

export function findMatchingNativeAudioTrackIndex(nativeAudioTracks, targetTrack = {}) {
  if (!nativeAudioTracks || !nativeAudioTracks.length) return -1;
  const targetLang = normalizeAudioLangCode(
    targetTrack.language || targetTrack.lang || '',
    `${targetTrack.languageLabel || ''} ${targetTrack.rawTitle || ''} ${targetTrack.title || ''}`
  );

  // Nunca fazer match posicional cego se o idioma não estiver confirmado
  if (!targetLang || targetLang === 'und') return -1;

  for (let i = 0; i < nativeAudioTracks.length; i += 1) {
    const nLang = normalizeAudioLangCode(nativeAudioTracks[i].language || '', nativeAudioTracks[i].label || '');
    if (nLang === targetLang) return i;
  }
  if (targetLang === 'pt-BR') {
    for (let i = 0; i < nativeAudioTracks.length; i += 1) {
      const nLang = normalizeAudioLangCode(nativeAudioTracks[i].language || '', nativeAudioTracks[i].label || '');
      if (nLang === 'pt') return i;
    }
  }
  return -1;
}
