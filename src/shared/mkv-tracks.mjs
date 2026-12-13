// ============================================================================
// CINE POMPEIA — LEITOR DE FAIXAS MATROSKA/MKV (ESM puro, zero dependências)
// Compartilhado entre src/worker.js (Cloudflare Workers) e server.js (Node.js).
//
// Lê o elemento Tracks do cabeçalho EBML para descobrir as faixas reais
// (idioma, codec, nome) e decide qual faixa de áudio o navegador deve tocar.
// O Chromium só ativa a PRIMEIRA faixa de áudio que consegue decodificar e não
// expõe AudioTrackList; por isso escondemos (mascaramos) as outras faixas de
// áudio trocando 1 byte do TrackType, sem mudar tamanho nem offsets de Range.
// ============================================================================

const ID_SEGMENT = 0x18538067;
const ID_TRACKS = 0x1654ae6b;
const ID_CLUSTER = 0x1f43b675;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_FLAG_ENABLED = 0xb9;
const ID_FLAG_DEFAULT = 0x88;
const ID_CODEC_ID = 0x86;
const ID_LANGUAGE = 0x22b59c;
const ID_LANGUAGE_BCP47 = 0x22b59d;
const ID_NAME = 0x536e;
const ID_AUDIO = 0xe1;
const ID_CHANNELS = 0x9f;

const TRACK_TYPE_VIDEO = 1;
const TRACK_TYPE_AUDIO = 2;
const TRACK_TYPE_SUBTITLE = 0x11;
// Valor usado para "esconder" uma faixa de áudio: tipo desconhecido para o demuxer.
export const MASKED_TRACK_TYPE = 0x20;

const BROWSER_AUDIO_CODECS = ['A_AAC', 'A_OPUS', 'A_VORBIS', 'A_MPEG/L3', 'A_MPEG/L2', 'A_FLAC'];

