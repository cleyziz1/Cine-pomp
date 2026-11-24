/**
 * Renderizador unificado de capas e backdrops do Cine Pompeia (JS puro).
 * Cadeia de fallback determinística (1 tentativa por etapa):
 *   poster (TMDB) -> posterLocal -> posterFallbackUrl -> /assets/poster-placeholder.svg
 * Garante aspect-ratio fixo (0 CLS), skeleton/blur-up, lazy loading e srcset responsivo TMDB.
 */
(function initPosterRenderer() {
  'use strict';

  const LOCAL_PLACEHOLDER_SVG = '/assets/poster-placeholder.svg';

  function escapeAttr(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function buildTmdbSrcSet(url) {
    if (!url || typeof url !== 'string') return '';
    const m = url.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    if (!m) return '';
    const [, prefix, , suffix] = m;
    return `${prefix}w185${suffix} 185w, ${prefix}w342${suffix} 342w, ${prefix}w500${suffix} 500w`;
  }

  function buildPosterChain(movie = {}) {
    const candidates = [
      movie.poster,
      movie.posterUrl,
      movie.posterLocal,
      movie.posterFallbackUrl,
      movie.thumbnail,
      LOCAL_PLACEHOLDER_SVG
    ]
      .map((u) => (typeof u === 'string' ? u.trim() : ''))
      .filter((u) => u && !u.includes('placehold.co'));

    const unique = [];
    for (const u of candidates) {
      if (!unique.includes(u)) unique.push(u);
    }
    if (!unique.includes(LOCAL_PLACEHOLDER_SVG)) {
      unique.push(LOCAL_PLACEHOLDER_SVG);
    }
    return unique;
  }

  function buildBackdropChain(movie = {}) {
    const candidates = [
      movie.backdrop,
      movie.backdropUrl,
      movie.backdropLocal,
      movie.backdropFallbackUrl,
      movie.poster,
      movie.posterLocal,
      movie.posterFallbackUrl,
      LOCAL_PLACEHOLDER_SVG
    ]
      .map((u) => (typeof u === 'string' ? u.trim() : ''))
      .filter((u) => u && !u.includes('placehold.co'));

    const unique = [];
    for (const u of candidates) {
      if (!unique.includes(u)) unique.push(u);
    }
    if (!unique.includes(LOCAL_PLACEHOLDER_SVG)) {
      unique.push(LOCAL_PLACEHOLDER_SVG);
    }
    return unique;
  }

  function handlePosterFallback(imgEl) {
    if (!imgEl) return;
    let chain = [];
    try {
      chain = JSON.parse(imgEl.dataset.fallbackChain || '[]');
    } catch (_) {
      chain = [LOCAL_PLACEHOLDER_SVG];
    }
    const nextStep = Number(imgEl.dataset.fallbackStep || '0') + 1;
    if (nextStep < chain.length) {
      imgEl.dataset.fallbackStep = String(nextStep);
      imgEl.removeAttribute('srcset');
      imgEl.removeAttribute('sizes');
      imgEl.src = chain[nextStep];
      return;
    }
    imgEl.onerror = null;
    imgEl.classList.add('poster-loaded');
    const frame = imgEl.closest('.poster-frame');
    if (frame) frame.classList.add('loaded');
  }

  function handlePosterLoad(imgEl) {
    if (!imgEl) return;
    imgEl.classList.add('poster-loaded');
    const frame = imgEl.closest('.poster-frame');
    if (frame) frame.classList.add('loaded');
  }

  function renderPoster(movie = {}, options = {}) {
    const title = String(options.title || movie.title || movie.name || 'Filme').trim();
    const className = options.className ? ` ${options.className}` : '';
    const sizes = options.sizes || '(max-width: 640px) 44vw, (max-width: 1024px) 24vw, 220px';
    const loading = options.priority ? 'eager' : 'lazy';
    const chain = buildPosterChain(movie);
    const primarySrc = chain[0] || LOCAL_PLACEHOLDER_SVG;
    const srcSet = buildTmdbSrcSet(primarySrc);
    const chainAttr = escapeAttr(JSON.stringify(chain));

    return `<div class="poster-frame${className}">
      <div class="poster-skeleton" aria-hidden="true"></div>
      <img
        src="${escapeAttr(primarySrc)}"
        ${srcSet ? `srcset="${escapeAttr(srcSet)}" sizes="${escapeAttr(sizes)}"` : ''}
        alt="${escapeAttr(title)}"
        width="342"
        height="513"
        loading="${loading}"
        decoding="async"
        class="poster-img"
        data-fallback-step="0"
        data-fallback-chain="${chainAttr}"
        onload="window.handlePosterLoad && window.handlePosterLoad(this)"
        onerror="window.handlePosterFallback && window.handlePosterFallback(this)"
      />
    </div>`;
  }

  function resolveBackdropUrl(movie = {}) {
    return buildBackdropChain(movie)[0] || LOCAL_PLACEHOLDER_SVG;
  }

  function runViewTransition(updateFn) {
    if (typeof updateFn !== 'function') return;
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced && typeof document.startViewTransition === 'function') {
      try {
        document.startViewTransition(() => updateFn());
        return;
      } catch (_) {}
    }
    updateFn();
  }

  window.LOCAL_POSTER_PLACEHOLDER = LOCAL_PLACEHOLDER_SVG;
  window.buildPosterChain = buildPosterChain;
  window.buildBackdropChain = buildBackdropChain;
  window.handlePosterFallback = handlePosterFallback;
  window.handlePosterLoad = handlePosterLoad;
  window.renderPoster = renderPoster;
  window.resolveBackdropUrl = resolveBackdropUrl;
  window.runViewTransition = runViewTransition;
})();
