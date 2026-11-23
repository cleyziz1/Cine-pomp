import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Upload, Pause, Play, RotateCcw, AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { inspectMediaFileTracks } from '../utils/mediaTrackInspector.js';
import { apiInitMultipartUpload, apiUploadPart, apiCompleteMultipartUpload } from '../mocks/apiMocks.js';

const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB por parte

export default function ChunkedUploadModal({ onClose, onUploaded }) {
  const [file, setFile] = useState(null);
  const [audit, setAudit] = useState(null);
  const [inspecting, setInspecting] = useState(false);
  const [partsState, setPartsState] = useState([]);
  const [status, setStatus] = useState('idle'); // idle | uploading | paused | completed | error
  const [errorMsg, setErrorMsg] = useState('');
  const [isMockMode, setIsMockMode] = useState(false);

  const uploadIdRef = useRef('');
  const etagsRef = useRef(new Map());
  const abortRef = useRef(null);
  const pausedRef = useRef(false);

  const handleFileChange = async (e) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    setFile(picked);
    setErrorMsg('');
    setStatus('idle');
    setInspecting(true);
    uploadIdRef.current = '';
    etagsRef.current.clear();

    const totalParts = Math.max(1, Math.ceil(picked.size / DEFAULT_CHUNK_SIZE));
    setPartsState(Array.from({ length: totalParts }, (_, i) => ({ part: i + 1, state: 'pending' })));

    try {
      const report = await inspectMediaFileTracks(picked);
      setAudit(report);
    } catch (_) {
      setAudit({ tracks: [], hasPtBr: false, hasIncompatibleAudio: false, warnings: ['Não foi possível inspecionar o arquivo localmente.'] });
    } finally {
      setInspecting(false);
    }
  };

  const runUploadLoop = async (onlyFailed = false) => {
    if (!file) return;
    pausedRef.current = false;
    setStatus('uploading');
    setErrorMsg('');

    const totalParts = Math.max(1, Math.ceil(file.size / DEFAULT_CHUNK_SIZE));

    try {
      if (!uploadIdRef.current) {
        const initRes = await apiInitMultipartUpload({
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || 'video/mp4',
          chunkSize: DEFAULT_CHUNK_SIZE,
          totalParts,
          clientTrackAudit: audit
        });
        uploadIdRef.current = initRes.uploadId;
        setIsMockMode(Boolean(initRes.mocked));
      }

      for (let partNum = 1; partNum <= totalParts; partNum++) {
        if (pausedRef.current) {
          setStatus('paused');
          return;
        }
        if (etagsRef.current.has(partNum)) continue;
        if (onlyFailed && partsState[partNum - 1]?.state !== 'error') continue;

        setPartsState((prev) => prev.map((p) => (p.part === partNum ? { ...p, state: 'uploading' } : p)));
        const start = (partNum - 1) * DEFAULT_CHUNK_SIZE;
        const end = Math.min(file.size, start + DEFAULT_CHUNK_SIZE);
        const chunk = file.slice(start, end);

        abortRef.current = new AbortController();
        try {
          const partRes = await apiUploadPart(uploadIdRef.current, partNum, chunk, abortRef.current.signal);
          etagsRef.current.set(partNum, partRes.etag || `etag_${partNum}`);
          setPartsState((prev) => prev.map((p) => (p.part === partNum ? { ...p, state: 'done' } : p)));
        } catch (err) {
          if (err.name === 'AbortError') {
            setPartsState((prev) => prev.map((p) => (p.part === partNum ? { ...p, state: 'pending' } : p)));
            setStatus('paused');
            return;
          }
          setPartsState((prev) => prev.map((p) => (p.part === partNum ? { ...p, state: 'error' } : p)));
          setErrorMsg(err.message || `Erro na parte ${partNum}.`);
          setStatus('error');
          return;
        }
      }

      const completedParts = Array.from(etagsRef.current.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([partNumber, etag]) => ({ partNumber, etag }));
      const doneRes = await apiCompleteMultipartUpload(uploadIdRef.current, completedParts);
      setStatus('completed');
      if (onUploaded) onUploaded(doneRes);
    } catch (err) {
      setErrorMsg(err.message || 'Falha inesperada no upload.');
      setStatus('error');
    }
  };

  const handlePause = () => {
    pausedRef.current = true;
    abortRef.current?.abort();
    setStatus('paused');
  };

  const doneCount = partsState.filter((p) => p.state === 'done').length;
  const pct = partsState.length > 0 ? Math.round((doneCount / partsState.length) * 100) : 0;

  return (
    <motion.div
      className="modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        className="modal-panel"
        initial={{ opacity: 0, y: 14, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.97 }}
        transition={{ duration: 0.22 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
            <Upload size={18} /> Enviar Filme em Partes
          </h3>
          <button type="button" className="btn" onClick={onClose} aria-label="Fechar modal">
            <X size={16} />
          </button>
        </div>

        <input type="file" accept="video/*,.mkv,.mp4,.webm" onChange={handleFileChange} aria-label="Selecionar arquivo de vídeo" />

        {inspecting && <div className="pill pill-warn">Analisando faixas de áudio no navegador...</div>}

        {audit && (
          <div className="panel-card" style={{ padding: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
              <strong>Auditoria pré-envio ({audit.container?.toUpperCase()})</strong>
              <span className={`pill ${audit.hasPtBr ? 'pill-ok' : 'pill-warn'}`}>
                {audit.hasPtBr ? 'pt-BR detectado' : 'Sem pt-BR detectado'}
              </span>
            </div>
            {audit.tracks?.length > 0 && (
              <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                Faixas: {audit.tracks.map((t) => `${t.label} (${t.codec}${t.compatible ? '' : ' — incompatível'})`).join(' • ')}
              </div>
            )}
            {audit.warnings?.map((w, i) => (
              <div key={i} className="pill pill-warn" style={{ borderRadius: 10, padding: '0.45rem 0.65rem' }}>
                <AlertTriangle size={14} /> <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {partsState.length > 0 && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '0.4rem' }}>
              <span>Progresso: {doneCount}/{partsState.length} partes ({pct}%)</span>
              {isMockMode && <span className="pill pill-warn">Simulação local (aguardando API Codex)</span>}
            </div>
            <div className="parts-grid">
              {partsState.map((p) => (
                <div key={p.part} className={`part-cell ${p.state}`} title={`Parte ${p.part}: ${p.state}`}>
                  {p.part}
                </div>
              ))}
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="pill pill-error" role="alert" style={{ borderRadius: 10, padding: '0.5rem 0.7rem' }}>
            <AlertTriangle size={15} /> <span>{errorMsg}</span>
          </div>
        )}

        {status === 'completed' && (
          <div className="pill pill-ok" role="status" style={{ borderRadius: 10, padding: '0.5rem 0.7rem' }}>
            <CheckCircle2 size={15} /> <span>Upload em partes concluído com sucesso!</span>
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {status === 'uploading' ? (
            <button type="button" className="btn" onClick={handlePause}>
              <Pause size={15} /> Pausar
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!file || inspecting || status === 'completed'}
              onClick={() => runUploadLoop(false)}
            >
              <Play size={15} /> {status === 'paused' ? 'Retomar envio' : 'Iniciar envio'}
            </button>
          )}
          {status === 'error' && (
            <button type="button" className="btn" onClick={() => runUploadLoop(true)}>
              <RotateCcw size={15} /> Tentar partes com falha
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
