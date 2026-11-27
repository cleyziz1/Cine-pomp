const CARD_SELECTOR = '.stream-card, .movie-card';
const TRAILER_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const HOVER_INTENT_MS = 400;
const FOCUS_INTENT_MS = 520;
const LONG_PRESS_MS = 420;
const PLAYER_HOST = 'https://www.youtube-nocookie.com';

const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let apiPromise = null;
let active = null;
let player = null;
let surface = null;
let dialog = null;
let intentTimer = null;
let intentCard = null;
let failureTimer = null;
let fallbackPlayTimer = null;
let stillTimers = [];
let closingDialog = false;
let generation = 0;

let touchPressTimer = null;
let touchStartCoords = null;
let touchPressedCard = null;
let suppressClickUntil = 0;

function getTrailerKey(card) {
  if (!card) return null;
  const raw = card.dataset.trailerKey || card.dataset.trailerId || '';
  return TRAILER_ID_RE.test(raw) ? raw : null;
}

function allowedPreview() {
  return (
    /^(?:\/|\/filmes(?:\/.*)?|\/v2\/?(?:filmes)?)$/.test(location.pathname) &&
    !new URLSearchParams(location.search).has('room') &&
    !document.hidden &&
    !document.querySelector(
      '#cinemaRoomView:not(.hidden), #wtRoomStage:not(.hidden), #movieDetailModal:not(.hidden), [data-trailer-suspend="true"]'
    ) &&
    ![...document.querySelectorAll('video')].some((video) => video.clientWidth && video.clientHeight)
  );
}

function isNetworkConstrained() {
  const conn = navigator.connection;
  return Boolean(conn?.saveData || ['slow-2g', '2g', '3g'].includes(conn?.effectiveType));
}

function autoVideoAllowed() {
  return !reducedMotion.matches && !isNetworkConstrained();
}

function ensurePreconnect() {
  for (const href of [PLAYER_HOST, 'https://i.ytimg.com']) {
    if ([...document.querySelectorAll('link[rel="preconnect"]')].some((l) => l.href.startsWith(href))) continue;
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = href;
    link.crossOrigin = 'anonymous';
    document.head.append(link);
  }
}

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  ensurePreconnect();
  apiPromise = new Promise((resolve, reject) => {
    const scriptUrl = 'https://www.youtube.com/iframe_api';
    let script = [...document.scripts].find((item) => item.src === scriptUrl);
    if (!script) {
      script = document.createElement('script');
      script.async = true;
      script.src = scriptUrl;
      document.head.append(script);
    }
    const start = Date.now();
    const timer = setInterval(() => {
      if (window.YT?.Player) {
        clearInterval(timer);
        resolve(window.YT);
      } else if (Date.now() - start > 3800) {
        clearInterval(timer);
        reject(new Error('iframe_api_timeout'));
      }
    }, 30);
  }).catch((err) => {
    apiPromise = null;
    throw err;
  });
  return apiPromise;
}

function decorate(root) {
  if (!root) return;
  const cards = [
    ...(root.matches?.(CARD_SELECTOR) ? [root] : []),
    ...(root.querySelectorAll?.(CARD_SELECTOR) || [])
  ];
  for (const card of cards) {
    if (card.dataset.trailerDecorated === '1') continue;
    card.dataset.trailerDecorated = '1';
    const poster = card.querySelector('.stream-card-poster, .poster-box') || card;
    let slot = poster.querySelector('.trailer-slot');
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'trailer-slot';
      slot.setAttribute('aria-hidden', 'true');
      poster.append(slot);
    }
    const key = getTrailerKey(card);
    if (key && !poster.querySelector('.trailer-actions')) {
      const actions = document.createElement('div');
      actions.className = 'trailer-actions';
      const watch = document.createElement('button');
      watch.type = 'button';
      watch.textContent = '▶ Prévia';
      watch.dataset.trailerWatch = '';
      watch.setAttribute(
        'aria-label',
        `Prévia — Ver trailer de ${card.dataset.trailerTitle || 'filme'}`
      );
      actions.append(watch);
      poster.append(actions);
    }
    if (!card.hasAttribute('tabindex')) card.tabIndex = 0;
  }
}

