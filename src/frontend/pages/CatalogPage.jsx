import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Upload, ArrowUpDown, Search } from 'lucide-react';
import Poster from '../components/Poster.jsx';

export default function CatalogPage({ onSelectMovie, onOpenUpload }) {
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState('title'); // title | year

  useEffect(() => {
    void import(/* @vite-ignore */ new URL('/ui/trailer-preview.js', location.origin).href).catch(() => {});
    let active = true;
    setLoading(true);
    fetch('/api/drive/catalog?category=all&query=&layout=ids')
      .then((res) => (res.ok ? res.json() : { movies: [] }))
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data?.movies) ? data.movies : Array.isArray(data) ? data : [];
        setMovies(list);
      })
      .catch(() => {
        if (active) setMovies([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q
      ? movies.filter((m) => String(m.title || m.name || '').toLowerCase().includes(q))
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
          <Search size={18} style={{ color: 'var(--muted)' }} />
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
          <button type="button" className="btn btn-primary" onClick={onOpenUpload}>
            <Upload size={15} /> Enviar Filme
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
      ) : (
        <motion.div layout className="catalog-grid">
          <AnimatePresence mode="popLayout">
            {filtered.map((movie, idx) => {
              const id = movie.id || movie.fileId || `${movie.title}-${idx}`;
              const title = movie.title || movie.name || 'Sem título';
              const poster = movie.poster || movie.posterUrl || movie.thumbnail || '';
              const trailer = /^[A-Za-z0-9_-]{11}$/.test(movie.trailer?.youtubeId || '') ? movie.trailer : null;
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
                  data-trailer-id={trailer?.youtubeId}
                  data-trailer-alternatives={movie.trailer_alternatives?.join(',')}
                  data-trailer-title={trailer ? title : undefined}
                  data-trailer-movie-id={trailer ? id : undefined}
                  data-start={trailer?.start}
                  data-end={trailer?.end}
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
