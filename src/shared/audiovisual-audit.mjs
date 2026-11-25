import { coverEvidence } from './catalog-cover-jobs.mjs';
// ============================================================================
// CINE POMPEIA — MOTOR DE AUDITORIA AUDIOVISUAL & FILA IDEMPOTENTE PERMANENTE
// Compartilhado entre Cloudflare Workers (Cron / Upload Hook), server.js e CLI
// ============================================================================

export function computeFileVersionHash(fileId, entry = {}, movie = {}) {
  const size = Number(entry.size || movie.size || 0);
  const dur = Math.round(Number(entry.durationSec || movie.duration || 0));
  const cont = String(entry.container || movie.container || 'mp4').toLowerCase();
  const hls = entry.sidecarAudioHlsUrl ? 'hls1' : entry.sidecarAudioComplete ? 'm4a1' : 'm4a0';
  return `${fileId}:${size}:${cont}:${dur}:${hls}`;
}

/**
 * Valida matematicamente a correspondência temporal do sistema de preview
 * nas posições obrigatórias: 0%, 10%, 25%, 50%, 75%, 90% e 95%.
 */
export function validatePreviewMath(durationSec, thumbMeta) {
  const dur = Number(durationSec || (thumbMeta && thumbMeta.duration) || 0);
  if (dur <= 0 || !thumbMeta || !thumbMeta.available) {
    return { valid: false, reason: 'Metadados de preview ausentes', samplePoints: [] };
  }
  const tiles = Array.isArray(thumbMeta.tiles) ? thumbMeta.tiles : [];
  const cols = Number(thumbMeta.cols) || 2;
  const rows = Number(thumbMeta.rows) || 2;
  const totalTiles = tiles.length || cols * rows;
  const ratios = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95];
  const samplePoints = [];
  const usedTileIndices = new Set();

  for (const r of ratios) {
    const targetSec = Math.round(r * dur);
    let chosenTile = null;
    if (tiles.length > 0) {
      chosenTile = tiles.reduce((best, cur) =>
        Math.abs((cur.t || 0) - targetSec) < Math.abs((best.t || 0) - targetSec) ? cur : best
      );
    } else {
      const idx = Math.min(totalTiles - 1, Math.max(0, Math.floor(r * totalTiles)));
      chosenTile = { tileIndex: idx, t: Math.round(((idx + 0.5) / totalTiles) * dur) };
    }
    usedTileIndices.add(chosenTile.tileIndex);
    samplePoints.push({
      pct: Math.round(r * 100),
      targetSec,
      tileIndex: chosenTile.tileIndex,
      tileSec: chosenTile.t,
      deltaSec: Math.abs((chosenTile.t || 0) - targetSec)
    });
  }

  // Verifica que início (0%), meio (50%) e fim (90-95%) não apontam para o mesmo quadro congelado
  const distinctTilesUsed = usedTileIndices.size;
  return {
    valid: distinctTilesUsed >= Math.min(4, totalTiles),
    totalTiles,
    distinctTilesUsed,
    precisionMode: totalTiles >= 16 ? 'high_density_sprite' : 'quadrant_sprite_plus_ondemand_ffmpeg',
    samplePoints
  };
}

/**
 * Audita um filme individual cruzando Catálogo + Registry + Metadados de Preview.
 */
