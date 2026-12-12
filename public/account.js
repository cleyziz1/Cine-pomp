/* Cine Pompeia — login, cadastro e personagem do usuário.
 * Guarda a sessão no navegador e preenche a identidade usada pelas salas
 * (Filmes, Outros conteúdos e Lives), para ninguém digitar o nome de novo. */
(function () {
  'use strict';

  const TOKEN_KEY = 'cp_account_token';
  const PROFILE_KEY = 'cp_account_profile';
  const SESSION_HEADER = 'X-Cine-Session';
  const CHARACTERS = [
    { id: 'pipoca', name: 'Pipoca', emoji: '🍿' },
    { id: 'claquete', name: 'Claquete', emoji: '🎬' },
    { id: 'raposa', name: 'Raposa Noturna', emoji: '🦊' },
    { id: 'coruja', name: 'Coruja Crítica', emoji: '🦉' },
    { id: 'astronauta', name: 'Astronauta', emoji: '🚀' },
    { id: 'robo', name: 'Robô Rolo', emoji: '🤖' },
    { id: 'gata', name: 'Gata Neon', emoji: '🐱' },
    { id: 'dragao', name: 'Dragãozinho', emoji: '🐉' },
    { id: 'fantasma', name: 'Fantasminha', emoji: '👻' },
    { id: 'panda', name: 'Panda Diretor', emoji: '🐼' },
    { id: 'polvo', name: 'Polvo DJ', emoji: '🐙' },
    { id: 'alien', name: 'Alien Pipoqueiro', emoji: '👽' }
  ];
  const WEBP_CHARACTERS = new Set(['pipoca', 'claquete', 'raposa', 'coruja', 'astronauta', 'robo', 'gata']);
  const characterSvg = (id) => `/assets/characters/${encodeURIComponent(id)}.svg`;
  const characterImage = (id) =>
    WEBP_CHARACTERS.has(id)
      ? `/assets/characters/${encodeURIComponent(id)}.webp?v=2`
      : characterSvg(id);
  const findCharacter = (id) => CHARACTERS.find((c) => c.id === id) || CHARACTERS[0];

  const store = {
    get(key) {
      try { return localStorage.getItem(key); } catch (_) { return null; }
    },
    set(key, value) {
      try { localStorage.setItem(key, value); } catch (_) {}
    },
    remove(key) {
      try { localStorage.removeItem(key); } catch (_) {}
    }
  };

  function readProfile() {
    try {
      const p = JSON.parse(store.get(PROFILE_KEY) || 'null');
      return p && p.username ? p : null;
    } catch (_) {
      return null;
    }
  }

  // Identidade usada pelo resto do site (app.js e watch-together.js leem estas chaves).
  function applyIdentity(user) {
    const avatar = user.avatar || findCharacter(user.character).emoji;
    store.set('cp_user_name', user.displayName);
    store.set('cine_pompeia_name', user.displayName);
    store.set('cp_user_avatar', avatar);
    store.set('cp_identity_confirmed', '1');
    document.documentElement.classList.add('cp-logged-in');
    window.CinePompeiaAccount.user = user;
  }

  function clearIdentity() {
    [TOKEN_KEY, PROFILE_KEY, 'cp_user_name', 'cine_pompeia_name', 'cp_user_avatar', 'cp_identity_confirmed'].forEach((k) => store.remove(k));
    document.documentElement.classList.remove('cp-logged-in');
    window.CinePompeiaAccount.user = null;
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/json' };
    const token = store.get(TOKEN_KEY);
    if (token) headers[SESSION_HEADER] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      const res = await fetch(`/api/account/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store'
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, ok: res.ok && data.ok !== false, data };
    } catch (_) {
      return { status: 0, ok: false, data: { error: 'Sem conexão com o servidor.' } };
    }
  }

  window.CinePompeiaAccount = { user: null, characters: CHARACTERS, characterImage, open: () => openGate('login') };

  // Aplica a conta salva já no carregamento, antes de app.js/watch-together.js lerem a identidade.
  const cached = store.get(TOKEN_KEY) ? readProfile() : null;
  if (cached) applyIdentity(cached);

  // ---------------------------------------------------------------- UI
  let gate = null;
  let mode = 'login';
  let selectedCharacter = (cached && cached.character) || CHARACTERS[0].id;
  let serviceDown = false;

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) node.appendChild(c);
    return node;
  }

  function buildGate() {
    gate = el('div', { id: 'cpAuthGate', class: 'cp-auth-gate', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cpAuthTitle' });
    gate.innerHTML = `
      <div class="cp-auth-card">
        <div class="cp-auth-brand">POMPEIA</div>
        <h1 id="cpAuthTitle" class="cp-auth-title">Entre para assistir com a galera</h1>
        <div class="cp-auth-tabs" role="tablist">
          <button type="button" class="cp-auth-tab" data-mode="login" role="tab">Entrar</button>
          <button type="button" class="cp-auth-tab" data-mode="register" role="tab">Criar conta</button>
        </div>
        <form class="cp-auth-form" novalidate>
          <label class="cp-field cp-only-auth">
            <span>Usuário</span>
            <input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="ex: carlos_cine" />
          </label>
          <label class="cp-field cp-only-auth">
            <span>Senha</span>
            <input name="password" type="password" maxlength="128" placeholder="mínimo 6 caracteres" />
          </label>
          <label class="cp-field cp-only-profile">
            <span>Como você aparece nas salas</span>
            <input name="displayName" maxlength="22" autocomplete="nickname" placeholder="ex: Carlos" />
          </label>
          <div class="cp-field cp-only-profile">
            <span>Escolha seu personagem</span>
            <div class="cp-character-grid" role="radiogroup" aria-label="Personagens"></div>
          </div>
          <p class="cp-auth-error" role="alert" hidden></p>
          <button type="submit" class="cp-auth-submit">Entrar</button>
          <button type="button" class="cp-auth-secondary" data-action="cancel" hidden>Cancelar</button>
          <button type="button" class="cp-auth-secondary" data-action="guest" hidden>Continuar sem conta por enquanto</button>
        </form>
      </div>`;
    const grid = gate.querySelector('.cp-character-grid');
    CHARACTERS.forEach((c) => {
      const btn = el('button', { type: 'button', class: 'cp-character', role: 'radio', 'data-character': c.id, title: c.name, 'aria-label': c.name });
      const avatarImg = el('img', { src: characterImage(c.id), alt: '', loading: 'lazy', width: '72', height: '72' });
      avatarImg.addEventListener('error', () => {
        if (avatarImg.dataset.fallbackApplied) return;
        avatarImg.dataset.fallbackApplied = '1';
        avatarImg.src = characterSvg(c.id);
      });
      btn.appendChild(avatarImg);
      btn.appendChild(el('span', { text: c.name }));
      btn.addEventListener('click', () => selectCharacter(c.id));
      grid.appendChild(btn);
    });
    gate.querySelectorAll('.cp-auth-tab').forEach((tab) => tab.addEventListener('click', () => setMode(tab.dataset.mode)));
    gate.querySelector('[data-action="cancel"]').addEventListener('click', closeGate);
    gate.querySelector('[data-action="guest"]').addEventListener('click', closeGate);
    gate.querySelector('form').addEventListener('submit', onSubmit);
    gate.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && mode === 'edit') closeGate();
    });
    document.body.appendChild(gate);
  }

  function selectCharacter(id) {
    selectedCharacter = findCharacter(id).id;
    if (!gate) return;
    gate.querySelectorAll('.cp-character').forEach((b) => {
      const on = b.dataset.character === selectedCharacter;
      b.classList.toggle('is-selected', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function setMode(next) {
    mode = next;
    gate.dataset.mode = mode;
    gate.querySelectorAll('.cp-auth-tab').forEach((t) => t.classList.toggle('is-active', t.dataset.mode === mode));
    const title = gate.querySelector('.cp-auth-title');
    const submit = gate.querySelector('.cp-auth-submit');
    const form = gate.querySelector('form');
    title.textContent = mode === 'edit' ? 'Seu perfil' : mode === 'register' ? 'Crie sua conta em 10 segundos' : 'Entre para assistir com a galera';
    submit.textContent = mode === 'edit' ? 'Salvar perfil' : mode === 'register' ? 'Criar conta e entrar' : 'Entrar';
    form.password.setAttribute('autocomplete', mode === 'register' ? 'new-password' : 'current-password');
    gate.querySelector('[data-action="cancel"]').hidden = mode !== 'edit';
    gate.querySelector('[data-action="guest"]').hidden = !(serviceDown && mode !== 'edit');
    showError('');
    selectCharacter(selectedCharacter);
  }

  function showError(msg) {
    const p = gate && gate.querySelector('.cp-auth-error');
    if (!p) return;
    p.textContent = msg || '';
    p.hidden = !msg;
  }

  function openGate(nextMode = 'login') {
    if (!gate) buildGate();
    const form = gate.querySelector('form');
    if (nextMode === 'edit' && window.CinePompeiaAccount.user) {
      form.displayName.value = window.CinePompeiaAccount.user.displayName;
      selectedCharacter = window.CinePompeiaAccount.user.character;
    }
    setMode(nextMode);
    gate.classList.add('is-open');
    document.documentElement.classList.add('cp-auth-open');
    setTimeout(() => {
      const first = nextMode === 'edit' ? form.displayName : form.username;
      if (first) first.focus();
    }, 60);
  }

  function closeGate() {
    if (!gate) return;
    gate.classList.remove('is-open');
    document.documentElement.classList.remove('cp-auth-open');
  }

  async function onSubmit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const submit = form.querySelector('.cp-auth-submit');
    showError('');
    let path;
    let body;
    let method = 'POST';
    if (mode === 'edit') {
      path = 'me';
      method = 'PATCH';
      body = { displayName: form.displayName.value, character: selectedCharacter };
    } else if (mode === 'register') {
      path = 'register';
      body = {
        username: form.username.value,
        password: form.password.value,
        displayName: form.displayName.value || form.username.value,
        character: selectedCharacter
      };
    } else {
      path = 'login';
      body = { username: form.username.value, password: form.password.value };
    }
    submit.disabled = true;
    const res = await api(path, { method, body });
    submit.disabled = false;
    if (!res.ok) {
      if (res.status === 0 || res.status === 404 || res.status >= 500) {
        serviceDown = true;
        gate.querySelector('[data-action="guest"]').hidden = mode === 'edit';
      }
      if (res.status === 401 && mode === 'edit') {
        clearIdentity();
        openGate('login');
      }
      showError(res.data.error || 'Não foi possível continuar. Tente de novo.');
      return;
    }
    if (res.data.token) store.set(TOKEN_KEY, res.data.token);
    onLoggedIn(res.data.user);
    form.password.value = '';
    closeGate();
  }

  function onLoggedIn(user) {
    store.set(PROFILE_KEY, JSON.stringify(user));
    applyIdentity(user);
    renderChip();
    fillRoomForms(user);
    window.dispatchEvent(new CustomEvent('cp:account', { detail: { user } }));
  }

  // Preenche os formulários de entrada nas salas que já estejam abertos.
  function fillRoomForms(user) {
    const lobbyName = document.getElementById('userNameInput');
    if (lobbyName) lobbyName.value = user.displayName;
    const guestPrompt = document.getElementById('wtGuestPrompt');
    const guestForm = document.getElementById('wtGuestJoinForm');
    const guestName = document.getElementById('wtGuestNameInput');
    if (guestName) guestName.value = user.displayName;
    if (guestPrompt && guestForm && !guestPrompt.classList.contains('hidden') && typeof guestForm.requestSubmit === 'function') {
      guestForm.requestSubmit();
    }
  }

  // ---------------------------------------------------------------- chip da conta
  let chip = null;
  let menu = null;

  function renderChip() {
    const user = window.CinePompeiaAccount.user;
    if (!user) {
      if (chip) chip.remove();
      chip = null;
      return;
    }
    if (!chip) {
      chip = el('div', { id: 'cpAccountChip', class: 'cp-account-chip' });
      chip.innerHTML = `
        <button type="button" class="cp-account-btn" aria-haspopup="menu" aria-expanded="false">
          <img alt="" width="32" height="32" />
          <span class="cp-account-name"></span>
        </button>
        <div class="cp-account-menu" role="menu" hidden>
          <div class="cp-account-who"></div>
          <button type="button" role="menuitem" data-action="edit">Trocar nome ou personagem</button>
          <button type="button" role="menuitem" data-action="logout">Sair da conta</button>
        </div>`;
      menu = chip.querySelector('.cp-account-menu');
      const btn = chip.querySelector('.cp-account-btn');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = menu.hidden;
        menu.hidden = !open;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (menu && !menu.hidden && !chip.contains(e.target)) menu.hidden = true;
      });
      chip.querySelector('[data-action="edit"]').addEventListener('click', () => {
        menu.hidden = true;
        openGate('edit');
      });
      chip.querySelector('[data-action="logout"]').addEventListener('click', logout);
    }
    const chipImg = chip.querySelector('img');
    delete chipImg.dataset.fallbackApplied;
    chipImg.onerror = () => {
      if (chipImg.dataset.fallbackApplied) return;
      chipImg.dataset.fallbackApplied = '1';
      chipImg.src = characterSvg(user.character);
    };
    chipImg.src = characterImage(user.character);
    chip.querySelector('.cp-account-name').textContent = user.displayName;
    chip.querySelector('.cp-account-who').textContent = `@${user.username}`;
    placeChip();
  }

  // No portal a barra do topo some, então o chip fica flutuando no canto; nas outras telas entra na barra.
  function placeChip() {
    if (!chip) return;
    const onPortal = document.body.classList.contains('portal-active');
    const topbarRight = document.querySelector('.cinema-topbar .topbar-right');
    const target = !onPortal && topbarRight ? topbarRight : document.body;
    chip.classList.toggle('is-floating', target === document.body);
    if (chip.parentNode !== target) target.appendChild(chip);
  }

  async function logout() {
    await api('logout', { method: 'POST' });
    clearIdentity();
    window.location.reload();
  }

  async function boot() {
    new MutationObserver(placeChip).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    if (window.CinePompeiaAccount.user) renderChip();
    if (!store.get(TOKEN_KEY)) {
      openGate('login');
      return;
    }
    const res = await api('me');
    if (res.ok && res.data.user) {
      onLoggedIn(res.data.user);
    } else if (res.status === 401) {
      clearIdentity();
      renderChip();
      openGate('login');
    }
    // Erro de rede/servidor: mantém a conta salva neste aparelho.
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
