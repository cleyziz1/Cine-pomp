// Source audio ordinals (0:a:N) must never be confused with absolute stream indices
// or positions in a browser's filtered AudioTrackList.
export const AUDIO_POLICY_VERSION = 1;

export function normalizeAudioLanguage(rawLanguage, title = '') {
  const raw = String(rawLanguage || '').trim().toLowerCase().replaceAll('_', '-');
  const aliases = { por: 'pt', pob: 'pt-BR', 'pt-br': 'pt-BR', 'pt-pt': 'pt-PT', eng: 'en', spa: 'es', jpn: 'ja' };
  let code = aliases[raw] || (/^[a-z]{2}(?:-[a-z]{2})?$/.test(raw) ? raw : 'und');
  const hint = String(title).toLowerCase();
  const brazilHint = /\bpt[-_ ]br\b|portugu[eê]s\s*\(brasil\)/.test(hint);
  const englishHint = /\b(english|ingl[eê]s)\b/.test(hint);
  const portugueseHint = brazilHint || /\bportugu[eê]s\b/.test(hint);
  const conflict = (code.startsWith('pt') && englishHint) || (code === 'en' && portugueseHint);
  if (conflict) code = 'und';
  else if (code === 'pt' && brazilHint) code = 'pt-BR';
  const labels = { 'pt-BR': 'Português (Brasil)', pt: 'Português', 'pt-PT': 'Português (Portugal)', en: 'Inglês', es: 'Espanhol', ja: 'Japonês', und: 'Idioma não confirmado' };
  return { code, label: labels[code] || code, flag: code.startsWith('pt') ? '🇧🇷' : '🎧', evidence: conflict ? 'conflicting-metadata' : code === 'und' ? 'unknown' : 'metadata' };
}

export function audioTracksFromProbe(probe, container = '') {
  return (probe?.streams || []).filter(s => s.codec_type === 'audio').map((s, trackIndex) => {
    const rawLanguage = String(s.tags?.language || '');
    const rawTitle = String(s.tags?.title || '');
    const lang = normalizeAudioLanguage(rawLanguage, rawTitle);
    const codec = String(s.codec_name || '').toLowerCase();
    return { trackIndex, streamIndex: s.index, codec, channels: Number(s.channels) || null,
      sampleRate: Number(s.sample_rate) || null, rawLanguage, rawTitle,
      language: lang.code, languageLabel: lang.label, languageEvidence: lang.evidence,
      metadataSource: 'ffprobe', default: s.disposition?.default === 1,
      browserSupported: container !== 'avi' && ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(codec) };
  });
}

export function verifiedAudioTracks(tracks = []) {
  return tracks.map((t, index) => {
    const hasEvidence = t.metadataSource === 'ffprobe' && typeof t.rawLanguage === 'string';
    const lang = hasEvidence ? normalizeAudioLanguage(t.rawLanguage, t.rawTitle || '') : normalizeAudioLanguage('');
    return { ...t, trackIndex: Number.isInteger(t.trackIndex) ? t.trackIndex : index,
      language: lang.code, languageLabel: lang.label,
      languageEvidence: hasEvidence ? lang.evidence : 'legacy-unverified',
      label: `${lang.label} • ${String(t.codec || 'desconhecido').toUpperCase()}` };
  });
}

export function selectPreferredAudioTrack(tracks = []) {
  // Never reorder the supplied track inventory. Default disposition breaks ties only.
  const rank = t => t.language === 'pt-BR' ? 0 : t.language === 'pt' ? 1 : t.language === 'pt-PT' ? 2 : 3;
  const portuguese = tracks.filter(t => rank(t) < 3);
  const pool = portuguese.length ? portuguese : tracks.filter(t => t.browserSupported);
  return [...(pool.length ? pool : tracks)].sort((a, b) => rank(a) - rank(b) || Number(Boolean(b.default)) - Number(Boolean(a.default)) || a.trackIndex - b.trackIndex)[0] || null;
}

export function resolveAudioTrack(tracks, requested) {
  if (requested === undefined || requested === null) return selectPreferredAudioTrack(tracks);
  if (!/^(0|[1-9]\d*)$/.test(String(requested))) return null;
  const index = Number(requested);
  return tracks.find(t => t.trackIndex === index) || null;
}

export function selectedAudioMapArgs(track) {
  if (!track || !Number.isInteger(track.trackIndex) || track.trackIndex < 0) throw new Error('Audio track not verified');
  return ['-map', `0:a:${track.trackIndex}`]; // no optional '?' that silently drops audio
}

export function compatibleAudioCodecArgs(track) {
  return track?.codec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'];
}

