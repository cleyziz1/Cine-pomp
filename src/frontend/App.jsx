import React, { Suspense, lazy, useCallback, useState } from 'react';
import { MotionConfig, AnimatePresence } from 'framer-motion';
import { Film, Tv, Home, Upload } from 'lucide-react';

const PortalPage = lazy(() => import('./pages/PortalPage.jsx'));
const CatalogPage = lazy(() => import('./pages/CatalogPage.jsx'));
const WatchTogetherPage = lazy(() => import('./pages/WatchTogetherPage.jsx'));
const ChunkedUploadModal = lazy(() => import('./components/ChunkedUploadModal.jsx'));

function PageSkeleton() {
  return (
    <div style={{ display: 'grid', gap: '1rem', paddingTop: '1rem' }} aria-busy="true">
      <div className="poster-skeleton" style={{ height: 48, borderRadius: 12 }} />
      <div className="poster-skeleton" style={{ height: 320, borderRadius: 16 }} />
    </div>
  );
}

export default function App() {
  const [route, setRoute] = useState('portal'); // portal | catalog | watch
  const [selectedMovie, setSelectedMovie] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const handleSelectMovie = useCallback((movie) => {
    setSelectedMovie(movie);
    setRoute('watch');
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell">
        <header className="topbar">
          <button type="button" className="brand" onClick={() => setRoute('portal')}>
            <span className="brand-dot" aria-hidden="true" />
            CINE POMPEIA
          </button>

          <nav className="nav-links" aria-label="Navegação principal">
            <button type="button" className={`btn${route === 'portal' ? ' btn-active' : ''}`} onClick={() => setRoute('portal')}>
              <Home size={15} /> Início
            </button>
            <button type="button" className={`btn${route === 'catalog' ? ' btn-active' : ''}`} onClick={() => setRoute('catalog')}>
              <Film size={15} /> Filmes
            </button>
            <button type="button" className={`btn${route === 'watch' ? ' btn-active' : ''}`} onClick={() => setRoute('watch')}>
              <Tv size={15} /> Assistir Junto
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setUploadOpen(true)}>
              <Upload size={15} /> Enviar Filme
            </button>
          </nav>
        </header>

        <main className="page-wrap">
          <Suspense fallback={<PageSkeleton />}>
            <AnimatePresence mode="wait">
              {route === 'portal' && (
                <PortalPage key="portal" onNavigate={setRoute} onOpenUpload={() => setUploadOpen(true)} />
              )}
              {route === 'catalog' && (
                <CatalogPage key="catalog" onSelectMovie={handleSelectMovie} onOpenUpload={() => setUploadOpen(true)} />
              )}
              {route === 'watch' && (
                <WatchTogetherPage key="watch" selectedMovie={selectedMovie} />
              )}
            </AnimatePresence>
          </Suspense>
        </main>

        <footer className="footer-attribution">
          <span>Cine Pompeia • Watch Party Sincronizada</span>
          <span>
            Este produto utiliza a API do <strong>TMDB</strong> para metadados e capas de filmes, mas não é endossado nem certificado pelo TMDB.
          </span>
        </footer>

        <AnimatePresence>
          {uploadOpen && (
            <Suspense fallback={null}>
              <ChunkedUploadModal
                onClose={() => setUploadOpen(false)}
                onUploaded={() => {
                  setTimeout(() => setUploadOpen(false), 1200);
                }}
              />
            </Suspense>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
