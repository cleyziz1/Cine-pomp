import React from 'react';
import { motion } from 'framer-motion';
import { Film, Tv } from 'lucide-react';

export default function PortalPage({ onNavigate }) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.25 }}
      style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem', paddingTop: '1.25rem' }}
    >
      <div style={{ textAlign: 'center', maxWidth: 680, margin: '0 auto' }}>
        <h1 style={{ fontFamily: "'Cinzel', serif", fontSize: 'clamp(1.8rem, 4vw, 2.8rem)', margin: '0.4rem 0' }}>
          O que vamos assistir hoje?
        </h1>
        <p style={{ color: 'var(--muted)', margin: 0 }}>
          Explore o acervo ou abra uma sala na interface principal.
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
            Explore os filmes do acervo.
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

      </div>
    </motion.section>
  );
}
