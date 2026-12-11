/*
 * Cine Pompeia — camada de animações (front-end apenas).
 *
 * Usa GSAP + ScrollTrigger (https://gsap.com) e Lenis
 * (https://github.com/darkroomengineering/lenis), servidos de /vendor.
 * Não altera dados, rotas nem regras do app: só anima o que app.js já
 * desenha. Se as bibliotecas não carregarem, ou se o sistema pedir menos
 * movimento, window.CineMotion.enabled fica false e o site segue como antes.
 */
(function () {
  'use strict';

  const disabled = { enabled: false };
  const reduceMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const gsap = window.gsap;
  if (reduceMotion || !gsap) {
    window.CineMotion = disabled;
    return;
  }

  const ScrollTrigger = window.ScrollTrigger;
  if (ScrollTrigger) gsap.registerPlugin(ScrollTrigger);

  const root = document.documentElement;
  root.classList.add('cine-motion');

  const finePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const desktopSpotlight = window.matchMedia('(min-width: 1100px)');

  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  const homeView = $('#streamingHomeView');
  const heroBanner = $('#heroBanner');
  const heroContent = $('#heroContent');
  const heroMedia = $('#heroBackdropMedia');

  // ---------------------------------------------------------------------------
  // 1. Rolagem suave (Lenis) — só no catálogo; modais, fileiras e salas rolam
  //    nativamente.
  // ---------------------------------------------------------------------------
  // O Lenis só existe enquanto o catálogo está visível. Fora dele (Assistir
  // Junto, sala de cinema, portal) a instância é destruída: um Lenis apenas
  // "parado" deixa <html class="lenis-stopped"> com overflow: clip e a página
  // fica sem barra de rolagem e sem rolar (nem com a roda nem com o clique do meio).
  let lenis = null;
  const lenisAvailable = typeof window.Lenis === 'function';

  function createLenis() {
    if (lenis || !lenisAvailable) return lenis;
    try {
      lenis = new window.Lenis({
        duration: 1.15,
        easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
        allowNestedScroll: true,
        prevent: (node) =>
          Boolean(
            node &&
              typeof node.closest === 'function' &&
              node.closest('.modal-backdrop, .row-track, #cinemaRoomView, #watchTogetherView, [data-lenis-prevent]')
          )
      });
      if (ScrollTrigger) lenis.on('scroll', ScrollTrigger.update);
    } catch (err) {
      lenis = null;
    }
    return lenis;
  }

  function destroyLenis() {
    if (!lenis) return;
    try {
      lenis.destroy();
    } catch (err) {
      /* ignora */
    }
    lenis = null;
    document.documentElement.classList.forEach((cls) => {
      if (cls === 'lenis' || cls.startsWith('lenis-')) document.documentElement.classList.remove(cls);
    });
  }

  if (lenisAvailable) {
    gsap.ticker.add((time) => {
      if (lenis) lenis.raf(time * 1000);
    });
    gsap.ticker.lagSmoothing(0);
  }

  function homeVisible() {
    return Boolean(homeView && !homeView.classList.contains('hidden'));
  }

  function anyModalOpen() {
    return $$('.modal-backdrop').some((m) => !m.classList.contains('hidden'));
  }

  function syncLenis() {
    if (!lenisAvailable) return;
    if (!homeVisible()) {
      destroyLenis();
      return;
    }
    if (!createLenis()) return;
    if (anyModalOpen()) lenis.stop();
    else lenis.start();
  }

  // Barra de progresso de rolagem no topo do catálogo.
  const progressBar = document.createElement('div');
  progressBar.className = 'cm-scroll-progress';
  progressBar.setAttribute('aria-hidden', 'true');
  document.body.appendChild(progressBar);
  const setProgress = gsap.quickSetter(progressBar, 'scaleX');
  function updateProgress() {
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    setProgress(homeVisible() ? clamp(window.scrollY / max, 0, 1) : 0);
  }
  window.addEventListener('scroll', updateProgress, { passive: true });

  // ---------------------------------------------------------------------------
  // 2. Carrossel de destaque
  // ---------------------------------------------------------------------------
  const spotlight = document.createElement('button');
  spotlight.type = 'button';
  spotlight.className = 'cm-spotlight';
  spotlight.setAttribute('aria-label', 'Ver detalhes do filme em destaque');
  spotlight.innerHTML = '<span class="cm-spotlight-card"><img alt="" decoding="async" /><span class="cm-spotlight-shine"></span></span>';
  const spotlightCard = spotlight.firstElementChild;
  const spotlightImg = spotlightCard.querySelector('img');
  spotlightImg.addEventListener('error', () => spotlight.classList.add('is-empty'));
  spotlightImg.addEventListener('load', () => spotlight.classList.remove('is-empty'));
  spotlight.addEventListener('click', () => {
    const btn = $('#heroDetailsBtn');
    if (btn) btn.click();
  });

  const streak = document.createElement('div');
  streak.className = 'cm-hero-streak';
  streak.setAttribute('aria-hidden', 'true');

  if (heroBanner) {
    const content = $('#heroContent', heroBanner);
    heroBanner.insertBefore(spotlight, content ? content.nextSibling : null);
    heroBanner.appendChild(streak);
  }

  function posterUrlFor(movie) {
    if (!movie) return '';
    const raw = [movie.posterLocal, movie.poster, movie.posterUrl].find(
      (u) => typeof u === 'string' && u.trim() && !u.includes('placehold.co') && !u.includes('poster-placeholder')
    );
    if (!raw) return '';
    const m = raw.trim().match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    return m ? `${m[1]}w500${m[3]}` : raw.trim();
  }

  let kenBurnsTween = null;
  function startKenBurns(layer, direction) {
    if (kenBurnsTween) kenBurnsTween.kill();
    kenBurnsTween = null;
    if (!layer || layer.classList.contains('is-poster-fallback')) return;
    const bg = layer.querySelector('.hero-slide-bg');
    if (!bg) return;
    kenBurnsTween = gsap.fromTo(
      bg,
      { scale: 1.02, xPercent: 0 },
      { scale: 1.12, xPercent: direction < 0 ? 1.6 : -1.6, duration: 11, ease: 'none' }
    );
  }

  function splitTitle(el) {
    if (!el) return [];
    const text = el.textContent || '';
    el.setAttribute('aria-label', text);
    el.innerHTML = text
      .split(/(\s+)/)
      .map((part) =>
        /^\s+$/.test(part) || !part
          ? part
          : `<span class="cm-word" aria-hidden="true"><span class="cm-word-inner">${part
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')}</span></span>`
      )
      .join('');
    return $$('.cm-word-inner', el);
  }

  function heroTextParts() {
    if (!heroContent) return {};
    return {
      badges: $$('.hero-badges > :not(.hidden)', heroContent),
      title: $('.hero-title', heroContent),
      overview: $('.hero-overview', heroContent),
      buttons: $$('.hero-buttons > :not(.hidden)', heroContent)
    };
  }

  let heroTextTl = null;
  function animateHeroTextIn(direction = 1, delay = 0) {
    const { badges, title, overview, buttons } = heroTextParts();
    const words = splitTitle(title);
    if (heroTextTl) heroTextTl.kill();
    // Reabre os blocos que a saída escondeu; os filhos animam a seguir.
    if (title) {
      gsap.set(title, { autoAlpha: 1, x: 0, y: 0 });
      title.classList.add('cm-splitting');
    }
    // Sem a máscara depois da entrada, para a sombra do título não ficar recortada.
    heroTextTl = gsap.timeline({ delay, onComplete: () => title && title.classList.remove('cm-splitting') });
    heroTextTl
      .fromTo(
        badges || [],
        { autoAlpha: 0, y: 14, scale: 0.9 },
        { autoAlpha: 1, y: 0, scale: 1, duration: 0.5, ease: 'back.out(2)', stagger: 0.05 }
      )
      .fromTo(
        words,
        { yPercent: 115, rotate: 5 * direction, autoAlpha: 0 },
        { yPercent: 0, rotate: 0, autoAlpha: 1, duration: 0.85, ease: 'expo.out', stagger: 0.055 },
        0.05
      )
      .fromTo(
        overview || [],
        { autoAlpha: 0, y: 18, filter: 'blur(6px)' },
        { autoAlpha: 1, y: 0, filter: 'blur(0px)', duration: 0.7, ease: 'power3.out', clearProps: 'filter' },
        0.2
      )
      .fromTo(
        buttons || [],
        { autoAlpha: 0, y: 22 },
        { autoAlpha: 1, y: 0, duration: 0.6, ease: 'power3.out', stagger: 0.08 },
        0.3
      );
    return heroTextTl;
  }

  let heroTextOutTween = null;
  function animateHeroTextOut(direction, user, then) {
    const { badges, title, overview, buttons } = heroTextParts();
    const targets = [...(badges || []), title, overview, ...(buttons || [])].filter(Boolean);
    if (heroTextTl) heroTextTl.kill();
    if (heroTextOutTween) heroTextOutTween.kill();
    heroTextOutTween = gsap.to(targets, {
      autoAlpha: 0,
      x: user ? -36 * direction : 0,
      y: user ? 0 : -10,
      duration: user ? 0.28 : 0.35,
      ease: 'power2.in',
      stagger: 0.025,
      onComplete: () => {
        gsap.set(targets, { x: 0, y: 0 });
        if (typeof then === 'function') then();
      }
    });
    return heroTextOutTween;
  }

  let spotlightTl = null;
  function swapSpotlight(movie, direction, first) {
    const url = posterUrlFor(movie);
    const show = desktopSpotlight.matches && Boolean(url);
    spotlight.classList.toggle('is-hidden', !show);
    if (!show) return;
    if (spotlightTl) spotlightTl.kill();
    const setImg = () => {
      spotlight.classList.remove('is-empty');
      if (spotlightImg.getAttribute('src') !== url) spotlightImg.src = url;
    };
    if (first) {
      setImg();
      spotlightTl = gsap.fromTo(
        spotlightCard,
        { autoAlpha: 0, rotateY: -28, xPercent: 18, z: -120 },
        { autoAlpha: 1, rotateY: 0, xPercent: 0, z: 0, duration: 1.1, ease: 'expo.out', delay: 0.25 }
      );
      return;
    }
    spotlightTl = gsap
      .timeline()
      .to(spotlightCard, {
        autoAlpha: 0,
        rotateY: 38 * -direction,
        xPercent: -45 * direction,
        z: -160,
        duration: 0.38,
        ease: 'power2.in'
      })
      .add(setImg)
      .fromTo(
        spotlightCard,
        { autoAlpha: 0, rotateY: -42 * -direction, xPercent: 60 * direction, z: -200 },
        { autoAlpha: 1, rotateY: 0, xPercent: 0, z: 0, duration: 1.0, ease: 'expo.out' }
      )
      .fromTo(
        $('.cm-spotlight-shine', spotlightCard),
        { xPercent: -130 * direction },
        { xPercent: 130 * direction, duration: 0.9, ease: 'power2.inOut' },
        '-=0.75'
      );
  }

  let heroLayerTl = null;
  let heroIntroDone = false;

  /**
   * Chamado por showHeroSlide (app.js) quando o destaque muda.
   * cause: 'auto' (troca sozinha) ou 'user' (seta, bolinha ou gesto).
   */
  function heroChange({ incoming, outgoing, direction = 1, cause = 'auto', movie, applyText, instant = false }) {
    const dir = direction < 0 ? -1 : 1;
    const user = cause === 'user';

    if (instant) {
      if (heroTextOutTween) heroTextOutTween.kill();
      if (typeof applyText === 'function') applyText();
      startKenBurns(incoming, dir);
      swapSpotlight(movie, dir, !heroIntroDone);
      if (!heroIntroDone && homeVisible()) {
        heroIntroDone = true;
        animateHeroTextIn(dir, 0.15);
      } else {
        animateHeroTextIn(dir, 0);
      }
      return;
    }

    if (heroLayerTl) heroLayerTl.progress(1).kill();
    if (kenBurnsTween) kenBurnsTween.pause();

    const inBg = incoming && incoming.querySelector('.hero-slide-bg');
    const outBg = outgoing && outgoing.querySelector('.hero-slide-bg');

    heroLayerTl = gsap.timeline({
      onComplete: () => {
        gsap.set([incoming, outgoing], { clearProps: 'opacity,clipPath,transform,filter' });
        if (outBg) gsap.set(outBg, { clearProps: 'transform' });
        startKenBurns(incoming, dir);
      }
    });

    if (user) {
      // Cortina direcional: o novo filme entra "rasgando" a tela pelo lado da seta,
      // o antigo é empurrado e escurece, e um feixe de luz acompanha a borda.
      const fromClip = dir > 0 ? 'inset(0% 0% 0% 100%)' : 'inset(0% 100% 0% 0%)';
      gsap.set(incoming, { opacity: 1, clipPath: fromClip, zIndex: 2 });
      gsap.set(outgoing, { opacity: 1, zIndex: 1 });
      heroLayerTl
        .to(incoming, { clipPath: 'inset(0% 0% 0% 0%)', duration: 1.05, ease: 'expo.inOut' }, 0)
        .fromTo(inBg, { xPercent: 14 * dir, scale: 1.18 }, { xPercent: 0, scale: 1.02, duration: 1.25, ease: 'expo.inOut' }, 0)
        .to(outgoing, { filter: 'brightness(0.35)', duration: 1.0, ease: 'power2.inOut' }, 0)
        .to(outBg || outgoing, { xPercent: -18 * dir, scale: 1.08, duration: 1.05, ease: 'expo.inOut' }, 0)
        .set(outgoing, { opacity: 0 })
        .fromTo(
          streak,
          { left: dir > 0 ? '100%' : '-12%', autoAlpha: 1 },
          { left: dir > 0 ? '-12%' : '100%', duration: 1.05, ease: 'expo.inOut' },
          0
        )
        .set(streak, { autoAlpha: 0 });
      if (heroMedia) {
        heroLayerTl.fromTo(heroBanner, { '--cm-flash': 0 }, { '--cm-flash': 1, duration: 0.25, yoyo: true, repeat: 1, ease: 'power1.inOut' }, 0.35);
      }
    } else {
      gsap.set(incoming, { opacity: 0, zIndex: 2 });
      gsap.set(outgoing, { opacity: 1, zIndex: 1 });
      heroLayerTl
        .to(incoming, { opacity: 1, duration: 1.4, ease: 'power2.inOut' }, 0)
        .fromTo(inBg, { scale: 1.14 }, { scale: 1.02, duration: 1.6, ease: 'power2.out' }, 0)
        .to(outBg || outgoing, { scale: 1.06, duration: 1.4, ease: 'power2.inOut' }, 0)
        .set(outgoing, { opacity: 0 });
    }

    animateHeroTextOut(dir, user, () => {
      if (typeof applyText === 'function') applyText();
      animateHeroTextIn(dir, user ? 0.05 : 0.1);
    });

    swapSpotlight(movie, dir, false);
  }

  if (heroBanner) {
    // Parallax do mouse no destaque.
    if (finePointer && heroMedia) {
      const mx = gsap.quickTo(heroMedia, 'x', { duration: 1.2, ease: 'power3.out' });
      const my = gsap.quickTo(heroMedia, 'y', { duration: 1.2, ease: 'power3.out' });
      const sry = gsap.quickTo(spotlight, 'rotationY', { duration: 0.9, ease: 'power3.out' });
      const srx = gsap.quickTo(spotlight, 'rotationX', { duration: 0.9, ease: 'power3.out' });
      heroBanner.addEventListener('pointermove', (e) => {
        const r = heroBanner.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width - 0.5;
        const py = (e.clientY - r.top) / r.height - 0.5;
        mx(px * -22);
        my(py * -14);
        sry(px * 14);
        srx(py * -10);
      });
      heroBanner.addEventListener('pointerleave', () => {
        mx(0);
        my(0);
        sry(0);
        srx(0);
      });
    }

    // Ao rolar: fundo desce mais devagar, texto sobe e some, cartaz flutua.
    if (ScrollTrigger) {
      gsap
        .timeline({
          scrollTrigger: { trigger: heroBanner, start: 'top top', end: 'bottom top', scrub: true }
        })
        .to(heroMedia, { yPercent: 22, ease: 'none' }, 0)
        .to(heroContent, { y: -80, autoAlpha: 0.15, ease: 'none' }, 0)
        .to(spotlight, { yPercent: -18, autoAlpha: 0.3, ease: 'none' }, 0);
    }

    desktopSpotlight.addEventListener('change', () => {
      if (!desktopSpotlight.matches) spotlight.classList.add('is-hidden');
    });
  }

  // Botões com leve efeito "ímã".
  function magnetize(el, strength = 0.28) {
    if (!finePointer || !el || el.dataset.cmMagnet) return;
    el.dataset.cmMagnet = '1';
    const qx = gsap.quickTo(el, 'x', { duration: 0.5, ease: 'power3.out' });
    const qy = gsap.quickTo(el, 'y', { duration: 0.5, ease: 'power3.out' });
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      qx((e.clientX - (r.left + r.width / 2)) * strength);
      qy((e.clientY - (r.top + r.height / 2)) * strength);
    });
    el.addEventListener('pointerleave', () => {
      qx(0);
      qy(0);
    });
  }
  ['#heroWatchNowBtn', '#heroDetailsBtn'].forEach((sel) => magnetize($(sel)));

  // ---------------------------------------------------------------------------
  // 3. Fileiras de filmes
  // ---------------------------------------------------------------------------
  let rowTriggers = [];

  function addGlare(card) {
    const poster = card.querySelector('.stream-card-poster');
    if (!poster || poster.querySelector('.cm-glare')) return;
    const glare = document.createElement('span');
    glare.className = 'cm-glare';
    glare.setAttribute('aria-hidden', 'true');
    poster.appendChild(glare);
  }

  function revealRow(row) {
    const header = row.querySelector('.row-header');
    const track = row.querySelector('.row-track');
    const cards = track ? $$('.stream-card', track) : [];
    const limit = (track ? track.clientWidth : window.innerWidth) + 80;
    const visible = cards.filter((c) => c.offsetLeft < limit).slice(0, 12);
    const tl = gsap.timeline();
    if (header) {
      tl.fromTo(header, { autoAlpha: 0, x: -40 }, { autoAlpha: 1, x: 0, duration: 0.7, ease: 'expo.out', clearProps: 'transform' }, 0);
      tl.fromTo(
        header.querySelector('.row-title'),
        { '--cm-bar': 0 },
        { '--cm-bar': 1, duration: 0.9, ease: 'expo.out' },
        0.1
      );
    }
    tl.fromTo(
      visible,
      { autoAlpha: 0, x: 90, rotateY: -18, scale: 0.92, transformPerspective: 900 },
      {
        autoAlpha: 1,
        x: 0,
        rotateY: 0,
        scale: 1,
        duration: 0.95,
        ease: 'expo.out',
        stagger: 0.06,
        clearProps: 'transform,opacity,visibility'
      },
      0.05
    );
    return tl;
  }

  /** Substitui a entrada por CSS de app.js (observeCatalogRowEntrances). */
  function revealRows(container) {
    if (!container) return false;
    rowTriggers.forEach((t) => t.kill());
    rowTriggers = [];
    const rows = $$('.catalog-row', container);
    const vh = window.innerHeight || 900;
    rows.forEach((row, idx) => {
      row.classList.remove('row-reveal-pending', 'row-revealed');
      row.classList.add('row-reveal-done');
      $$('.stream-card', row).forEach(addGlare);
      bindTrack(row.querySelector('.row-track'));
      const rect = row.getBoundingClientRect();
      const inView = rect.top < vh * 0.95 && rect.bottom > 0;
      const header = row.querySelector('.row-header');
      const cards = $$('.stream-card', row);
      if (inView || !ScrollTrigger) {
        revealRow(row).delay(Math.min(idx, 3) * 0.12);
        return;
      }
      gsap.set(header, { autoAlpha: 0 });
      gsap.set(cards.slice(0, 12), { autoAlpha: 0 });
      rowTriggers.push(
        ScrollTrigger.create({
          trigger: row,
          start: 'top 92%',
          once: true,
          onEnter: () => revealRow(row)
        })
      );
    });
    if (ScrollTrigger) ScrollTrigger.refresh();
    return true;
  }

  // Rolagem lateral com aceleração (setas e teclado).
  function scrollTrack(track, delta) {
    if (!track) return false;
    const max = track.scrollWidth - track.clientWidth;
    const current = track._cmTarget != null && gsap.isTweening(track) ? track._cmTarget : track.scrollLeft;
    const target = clamp(current + delta, 0, max);
    track._cmTarget = target;
    track.classList.add('cm-tweening');
    gsap.to(track, {
      scrollLeft: target,
      duration: Math.abs(delta) > 300 ? 1.0 : 0.55,
      ease: 'power3.inOut',
      overwrite: true,
      onComplete: () => {
        track.classList.remove('cm-tweening');
        track._cmTarget = null;
      }
    });
    return true;
  }

  // Inclinação dos cartazes conforme a velocidade da fileira + arrastar com o mouse.
  function bindTrack(track) {
    if (!track || track.dataset.cmBound) return;
    track.dataset.cmBound = '1';

    const skew = gsap.quickTo(track, '--cm-skew', { duration: 0.45, ease: 'power3.out' });
    let lastX = track.scrollLeft;
    let lastT = performance.now();
    let settle = null;
    track.addEventListener(
      'scroll',
      () => {
        const now = performance.now();
        const dt = Math.max(8, now - lastT);
        const v = (track.scrollLeft - lastX) / dt;
        lastX = track.scrollLeft;
        lastT = now;
        skew(clamp(-v * 2.2, -7, 7));
        clearTimeout(settle);
        settle = setTimeout(() => skew(0), 90);
      },
      { passive: true }
    );

    if (!finePointer) return;
    let down = false;
    let dragging = false;
    let startX = 0;
    let startScroll = 0;
    let vx = 0;
    let prevX = 0;
    let prevT = 0;

    track.addEventListener('dragstart', (e) => e.preventDefault());
    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (e.target.closest('button, a, input, iframe')) return;
      down = true;
      dragging = false;
      startX = prevX = e.clientX;
      prevT = performance.now();
      startScroll = track.scrollLeft;
      vx = 0;
      gsap.killTweensOf(track);
    });
    window.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (!dragging && Math.abs(dx) > 6) {
        dragging = true;
        track.classList.add('cm-dragging');
      }
      if (!dragging) return;
      const now = performance.now();
      vx = (e.clientX - prevX) / Math.max(8, now - prevT);
      prevX = e.clientX;
      prevT = now;
      track.scrollLeft = startScroll - dx;
    });
    window.addEventListener('pointerup', () => {
      if (!down) return;
      down = false;
      if (!dragging) return;
      track.classList.remove('cm-dragging');
      const max = track.scrollWidth - track.clientWidth;
      const target = clamp(track.scrollLeft - vx * 420, 0, max);
      track.classList.add('cm-tweening');
      gsap.to(track, {
        scrollLeft: target,
        duration: 1.1,
        ease: 'power3.out',
        onComplete: () => track.classList.remove('cm-tweening')
      });
      // O clique que encerra o arrasto não deve abrir o filme.
      const swallow = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      track.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => track.removeEventListener('click', swallow, { capture: true }), 0);
      dragging = false;
    });
  }

  // Inclinação 3D + brilho que segue o mouse nos cartões.
  function bindTilt(container, selector, maxDeg) {
    if (!finePointer || !container) return;
    container.addEventListener('pointermove', (e) => {
      const card = e.target.closest && e.target.closest(selector);
      if (!card || !container.contains(card)) return;
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width;
      const py = (e.clientY - r.top) / r.height;
      card.style.setProperty('--cm-ry', `${((px - 0.5) * maxDeg * 2).toFixed(2)}deg`);
      card.style.setProperty('--cm-rx', `${((0.5 - py) * maxDeg * 2).toFixed(2)}deg`);
      card.style.setProperty('--cm-gx', `${(px * 100).toFixed(1)}%`);
      card.style.setProperty('--cm-gy', `${(py * 100).toFixed(1)}%`);
    });
    container.addEventListener('pointerout', (e) => {
      const card = e.target.closest && e.target.closest(selector);
      if (!card || (e.relatedTarget && card.contains(e.relatedTarget))) return;
      card.style.setProperty('--cm-ry', '0deg');
      card.style.setProperty('--cm-rx', '0deg');
    });
  }
  bindTilt($('#streamingRowsContainer'), '.stream-card', 7);
  bindTilt($('#searchResultsGrid'), '.stream-card', 7);
  bindTilt($('#entryPortalView'), '.portal-card', 4);

  // ---------------------------------------------------------------------------
  // 4. Barra de categorias
  // ---------------------------------------------------------------------------
  const categoryBar = $('#catalogCategoryBar');
  if (categoryBar) {
    let chipsIntroDone = false;
    let lastActive = null;
    const onChips = () => {
      const chips = $$('.platform-pill', categoryBar);
      if (chips.length <= 1) return;
      const active = categoryBar.querySelector('.platform-pill.active');
      const activeId = active ? active.dataset.category : null;
      if (!chipsIntroDone && homeVisible()) {
        chipsIntroDone = true;
        gsap.fromTo(
          chips,
          { autoAlpha: 0, y: 16, scale: 0.92 },
          { autoAlpha: 1, y: 0, scale: 1, duration: 0.55, ease: 'back.out(1.8)', stagger: 0.035, delay: 0.35, clearProps: 'transform,opacity,visibility' }
        );
      } else if (active && activeId !== lastActive) {
        gsap.fromTo(active, { scale: 0.86 }, { scale: 1, duration: 0.55, ease: 'elastic.out(1, 0.55)', clearProps: 'transform' });
      }
      lastActive = activeId;
    };
    new MutationObserver(onChips).observe(categoryBar, { childList: true });
    categoryBar.addEventListener('pointerdown', (e) => {
      const chip = e.target.closest && e.target.closest('.platform-pill');
      if (!chip) return;
      const r = chip.getBoundingClientRect();
      const ripple = document.createElement('span');
      ripple.className = 'cm-ripple';
      ripple.style.left = `${e.clientX - r.left}px`;
      ripple.style.top = `${e.clientY - r.top}px`;
      chip.appendChild(ripple);
      gsap.fromTo(ripple, { scale: 0, opacity: 0.45 }, { scale: 14, opacity: 0, duration: 0.7, ease: 'power2.out', onComplete: () => ripple.remove() });
    });
  }

  // ---------------------------------------------------------------------------
  // 5. Modal de detalhes "abre de dentro do cartão" + troca de telas
  // ---------------------------------------------------------------------------
  let lastOrigin = null;
  document.addEventListener(
    'pointerdown',
    (e) => {
      const src = e.target.closest && e.target.closest('.stream-card, .cm-spotlight, #heroDetailsBtn');
      if (!src) return;
      const r = src.getBoundingClientRect();
      lastOrigin = { x: r.left + r.width / 2, y: r.top + r.height / 2, t: performance.now() };
    },
    true
  );

  const detailModal = $('#movieDetailModal');
  if (detailModal) {
    let wasOpen = !detailModal.classList.contains('hidden');
    new MutationObserver(() => {
      const open = !detailModal.classList.contains('hidden');
      if (open && !wasOpen) {
        const card = detailModal.querySelector('.detail-modal-card');
        if (card) {
          const fresh = lastOrigin && performance.now() - lastOrigin.t < 2000;
          const dx = fresh ? lastOrigin.x - window.innerWidth / 2 : 0;
          const dy = fresh ? lastOrigin.y - window.innerHeight / 2 : 40;
          gsap.fromTo(
            card,
            { x: dx * 0.7, y: dy * 0.7, scale: fresh ? 0.35 : 0.9, autoAlpha: 0, rotateX: fresh ? 10 : 0, transformPerspective: 1200 },
            { x: 0, y: 0, scale: 1, autoAlpha: 1, rotateX: 0, duration: 0.7, ease: 'expo.out', clearProps: 'transform,opacity,visibility' }
          );
          const parts = Array.from(card.children).slice(0, 8);
          gsap.fromTo(parts, { autoAlpha: 0, y: 18 }, { autoAlpha: 1, y: 0, duration: 0.6, ease: 'power3.out', stagger: 0.05, delay: 0.18, clearProps: 'transform,opacity,visibility' });
        }
        lastOrigin = null;
      }
      wasOpen = open;
    }).observe(detailModal, { attributes: true, attributeFilter: ['class'] });
  }

  // Lenis pausa quando qualquer modal abre e volta quando fecha.
  $$('.modal-backdrop').forEach((m) =>
    new MutationObserver(syncLenis).observe(m, { attributes: true, attributeFilter: ['class'] })
  );

  // Entrada suave ao trocar de tela (portal ⇄ catálogo).
  [
    ['#entryPortalView', '.portal-card'],
    ['#streamingHomeView', null]
  ].forEach(([sel, childSel]) => {
    const el = $(sel);
    if (!el) return;
    let visible = !el.classList.contains('hidden');
    new MutationObserver(() => {
      const now = !el.classList.contains('hidden');
      syncLenis();
      if (now && !visible) {
        gsap.fromTo(el, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.5, ease: 'power2.out', clearProps: 'opacity,visibility' });
        if (childSel) {
          gsap.fromTo(
            $$(childSel, el),
            { autoAlpha: 0, y: 50, rotateX: 12, transformPerspective: 1000 },
            { autoAlpha: 1, y: 0, rotateX: 0, duration: 0.9, ease: 'expo.out', stagger: 0.1, clearProps: 'transform,opacity,visibility' }
          );
        }
        if (sel === '#streamingHomeView' && lenis) lenis.scrollTo(0, { immediate: true });
        if (ScrollTrigger) requestAnimationFrame(() => ScrollTrigger.refresh());
      }
      visible = now;
      syncLenis();
      updateProgress();
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  });

  syncLenis();
  updateProgress();

  window.CineMotion = {
    enabled: true,
    heroChange,
    revealRows,
    scrollTrack,
    get lenis() {
      return lenis;
    }
  };
})();