export function auditSingleMovieRecord(movie, regEntry, thumbMeta = null) {
  const fileId = (movie && movie.driveFileId) || (regEntry && regEntry.fileId) || '';
  const title = (movie && movie.title) || (regEntry && regEntry.fileName) || fileId;
  const size = Number((regEntry && regEntry.size) || (movie && movie.size) || 0);
  const container = String(regEntry?.container || '').toLowerCase();
  const durationCatalog = Number((movie && movie.duration) || 0);
  const durationDetected = Number(regEntry?.durationSec || 0);
  const videoCodecs = Array.isArray(regEntry?.videoCodecs) ? regEntry.videoCodecs : [];
  const audioCodecs = Array.isArray(regEntry?.audioCodecs) ? regEntry.audioCodecs : [];
  const audioTracks = (regEntry && regEntry.audioTracks) || [];
  const subtitleTracks = (regEntry && regEntry.subtitleTracks) || [];
  const versionHash = computeFileVersionHash(fileId, regEntry || {}, movie || {});
  const probe = regEntry?.auditEvidence?.versionHash === versionHash ? regEntry.auditEvidence : null;
  const cover = coverEvidence(movie || {});
  const sourceConfirmed = probe?.source?.status === 'verified';
  const critical = probe?.source?.status === 'failed' &&
    ['missing_confirmed', 'corrupt_confirmed'].includes(probe.source.code);
  const temporary = probe?.source?.status === 'temporary_error';

  const autoFixableIssues = [];
  const controlledFixProposals = [];

  // 1. Upload & Storage
  const uploadStatus = critical ? 'Falha confirmada no original' : temporary ? 'Consulta temporariamente indisponível' :
    sourceConfirmed ? 'Acesso verificado' : 'Acesso ainda não verificado';

  // 2. Vídeo
  const isAvi = container === 'avi';
  const hasFullCompatMp4 = Boolean(regEntry?.hasCompatMp4 && regEntry.compatComplete === true);
  const videoOk = !isAvi || hasFullCompatMp4;
  const videoStatus = !videoCodecs.length
    ? 'Codec de vídeo não verificado'
    : !isAvi
    ? `Codec registrado: ${videoCodecs.join(', ')}${container ? ' • ' + container.toUpperCase() : ''}`
    : hasFullCompatMp4
    ? 'Derivado MP4 registrado'
    : 'AVI sem derivado completo confirmado';

  // 3. Áudio
  const primaryCompat = regEntry?.primaryTrackCompat === true;
  const hasFullHls = Boolean(regEntry?.sidecarAudioHlsUrl && regEntry.sidecarAudioComplete === true);
  const isEbmlDual = Boolean(regEntry && regEntry.isEbmlRemappableDual);
  const sidecarDur = Number((regEntry && regEntry.sidecarAudioDurationSec) || 0);

  const partialSidecar = regEntry?.sidecarAudioComplete === false ||
    (sidecarDur > 0 && durationDetected > sidecarDur + 5);
  let audioState = 'Pendente';
  let audioDetail = audioCodecs.length ? `Codec registrado: ${audioCodecs.join(', ')}` : 'Codec de áudio não verificado';
  if (primaryCompat && !isAvi) {
    audioState = 'Registrado';
  } else if (hasFullHls) {
    audioState = 'Registrado';
    audioDetail = 'Sidecar HLS registrado; reprodução ainda exige teste';
  } else if (isEbmlDual) {
    audioState = 'Atenção';
    audioDetail = 'Áudio duplo registrado; cobertura e idiomas precisam de verificação';
    controlledFixProposals.push({
      type: 'transcode_full_hls_audio',
      description: 'Inspecionar o idioma das faixas e preparar um sidecar HLS completo para a faixa preferida.',
      command: `node scripts/generate-full-audio-cache.js ${fileId}`,
      estimatedSizeMB: Math.round((durationDetected / 60) * 0.36)
    });
  } else if (isAvi && !hasFullCompatMp4) {
    audioState = 'Correção disponível';
    audioDetail = 'AVI sem derivado MP4 completo confirmado';
    controlledFixProposals.push({
      type: 'remux_full_avi_to_mp4',
      description: 'Transcodificar AVI integralmente para MP4 H.264 + AAC-LC sem alterar original no Drive.',
      estimatedSizeMB: 380
    });
  } else if (partialSidecar || regEntry?.primaryTrackCompat === false) {
    audioState = 'Correção disponível';
    audioDetail = partialSidecar ? 'Sidecar parcial indicado pelo registro' : 'Faixa original marcada como incompatível';
    controlledFixProposals.push({
      type: 'transcode_full_hls_audio',
      description: `Extrair e converter faixa ${audioCodecs.join('/')} para HLS AAC-LC Estéreo 100% completo.`,
      command: `node scripts/generate-full-audio-cache.js ${fileId}`,
      estimatedSizeMB: Math.round((durationDetected / 60) * 0.36)
    });
  }

  // 4. Duração
  const catalogDurationDrift =
    durationCatalog > 0 && durationDetected > 0 ? Math.abs(durationCatalog - durationDetected) : 0;
  if (catalogDurationDrift > 5 || (durationCatalog === 0 && durationDetected > 0)) {
    autoFixableIssues.push({
      type: 'sync_catalog_duration',
      description: `Sincronizar duração declarada (${Math.round(durationCatalog)}s) com duração real detectada (${Math.round(durationDetected)}s).`
    });
  }
  const durationKnown = Number.isFinite(durationDetected) && durationDetected > 0;
  const durationStatus = durationKnown ? `Duração registrada: ${Math.round(durationDetected)}s` :
    durationCatalog > 0 ? 'Duração declarada; aguardando verificação' : 'Duração não detectada';

  // 5. Seek & Integridade de Áudio Após Seek (Streaming 3.0)
  const rangeVerified = probe?.range?.status === 206 && probe.range.contentRangeVerified === true;
  const seekStatus = rangeVerified ? 'HTTP 206 e Content-Range verificados' : 'HTTP Range ainda não testado';

  // 5c. Verificação de cobertura de áudio pós-seek nos pontos obrigatórios (10%, 25%, 33%, 50%, 75%, 90%)
  const seekRatios = [0.1, 0.25, 0.33, 0.5, 0.75, 0.9];
  const seekAudioCheckpoints = seekRatios.map((r) => {
    const pct = Math.round(r * 100);
    const sample = Array.isArray(probe?.seek) ? probe.seek.find((entry) => entry.pct === pct) : null;
    const audioOk = typeof sample?.audioOk === 'boolean' ? sample.audioOk : null;
    return { pct, targetSec: durationKnown ? Math.round(r * durationDetected) : null, audioOk };
  });
  const seekAudioOk = seekAudioCheckpoints.every((point) => point.audioOk === true);
  const seekAudioFailure = seekAudioCheckpoints.some((point) => point.audioOk === false);
  const seekAudioStatus = seekAudioOk ? 'Áudio verificado nos seis pontos' :
    seekAudioFailure ? 'Falha de áudio observada após seek' : 'Áudio após seek ainda não testado em todos os pontos';
  const classifications = seekAudioFailure ? ['Falha de áudio após seek'] : [];

  // 6. Preview
  const previewValidation = thumbMeta
    ? validatePreviewMath(durationDetected, thumbMeta)
    : { valid: false, samplePoints: [] };
  const previewVerified = previewValidation.valid && probe?.preview?.sprite === true && probe.preview.vtt === true;
  const previewStatus = previewVerified ? 'Sprite e VTT verificados' :
    previewValidation.valid ? 'Tempos registrados; sprite e VTT não verificados' : 'Preview aguardando verificação';

  // Status Consolidado (Seção 11)
  let overallStatus = 'Aguardando análise';
  let reason = 'Faltam medições do original, da reprodução ou dos derivados.';
  let nextAction = 'Executar a inspeção com mídia autorizada.';
  if (sourceConfirmed && durationKnown && rangeVerified && seekAudioOk && previewVerified && probe?.video?.decoded === true && cover.hasPoster && cover.hasMeta) {
    overallStatus = 'Aprovado';
    reason = 'Medições de acesso, vídeo, áudio, Range e preview vinculadas à versão.';
    nextAction = 'Reauditar quando a versão mudar.';
  }
  if (autoFixableIssues.length || audioState === 'Atenção') {
    overallStatus = 'Atenção';
    reason = autoFixableIssues.length ? 'Duração do catálogo está desatualizada.' : audioDetail;
    nextAction = 'Rever a duração e as faixas a partir de uma medição.';
  }
  if (!videoOk || seekAudioFailure || audioState === 'Correção disponível') {
    overallStatus = 'Correção disponível';
    reason = !videoOk ? videoStatus : seekAudioFailure ? seekAudioStatus : audioDetail;
    nextAction = 'Verificar a reprodução e preparar a versão compatível sem substituir o original.';
  }
  if (critical || temporary) {
    overallStatus = critical ? 'Erro crítico' : 'Falha temporária';
    reason = uploadStatus;
    nextAction = critical ? 'Verificar o acesso ou a integridade do arquivo original.' : 'Repetir a consulta ao original.';
  }

  return {
    fileId,
    title,
    versionHash,
    sizeBytes: size,
    sizeMB: Number((size / 1024 / 1024).toFixed(1)),
    container,
    videoCodecs,
    audioCodecs,
    videoCodec: videoCodecs.join(', ') || 'Desconhecido',
    audioCodec: audioCodecs.join(', ') || 'Desconhecido',
    metadataStatus: cover.metadataStatus,
    posterStatus: cover.posterStatus,
    streamVerified: rangeVerified,
    audioVerified: seekAudioOk,
    previewVerified,
    sourceConfirmed,
    evidenceMissing: [
      !cover.hasMeta && 'Metadados sem confirmação.',
      !cover.hasPoster && 'Capa sem verificação.',
      !sourceConfirmed && 'Acesso ao original sem verificação.',
      !videoCodecs.length && 'Codec de vídeo desconhecido.',
      !audioCodecs.length && 'Codec de áudio desconhecido.',
      !seekAudioOk && 'Áudio após seek sem verificação completa.',
      !rangeVerified && 'HTTP Range sem verificação.',
      !previewVerified && 'Sprite ou VTT sem verificação.'
    ].filter(Boolean),
    audioTrackCount: audioTracks.length,
    subtitleTrackCount: subtitleTracks.length || 0,
    durationCatalogSec: Math.round(durationCatalog),
    durationDetectedSec: Math.round(durationDetected),
    uploadStatus,
    audioStatus: audioDetail,
    videoStatus,
    durationStatus,
    seekStatus,
    seekAudioOk,
    seekAudioFailure,
    seekAudioStatus,
    seekAudioCheckpoints,
    classifications,
    previewStatus,
    previewValidation,
    overallStatus,
    reason,
    nextAction,
    evidenceAt: probe?.checkedAt || null,
    autoFixableIssues,
    controlledFixProposals,
    auditedAt: new Date().toISOString()
  };
}

