import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Play } from 'lucide-react';
import SyncStatusBar from '../components/SyncStatusBar.jsx';
import AudioTrackSelector from '../components/AudioTrackSelector.jsx';
import { buildFallbackAudioTracks } from '../mocks/apiMocks.js';

function extractYouTubeId(input) {
  const raw = String(input || '').trim();
  const m = raw.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(raw) ? raw : '';
}

export default function WatchTogetherPage({ selectedMovie }) {
  const [contentMode, setContentMode] = useState(selectedMovie ? 'movie' : 'youtube');
  const [youtubeId, setYoutubeId] = useState('M7lc1UVf-VE');
  const [queue, setQueue] = useState([
    { id: 'q1', videoId: 'dQw4w9WgXcQ', title: 'Rick Astley — Never Gonna Give You Up' },
    { id: 'q2', videoId: 'jNQXAC9IVRw', title: 'Me at the zoo' }
  ]);
  const [linkInput, setLinkInput] = useState('');
  const [driftMs, setDriftMs] = useState(42);
  const [connected, setConnected] = useState(true);
  const [hlsInstance, setHlsInstance] = useState(null);
  const [hlsTracks, setHlsTracks] = useState([]);
  const videoRef = useRef(null);

  const participants = useMemo(
    () => [
      { id: 'me', name: 'Você (Anfitrião)' },
      { id: 'guest', name: 'Convidado' }
    ],
    []
  );

  const audioTracks = useMemo(() => {
    if (hlsTracks.length > 0) return hlsTracks;
    return buildFallbackAudioTracks(selectedMovie);
  }, [hlsTracks, selectedMovie]);

  useEffect(() => {
    if (selectedMovie) setContentMode('movie');
  }, [selectedMovie]);

  // Integração lazy com hls.js apenas quando um stream .m3u8 está ativo
  useEffect(() => {
    const hlsUrl = selectedMovie?.hlsUrl || selectedMovie?.streamHlsUrl || '';
    const videoEl = videoRef.current;
    if (contentMode !== 'movie' || !hlsUrl || !videoEl) return;

    let hls = null;
    let cancelled = false;

    import('hls.js').then(({ default: Hls }) => {
      if (cancelled) return;
      if (Hls.isSupported()) {
        hls = new Hls({ enableWorker: true });
        hls.loadSource(hlsUrl);
        hls.attachMedia(videoEl);
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_ev, data) => {
          const mapped = (data.audioTracks || []).map((t, idx) => ({
            index: idx,
            language: t.lang || 'und',
            label: t.name || t.lang || `Faixa ${idx + 1}`,
            codec: 'HLS/AAC',
            compatible: true
          }));
          setHlsTracks(mapped);
        });
        setHlsInstance(hls);
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = hlsUrl;
      }
    });

    return () => {
      cancelled = true;
      if (hls) hls.destroy();
      setHlsInstance(null);
    };
  }, [contentMode, selectedMovie]);

  const handleAddQueue = (e) => {
    e.preventDefault();
    const vid = extractYouTubeId(linkInput);
    if (!vid) return;
    setQueue((prev) => [...prev, { id: `q_${Date.now()}`, videoId: vid, title: `YouTube (${vid})` }]);
    setLinkInput('');
  };

  const handleResync = () => {
    setConnected(true);
    setDriftMs(18);
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.25 }}
    >
      <SyncStatusBar
        connected={connected}
        participants={participants}
        driftMs={driftMs}
        contentMode={contentMode}
        onResync={handleResync}
        onSwitchMode={setContentMode}
      />

      <div className="room-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div className="player-stage">
            <AnimatePresence mode="wait">
              {contentMode === 'youtube' ? (
                <motion.div
                  key={`yt-${youtubeId}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.25 }}
                  style={{ width: '100%', height: '100%' }}
                >
                  <iframe
                    src={`https://www.youtube.com/embed/${youtubeId}?enablejsapi=1&rel=0&modestbranding=1`}
                    title="YouTube Player Sincronizado"
                    allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                    allowFullScreen
                  />
                </motion.div>
              ) : (
                <motion.div
                  key={`movie-${selectedMovie?.id || 'default'}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.25 }}
                  style={{ width: '100%', height: '100%' }}
                >
                  <video
                    ref={videoRef}
                    controls
                    playsInline
                    src={selectedMovie?.streamUrl || (selectedMovie?.fileId ? `/api/videos/${selectedMovie.fileId}/stream` : '')}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {contentMode === 'movie' && (
            <AudioTrackSelector tracks={audioTracks} hlsInstance={hlsInstance} videoRef={videoRef} />
          )}
        </div>

        <aside className="panel-card" aria-label="Fila de reprodução">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: '0.96rem' }}>📑 Fila de reprodução</h3>
            <span className="pill pill-warn">{queue.length}</span>
          </div>

          <form onSubmit={handleAddQueue} style={{ display: 'flex', gap: '0.45rem' }}>
            <input
              type="text"
              className="search-input"
              style={{ maxWidth: 'none', padding: '0.45rem 0.7rem', fontSize: '0.8rem' }}
              placeholder="Cole link do YouTube para a fila..."
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" aria-label="Adicionar à fila">
              <Plus size={15} />
            </button>
          </form>

          <motion.div layout style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <AnimatePresence>
              {queue.map((item, idx) => (
                <motion.div
                  key={item.id}
                  layout
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  className="panel-card"
                  style={{
                    padding: '0.6rem 0.75rem',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                  }}
                >
                  <span style={{ fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <strong>#{idx + 1}</strong> {item.title}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '0.28rem 0.5rem' }}
                    onClick={() => {
                      setContentMode('youtube');
                      setYoutubeId(item.videoId);
                    }}
                    title="Reproduzir agora"
                  >
                    <Play size={13} />
                  </button>
                </motion.div>
              ))}
            </AnimatePresence>
          </motion.div>
        </aside>
      </div>
    </motion.section>
  );
}
