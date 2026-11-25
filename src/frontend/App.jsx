import React, { Suspense, lazy, useState } from 'react';
import { MotionConfig, AnimatePresence } from 'framer-motion';
import { Film, Tv, Home } from 'lucide-react';

const PortalPage = lazy(() => import('./pages/PortalPage.jsx'));
const CatalogPage = lazy(() => import('./pages/CatalogPage.jsx'));

function PageSkeleton() {
  return (
    <div style={{ display: 'grid', gap: '1rem', paddingTop: '1rem' }} aria-busy="true">
      <div className="poster-skeleton" style={{ height: 48, borderRadius: 12 }} />
      <div className="poster-skeleton" style={{ height: 320, borderRadius: 16 }} />
    </div>
  );
}

export default function App() {
  const [route, setRoute] = useState(() => window.location.pathname.startsWith('/v2/assistir-junto') ? 'watch' : 'portal');
  const handleSelectMovie = () => window.location.assign('/filmes');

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
            <button type="button" className="btn" disabled title="Envio em desenvolvimento nesta interface">Envio indisponível</button>
          </nav>
        </header>

        <main className="page-wrap">
          <Suspense fallback={<PageSkeleton />}>
            <AnimatePresence mode="wait">
              {route === 'portal' && (
                <PortalPage key="portal" onNavigate={setRoute} />
              )}
              {route === 'catalog' && (
                <CatalogPage key="catalog" onSelectMovie={handleSelectMovie} />
              )}
              {route === 'watch' && (
                <section key="watch" className="panel-card">
                  <h1>Assistir Junto</h1>
                  <p>Salas e filas compartilhadas estão disponíveis na interface principal.</p>
                  <a className="btn btn-primary" href="/assistir-junto">Abrir Assistir Junto</a>
                </section>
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

      </div>
    </MotionConfig>
  );
}