function cancelIntent(card) {
  if (card && card !== intentCard) return;
  clearTimeout(intentTimer);
  intentTimer = null;
  intentCard = null;
}

function cancelTouchPress() {
  clearTimeout(touchPressTimer);
  touchPressTimer = null;
  touchStartCoords = null;
  touchPressedCard = null;
}

function resolveCardBackdropUrl(card) {
  const attrUrl = (card.dataset.backdrop || '').trim();
  if (attrUrl && !attrUrl.includes('poster-placeholder.svg')) return attrUrl;
  const img = card.querySelector('img.poster-img, img');
  const currentSrc = img?.currentSrc || img?.getAttribute('src') || '';
  if (currentSrc && !currentSrc.includes('poster-placeholder.svg')) return currentSrc;
  return '';
}

function mountKenBurnsLayer(card, token) {
  const poster = card.querySelector('.stream-card-poster, .poster-box') || card;
  let slot = poster.querySelector('.trailer-slot');
  if (!slot) {
    slot = document.createElement('div');
    slot.className = 'trailer-slot';
    slot.setAttribute('aria-hidden', 'true');
    poster.append(slot);
  }
  slot.replaceChildren();
  const bgUrl = resolveCardBackdropUrl(card);
  if (!bgUrl) return slot;

  const kb = document.createElement('img');
  kb.className = 'trailer-kenburns-img';
  kb.alt = '';
  kb.decoding = 'async';
  kb.src = bgUrl;
  const reveal = () => {
    if (active?.token !== token) return;
    kb.classList.add('is-ready');
    card.classList.add('trailer-kenburns-active');
  };
  if (kb.complete && kb.naturalWidth > 0) {
    reveal();
  } else {
    kb.addEventListener('load', reveal, { once: true });
  }
  slot.append(kb);
  return slot;
}

function buildNoCookieEmbedUrl(videoId, mode) {
  const url = new URL(`${PLAYER_HOST}/embed/${videoId}`);
  const isManual = mode === 'manual';
  const params = new URLSearchParams({
    autoplay: '1',
    mute: isManual ? '0' : '1',
    controls: isManual ? '1' : '0',
    loop: '1',
    playlist: videoId,
    playsinline: '1',
    modestbranding: '1',
    rel: '0',
    iv_load_policy: '3',
    disablekb: isManual ? '0' : '1',
    fs: isManual ? '1' : '0',
    enablejsapi: '1',
    origin: location.origin
  });
  url.search = params.toString();
  return url.href;
}

function unmountIframeAndPlayer() {
  clearTimeout(failureTimer);
  clearTimeout(fallbackPlayTimer);
  failureTimer = null;
  fallbackPlayTimer = null;
  try {
    player?.mute?.();
    player?.stopVideo?.();
    player?.destroy?.();
  } catch {
    /* ignore YT destroy race */
  }
  player = null;
  surface?.remove();
  surface = null;
}

function clearStillTimers() {
  for (const t of stillTimers) clearTimeout(t);
  stillTimers = [];
}

function stop() {
  cancelIntent();
  cancelTouchPress();
  const prev = active;
  active = null;
  if (prev?.card) {
    visibleObserver.unobserve(prev.card);
    prev.card.classList.remove(
      'trailer-playing',
      'trailer-fallback',
      'trailer-audible',
      'trailer-kenburns-active'
    );
    prev.card.querySelector('.trailer-slot')?.replaceChildren();
  }
  generation++;
  clearStillTimers();
  unmountIframeAndPlayer();
  if (dialog) {
    closingDialog = true;
    try {
      dialog.close();
    } catch {}
    dialog.remove();
    dialog = null;
    closingDialog = false;
    prev?.card?.querySelector('[data-trailer-watch]')?.focus({ preventScroll: true });
  }
}

function reportBadTrailer(card) {
  const movieId = card.dataset.trailerMovieId || card.dataset.id;
  if (!movieId) return;
  const endpoint =
    window.__CINE_ENV__?.useSameOriginProxy === false ? window.__CINE_ENV__.backendOrigin : '';
  void fetch(`${endpoint || ''}/api/trailers/report-bad`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ movieId }),
    keepalive: true
  }).catch(() => {});
}

