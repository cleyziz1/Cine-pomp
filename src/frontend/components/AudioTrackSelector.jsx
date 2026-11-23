import React, { useEffect, useMemo, useState } from 'react';
import { Volume2, VolumeX, AlertTriangle } from 'lucide-react';

function isPortugueseTrack(track) {
  const lang = String(track?.language || track?.lang || '').toLowerCase();
  const label = String(track?.label || track?.name || '').toLowerCase();
  return lang === 'pt-br' || lang === 'pt' || lang === 'por' || lang === 'pob' || label.includes('portugu');
}

export default function AudioTrackSelector({
  tracks = [],
  hlsInstance = null,
  videoRef = null,
  onTrackChange
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [audioWarning, setAudioWarning] = useState('');

  const ptIndex = useMemo(() => tracks.findIndex(isPortugueseTrack), [tracks]);
  const hasPortuguese = ptIndex >= 0;

  useEffect(() => {
    if (tracks.length === 0) return;
    const initialIdx = ptIndex >= 0 ? ptIndex : 0;
    setSelectedIndex(initialIdx);
    if (hlsInstance && Array.isArray(hlsInstance.audioTracks) && hlsInstance.audioTracks.length > initialIdx) {
      hlsInstance.audioTrack = initialIdx;
    }
    if (onTrackChange) onTrackChange(tracks[initialIdx], initialIdx);
  }, [tracks, ptIndex, hlsInstance]);

  useEffect(() => {
    const videoEl = videoRef?.current;
    if (!videoEl) return;

    const handleError = () => {
      const code = videoEl.error?.code;
      if (code === 3) {
        setAudioWarning('Erro de decodificação de áudio/vídeo detectado. Tente selecionar outra faixa ou usar a versão HLS.');
      } else if (code === 4) {
        setAudioWarning('Formato de mídia ou faixa de áudio não suportado neste navegador.');
      }
    };

    const handleLoadedMeta = () => {
      if (videoEl.muted) {
        setAudioWarning('O reprodutor iniciou mutado pela política do navegador. Clique no controle de volume para ativar o som.');
      } else {
        setAudioWarning('');
      }
    };

    videoEl.addEventListener('error', handleError);
    videoEl.addEventListener('loadedmetadata', handleLoadedMeta);
    return () => {
      videoEl.removeEventListener('error', handleError);
      videoEl.removeEventListener('loadedmetadata', handleLoadedMeta);
    };
  }, [videoRef]);

  const handleSelect = (idx) => {
    setSelectedIndex(idx);
    setAudioWarning('');
    const chosen = tracks[idx];
    if (hlsInstance && Array.isArray(hlsInstance.audioTracks) && hlsInstance.audioTracks[idx]) {
      hlsInstance.audioTrack = idx;
    }
    const videoEl = videoRef?.current;
    if (videoEl && videoEl.audioTracks && videoEl.audioTracks.length > 0) {
      for (let i = 0; i < videoEl.audioTracks.length; i++) {
        videoEl.audioTracks[i].enabled = i === idx;
      }
    }
    if (chosen && chosen.compatible === false) {
      setAudioWarning(`A faixa "${chosen.label}" usa codec ${chosen.codec || 'incompatível'} e pode ficar sem som neste navegador.`);
    }
    if (onTrackChange) onTrackChange(chosen, idx);
  };

  return (
    <div className="panel-card" aria-label="Seleção de faixas de áudio">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.88rem' }}>
          <Volume2 size={16} /> Faixas de Áudio
        </strong>
        {hasPortuguese ? (
          <span className="pill pill-ok">pt-BR disponível</span>
        ) : (
          <span className="pill pill-warn">Sem pt-BR</span>
        )}
      </div>

      {!hasPortuguese && (
        <div className="pill pill-warn" role="status" style={{ borderRadius: 10, padding: '0.5rem 0.7rem' }}>
          <AlertTriangle size={15} />
          <span>Este filme não tem áudio em português</span>
        </div>
      )}

      {tracks.length === 0 ? (
        <div className="pill pill-error" role="alert" style={{ borderRadius: 10, padding: '0.5rem 0.7rem' }}>
          <VolumeX size={15} />
          <span>Nenhuma faixa de áudio detectada neste arquivo.</span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
          {tracks.map((track, idx) => (
            <button
              key={`${track.language}-${idx}`}
              type="button"
              onClick={() => handleSelect(idx)}
              className={`btn${idx === selectedIndex ? ' btn-active' : ''}`}
            >
              <span>{track.label || track.language || `Faixa ${idx + 1}`}</span>
              {track.codec && <span style={{ opacity: 0.7, fontSize: '0.72rem' }}>({track.codec})</span>}
            </button>
          ))}
        </div>
      )}

      {audioWarning && (
        <div className="pill pill-error" role="alert" style={{ borderRadius: 10, padding: '0.5rem 0.7rem' }}>
          <AlertTriangle size={15} />
          <span>{audioWarning}</span>
        </div>
      )}
    </div>
  );
}
