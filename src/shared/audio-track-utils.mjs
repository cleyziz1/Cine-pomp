// ============================================================================
// CINE POMPEIA — UTILITÁRIOS DE SELEÇÃO DE ÁUDIO E PREFERÊNCIA PT-BR
// Módulo ESM puro compartilhado para seleção determinística de faixas de áudio
// ============================================================================

export function normalizeAudioLangCode(lang = '', labelOrTitle = '', fileName = '') {
  const raw = String(lang || '').trim().toLowerCase().replace(/_/g, '-');
  const text = `${String(labelOrTitle || '')} ${String(fileName || '')}`.toLowerCase();

  if (raw === 'pt-br' || raw === 'pob' || raw === 'pt-brasil') return 'pt-BR';
  if (raw === 'pt' || raw === 'por') {
    if (/\b(pt-br|ptbr|brasil|brazil|dublado)\b/i.test(text)) return 'pt-BR';
    return 'pt';
  }
  if (raw === 'en' || raw === 'eng' || raw === 'en-us' || raw === 'en-gb') return 'en';
  if (raw === 'es' || raw === 'spa') return 'es';

  if (!raw || raw === 'und' || raw === 'unknown') {
    if (/\b(pt-br|ptbr|portugu[eê]s\s*\(brasil\)|dublado\s*pt-br)\b/i.test(text)) return 'pt-BR';
    if (/\b(portugu[eê]s|dublado|nacional)\b/i.test(text)) return 'pt';
    if (/\b(ingl[eê]s|english)\b/i.test(text)) return 'en';
    return 'und';
  }

  return raw;
}

export function selectPreferredAudioTrackIndex(audioTracks = [], options = {}) {
  const tracks = Array.isArray(audioTracks) ? audioTracks : [];
  if (tracks.length === 0) return 0;

  const {
    savedTrackIndex = null,
    preferredLang = 'pt-BR',
    fileName = ''
  } = options || {};

  // 1. Preferência manual explícita do usuário para este filme
  if (
    savedTrackIndex !== null &&
    savedTrackIndex !== undefined &&
    Number.isInteger(Number(savedTrackIndex)) &&
    Number(savedTrackIndex) >= 0 &&
    Number(savedTrackIndex) < tracks.length
  ) {
    return Number(savedTrackIndex);
  }

  const normalized = tracks.map((t, idx) => {
    const labelText = `${t.languageLabel || ''} ${t.title || ''} ${t.label || ''}`;
    return {
      idx,
      lang: normalizeAudioLangCode(t.language || t.lang || '', labelText, fileName),
      supported: t.browserSupported !== false || Boolean(t.sidecarAudioUrl || t.sidecarAudioHlsUrl || t.streamUrl)
    };
  });

  const targetPref = normalizeAudioLangCode(preferredLang, '', '');

  // 2. Preferência explícita do usuário (padrão: pt-BR)
  if (targetPref && targetPref !== 'und') {
    const exactPref = normalized.find((t) => t.lang === targetPref && t.supported);
    if (exactPref) return exactPref.idx;
    const anyPref = normalized.find((t) => t.lang === targetPref);
    if (anyPref) return anyPref.idx;
  }

  // 3. Português do Brasil (pt-BR) -> Português genérico (pt)
  const ptBr = normalized.find((t) => t.lang === 'pt-BR' && t.supported) || normalized.find((t) => t.lang === 'pt-BR');
  if (ptBr) return ptBr.idx;

  const ptGeneric = normalized.find((t) => t.lang === 'pt' && t.supported) || normalized.find((t) => t.lang === 'pt');
  if (ptGeneric) return ptGeneric.idx;

  // 4. Primeira faixa compatível com o navegador
  const firstSupported = normalized.find((t) => t.supported);
  if (firstSupported) return firstSupported.idx;

  return 0;
}

export function formatAudioTrackDisplayLabel(track = {}, idx = 0, fileName = '') {
  if (track.label && !/ingl[eê]s/i.test(track.label) && !/und/i.test(track.language || '')) {
    return track.label;
  }
  const lang = normalizeAudioLangCode(
    track.language || track.lang || '',
    `${track.languageLabel || ''} ${track.title || ''} ${track.label || ''}`,
    fileName
  );
  const langLabels = {
    'pt-BR': '🇧🇷 Português (Brasil)',
    pt: '🇵🇹 Português',
    en: '🇺🇸 Inglês (Original)',
    es: '🇪🇸 Espanhol',
    und: `🌐 Faixa ${idx + 1} (Idioma não informado)`
  };
  const baseLabel = langLabels[lang] || track.languageLabel || `🌐 ${lang.toUpperCase()}`;
  const codec = (track.codec || 'AAC').toUpperCase();
  const suffix = track.browserSupported === false ? ` • ${codec} → AAC-LC Estéreo` : ` • ${codec}`;
  return `${baseLabel}${suffix}`;
}

export function findMatchingNativeAudioTrackIndex(nativeAudioTracks, targetTrack = {}, fallbackIndex = 0) {
  if (!nativeAudioTracks || !nativeAudioTracks.length) return -1;
  const targetLang = normalizeAudioLangCode(
    targetTrack.language || targetTrack.lang || '',
    `${targetTrack.languageLabel || ''} ${targetTrack.title || ''}`,
    ''
  );

  if (targetLang && targetLang !== 'und') {
    for (let i = 0; i < nativeAudioTracks.length; i += 1) {
      const nativeLang = normalizeAudioLangCode(
        nativeAudioTracks[i].language || '',
        nativeAudioTracks[i].label || '',
        ''
      );
      if (nativeLang === targetLang) return i;
    }
    if (targetLang === 'pt-BR') {
      for (let i = 0; i < nativeAudioTracks.length; i += 1) {
        const nativeLang = normalizeAudioLangCode(nativeAudioTracks[i].language || '', nativeAudioTracks[i].label || '', '');
        if (nativeLang === 'pt') return i;
      }
    }
  }

  if (fallbackIndex >= 0 && fallbackIndex < nativeAudioTracks.length) {
    return fallbackIndex;
  }
  return 0;
}
