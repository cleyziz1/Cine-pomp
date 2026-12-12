/*
 * Portal "O que vamos assistir hoje?" — vitrines animadas dos cards.
 *  - Filmes: crossfade com cenas (backdrops) ou capas dos filmes do catálogo.
 *  - Lives: carrossel das logos Twitch / Kick / YouTube.
 * Só front-end: lê o catálogo que o app.js já carrega (evento `pompeia:catalog`).
 * Pausa quando o portal não está visível ou a aba está oculta.
 */
(() => {
  'use strict';

  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FILM_INTERVAL = reduceMotion ? 7000 : 4600;
  const LIVE_INTERVAL = reduceMotion ? 6000 : 3200;
  const MAX_FILMS = 30;

  const portalVisible = () =>
    document.body.classList.contains('portal-active') && document.visibilityState !== 'hidden';

  const tmdbSize = (url, size) => {
    const m = String(url || '').trim().match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    return m ? `${m[1]}${size}${m[3]}` : String(url || '').trim();
  };

  const usable = (url) => {
    const u = String(url || '').trim();
    return !!u && !u.includes('placehold.co') && !u.startsWith('data:') && u !== '/assets/poster-placeholder.svg';
  };

  /* ---------------------------- Filmes ---------------------------- */
  const filmsHost = document.getElementById('portalFilmsShowcase');
  const films = { list: [], idx: -1, front: 0, timer: null, busy: false };

  function filmCandidates(m) {
    const out = [];
    const backdrop = [m.backdrop, m.backdropUrl, m.backdropLocal].find(usable);
    if (backdrop) out.push({ src: tmdbSize(backdrop, 'w780'), kind: 'scene' });
    const poster = [m.posterLocal, m.poster, m.posterUrl].find(usable);
    if (poster) out.push({ src: tmdbSize(poster, 'w500'), kind: 'poster' });
    if (usable(m.posterFallbackUrl)) out.push({ src: m.posterFallbackUrl, kind: 'poster' });
    return out;
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function loadFirst(cands) {
    return new Promise((resolve) => {
      let i = 0;
      const next = () => {
        if (i >= cands.length) return resolve(null);
        const c = cands[i++];
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => resolve(c);
        img.onerror = next;
        img.src = c.src;
      };
      next();
    });
  }

  async function showFilm(step = 1) {
    if (!filmsHost || films.busy || films.list.length === 0) return;
    films.busy = true;
    try {
      for (let tries = 0; tries < films.list.length; tries++) {
        films.idx = (films.idx + step + films.list.length) % films.list.length;
        const movie = films.list[films.idx];
        const pick = await loadFirst(filmCandidates(movie));
        if (!pick) continue;
        const layers = filmsHost.querySelectorAll('.portal-films-layer');
        const back = layers[1 - films.front];
        const front = layers[films.front];
        back.className = `portal-films-layer kind-${pick.kind}`;
        back.style.setProperty('--img', `url("${pick.src.replace(/"/g, '%22')}")`);
        // força reflow para reiniciar a animação Ken Burns
        void back.offsetWidth;
        back.classList.add('is-visible');
        front.classList.remove('is-visible');
        films.front = 1 - films.front;
        const title = filmsHost.querySelector('.portal-films-caption-title');
        if (title) title.textContent = movie.title || '';
        filmsHost.classList.add('is-ready');
        break;
      }
    } finally {
      films.busy = false;
    }
  }

  function setFilms(list) {
    if (!filmsHost || !Array.isArray(list)) return;
    const pool = list.filter((m) => m && m.id && m.status !== 'unavailable' && filmCandidates(m).length);
    if (!pool.length) return;
    // Prioriza filmes com cena (backdrop); capas entram depois.
    const scenes = shuffle(pool.filter((m) => [m.backdrop, m.backdropUrl, m.backdropLocal].some(usable)));
    const posters = shuffle(pool.filter((m) => !scenes.includes(m)));
    const hadList = films.list.length > 0;
    films.list = scenes.concat(posters).slice(0, MAX_FILMS);
    if (!hadList) {
      films.idx = -1;
      showFilm(1);
    }
    if (!films.timer) {
      films.timer = setInterval(() => { if (portalVisible()) showFilm(1); }, FILM_INTERVAL);
    }
  }

  window.addEventListener('pompeia:catalog', (e) => setFilms(e.detail));
  if (Array.isArray(window.__pompeiaCatalogMovies)) setFilms(window.__pompeiaCatalogMovies);

  // O app só carrega o catálogo ao entrar em Filmes; no portal buscamos aqui.
  // 1) cópia local da última visita (instantâneo); 2) catálogo do servidor.
  if (filmsHost) {
    try {
      const cached = JSON.parse(localStorage.getItem('cine_pompeia_drive_movies_v2') || 'null');
      if (Array.isArray(cached) && cached.length) setFilms(cached);
    } catch (_) {}
    const fetchCatalog = async () => {
      if (Array.isArray(window.__pompeiaCatalogMovies)) return;
      const tryUrl = async (url) => {
        try {
          const res = await fetch(url, { cache: 'no-cache' });
          if (!res.ok) return null;
          const data = await res.json();
          return Array.isArray(data?.movies) ? data.movies : null;
        } catch (_) {
          return null;
        }
      };
      const fromPrefetch = async () => {
        try {
          const text = window.__cpCatalogPrefetch ? await window.__cpCatalogPrefetch : null;
          const data = text ? JSON.parse(text) : null;
          return Array.isArray(data?.movies) ? data.movies : null;
        } catch (_) {
          return null;
        }
      };
      const movies =
        (await fromPrefetch()) ||
        (await tryUrl('/api/drive/catalog?category=all&query=&layout=ids')) ||
        (await tryUrl('/drive_catalog.json'));
      if (movies && !Array.isArray(window.__pompeiaCatalogMovies)) setFilms(movies);
    };
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 400));
    idle(() => fetchCatalog(), { timeout: 600 });
  }

  /* ---------------------------- Lives ---------------------------- */
  const liveHost = document.getElementById('portalLiveCarousel');
  if (liveHost) {
    const slides = Array.from(liveHost.querySelectorAll('.portal-live-slide'));
    const dots = Array.from(liveHost.querySelectorAll('.portal-live-dots span'));
    let cur = 0;
    const paint = () => {
      const n = slides.length;
      slides.forEach((el, i) => {
        el.classList.toggle('is-active', i === cur);
        el.classList.toggle('is-prev', i === (cur - 1 + n) % n);
        el.classList.toggle('is-next', i === (cur + 1) % n);
      });
      dots.forEach((d, i) => d.classList.toggle('is-active', i === cur));
      liveHost.dataset.platform = slides[cur].dataset.platform || '';
    };
    paint();
    if (slides.length > 1) {
      setInterval(() => {
        if (!portalVisible()) return;
        cur = (cur + 1) % slides.length;
        paint();
      }, LIVE_INTERVAL);
    }
  }
})();
