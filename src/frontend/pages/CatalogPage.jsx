import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowUpDown, Search } from 'lucide-react';
import Poster from '../components/Poster.jsx';

const normalizeSearch = (value) => String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export default function CatalogPage({ onSelectMovie }) {
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(false);
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState('title'); // title | year

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch('/api/drive/catalog?category=all&query=')
      .then((res) => {
        if (!res.ok) throw new Error('Catálogo indisponível');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data?.movies) ? data.movies : Array.isArray(data) ? data : null;
        if (!list) throw new Error('Dados do catálogo inválidos');
        setMovies(list);
      })
      .catch(() => {
        if (active) setCatalogError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => {
    const q = normalizeSearch(query.trim());
    const base = q
      ? movies.filter((m) => normalizeSearch(m.title || m.name).includes(q))
      : movies;
    return [...base].sort((a, b) => {
      if (sortBy === 'year') return (Number(b.year) || 0) - (Number(a.year) || 0);
      return String(a.title || a.name || '').localeCompare(String(b.title || b.name || ''), 'pt-BR');
    });
  }, [movies, query, sortBy]);

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.25 }}
    >
      <div className="catalog-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1 }}>
          <Search size={18} color="#a1a1aa" />
          <input
            type="search"
            className="search-input"
            placeholder="Buscar filme no catálogo..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Buscar filme no catálogo"
          />
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            onClick={() => setSortBy((prev) => (prev === 'title' ? 'year' : 'title'))}
          >
            <ArrowUpDown size={15} /> Ordenar: {sortBy === 'title' ? 'Título (A-Z)' : 'Ano'}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="catalog-grid" aria-busy="true">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={idx} className="movie-card">
              <div className="poster-box">
                <div className="poster-skeleton" />
              </div>
              <div className="poster-skeleton" style={{ height: 14, borderRadius: 6 }} />
            </div>
          ))}
        </div>
      ) : catalogError ? (
        <p role="alert">Não foi possível carregar o catálogo.</p>
      ) : filtered.length === 0 ? (
        <p role="status">{query ? 'Nenhum filme encontrado.' : 'O catálogo está vazio.'}</p>
      ) : (
        <motion.div layout className="catalog-grid">
          <AnimatePresence mode="popLayout">
            {filtered.map((movie, idx) => {
              const id = movie.id || movie.fileId || `${movie.title}-${idx}`;
              const title = movie.title || movie.name || 'Sem título';
              const poster = movie.poster || movie.posterUrl || movie.thumbnail || '';
              return (
                <motion.article
                  key={id}
                  layout
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.22, delay: Math.min(idx * 0.02, 0.24) }}
                  whileHover={{ y: -5, scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  className="movie-card"
                  onClick={() => onSelectMovie(movie)}
                >
                  <Poster src={poster} title={title} priority={idx < 4} />
                  <div className="movie-card-title" title={title}>{title}</div>
                  <div className="movie-card-meta">
                    <span>{movie.year || 'HD'}</span>
                    <span>{movie.category || 'Drive'}</span>
                  </div>
                </motion.article>
              );
            })}
          </AnimatePresence>
        </motion.div>
      )}
    </motion.section>
  );
}