function fallbackToKenBurns(card, token, shouldReport = false) {
  if (active?.token !== token || active.fallback) return;
  clearTimeout(failureTimer);
  clearTimeout(fallbackPlayTimer);

  // Try alternative trailer keys before falling back to Ken Burns
  if (active.alternatives?.length > 0) {
    const nextVideoId = active.alternatives.shift();
    active.videoId = nextVideoId;
    if (player?.loadVideoById) {
      failureTimer = setTimeout(() => fallbackToKenBurns(card, token, true), 3800);
      player.loadVideoById({ videoId: nextVideoId });
      return;
    }
    const iframe = surface?.querySelector('iframe');
    if (iframe) {
      failureTimer = setTimeout(() => fallbackToKenBurns(card, token, true), 3800);
      iframe.src = buildNoCookieEmbedUrl(nextVideoId, active.mode);
      return;
    }
  }

  unmountIframeAndPlayer();
  card.classList.remove('trailer-playing');
  if (shouldReport) reportBadTrailer(card);

  if (active.mode === 'manual') {
    stop();
    return;
  }

  active.fallback = true;
  card.classList.add('trailer-fallback', 'trailer-kenburns-active');

  const slot = card.querySelector('.trailer-slot');
  if (!slot) return;
  // Ensure Ken Burns image remains mounted; if card had no backdrop, cycle YouTube stills gracefully
  if (!slot.querySelector('.trailer-kenburns-img') && getTrailerKey(card)) {
    const key = getTrailerKey(card);
    const images = [1, 2, 3].map((idx) => {
      const image = document.createElement('img');
      image.className = 'trailer-still-img';
      image.alt = '';
      image.decoding = 'async';
      image.src = `https://i.ytimg.com/vi/${key}/${idx}.jpg`;
      slot.append(image);
      return image;
    });
    images[0].classList.add('trailer-still-active');
    for (let idx = 1; idx < images.length; idx++) {
      stillTimers.push(
        setTimeout(() => {
          if (active?.token !== token) return;
          images[idx - 1].classList.remove('trailer-still-active');
          images[idx].classList.add('trailer-still-active');
        }, idx * 1300)
      );
    }
  }
}

function makeSurface(card, mode) {
  const container = document.createElement('div');
  container.className = 'trailer-surface';
  if (mode === 'manual') {
    dialog = document.createElement('dialog');
    dialog.className = 'trailer-dialog';
    dialog.setAttribute('aria-label', `Trailer de ${card.dataset.trailerTitle || 'filme'}`);
    const header = document.createElement('div');
    header.className = 'trailer-dialog-header';
    const title = document.createElement('strong');
    title.className = 'trailer-dialog-title';
    title.textContent = card.dataset.trailerTitle || 'Prévia do Filme';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '✕ Fechar';
    close.addEventListener('click', () => stop());
    header.append(title, close);
    dialog.append(header, container);
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      stop();
    });
    dialog.addEventListener('close', () => {
      if (!closingDialog) stop();
    });
    dialog.addEventListener('click', (ev) => {
      if (ev.target === dialog) stop();
    });
    document.body.append(dialog);
    dialog.showModal();
  } else {
    const sound = document.createElement('button');
    sound.type = 'button';
    sound.dataset.trailerSound = '';
    sound.textContent = '🔇 Som';
    sound.setAttribute('aria-label', 'Ativar som do trailer');
    sound.setAttribute('aria-pressed', 'false');
    container.append(sound);
    const slot = card.querySelector('.trailer-slot') || card.querySelector('.stream-card-poster, .poster-box') || card;
    slot.append(container);
  }
  return container;
}

function markTrailerPlaying(card, token) {
  if (active?.token !== token || active.fallback) return;
  clearTimeout(failureTimer);
  clearTimeout(fallbackPlayTimer);
  card.classList.add('trailer-playing');
  surface?.classList.add('trailer-on');
}

