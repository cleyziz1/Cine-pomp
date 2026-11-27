import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Upload, ArrowUpDown, Search } from 'lucide-react';
import Poster from '../components/Poster.jsx';

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

const CatalogMovieCard = memo(function CatalogMovieCard({ movie, priority, onSelectMovie }) {
  const id = movie.id || movie.fileId || movie.title || 'movie';
  const title = movie.title || movie.name || 'Sem título';
  const poster = movie.poster || movie.posterUrl || movie.thumbnail || '';
  const trailerKey = ID_RE.test(movie.trailer_key || '')
    ? movie.trailer_key
    : ID_RE.test(movie.trailer?.youtubeId || '')
      ? movie.trailer.youtubeId
      : null;
  const alternatives = Array.isArray(movie.trailer_alternatives)
    ? movie.trailer_alternatives.filter((k) => ID_RE.test(k)).slice(0, 2).join(',')
    : undefined;
  const genreLabel = movie.primaryGenre || (Array.isArray(movie.genres) && movie.genres[0]) || '';
  const cleanGenre =
    genreLabel && !/google drive|^drive$|^auto$|^hd$/i.test(genreLabel) ? genreLabel : '';

  const handleClick = useCallback(() => {
    onSelectMovie(movie);
  }, [movie, onSelectMovie]);

  const handleKeyDown = useCallback(
    (e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelectMovie(movie);
      }
    },
    [movie, onSelectMovie]
  );

  return (
    <article
      className="movie-card"
      tabIndex={0}
      role="button"
      data-trailer-id={trailerKey || undefined}
      data-trailer-key={trailerKey || undefined}
      data-trailer-alternatives={trailerKey ? alternatives : undefined}
      data-trailer-title={trailerKey ? title : undefined}
      data-trailer-movie-id={trailerKey ? id : undefined}
      data-backdrop={movie.backdrop || movie.poster || undefined}
      data-start={movie.trailer?.start}
      data-end={movie.trailer?.end}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <Poster src={poster} title={title} priority={priority} />
      <div className="movie-card-title" title={title}>
        {title}
      </div>
      <div className="movie-card-meta">
        <span>{movie.year || ''}</span>
        <span>{cleanGenre}</span>
      </div>
    </article>
  );
});

export default function CatalogPage({ onSelectMovie, onOpenUpload }) {
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState('title');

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
    return () => {
      active = false;
    };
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
      initial={{ opacity: 0, transform: 'translateY(10px)' }}
      animate={{ opacity: 1, transform: 'translateY(0px)' }}
      exit={{ opacity: 0, transform: 'translateY(-8px)' }}
      transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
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
        <div className="catalog-grid">
          {filtered.map((movie, idx) => (
            <CatalogMovieCard
              key={movie.id || movie.fileId || `${movie.title}-${idx}`}
              movie={movie}
              priority={idx < 4}
              onSelectMovie={onSelectMovie}
            />
          ))}
        </div>
      )}
    </motion.section>
  );
}