function readVint(view, pos, keepMarker) {
  if (pos >= view.length) return null;
  const first = view[pos];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(first & mask)) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || pos + length > view.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i += 1) {
    const b = view[pos + i];
    if (b !== 0xff) allOnes = false;
    value = value * 256 + b;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

function readElementHeader(view, pos) {
  const id = readVint(view, pos, true);
  if (!id) return null;
  const size = readVint(view, pos + id.length, false);
  if (!size) return null;
  return {
    id: id.value,
    headerLength: id.length + size.length,
    size: size.unknown ? -1 : size.value,
    dataStart: pos + id.length + size.length
  };
}

function readUint(view, start, size) {
  let value = 0;
  for (let i = 0; i < size; i += 1) value = value * 256 + view[start + i];
  return value;
}

function readString(view, start, size) {
  let out = '';
  for (let i = 0; i < size; i += 1) {
    const c = view[start + i];
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  try {
    // Name é UTF-8 (ex.: "Português").
    return decodeURIComponent(escape(out));
  } catch (_) {
    return out;
  }
}

function parseTrackEntry(view, start, end) {
  const track = {
    number: null,
    type: null,
    typeValueOffset: -1,
    codecId: '',
    language: null,
    languageBcp47: null,
    name: '',
    flagDefault: true,
    flagEnabled: true,
    channels: null
  };
  let pos = start;
  while (pos < end) {
    const el = readElementHeader(view, pos);
    if (!el || el.size < 0 || el.dataStart + el.size > end) break;
    const { id, dataStart, size } = el;
    if (id === ID_TRACK_NUMBER) track.number = readUint(view, dataStart, size);
    else if (id === ID_TRACK_TYPE) {
      track.type = readUint(view, dataStart, size);
      if (size === 1) track.typeValueOffset = dataStart;
    } else if (id === ID_CODEC_ID) track.codecId = readString(view, dataStart, size);
    else if (id === ID_LANGUAGE) track.language = readString(view, dataStart, size);
    else if (id === ID_LANGUAGE_BCP47) track.languageBcp47 = readString(view, dataStart, size);
    else if (id === ID_NAME) track.name = readString(view, dataStart, size);
    else if (id === ID_FLAG_DEFAULT) track.flagDefault = readUint(view, dataStart, size) !== 0;
    else if (id === ID_FLAG_ENABLED) track.flagEnabled = readUint(view, dataStart, size) !== 0;
    else if (id === ID_AUDIO) {
      let apos = dataStart;
      const aend = dataStart + size;
      while (apos < aend) {
        const ael = readElementHeader(view, apos);
        if (!ael || ael.size < 0 || ael.dataStart + ael.size > aend) break;
        if (ael.id === ID_CHANNELS) track.channels = readUint(view, ael.dataStart, ael.size);
        apos = ael.dataStart + ael.size;
      }
    }
    pos = dataStart + size;
  }
  return track;
}

/**
 * Lê as faixas de um cabeçalho MKV/WebM.
 * Retorna { ok, tracks, tracksEnd } ou { ok: false, reason, neededBytes? }.
 */
export function parseMkvTracks(inputBytes) {
  if (!inputBytes) return { ok: false, reason: 'empty' };
  const view = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (view.length < 4 || view[0] !== 0x1a || view[1] !== 0x45 || view[2] !== 0xdf || view[3] !== 0xa3) {
    return { ok: false, reason: 'not_ebml' };
  }
  const ebml = readElementHeader(view, 0);
  if (!ebml || ebml.size < 0) return { ok: false, reason: 'bad_ebml_header' };
  let pos = ebml.dataStart + ebml.size;
  const segment = readElementHeader(view, pos);
  if (!segment || segment.id !== ID_SEGMENT) return { ok: false, reason: 'no_segment' };
  pos = segment.dataStart;

  while (pos < view.length) {
    const el = readElementHeader(view, pos);
    if (!el) return { ok: false, reason: 'truncated', neededBytes: pos + 64 };
    if (el.id === ID_CLUSTER) return { ok: false, reason: 'tracks_not_found' };
    if (el.id === ID_TRACKS) {
      if (el.size < 0) return { ok: false, reason: 'unknown_tracks_size' };
      const end = el.dataStart + el.size;
      if (end > view.length) return { ok: false, reason: 'truncated', neededBytes: end };
      const tracks = [];
      let tpos = el.dataStart;
      while (tpos < end) {
        const te = readElementHeader(view, tpos);
        if (!te || te.size < 0 || te.dataStart + te.size > end) break;
        if (te.id === ID_TRACK_ENTRY) tracks.push(parseTrackEntry(view, te.dataStart, te.dataStart + te.size));
        tpos = te.dataStart + te.size;
      }
      return { ok: true, tracks, tracksEnd: end };
    }
    if (el.size < 0) return { ok: false, reason: 'unknown_size_before_tracks' };
    pos = el.dataStart + el.size;
  }
  return { ok: false, reason: 'truncated', neededBytes: pos + 64 };
}

export function isBrowserDecodableMkvAudio(codecId) {
  const codec = String(codecId || '').toUpperCase();
  return BROWSER_AUDIO_CODECS.some((prefix) => codec === prefix || codec.startsWith(`${prefix}/`));
}

export function mkvCodecLabel(codecId) {
  const codec = String(codecId || '').toUpperCase();
  if (codec.startsWith('A_AAC')) return 'aac';
  if (codec === 'A_AC3' || codec.startsWith('A_AC3/')) return 'ac3';
  if (codec === 'A_EAC3') return 'eac3';
  if (codec.startsWith('A_DTS')) return 'dts';
  if (codec === 'A_TRUEHD') return 'truehd';
  if (codec === 'A_OPUS') return 'opus';
  if (codec === 'A_VORBIS') return 'vorbis';
  if (codec === 'A_MPEG/L3') return 'mp3';
  if (codec === 'A_MPEG/L2') return 'mp2';
  if (codec === 'A_FLAC') return 'flac';
  if (codec.startsWith('A_PCM')) return 'pcm';
  return codec.replace(/^A_/, '').toLowerCase() || 'desconhecido';
}

/**
 * Idioma de uma faixa a partir da tag (Language/LanguageBCP47) e do nome.
 * Tag ausente NÃO vira inglês (o padrão "eng" do Matroska costuma estar errado em dublagens).
 */
export function detectMkvTrackLanguage(track = {}) {
  const tag = String(track.languageBcp47 || track.language || '').trim().toLowerCase().replace(/_/g, '-');
  const name = String(track.name || '').toLowerCase();
  const nameSaysBrazil = /\b(pt-?br|brasil|brazil|brasileiro|dublad[oa]|nacional)\b/.test(name);
  const nameSaysPortuguese = nameSaysBrazil || /portugu[eê]s|portuguese|\bpor\b|\bpt\b/.test(name);
  const nameSaysPortugal = /portugal|pt-?pt|europeu/.test(name);
  const nameSaysEnglish = /ingl[eê]s|english|\beng?\b|original/.test(name);

  if (tag === 'pt-br' || tag === 'pob') return { code: 'pt-BR', evidence: 'tag' };
  if (tag === 'pt-pt') return { code: 'pt-PT', evidence: 'tag' };
  if (tag === 'por' || tag === 'pt' || tag.startsWith('pt-')) {
    if (nameSaysPortugal) return { code: 'pt-PT', evidence: 'tag' };
    return { code: nameSaysBrazil ? 'pt-BR' : 'pt', evidence: 'tag' };
  }
  if (tag && tag !== 'und' && tag !== 'eng' && tag !== 'en' && !tag.startsWith('en-')) {
    return { code: tag, evidence: 'tag' };
  }
  // "eng" é o valor padrão do Matroska: confirme pelo nome antes de acreditar.
  if (nameSaysPortuguese) return { code: nameSaysPortugal ? 'pt-PT' : nameSaysBrazil ? 'pt-BR' : 'pt', evidence: 'title' };
  if (tag === 'eng' || tag === 'en' || tag.startsWith('en-')) return { code: 'en', evidence: 'tag' };
  if (nameSaysEnglish) return { code: 'en', evidence: 'title' };
  return { code: 'und', evidence: 'unknown' };
}

const LANGUAGE_LABELS = {
  'pt-BR': 'Português (Brasil)',
  pt: 'Português',
  'pt-PT': 'Português (Portugal)',
  en: 'Inglês',
  es: 'Espanhol',
  spa: 'Espanhol',
  ja: 'Japonês',
  jpn: 'Japonês',
  und: 'Idioma não identificado'
};

const isPortuguese = (code) => code === 'pt-BR' || code === 'pt';

/**
 * Decide qual faixa de áudio tocar e quais esconder.
 * Prioridade: português do Brasil tocável > português tocável > comportamento antigo
 * (esconder só faixas que o navegador não decodifica, para nunca ficar sem som).
 */
export function planMkvAudio(tracks = []) {
  const audio = tracks
    .filter((t) => t && t.type === TRACK_TYPE_AUDIO)
    .map((t, ordinal) => {
      const lang = detectMkvTrackLanguage(t);
      return {
        ordinal,
        trackNumber: t.number,
        codecId: t.codecId,
        codec: mkvCodecLabel(t.codecId),
        language: lang.code,
        languageEvidence: lang.evidence,
        languageLabel: LANGUAGE_LABELS[lang.code] || lang.code.toUpperCase(),
        name: t.name || '',
        channels: t.channels,
        browserSupported: isBrowserDecodableMkvAudio(t.codecId),
        flagDefault: t.flagDefault,
        typeValueOffset: t.typeValueOffset
      };
    });

  const pick = (pred) => audio.find((t) => t.browserSupported && pred(t));
  const ptBrPlayable = pick((t) => t.language === 'pt-BR');
  const ptPlayable = ptBrPlayable || pick((t) => t.language === 'pt');
  const anyPortuguese = audio.find((t) => isPortuguese(t.language));

  let keep;
  let portugueseStatus;
  if (ptPlayable) {
    keep = new Set([ptPlayable.ordinal]);
    portugueseStatus = 'native';
  } else {
    keep = new Set(audio.filter((t) => t.browserSupported).map((t) => t.ordinal));
    portugueseStatus = anyPortuguese ? 'needs_conversion' : audio.some((t) => t.language === 'und') ? 'unknown' : 'absent';
  }

  const mask = audio.filter((t) => !keep.has(t.ordinal) && t.typeValueOffset >= 0);
  const remaining = audio.filter((t) => keep.has(t.ordinal) || t.typeValueOffset < 0);
  const playing = remaining.find((t) => t.browserSupported) || null;

  return {
    audioTracks: audio,
    maskOffsets: mask.map((t) => t.typeValueOffset),
    maskedOrdinals: mask.map((t) => t.ordinal),
    playingOrdinal: playing ? playing.ordinal : null,
    preferredOrdinal: ptPlayable ? ptPlayable.ordinal : anyPortuguese ? anyPortuguese.ordinal : playing ? playing.ordinal : 0,
    portugueseStatus
  };
}

/**
 * Aplica o plano no cabeçalho, devolvendo uma CÓPIA com o mesmo tamanho.
 * Retorna null quando não foi possível ler as faixas (o chamador usa o método antigo).
 */
export function patchMkvHeaderForPreferredAudio(inputBytes) {
  const parsed = parseMkvTracks(inputBytes);
  if (!parsed.ok) return null;
  const plan = planMkvAudio(parsed.tracks);
  if (plan.maskOffsets.length === 0) return { bytes: inputBytes, plan, changed: false };
  const isNodeBuffer = typeof Buffer !== 'undefined' && Buffer.isBuffer(inputBytes);
  const view = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  const patched = isNodeBuffer ? Buffer.from(view) : new Uint8Array(view);
  for (const offset of plan.maskOffsets) {
    if (patched[offset] === TRACK_TYPE_AUDIO) patched[offset] = MASKED_TRACK_TYPE;
  }
  return { bytes: patched, plan, changed: true };
}

export { TRACK_TYPE_VIDEO, TRACK_TYPE_AUDIO, TRACK_TYPE_SUBTITLE };
