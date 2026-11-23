import React from 'react';
import { motion } from 'framer-motion';
import { Film, Tv, Upload } from 'lucide-react';

export default function PortalPage({ onNavigate, onOpenUpload }) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.25 }}
      style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem', paddingTop: '1.25rem' }}
    >
      <div style={{ textAlign: 'center', maxWidth: 680, margin: '0 auto' }}>
        <span className="pill pill-warn" style={{ marginBottom: '0.75rem' }}>✨ Cine Pompeia 2.0 — React + Motion</span>
        <h1 style={{ fontFamily: "'Cinzel', serif", fontSize: 'clamp(1.8rem, 4vw, 2.8rem)', margin: '0.4rem 0' }}>
          O que vamos assistir hoje?
        </h1>
        <p style={{ color: 'var(--muted)', margin: 0 }}>
          Escolha sua experiência sincronizada com áudio pt-BR, capas otimizadas e transição fluida.
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem' }}>
        <motion.div
          className="panel-card"
          whileHover={{ y: -4 }}
          whileTap={{ scale: 0.985 }}
          style={{ cursor: 'pointer', borderColor: 'var(--border-gold)' }}
          onClick={() => onNavigate('catalog')}
        >
          <Film size={28} color="#e5a93c" />
          <h2 style={{ margin: 0, fontSize: '1.25rem' }}>Catálogo de Filmes</h2>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.88rem' }}>
            Explore o acervo do Google Drive com capas TMDB responsivas, seleção de faixas de áudio e upload em partes.
          </p>
          <button type="button" className="btn btn-primary" style={{ alignSelf: 'flex-start' }}>
            Explorar Filmes
          </button>
        </motion.div>

        <motion.div
          className="panel-card"
          whileHover={{ y: -4 }}
          whileTap={{ scale: 0.985 }}
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('watch')}
        >
          <Tv size={28} color="#60a5fa" />
          <h2 style={{ margin: 0, fontSize: '1.25rem' }}>Assistir Outros Conteúdos</h2>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.88rem' }}>
            Crie uma sala sincronizada com YouTube ou filme enviado, fila lateral compartilhada e indicadores de atraso.
          </p>
          <button type="button" className="btn" style={{ alignSelf: 'flex-start' }}>
            Abrir Sala Sincronizada
          </button>
        </motion.div>

        <motion.div
          className="panel-card"
          whileHover={{ y: -4 }}
          whileTap={{ scale: 0.985 }}
          style={{ cursor: 'pointer' }}
          onClick={onOpenUpload}
        >
          <Upload size={28} color="#34d399" />
          <h2 style={{ margin: 0, fontSize: '1.25rem' }}>Enviar Filme (Partes)</h2>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.88rem' }}>
            Inspecione faixas de áudio (pt-BR / codecs) no navegador antes do envio em partes com pausa e retomada.
          </p>
          <button type="button" className="btn" style={{ alignSelf: 'flex-start' }}>
            Selecionar Arquivo
          </button>
        </motion.div>
      </div>
    </motion.section>
  );
}