/**
 * Executa auditoria completa em toda a biblioteca e gera o sumário para o Painel de Integridade.
 */
export function runCatalogAudiovisualAudit(movies = [], registryFiles = {}, thumbMetaByFileId = {}) {
  const startedAt = Date.now();
  const seenIds = new Set();
  const items = [];

  for (const m of movies) {
    if (!m || !m.driveFileId || seenIds.has(m.driveFileId)) continue;
    seenIds.add(m.driveFileId);
    const regEntry = registryFiles[m.driveFileId] || null;
    const thumbMeta = thumbMetaByFileId[m.driveFileId] || null;
    items.push(auditSingleMovieRecord(m, regEntry, thumbMeta));
  }

  const summary = {
    totalRegistered: items.length,
    totalAudited: items.length,
    approved: items.filter((i) => i.overallStatus === 'Aprovado').length,
    attention: items.filter((i) => i.overallStatus === 'Atenção').length,
    fixAvailable: items.filter((i) => i.overallStatus === 'Correção disponível').length,
    seekAudioFailures: items.filter((i) => i.seekAudioFailure).length,
    criticalError: items.filter((i) => i.overallStatus === 'Erro crítico').length,
    pending: items.filter((i) => i.overallStatus === 'Aguardando análise').length,
    temporaryFailures: items.filter((i) => i.overallStatus === 'Falha temporária').length,
    autoFixableCount: items.reduce((acc, i) => acc + i.autoFixableIssues.length, 0),
    controlledProposalsCount: items.reduce((acc, i) => acc + i.controlledFixProposals.length, 0),
    lastAuditAt: new Date().toISOString(),
    nextScheduledAuditAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    durationMs: Date.now() - startedAt
  };

  return { summary, items };
}