async function start(card, mode) {
  if (!card || !card.isConnected) return;
  if (!allowedPreview()) return;
  if (active?.card === card && active.mode === mode) return;

  const trailerKey = getTrailerKey(card);
  if (mode === 'manual' && !trailerKey) return;

  stop();
  const token = ++generation;
  const alternatives = (card.dataset.trailerAlternatives || '')
    .split(',')
    .filter((id) => TRAILER_ID_RE.test(id) && id !== trailerKey)
    .slice(0, 2);

  active = {
    card,
    mode,
    token,
    videoId: trailerKey,
    alternatives,
    fallback: false
  };
  visibleObserver.observe(card);

  // Step 1: Immediately show Ken Burns animated backdrop/poster (never show a black frame)
  if (mode !== 'manual') {
    mountKenBurnsLayer(card, token);
  }

  // Step 2: If no trailer_key or constrained connection / reduced motion in auto mode, stay on Ken Burns cleanly
  if (!trailerKey || (mode === 'auto' && !autoVideoAllowed())) {
    if (!trailerKey) active.fallback = true;
    return;
  }

  // Step 3: Mount youtube-nocookie iframe and fade over Ken Burns only once video plays
  ensurePreconnect();
  surface = makeSurface(card, mode);
  const iframe = document.createElement('iframe');
  iframe.src = buildNoCookieEmbedUrl(trailerKey, mode);
  iframe.title = `Trailer de ${card.dataset.trailerTitle || 'filme'}`;
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.allowFullscreen = mode === 'manual';
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.tabIndex = mode === 'auto' ? -1 : 0;
  surface.prepend(iframe);

  if (mode === 'auto') {
    failureTimer = setTimeout(() => fallbackToKenBurns(card, token, true), 4200);
  }

  try {
    const YT = await loadYouTubeApi();
    if (active?.token !== token || active.fallback || !iframe.isConnected) return;
    player = new YT.Player(iframe, {
      events: {
        onReady: (ev) => {
          if (active?.token !== token || active.fallback) return;
          try {
            if (mode === 'auto') ev.target.mute();
            else ev.target.unMute();
            ev.target.playVideo?.();
          } catch {}
        },
        onError: (ev) => {
          if (active?.token === token && [2, 5, 100, 101, 150, 153].includes(ev.data)) {
            fallbackToKenBurns(card, token, true);
          }
        },
        onStateChange: (ev) => {
          if (active?.token !== token || active.fallback) return;
          if (ev.data === 1) {
            markTrailerPlaying(card, token);
          } else if (ev.data === 0 && mode === 'auto') {
            try {
              player?.seekTo?.(0, true);
              player?.playVideo?.();
            } catch {}
          }
        }
      }
    });
  } catch {
    // If YT JS API is blocked by privacy extension, still allow native nocookie embed to fade in on load
    if (active?.token === token && !active.fallback) {
      iframe.addEventListener(
        'load',
        () => {
          fallbackPlayTimer = setTimeout(() => markTrailerPlaying(card, token), 320);
        },
        { once: true }
      );
    }
  }
}

const visibleObserver = new IntersectionObserver(
  (entries) => {
    if (
      active &&
      active.mode !== 'manual' &&
      entries.some((entry) => entry.target === active.card && !entry.isIntersecting)
    ) {
      stop();
    }
  },
  { threshold: 0.2 }
);

function schedule(card, delayMs) {
  if (!card || intentCard === card || !allowedPreview()) return;
  if (reducedMotion.matches && !getTrailerKey(card)) return;
  cancelIntent();
  intentCard = card;
  intentTimer = setTimeout(() => {
    cancelIntent();
    if (card.isConnected) void start(card, 'auto');
  }, delayMs);
}

// Desktop mouse hover intent (~400ms): CSS lifts card in 0ms; trailer mounts after 400ms
document.addEventListener('pointerover', (event) => {
  if (event.pointerType !== 'mouse' || !finePointer.matches) return;
  const card = event.target.closest?.(CARD_SELECTOR);
  if (card && !card.contains(event.relatedTarget)) {
    schedule(card, HOVER_INTENT_MS);
  }
});

