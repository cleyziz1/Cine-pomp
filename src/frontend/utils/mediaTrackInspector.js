/**
 * Inspetor binário leve de faixas de áudio no navegador (MP4 / MKV / WebM).
 * Lê apenas os cabeçalhos iniciais e finais via File.slice() (< 2 MB), sem WASM pesado,
 * identificando codecs incompatíveis no navegador (AC-3, E-AC-3, DTS) e presença de pt-BR.
 */

const COMPATIBLE_CODECS = new Set(['aac', 'mp4a', 'opus', 'vorbis', 'mp3', 'flac', 'a_aac', 'a_opus', 'a_vorbis', 'a_mpeg/l3']);
const INCOMPATIBLE_CODECS = new Set(['ac-3', 'ac3', 'ec-3', 'eac3', 'dts', 'dtsc', 'dtsh', 'dtse', 'a_ac3', 'a_eac3', 'a_dts', 'a_truehd']);

function decodeIso639Packed(packed) {
  const c1 = ((packed >> 10) & 0x1f) + 0x60;
  const c2 = ((packed >> 5) & 0x1f) + 0x60;
  const c3 = (packed & 0x1f) + 0x60;
  const str = String.fromCharCode(c1, c2, c3).toLowerCase();
  return /^[a-z]{3}$/.test(str) ? str : 'und';
}

function normalizeLang(raw) {
  const code = String(raw || '').trim().toLowerCase();
  if (!code || code === 'und' || code === 'unknown') return 'und';
  if (code === 'pt-br' || code === 'pob' || code === 'pt_br' || code === 'por' || code === 'pt') return 'pt-BR';
  if (code === 'eng' || code === 'en' || code === 'en-us') return 'en';
  if (code === 'spa' || code === 'es') return 'es';
  return code;
}

function parseMp4AudioTracks(bytes) {
  const tracks = [];
  const text = new TextDecoder('latin1').decode(bytes);
  let idx = 0;
  while ((idx = text.indexOf('soun', idx)) !== -1) {
    const windowStart = Math.max(0, idx - 180);
    const windowEnd = Math.min(bytes.length, idx + 450);
    const sliceText = text.slice(windowStart, windowEnd);

    // Procura mdhd antes de hdlr('soun') para idioma ISO-639-2 empacotado
    let lang = 'und';
    const mdhdPos = text.lastIndexOf('mdhd', idx);
    if (mdhdPos !== -1 && idx - mdhdPos < 160 && mdhdPos + 28 < bytes.length) {
      const version = bytes[mdhdPos + 4];
      const langOffset = version === 1 ? mdhdPos + 36 : mdhdPos + 24;
      if (langOffset + 2 <= bytes.length) {
        const packed = (bytes[langOffset] << 8) | bytes[langOffset + 1];
        lang = normalizeLang(decodeIso639Packed(packed));
      }
    }

    let codec = 'aac';
    if (sliceText.includes('ec-3')) codec = 'ec-3';
    else if (sliceText.includes('ac-3')) codec = 'ac-3';
    else if (sliceText.includes('dtsc') || sliceText.includes('dtsh')) codec = 'dts';
    else if (sliceText.includes('Opus')) codec = 'opus';
    else if (sliceText.includes('mp4a')) codec = 'aac';

    tracks.push({
      index: tracks.length,
      codec: codec.toUpperCase(),
      language: lang,
      label: lang === 'pt-BR' ? 'Português (Brasil)' : lang === 'en' ? 'Inglês' : lang === 'und' ? 'Idioma não informado' : lang.toUpperCase(),
      compatible: !INCOMPATIBLE_CODECS.has(codec.toLowerCase())
    });
    idx += 4;
  }
  return tracks;
}

function parseMkvAudioTracks(bytes) {
  const tracks = [];
  const text = new TextDecoder('latin1').decode(bytes);
  const codecRe = /A_(AAC|EAC3|AC3|DTS|OPUS|VORBIS|TRUEHD|FLAC|MPEG\/L3)/g;
  let match;
  while ((match = codecRe.exec(text)) !== null && tracks.length < 16) {
    const rawCodec = `A_${match[1]}`;
    const nearby = text.slice(Math.max(0, match.index - 120), Math.min(text.length, match.index + 160));
    let lang = 'und';
    if (/\b(pt-BR|pob|por)\b/i.test(nearby)) lang = 'pt-BR';
    else if (/\b(eng|en-US)\b/i.test(nearby)) lang = 'en';
    else if (/\b(spa|es-ES|es-419)\b/i.test(nearby)) lang = 'es';

    const cleanCodec = match[1].replace('MPEG/L3', 'MP3');
    tracks.push({
      index: tracks.length,
      codec: cleanCodec,
      language: lang,
      label: lang === 'pt-BR' ? 'Português (Brasil)' : lang === 'en' ? 'Inglês' : lang === 'und' ? 'Idioma não informado' : lang.toUpperCase(),
      compatible: COMPATIBLE_CODECS.has(rawCodec.toLowerCase())
    });
  }
  return tracks;
}

export async function inspectMediaFileTracks(file) {
  const fileName = String(file?.name || 'video.mp4');
  const fileSize = Number(file?.size) || 0;
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const container = ext === 'mkv' || ext === 'webm' ? 'mkv' : 'mp4';

  const headSize = Math.min(fileSize, 1024 * 1024);
  const tailStart = Math.max(headSize, fileSize - 1024 * 1024);

  const headBuf = new Uint8Array(await file.slice(0, headSize).arrayBuffer());
  let combined = headBuf;
  if (tailStart < fileSize && tailStart >= headSize) {
    const tailBuf = new Uint8Array(await file.slice(tailStart, fileSize).arrayBuffer());
    combined = new Uint8Array(headBuf.length + tailBuf.length);
    combined.set(headBuf, 0);
    combined.set(tailBuf, headBuf.length);
  }

  let tracks = container === 'mkv' ? parseMkvAudioTracks(combined) : parseMp4AudioTracks(combined);

  // Fallback honesto caso não haja faixas legíveis nos cabeçalhos
  const warnings = [];
  if (tracks.length === 0) {
    warnings.push('Não foi possível detectar faixas de áudio nos cabeçalhos do arquivo. O servidor validará via FFprobe após o envio.');
  }

  const hasPtBr = tracks.some((t) => t.language === 'pt-BR');
  const incompatibleTracks = tracks.filter((t) => !t.compatible);
  const hasIncompatibleAudio = incompatibleTracks.length > 0;

  if (tracks.length > 0 && !hasPtBr) {
    warnings.push('Nenhuma faixa de áudio em português (pt-BR) foi detectada neste arquivo.');
  }
  if (hasIncompatibleAudio) {
    const list = [...new Set(incompatibleTracks.map((t) => t.codec))].join(', ');
    warnings.push(`Áudio incompatível com navegadores detectado (${list}). O back-end precisará transcodificar para AAC/HLS.`);
  }

  return {
    fileName,
    fileSize,
    container,
    tracks,
    hasPtBr,
    hasIncompatibleAudio,
    incompatibleCodecs: [...new Set(incompatibleTracks.map((t) => t.codec))],
    warnings
  };
}
