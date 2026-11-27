(function initPosterRenderer() {
  'use strict';

  const LOCAL_PLACEHOLDER_SVG = '/assets/poster-placeholder.svg';
  const brokenMovieIds = new Set();
  const verifiedLoadedMovieIds = new Set();

  const DETERMINISTIC_PALETTES = [
    { start: '#1d202d', end: '#0a0c12', accent: '#f5c518' },
    { start: '#231d16', end: '#0c0a08', accent: '#ffd43b' },
    { start: '#181c26', end: '#090b10', accent: '#eab308' },
    { start: '#241f18', end: '#0d0b08', accent: '#fde047' },
    { start: '#1a1e29', end: '#080a0f', accent: '#f5c518' },
    { start: '#211c17', end: '#0b0908', accent: '#d9a70e' },
    { start: '#161a24', end: '#08090e', accent: '#ffd43b' },
    { start: '#201e19', end: '#0a0908', accent: '#f5c518' }
  ];

  function escapeAttr(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function hashTitleDeterministic(title) {
    const clean = String(title || 'Filme').trim().toLowerCase();
    let hash = 2166136261;
    for (let i = 0; i < clean.length; i += 1) {
      hash ^= clean.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function getDeterministicPalette(title) {
    const idx = hashTitleDeterministic(title) % DETERMINISTIC_PALETTES.length;
    return DETERMINISTIC_PALETTES[idx];
  }

  function extractCleanYear(yearVal) {
    const raw = String(yearVal || '').trim();
    return /^(19|20)\d{2}$/.test(raw) ? raw : '';
  }

  function buildServerOrTmdbSrcSet(url, movie = {}, kind = 'poster') {
    if (!url || typeof url !== 'string') return '';
    if (kind === 'posterLocal') {
      if (typeof movie.posterLocalSrcSet === 'string' && movie.posterLocalSrcSet.trim()) {
        return movie.posterLocalSrcSet.trim();
      }
      if (movie.posterLocalSizes && typeof movie.posterLocalSizes === 'object' && !Array.isArray(movie.posterLocalSizes)) {
        const localEntries = [];
        for (const [k, v] of Object.entries(movie.posterLocalSizes)) {
          if (typeof v === 'string' && v.trim()) {
            const wNum = parseInt(String(k).replace(/\D+/g, ''), 10);
            if (wNum > 0) localEntries.push(`${v.trim()} ${wNum}w`);
          }
        }
        if (localEntries.length > 0) return localEntries.join(', ');
      }
      return '';
    }
    if (kind === 'poster') {
      if (typeof movie.posterSrcSet === 'string' && movie.posterSrcSet.trim()) {
        return movie.posterSrcSet.trim();
      }
      if (movie.posterSizes && typeof movie.posterSizes === 'object' && !Array.isArray(movie.posterSizes)) {
        const entries = [];
        for (const [k, v] of Object.entries(movie.posterSizes)) {
          if (typeof v === 'string' && v.trim()) {
            const wNum = parseInt(String(k).replace(/\D+/g, ''), 10);
            if (wNum > 0) entries.push(`${v.trim()} ${wNum}w`);
          }
        }
        if (entries.length > 0) return entries.join(', ');
      }
    }
    const m = url.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    if (!m) return '';
    const [, prefix, , suffix] = m;
    if (kind === 'backdrop') {
      return `${prefix}w300${suffix} 300w, ${prefix}w780${suffix} 780w`;
    }
    return `${prefix}w185${suffix} 185w, ${prefix}w342${suffix} 342w, ${prefix}w500${suffix} 500w`;
  }

  function isUsableCoverCandidate(url) {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed) return false;
    if (trimmed.includes('placehold.co')) return false;
    if (trimmed.includes('/assets/poster-placeholder.svg')) return false;
    return true;
  }

  function rewriteTmdbImageSize(url, targetSize = 'w342') {
    if (!url || typeof url !== 'string') return url;
    const m = url.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    if (!m) return url;
    return `${m[1]}${targetSize}${m[3]}`;
  }

  function buildPosterSteps(movie = {}) {
    const rawEntries = [
      { url: movie.posterLocal, kind: 'posterLocal' },
      { url: movie.poster || movie.posterUrl, kind: 'poster' },
      { url: movie.backdrop || movie.backdropUrl || movie.backdropLocal, kind: 'backdrop' }
    ];
    const seen = new Set();
    const steps = [];
    for (const entry of rawEntries) {
      if (!isUsableCoverCandidate(entry.url)) continue;
      const sizedUrl =
        entry.kind === 'backdrop'
          ? rewriteTmdbImageSize(entry.url.trim(), 'w780')
          : entry.kind === 'poster'
            ? rewriteTmdbImageSize(entry.url.trim(), 'w342')
            : entry.url.trim();
      if (seen.has(sizedUrl)) continue;
      seen.add(sizedUrl);
      steps.push({
        url: sizedUrl,
        kind: entry.kind,
        srcset: buildServerOrTmdbSrcSet(sizedUrl, movie, entry.kind)
      });
    }
    return steps;
  }

  function buildPosterChain(movie = {}) {
    return buildPosterSteps(movie).map((s) => s.url);
  }

  function buildBackdropChain(movie = {}) {
    const candidates = [
      movie.backdrop,
      movie.backdropUrl,
      movie.backdropLocal,
      movie.posterLocal,
      movie.poster,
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

  function activateFramePlaceholder(frame, imgEl) {
    if (imgEl) {
      imgEl.onerror = null;
      imgEl.onload = null;
      imgEl.removeAttribute('srcset');
      imgEl.removeAttribute('sizes');
      imgEl.classList.add('poster-exhausted');
    }
    if (!frame) return;
    frame.classList.remove('has-real-image');
    frame.classList.add('loaded', 'is-placeholder');
    const movieId = frame.dataset.posterMovieId || '';
    if (movieId) {
      const wasLoaded = verifiedLoadedMovieIds.delete(movieId);
      const wasBroken = brokenMovieIds.has(movieId);
      brokenMovieIds.add(movieId);
      if ((!wasBroken || wasLoaded) && !frame.classList.contains('compact')) {
        try {
          window.dispatchEvent(new CustomEvent('cp:poster-state', { detail: { movieId, state: 'placeholder' } }));
        } catch (_) {}
      }
    }
  }

  function handlePosterFallback(imgEl) {
    if (!imgEl) return;
    const currentStep = Number(imgEl.dataset.fallbackStep || '0');
    if (imgEl.dataset.handledErrorStep === String(currentStep)) return;
    imgEl.dataset.handledErrorStep = String(currentStep);

    let steps = [];
    try {
      steps = JSON.parse(imgEl.dataset.fallbackSteps || '[]');
    } catch (_) {
      steps = [];
    }

    const nextStep = currentStep + 1;
    const frame = imgEl.closest('.poster-frame');
    if (nextStep < steps.length && steps[nextStep] && steps[nextStep].url) {
      const target = steps[nextStep];
      let prevAttempted = [];
      try {
        prevAttempted = JSON.parse(imgEl.dataset.attemptedUrls || '[]');
      } catch (_) {
        prevAttempted = [];
      }
      prevAttempted.push(target.url);

      const sizesVal = imgEl.dataset.sizes || imgEl.getAttribute('sizes') || '(max-width: 640px) 44vw, (max-width: 1024px) 24vw, 220px';
      const nextImg = document.createElement('img');
      nextImg.alt = imgEl.alt || '';
      nextImg.width = 342;
      nextImg.height = 513;
      nextImg.decoding = 'async';
      const fp = imgEl.getAttribute('fetchpriority');
      if (fp) nextImg.setAttribute('fetchpriority', fp);
      const ld = imgEl.getAttribute('loading');
      if (ld) nextImg.setAttribute('loading', ld);
      nextImg.className = target.kind === 'backdrop' ? 'poster-img is-backdrop-crop' : 'poster-img';
      nextImg.dataset.fallbackStep = String(nextStep);
      nextImg.dataset.sizes = sizesVal;
      nextImg.dataset.attemptedUrls = JSON.stringify(prevAttempted);
      nextImg.dataset.fallbackSteps = imgEl.dataset.fallbackSteps || '[]';
      nextImg.dataset.fallbackChain = imgEl.dataset.fallbackChain || '[]';
      nextImg.setAttribute('onload', 'window.handlePosterLoad && window.handlePosterLoad(this)');
      nextImg.setAttribute('onerror', 'window.handlePosterFallback && window.handlePosterFallback(this)');
      if (target.srcset) {
        nextImg.setAttribute('sizes', sizesVal);
        nextImg.setAttribute('srcset', target.srcset);
      }
      nextImg.src = target.url;

      imgEl.onerror = null;
      imgEl.onload = null;
      imgEl.replaceWith(nextImg);
      return;
    }

    activateFramePlaceholder(frame, imgEl);
  }

  function handlePosterLoad(imgEl) {
    if (!imgEl) return;
    if (imgEl.naturalWidth === 0) {
      handlePosterFallback(imgEl);
      return;
    }
    imgEl.classList.add('poster-loaded');
    const frame = imgEl.closest('.poster-frame');
    if (frame) {
      frame.classList.remove('is-placeholder');
      frame.classList.add('loaded', 'has-real-image');
      const movieId = frame.dataset.posterMovieId || '';
      if (movieId) {
        const wasBroken = brokenMovieIds.delete(movieId);
        const wasLoaded = verifiedLoadedMovieIds.has(movieId);
        verifiedLoadedMovieIds.add(movieId);
        if ((!wasLoaded || wasBroken) && !frame.classList.contains('compact')) {
          try {
            window.dispatchEvent(new CustomEvent('cp:poster-state', { detail: { movieId, state: 'loaded' } }));
          } catch (_) {}
        }
      }
    }
  }

  function renderPoster(movie = {}, options = {}) {
    const title = String(options.title || movie.title || movie.name || 'Filme').trim();
    const year = extractCleanYear(options.year !== undefined ? options.year : movie.year);
    const movieId = String(movie.id || '').trim();
    const className = options.className ? ` ${options.className}` : '';
    const isCompact = Boolean(options.compact);
    const isPriority = Boolean(options.priority);
    const sizes = options.sizes || '(max-width: 640px) 44vw, (max-width: 1024px) 24vw, 220px';
    const palette = getDeterministicPalette(title);
    const steps = buildPosterSteps(movie);

    const initials = title
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join('');

    const fallbackCardHtml = `<div class="poster-fallback-card" style="--ph-start:${palette.start};--ph-end:${palette.end};--ph-accent:${palette.accent};">
      ${isCompact ? '' : '<span class="poster-pending-badge">Capa pendente</span>'}
      <div class="poster-fallback-monogram" aria-hidden="true">${escapeAttr(initials || '🎬')}</div>
      ${
        isCompact
          ? ''
          : `<div class="poster-fallback-meta">
              <div class="poster-fallback-title">${escapeAttr(title)}</div>
              ${year ? `<div class="poster-fallback-year">${escapeAttr(year)}</div>` : ''}
            </div>`
      }
    </div>`;

    if (steps.length === 0) {
      return `<div class="poster-frame loaded is-placeholder${isCompact ? ' compact' : ''}${className}" data-poster-movie-id="${escapeAttr(movieId)}" role="img" aria-label="${escapeAttr(title)}">
        ${fallbackCardHtml}
      </div>`;
    }

    const first = steps[0];
    const stepsAttr = escapeAttr(JSON.stringify(steps));
    const chainAttr = escapeAttr(JSON.stringify(steps.map((s) => s.url)));
    const initAttemptedAttr = escapeAttr(JSON.stringify([first.url]));
    const loadingAttrs = isPriority ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
    const backdropCls = first.kind === 'backdrop' ? ' is-backdrop-crop' : '';

    return `<div class="poster-frame${isCompact ? ' compact' : ''}${className}" data-poster-movie-id="${escapeAttr(movieId)}">
      <div class="poster-skeleton" aria-hidden="true"></div>
      ${fallbackCardHtml}
      <img
        src="${escapeAttr(first.url)}"
        ${first.srcset ? `srcset="${escapeAttr(first.srcset)}" sizes="${escapeAttr(sizes)}"` : ''}
        alt="${escapeAttr(title)}"
        width="342"
        height="513"
        ${loadingAttrs}
        decoding="async"
        class="poster-img${backdropCls}"
        data-fallback-step="0"
        data-sizes="${escapeAttr(sizes)}"
        data-attempted-urls="${initAttemptedAttr}"
        data-fallback-steps="${stepsAttr}"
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
  window.buildPosterSteps = buildPosterSteps;
  window.buildPosterChain = buildPosterChain;
  window.buildBackdropChain = buildBackdropChain;
  window.getDeterministicPosterPalette = getDeterministicPalette;
  window.handlePosterFallback = handlePosterFallback;
  window.handlePosterLoad = handlePosterLoad;
  window.renderPoster = renderPoster;
  window.resolveBackdropUrl = resolveBackdropUrl;
  window.runViewTransition = runViewTransition;
  window.__cpBrokenPosterMovieIds = brokenMovieIds;
  window.__cpVerifiedLoadedMovieIds = verifiedLoadedMovieIds;
})();