export function buildAudioSelection(diag, { runtime = 'worker' } = {}) {
  const tracks = verifiedAudioTracks(diag.audioTracks || []);
  const base = `/api/videos/${encodeURIComponent(diag.fileId)}`;
  const renditions = Array.isArray(diag.audioRenditions) ? diag.audioRenditions : [];
  const inventory = tracks.map(t => {
    const rendition = renditions.find(r => t.metadataSource === 'ffprobe' && r.sourceAudioTrackIndex === t.trackIndex &&
      r.sourceStreamIndex === t.streamIndex && r.metadataSource === 'ffprobe' &&
      r.complete === true && typeof r.url === 'string' &&
      r.url.startsWith(`/media_cache/${diag.fileId}/`) && !r.url.includes('..') && !/[?#\\]/.test(r.url));
    let delivery;
    if (rendition) delivery = { mode: 'sidecar', url: rendition.url, selectionGuaranteed: true };
    else if (runtime === 'node' && diag.ffmpegAvailable) delivery = { mode: 'remux', url: `${base}/remux.mp4?audioTrack=${t.trackIndex}`, selectionGuaranteed: true };
    else if (t.browserSupported) delivery = { mode: 'native', url: `${base}/stream`, selectionGuaranteed: false, requiresBrowserTrackMatch: true };
    else delivery = { mode: 'unavailable', url: null, selectionGuaranteed: false };
    const sidecar = delivery.mode === 'sidecar' ? delivery.url : null;
    return { ...t, delivery, streamUrl: delivery.mode === 'remux' ? delivery.url : null,
      sidecarAudioUrl: sidecar,
      sidecarAudioHlsUrl: sidecar?.endsWith('.m3u8') ? sidecar : null };
  });
  const preferred = selectPreferredAudioTrack(inventory);
  const available = inventory.filter(t => t.delivery.mode !== 'unavailable');
  const fallback = selectPreferredAudioTrack(available);
  return { version: AUDIO_POLICY_VERSION, preferredLanguage: 'pt-BR',
    preferredAudioTrackIndex: preferred?.trackIndex ?? null,
    fallbackAudioTrackIndex: fallback?.trackIndex ?? null, tracks: inventory,
    originalTracksPreserved: true, nativeSelectionRequiresDetection: true,
    limitation: preferred?.delivery.mode === 'unavailable' ? 'preferred-track-unavailable' :
      preferred?.delivery.mode === 'native' ? 'browser-track-selection-required' :
      !preferred ? 'audio-inventory-unverified' : null };
}

export function withAudioSelection(diag, options) {
  const audioSelection = buildAudioSelection(diag, options);
  const track0 = audioSelection.tracks.find(t => t.trackIndex === 0);
  const preferred = audioSelection.tracks.find(t => t.trackIndex === audioSelection.preferredAudioTrackIndex);
  // Keep complete legacy playback available, but never assign it to a source track.
  // Consumers of v1 must not interpret these compatibility fields as track zero.
  const legacyUrl = diag.sidecarAudioComplete === true
    ? diag.sidecarAudioHlsUrl || diag.sidecarAudioUrl || null : null;
  const legacySidecarNeeded = Boolean(legacyUrl && !diag.primaryTrackCompat && diag.browserVideoSupported !== false);
  const preparedVideo = diag.hasCompatMp4 && diag.compatComplete !== false;
  const remuxNeeded = preferred?.delivery.mode === 'remux' && !legacySidecarNeeded &&
    (!diag.primaryTrackCompat || preferred.trackIndex !== 0);
  return { ...diag, audioTracks: audioSelection.tracks,
    audioTrackCount: audioSelection.tracks.length,
    legacyAudioDelivery: legacyUrl ? { url: legacyUrl, language: 'und', selectionGuaranteed: false } : null,
    hasSidecarAudio0: Boolean(track0?.sidecarAudioUrl || legacyUrl),
    sidecarAudioUrl: track0?.sidecarAudioUrl || legacyUrl,
    sidecarAudioHlsUrl: track0?.sidecarAudioHlsUrl || (legacyUrl?.endsWith('.m3u8') ? legacyUrl : null),
    sidecarAudioComplete: Boolean(track0?.sidecarAudioUrl || legacyUrl),
    requiresSidecarAudio: legacySidecarNeeded || track0?.delivery.mode === 'sidecar',
    requiresAudioFallbackOrRemux: Boolean(preparedVideo || remuxNeeded),
    recommendedCustomPlayerUrl: remuxNeeded && !preparedVideo
      ? preferred.delivery.url : diag.recommendedCustomPlayerUrl,
    languages: [...new Map(audioSelection.tracks.map(t => [t.language, { code: t.language, label: t.languageLabel }])).values()],
    preferredAudioTrackIndex: audioSelection.preferredAudioTrackIndex, audioSelection };
}
