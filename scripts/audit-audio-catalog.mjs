import fs from 'node:fs';
import path from 'node:path';
import { isValidDriveFileId } from '../src/shared/media-utils.mjs';
import { audioTracksFromProbe, withAudioSelection } from '../src/shared/audio-policy.mjs';

const [catalogPath = 'public/drive_catalog.json', registryPath = 'public/media_cache/registry.json',
  probeDirectory = 'prepared_media'] = process.argv.slice(2);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const catalog = readJson(catalogPath);
const registry = readJson(registryPath);
const files = new Map();

for (const movie of catalog.movies || []) {
  const id = movie.driveFileId;
  if (!isValidDriveFileId(id) || files.has(id)) continue;
  const entry = registry.files?.[id] || {};
  let probe;
  try {
    probe = readJson(path.join(probeDirectory, id, 'ffprobe.json'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const hasInventory = Array.isArray(probe?.streams);
  const container = entry.container || movie.container || null;
  const tracks = hasInventory ? audioTracksFromProbe(probe, container) : [];
  const diag = withAudioSelection({
    ...entry, fileId: id, audioTracks: hasInventory ? tracks : entry.audioTracks
  });
  const audio = diag.audioTracks;
  const labels = [];
  const languages = new Set(audio.map(track => track.language));
  if (languages.has('pt-BR')) labels.push('pt-BR');
  if (languages.has('pt') || languages.has('pt-PT')) labels.push('portuguese');
  if (languages.size && !languages.has('und') && !labels.length) labels.push('foreign-only');
  if (!hasInventory || languages.has('und')) labels.push('insufficient-metadata');
  if (audio.length > 1) labels.push('multiple-tracks');
  if (hasInventory && !audio.length) labels.push('no-audio-detected');

  const nativeCandidate = audio.some(track => track.delivery.mode === 'native');
  const compatibleDerivative = Boolean(audio.some(track => track.delivery.mode === 'sidecar') ||
    diag.legacyAudioDelivery || (entry.hasCompatMp4 && entry.compatComplete === true));
  if (hasInventory && audio.length && !nativeCandidate && !compatibleDerivative) {
    labels.push('no-compatible-worker-delivery-indicated');
  }
  const preferred = audio.find(track => track.trackIndex === diag.preferredAudioTrackIndex);
  if (preferred?.language.startsWith('pt') && preferred.delivery.mode === 'unavailable' &&
      audio.some(track => track.language !== 'und' && !track.language.startsWith('pt') && track.delivery.mode === 'native')) {
    labels.push('foreign-native-fallback-risk');
  }

  files.set(id, {
    id, container, evidence: hasInventory ? 'cached-ffprobe' : 'registry-only',
    reachability: 'not-tested', playback: 'not-tested', labels,
    defaultTrackIndex: audio.find(track => track.default)?.trackIndex ?? null,
    preferredTrackIndex: diag.preferredAudioTrackIndex,
    originalVideoCodecs: hasInventory ? [...new Set(probe.streams.filter(s => s.codec_type === 'video').map(s => s.codec_name))] : [],
    tracks: audio.map(({ trackIndex, streamIndex, codec, language, languageEvidence, delivery }) =>
      ({ trackIndex, streamIndex, codec, language, languageEvidence, delivery: delivery.mode })),
    legacyCompleteDerivative: Boolean(diag.legacyAudioDelivery || (entry.hasCompatMp4 && entry.compatComplete === true))
  });
}

const rows = [...files.values()];
const counts = Object.fromEntries([...new Set(rows.flatMap(row => row.labels))].sort()
  .map(label => [label, rows.filter(row => row.labels.includes(label)).length]));
console.log(JSON.stringify({ total: rows.length, cachedProbeCount: rows.filter(row => row.evidence === 'cached-ffprobe').length,
  catalogRowsWithoutUniqueValidId: (catalog.movies || []).length - rows.length, counts, files: rows }, null, 2));