document.addEventListener('pointerout', (event) => {
  if (event.pointerType !== 'mouse') return;
  const card = event.target.closest?.(CARD_SELECTOR);
  if (card && !card.contains(event.relatedTarget)) {
    cancelIntent(card);
    if (active?.card === card && active.mode === 'auto') {
      stop();
    }
  }
});

// Mobile touch long-press (~420ms) for inline card preview without blocking scroll
document.addEventListener(
  'pointerdown',
  (event) => {
    if (event.pointerType !== 'touch') return;
    if (event.target.closest?.('button, a, input')) return;
    const card = event.target.closest?.(CARD_SELECTOR);
    if (active && active.mode === 'auto' && active.card !== card) {
      stop();
    }
    if (!card || !allowedPreview()) return;
    cancelTouchPress();
    touchPressedCard = card;
    touchStartCoords = { x: event.clientX, y: event.clientY };
    touchPressTimer = setTimeout(() => {
      if (!touchPressedCard?.isConnected) return;
      suppressClickUntil = Date.now() + 900;
      try {
        navigator.vibrate?.(12);
      } catch {}
      void start(touchPressedCard, 'auto');
      cancelTouchPress();
    }, LONG_PRESS_MS);
  },
  { passive: true }
);

document.addEventListener(
  'pointermove',
  (event) => {
    if (!touchStartCoords || event.pointerType !== 'touch') return;
    const dx = Math.abs(event.clientX - touchStartCoords.x);
    const dy = Math.abs(event.clientY - touchStartCoords.y);
    if (dx > 10 || dy > 10) {
      cancelTouchPress();
    }
  },
  { passive: true }
);

document.addEventListener('pointerup', cancelTouchPress, { passive: true });
document.addEventListener('pointercancel', cancelTouchPress, { passive: true });

document.addEventListener('focusin', (event) => {
  const card = event.target.closest?.(CARD_SELECTOR);
  if (card && event.target === card && event.target.matches(':focus-visible')) {
    schedule(card, FOCUS_INTENT_MS);
  }
});

document.addEventListener('focusout', (event) => {
  const card = event.target.closest?.(CARD_SELECTOR);
  if (card && !card.contains(event.relatedTarget)) {
    cancelIntent(card);
    if (active?.mode === 'auto' && active.card === card) {
      stop();
    }
  }
});

document.addEventListener(
  'click',
  (event) => {
    if (Date.now() < suppressClickUntil && !event.target.closest?.('[data-trailer-sound],[data-trailer-watch]')) {
      event.preventDefault();
      event.stopPropagation();
      suppressClickUntil = 0;
      return;
    }
    const target = event.target.closest?.('[data-trailer-watch],[data-trailer-sound]');
    if (!target) return;
    const card =
      target.closest(CARD_SELECTOR) ||
      (target.hasAttribute('data-trailer-sound') ? active?.card : null);
    if (!card) return;
    event.preventDefault();
    event.stopPropagation();

    if (target.hasAttribute('data-trailer-watch')) {
      void start(card, 'manual');
    } else if (active?.card === card && player?.isMuted) {
      const wasMuted = player.isMuted();
      if (wasMuted) player.unMute();
      else player.mute();
      target.textContent = wasMuted ? '🔊 Som' : '🔇 Som';
      target.setAttribute('aria-pressed', String(wasMuted));
    }
  },
  true
);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && active?.mode === 'auto') stop();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop();
});
window.addEventListener('popstate', stop);
window.addEventListener('pagehide', stop);
document.addEventListener(
  'play',
  (event) => {
    if (event.target instanceof HTMLVideoElement) stop();
  },
  true
);
reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches && active?.mode === 'auto') stop();
});

new MutationObserver((records) => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType === 1) decorate(node);
    }
  }
  if (active && (!active.card.isConnected || !allowedPreview())) stop();
}).observe(document.body, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['class', 'hidden', 'data-trailer-suspend']
});

if (!document.querySelector('link[href*="/ui/trailer-preview.css"]')) {
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/ui/trailer-preview.css?v=9.0.0';
  document.head.append(stylesheet);
}

window.__cpStopCardTrailer = stop;
decorate(document);