/**
 * Gerenciador de Fila Persistente/Idempotente com Controle de Concorrência, Retry Exponencial e DLQ.
 */
export class AudiovisualAuditQueue {
  constructor(options = {}) {
    this.maxConcurrent = options.maxConcurrent || 2;
    this.maxRetries = options.maxRetries || 3;
    this.tasks = new Map(); // taskId -> task
    this.completedHashes = new Set();
    this.dlq = [];
    this.activeCount = 0;
    this.history = [];
  }

  enqueue(fileId, versionHash, reason = 'upload_or_periodic', handler) {
    const taskId = `audit_${fileId}_${versionHash}`;
    if (this.completedHashes.has(versionHash) && reason !== 'manual_force') {
      return { enqueued: false, taskId, status: 'skipped_idempotent' };
    }
    if (this.tasks.has(taskId)) {
      return { enqueued: false, taskId, status: 'already_queued' };
    }
    const task = {
      taskId,
      fileId,
      versionHash,
      reason,
      attempts: 0,
      status: 'queued',
      enqueuedAt: new Date().toISOString(),
      handler
    };
    this.tasks.set(taskId, task);
    this._pump();
    return { enqueued: true, taskId, status: 'queued' };
  }

  async _pump() {
    if (this.activeCount >= this.maxConcurrent) return;
    const nextTask = Array.from(this.tasks.values()).find((t) => t.status === 'queued');
    if (!nextTask) return;

    nextTask.status = 'running';
    nextTask.attempts += 1;
    this.activeCount += 1;

    try {
      const result = await nextTask.handler(nextTask);
      nextTask.status = 'completed';
      this.completedHashes.add(nextTask.versionHash);
      this.tasks.delete(nextTask.taskId);
      this.history.unshift({
        taskId: nextTask.taskId,
        fileId: nextTask.fileId,
        reason: nextTask.reason,
        status: 'completed',
        attempts: nextTask.attempts,
        completedAt: new Date().toISOString(),
        overallStatus: result && result.overallStatus
      });
      if (this.history.length > 50) this.history.length = 50;
    } catch (err) {
      if (nextTask.attempts < this.maxRetries) {
        nextTask.status = 'retrying';
        const delayMs = 300 * Math.pow(2, nextTask.attempts - 1);
        setTimeout(() => {
          if (this.tasks.has(nextTask.taskId)) {
            nextTask.status = 'queued';
            this._pump();
          }
        }, delayMs);
      } else {
        nextTask.status = 'failed_dlq';
        this.tasks.delete(nextTask.taskId);
        this.dlq.unshift({
          taskId: nextTask.taskId,
          fileId: nextTask.fileId,
          reason: nextTask.reason,
          attempts: nextTask.attempts,
          error: err && err.message ? err.message : 'Unknown audit failure',
          failedAt: new Date().toISOString()
        });
        if (this.dlq.length > 30) this.dlq.length = 30;
      }
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this._pump();
    }
  }

  getSnapshot() {
    return {
      activeCount: this.activeCount,
      queuedCount: Array.from(this.tasks.values()).filter((t) => t.status === 'queued' || t.status === 'retrying').length,
      completedVersionsCount: this.completedHashes.size,
      dlqCount: this.dlq.length,
      dlq: this.dlq.slice(0, 10),
      recentHistory: this.history.slice(0, 15)
    };
  }
}
