import React from 'react';
import { motion } from 'framer-motion';
import { Users, RefreshCw, Wifi, WifiOff, Clock } from 'lucide-react';

export default function SyncStatusBar({
  connected = true,
  participants = [],
  driftMs = 0,
  contentMode = 'youtube',
  onResync,
  onSwitchMode
}) {
  const absDrift = Math.abs(Math.round(driftMs));
  const driftTone = !connected ? 'pill-error' : absDrift > 1200 ? 'pill-warn' : 'pill-ok';

  return (
    <motion.div
      layout
      className="sync-bar"
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
    >
      <div className="sync-pills">
        <span className={`pill ${connected ? 'pill-ok' : 'pill-error'}`}>
          {connected ? <Wifi size={14} /> : <WifiOff size={14} />}
          {connected ? 'Sala sincronizada' : 'Reconectando...'}
        </span>

        <span className={`pill ${driftTone}`} title="Atraso estimado de sincronização">
          <Clock size={14} />
          Atraso: {absDrift} ms
        </span>

        <span className="pill" title="Participantes conectados na sala">
          <Users size={14} />
          {participants.length} online: {participants.slice(0, 4).map((p) => p.name).join(', ') || 'Você'}
        </span>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        {onSwitchMode && (
          <button
            type="button"
            className="btn"
            onClick={() => onSwitchMode(contentMode === 'youtube' ? 'movie' : 'youtube')}
          >
            {contentMode === 'youtube' ? '🎬 Alternar para Filme' : '▶ Alternar para YouTube'}
          </button>
        )}
        <motion.button
          type="button"
          className="btn btn-primary"
          whileTap={{ scale: 0.95 }}
          onClick={onResync}
        >
          <RefreshCw size={14} /> Ressincronizar
        </motion.button>
      </div>
    </motion.div>
  );
}
