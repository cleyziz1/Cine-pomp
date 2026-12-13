(() => {
  if ('serviceWorker' in navigator && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === 'function') {
    navigator.serviceWorker
      .getRegistrations()
      .then((rs) => {
        rs.forEach((r) => r.unregister().catch(() => {}));
      })
      .catch(() => {});
  }
  if (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function') {
    caches
      .keys()
      .then((ks) => {
        ks.forEach((k) => caches.delete(k).catch(() => {}));
      })
      .catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
  });

  const CP_CLIENT_ID_KEY = 'cp_client_id';
  const CP_USER_NAME_KEY = 'cp_user_name';
  const CP_USER_AVATAR_KEY = 'cp_user_avatar';
  const CP_IDENTITY_CONFIRMED_KEY = 'cp_identity_confirmed';

  function generateSafeUuidV4() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function getFilmResumeToken(roomId) {
    try { return sessionStorage.getItem('cp_resume_' + roomId) || ''; } catch { return ''; }
  }

  function getOrCreateClientId() {
    try {
      let cid = localStorage.getItem(CP_CLIENT_ID_KEY);
      if (!cid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cid)) {
        cid = generateSafeUuidV4();
        localStorage.setItem(CP_CLIENT_ID_KEY, cid);
      }
      return cid;
    } catch (_) {
      if (!ephemeralFallbackClientId) ephemeralFallbackClientId = generateSafeUuidV4();
      return ephemeralFallbackClientId;
    }
  }
  let ephemeralFallbackClientId = '';
  getOrCreateClientId();

  function hasConfirmedUserIdentity() {
    try {
      const confirmed = localStorage.getItem(CP_IDENTITY_CONFIRMED_KEY) === '1';
      const savedNm = (localStorage.getItem(CP_USER_NAME_KEY) || localStorage.getItem('cine_pompeia_name') || '').trim();
      return Boolean(confirmed && savedNm.length > 0);
    } catch (_) {
      return false;
    }
  }

  function saveConfirmedUserIdentity(name, avatar) {
    try {
      localStorage.setItem(CP_USER_NAME_KEY, name);
      localStorage.setItem('cine_pompeia_name', name);
      localStorage.setItem(CP_USER_AVATAR_KEY, avatar || '🍿');
      localStorage.setItem(CP_IDENTITY_CONFIRMED_KEY, '1');
    } catch (_) {}
  }

  function getSavedUserIdentity() {
    try {
      return {
        name: (localStorage.getItem(CP_USER_NAME_KEY) || localStorage.getItem('cine_pompeia_name') || '').trim(),
        avatar: localStorage.getItem(CP_USER_AVATAR_KEY) || '🍿'
      };
    } catch (_) {
      return { name: '', avatar: '🍿' };
    }
  }

  function resolveRealtimeBackendConfig() {
    const host = (window.location.hostname || '').toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    const isVercelPreview =
      host.endsWith('.vercel.app') &&
      host !== 'cine-pomp.vercel.app' &&
      host !== 'pompeia2gether.vercel.app';
    const params = new URLSearchParams(window.location.search);
    const paramApi = !isLocal && isVercelPreview ? (params.get('api') || '').trim() : (isLocal ? (params.get('api') || '').trim() : '');
    const envObj = window.__CINE_ENV__ || {};
    const rawBackend = (window.__CINE_TEST_API_URL__ || paramApi || (host.endsWith('.workers.dev') ? window.location.origin : envObj.backendOrigin) || '').replace(/\/+$/, '');
    const pointsToProdWorker = rawBackend.includes('cine-pomp.cz-santosf.workers.dev') && !rawBackend.includes('-t-') && !rawBackend.includes('-staging');
    const blockedPreviewToProd = Boolean(isVercelPreview && pointsToProdWorker && !window.__CINE_TEST_API_URL__ && !paramApi);
    return {
      isLocal,
      isVercelPreview,
      backendOrigin: isLocal && !paramApi && !window.__CINE_TEST_API_URL__ ? window.location.origin : (rawBackend || window.location.origin),
      blockedPreviewToProd
    };
  }

  const rtConfig = resolveRealtimeBackendConfig();
  let socket = null;
  let roomWs = null;
  let roomWsReconnectTimer = null;
  let wsAckSeq = 0;
  const wsPendingAcks = new Map();
  let useServerlessP2P = false;
  let socketConnectFailedCount = 0;
  try {
    if (rtConfig.blockedPreviewToProd) {
      useServerlessP2P = true;
    } else if (typeof window.io === 'function' && !rtConfig.backendOrigin.includes('.workers.dev')) {
      const ioTarget = rtConfig.backendOrigin !== window.location.origin ? rtConfig.backendOrigin : undefined;
      socket = window.io(ioTarget, {
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 500,
        reconnectionDelayMax: 4000,
        timeout: 5000
      });
    } else {
      useServerlessP2P = true;
    }
  } catch (_) {
    useServerlessP2P = true;
  }

  let mySocketId = 'user_' + Math.random().toString(36).slice(2, 9);
  let myPublicId = '';
  let serverContractV2 = false;
  let isSessionReplaced = false;
  let activeRoomCredentials = null;
  let pendingMediaAfterJoin = null;
  let clockOffsetMs = 0;
  let hasCalibratedClock = false;
  let lastAppliedPlaybackVersion = -1;
  let activeLoadSeq = 0;
  let loadWatchdogTimer = null;
  let isLoadSequenceActive = false;
  let alignAfterPlaybackStarts = false;
  let isGuestBuffering = false;
  let isHostBuffering = false;
  const SYNC_DRIFT_DEADBAND_SEC = 0.25;
  const SYNC_DRIFT_HARD_SEEK_SEC = 2.0;
  // Correção fina: a partir de 60 ms de diferença ajusta a velocidade em 2–5% (imperceptível, o tom é preservado)
  // e só solta quando volta a menos de 20 ms. Sem isso, desvios de até 0,25 s ficavam para sempre.
  const SYNC_FINE_START_SEC = 0.06;
  const SYNC_FINE_STOP_SEC = 0.02;
  const fineCorrectionRate = (drift, baseRate) => {
    const strength = Math.min(0.05, Math.max(0.02, Math.abs(drift) * 0.08 + 0.015));
    return Number((baseRate * (drift < 0 ? 1 + strength : 1 - strength)).toFixed(3));
  };
  const SYNC_CHECK_INTERVAL_MS = 250;
  const HOST_HEARTBEAT_INTERVAL_MS = 1000;
  const CLOCK_RECALIBRATION_INTERVAL_MS = 20000;
  const PRESENCE_HEARTBEAT_INTERVAL_MS = 5000;
  const P2P_STALE_TIMEOUT_MS = 18000;
  const ROOM_DRIFT_TOLERANCE_SEC = SYNC_DRIFT_DEADBAND_SEC;
  let isCorrectionSeeking = false;
  // Barreira de prontidão (servidor anuncia syncPolicy.readyBarrier): play/seek esperam todos carregarem.
  let barrierStartTimer = null;
  let readinessTimer = null;
  let lastReadyReport = null;
  let lastHoldKey = '';
  let lastBarrierSeekTarget = -1;
  let stallReportTimer = null;
  let seekLatencyEstimateSec = 1.5;
  let hostSeekSendTimer = null;
  let lastHostSeekIntent = { target: -1, at: 0 };
  let roomState = null;
  let selectedAvatar = getSavedUserIdentity().avatar || '🍿';
  let currentCategory = 'all';
  let currentHeroMovie = null;
  let selectedDetailMovie = null;
  let allDriveMovies = [];
  let hlsInstance = null;
  let isApplyingRemoteSync = false;
  let lastLoadedMediaSignature = '';
  let sessionClockInterval = null;
  let syncCheckInterval = null;
  let hostHeartbeatInterval = null;
  let clockRecalibrationInterval = null;
  let presenceHeartbeatInterval = null;
  let searchDebounceTimer = null;

  let peerInstance = null;
  let isP2PHost = false;
  let hostConnections = new Map(); 
  let guestConnToHost = null;
  let p2pRetryTimer = null;
  let p2pPruneTimer = null;
  let joinInFlightKey = '';
  let joinInFlightAt = 0;
  let hasCleanedUpUnload = false;

  const DEFAULT_LOCAL_MOVIES = [
    {
      id: 'drive_1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU',
      title: 'Homem-Aranha: Um Novo Dia',
      year: '2026',
      rating: null,
      category: 'Ficção & Fantasia',
      featured: true,
      driveFileId: '1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU',
      rawUrl: 'https://drive.google.com/file/d/1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU/view',
      streamUrl: '/api/gdrive/stream/1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU',
      poster: 'https://image.tmdb.org/t/p/w500/x0nvYzQpyJc5pdT9lMnkMuYAg0O.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/subj7knTn4DeS6KS7qI66EQKe9i.jpg',
      overview:
        'É um novo dia para Peter Parker. Combatendo o crime em tempo integral como Homem-Aranha em um mundo que não se lembra mais dele e lidando com a pressão de ver seus antigos amigos seguirem em frente sem sua presença.',
      addedAt: 1794176579000
    },
    {
      id: 'drive_1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ',
      title: 'O Resgate do Soldado Ryan',
      year: '1998',
      rating: null,
      category: 'Lançamentos & Destaques',
      featured: true,
      driveFileId: '1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ',
      rawUrl: 'https://drive.google.com/file/d/1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ/view',
      streamUrl: '/api/gdrive/stream/1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ',
      poster: 'https://image.tmdb.org/t/p/w500/hMLxNLCXRDd62acfCBn6mIyW1HU.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/rW2xRFlJRbTnBJlQTSjQmjevIwb.jpg',
      overview:
        'Ao desembarcar na Normandia, no dia 6 de junho de 1944, o capitão Miller recebe a missão de comandar um grupo do segundo batalhão para o resgate do soldado James Ryan.',
      addedAt: 1794176577505
    },
    {
      id: 'drive_1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri',
      title: 'Carros',
      year: '2006',
      rating: null,
      category: 'Animação & Família',
      featured: true,
      driveFileId: '1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri',
      rawUrl: 'https://drive.google.com/file/d/1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri/view',
      streamUrl: '/api/gdrive/stream/1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri',
      poster: 'https://image.tmdb.org/t/p/w500/A7nssMRIPauZhEVf2dzwsf4EALO.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/sd4xN5xi8tKRPrJOWwNiZEile7f.jpg',
      overview:
        'Ao viajar para a Califórnia para a disputa da corrida final da Copa Pistão, o famoso Relâmpago McQueen acaba preso em Radiator Springs e descobre o verdadeiro significado de amizade.',
      addedAt: 1794176577200
    },
    {
      id: 'drive_1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi',
      title: 'Carros 2',
      year: '2011',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi',
      rawUrl: 'https://drive.google.com/file/d/1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi/view',
      streamUrl: '/api/gdrive/stream/1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi',
      poster: 'https://image.tmdb.org/t/p/w500/fIKaabvE40T39nOIngcZPcPJeYe.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/robYRZk9LxJTwD7GlZCginji5k.jpg',
      overview:
        'O astro das corridas, Relâmpago McQueen, e o carro-guincho, Mate, viajam para disputar o primeiro Grand Prix Mundial, que irá revelar o carro mais veloz do planeta.',
      addedAt: 1794176577100
    },
    {
      id: 'drive_134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH',
      title: 'Toy Story 5',
      year: '2026',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH',
      rawUrl: 'https://drive.google.com/file/d/134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH/view',
      streamUrl: '/api/gdrive/stream/134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH',
      poster: 'https://image.tmdb.org/t/p/w500/jTN1hdfP88Km63waezqIN1uUqT3.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/qjTqY5coNiz6sVtPng40IzltsoN.jpg',
      overview:
        'O trabalho de Buzz, Woody, Jessie e do resto da gangue fica exponencialmente mais difícil quando eles enfrentam uma nova ameaça à diversão: a tecnologia.',
      addedAt: 1794174767601
    },
    {
      id: 'drive_17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq',
      title: 'Harry Potter e o Prisioneiro de Azkaban',
      year: '2004',
      rating: null,
      category: 'Ficção & Fantasia',
      featured: true,
      driveFileId: '17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq',
      rawUrl: 'https://drive.google.com/file/d/17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq/view',
      streamUrl: '/api/gdrive/stream/17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq',
      poster: 'https://image.tmdb.org/t/p/w500/1HdMUghqlgOIvbsU9ZtO40IPRzl.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/htmYEfH7TQgzsXHCnNXxmoYKQtL.jpg',
      overview:
        'É o início do terceiro ano na escola de magia e bruxaria de Hogwarts. Harry, Ron e Hermione têm muito o que aprender, mas Sirius Black escapou de Azkaban.',
      addedAt: 1794174767433
    },
    {
      id: 'drive_1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z',
      title: 'Procurando Nemo',
      year: '2003',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z',
      rawUrl: 'https://drive.google.com/file/d/1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z/view',
      streamUrl: '/api/gdrive/stream/1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z',
      poster: 'https://image.tmdb.org/t/p/w500/djbivExXSZb0sTO8uYaaQC5vMRM.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/eCynaAOgYYiw5yN5lBwz3IxqvaW.jpg',
      overview:
        'Nemo, um jovem peixe-palhaço aventureiro, é levado da Grande Barreira de Corais para um aquário. Cabe ao seu pai Marlin e à simpática Dory atravessar o oceano para resgatá-lo.',
      addedAt: 1794173573099
    },
    {
      id: 'drive_1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e',
      title: 'Chicago P.D.: Distrito 21',
      year: '2014',
      rating: null,
      category: 'Séries & Episódios',
      featured: false,
      driveFileId: '1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e',
      rawUrl: 'https://drive.google.com/file/d/1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e/view',
      streamUrl: '/api/gdrive/stream/1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e',
      poster: 'https://image.tmdb.org/t/p/w500/3k9YHHlENlcIT8g2BqeXsaDI2Hh.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/18KSsDgcGQds7yOMC6MVRTbVJwt.jpg',
      overview:
        'O Distrito 21 do Departamento de Polícia de Chicago é composto pelos policiais uniformizados e pela Unidade de Inteligência que combate o crime organizado.',
      addedAt: 1794173572919
    },
    {
      id: 'drive_1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm',
      title: 'Lilo & Stitch',
      year: '2025',
      rating: null,
      category: 'Animação & Família',
      featured: true,
      driveFileId: '1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm',
      rawUrl: 'https://drive.google.com/file/d/1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm/view',
      streamUrl: '/api/gdrive/stream/1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm',
      poster: 'https://image.tmdb.org/t/p/w500/ottRXMCQ9jPB318syTcfIdtJWIE.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/AcxbOWUbwtIEDisfuhNGHQNfnMK.jpg',
      overview:
        'Stitch, um experimento alienígena, cai no Havaí e é adotado pela jovem Lilo, aprendendo o significado de Ohana (família).',
      addedAt: 1794173572650
    },
    {
      id: 'drive_1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn',
      title: 'A Princesa e o Sapo',
      year: '2009',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn',
      rawUrl: 'https://drive.google.com/file/d/1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn/view',
      streamUrl: '/api/gdrive/stream/1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn',
      poster: 'https://image.tmdb.org/t/p/w500/z21DCxiT2h0AnZsqp8VjFdHJw0N.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/z21DCxiT2h0AnZsqp8VjFdHJw0N.jpg',
      overview:
        'Trabalhadora e ambiciosa, Tiana sonha em abrir seu próprio restaurante em Nova Orleans, mas tudo muda quando ela conhece o príncipe Naveen transformado em sapo.',
      addedAt: 1794173572491
    },
    {
      id: 'drive_19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN',
      title: 'Barbie: A Princesa e a Pop Star',
      year: '2012',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN',
      rawUrl: 'https://drive.google.com/file/d/19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN/view',
      streamUrl: '/api/gdrive/stream/19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN',
      poster: 'https://image.tmdb.org/t/p/w500/dMxSConpq47TFVTV6tcBTNIVvZp.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/kCQKdkfNc7Smox53QRalBO3Doe0.jpg',
      overview:
        'A princesa Tori e sua pop star favorita Keira descobrem que têm muito em comum e usam sua magia para trocar de lugar!',
      addedAt: 1794173572331
    },
    {
      id: 'drive_1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2',
      title: 'Barbie: Escola de Princesas',
      year: '2011',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2',
      rawUrl: 'https://drive.google.com/file/d/1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2/view',
      streamUrl: '/api/gdrive/stream/1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2',
      poster: 'https://image.tmdb.org/t/p/w500/3jNK0WP5qDewsdJQl88qFy3Xu8v.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/jXD8EoKLyiQzfjWc125hrAzcJ07.jpg',
      overview:
        'Blair Willows é sorteada para frequentar a exclusiva Escola de Princesas e descobre um segredo real que pode mudar todo o reino.',
      addedAt: 1794173572169
    },
    {
      id: 'drive_1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_',
      title: 'Uma Sexta-Feira Mais Louca Ainda',
      year: '2025',
      rating: null,
      category: 'Comédia',
      featured: false,
      driveFileId: '1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_',
      rawUrl: 'https://drive.google.com/file/d/1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_/view',
      streamUrl: '/api/gdrive/stream/1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_',
      poster: 'https://image.tmdb.org/t/p/w500/zAeOSpIY5FfaF4RhuZgUWyWF0VH.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/yQy9Y3p5INwkfTuHSnzYnz4MCV3.jpg',
      overview:
        'Anos depois de Tess e Anna passarem por uma crise de identidade, um novo feitiço faz a família inteira trocar de corpo novamente.',
      addedAt: 1794173249678
    },
    {
      id: 'drive_1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT',
      title: 'Máquina de Guerra',
      year: '2026',
      rating: null,
      category: 'Ação & Aventura',
      featured: true,
      driveFileId: '1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT',
      rawUrl: 'https://drive.google.com/file/d/1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT/view',
      streamUrl: '/api/gdrive/stream/1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT',
      poster: 'https://image.tmdb.org/t/p/w500/48h40o6Q97hZaqH0g7bOiXOrImX.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/6yeVcxFR0j08vlv2OlL6zbewm4D.jpg',
      overview:
        'Em sua última missão de treinamento, um engenheiro de combate precisa liderar sua equipe de elite em uma luta pela sobrevivência contra uma máquina mortal.',
      addedAt: 1794173249512
    },
    {
      id: 'drive_11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka',
      title: 'Velozes & Furiosos 7',
      year: '2015',
      rating: null,
      category: 'Ação & Aventura',
      featured: true,
      driveFileId: '11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka',
      rawUrl: 'https://drive.google.com/file/d/11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka/view',
      streamUrl: '/api/gdrive/stream/11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka',
      poster: 'https://image.tmdb.org/t/p/w500/spydMyyD81HjGJVwZvjajkrWW1h.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/ehzI1mVcnHqB58NqPyQwpMqcVoz.jpg',
      overview:
        'Deckard Shaw busca vingança contra Dominic Toretto e sua família. Dom, Brian e toda a equipe se reúnem para mais uma missão impossível.',
      addedAt: 1794172838591
    },
    {
      id: 'drive_1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk',
      title: 'Bird Box',
      year: '2018',
      rating: null,
      category: 'Terror & Suspense',
      featured: true,
      driveFileId: '1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk',
      rawUrl: 'https://drive.google.com/file/d/1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk/view',
      streamUrl: '/api/gdrive/stream/1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk',
      poster: 'https://image.tmdb.org/t/p/w500/kTHDVXVTT62gJY9WfZnaXdmtvZE.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/pDKFL1zcHzEpmz4MJA5JJnRbJeD.jpg',
      overview:
        'Uma misteriosa presença dizima grande parte da sociedade. Cinco anos depois, Malorie e seus dois filhos saem de olhos vendados pelo rio em busca de um abrigo seguro.',
      addedAt: 1794172838434
    },
    {
      id: 'drive_10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ',
      title: 'Por Água Abaixo',
      year: '2006',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ',
      rawUrl: 'https://drive.google.com/file/d/10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ/view',
      streamUrl: '/api/gdrive/stream/10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ',
      poster: 'https://image.tmdb.org/t/p/w500/w6ODQ3TOsBtI1gDRYfQ4nucA1Qj.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/7xQk3HdCvkNmk3gblDGn9fVnbsT.jpg',
      overview:
        'Roddy St. James, um mimado ratinho de estimação, entra literalmente pelo cano e vai parar em uma agitada cidade subterrânea.',
      addedAt: 1794171659286
    },
    {
      id: 'drive_1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      title: 'Capitão América: Guerra Civil',
      year: '2016',
      rating: null,
      category: 'Ação & Aventura',
      featured: true,
      driveFileId: '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      rawUrl: 'https://drive.google.com/file/d/1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN/view',
      streamUrl: '/api/gdrive/stream/1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      poster: 'https://image.tmdb.org/t/p/w500/dsvUR5aEVSkB1Sro7nT6Khqik71.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/7FWlcZq3r6525LWOcvO9kNWurN1.jpg',
      overview:
        'Depois do ataque de Ultron, os governos mundiais decidem controlar os Vingadores, colocando o Capitão América em rota de colisão com o Homem de Ferro.',
      addedAt: 1794171659115
    },
    {
      id: 'drive_1UPS01K81aZYh6sofmAUkwBjFYN7D09RH',
      title: 'Coração Selvagem',
      year: '2026',
      rating: null,
      category: 'Ação & Aventura',
      featured: false,
      driveFileId: '1UPS01K81aZYh6sofmAUkwBjFYN7D09RH',
      rawUrl: 'https://drive.google.com/file/d/1UPS01K81aZYh6sofmAUkwBjFYN7D09RH/view',
      streamUrl: '/api/gdrive/stream/1UPS01K81aZYh6sofmAUkwBjFYN7D09RH',
      poster: 'https://image.tmdb.org/t/p/w500/n4PJa4xVo4SjIsBvTA0yGMKjTBh.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/kpqsljPQtWqPKJBTAEtoXtQZ9Ko.jpg',
      overview:
        'Um ex-soldado ferido e seu cão de guerra aposentado lutam para sobreviver na região selvagem do Alasca após um acidente aéreo.',
      addedAt: 1794170087996
    },
    {
      id: 'drive_1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV',
      title: 'Hot Wheels AcceleRacers 1: Ignição',
      year: '2005',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV',
      rawUrl: 'https://drive.google.com/file/d/1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV/view',
      streamUrl: '/api/gdrive/stream/1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'O Dr. Tezla convoca os melhores pilotos das equipes Teku e Metal Maniacs para encarar os Reinos de Corrida contra os Racing Drones (4K Remastered).',
      addedAt: 1794169458458
    },
    {
      id: 'drive_1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6',
      title: 'Hot Wheels AcceleRacers 2: A Velocidade do Silêncio',
      year: '2005',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6',
      rawUrl: 'https://drive.google.com/file/d/1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6/view',
      streamUrl: '/api/gdrive/stream/1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'Os pilotos Teku e Metal Maniacs enfrentam o Reino da Água e o Reino da Metrópole enquanto os misteriosos Silencerz entram na disputa (4K Remastered).',
      addedAt: 1794169458321
    },
    {
      id: 'drive_1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP',
      title: 'Hot Wheels AcceleRacers 3: Ponto de Ruptura',
      year: '2005',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP',
      rawUrl: 'https://drive.google.com/file/d/1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP/view',
      streamUrl: '/api/gdrive/stream/1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'A disputa pelos AcceleChargers se intensifica entre os humanos, os Racing Drones e os Silencerz (4K Remastered).',
      addedAt: 1794169458183
    },
    {
      id: 'drive_1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr',
      title: 'Hot Wheels AcceleRacers 4: A Corrida Final',
      year: '2005',
      rating: null,
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr',
      rawUrl: 'https://drive.google.com/file/d/1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr/view',
      streamUrl: '/api/gdrive/stream/1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'Vert Wheeler enfrenta Gelorum na Corrida Cósmica definitiva enquanto os Teku e Metal Maniacs invadem o quartel-general dos Drones (4K Remastered).',
      addedAt: 1794169458037
    }
  ];

  const lobbyModal = document.getElementById('lobbyModal');
  const joinForm = document.getElementById('joinForm');
  const userNameInput = document.getElementById('userNameInput');
  const roomIdInput = document.getElementById('roomIdInput');
  const roomPasswordInput = document.getElementById('roomPasswordInput');
  const lobbyError = document.getElementById('lobbyError');
  const avatarPicker = document.getElementById('avatarPicker');
  const activeRoomsSection = document.getElementById('activeRoomsSection');
  const activeRoomsList = document.getElementById('activeRoomsList');

  const logoHomeBtn = document.getElementById('logoHomeBtn');
  const navCatalogBtn = document.getElementById('navCatalogBtn');
  const navCinemaRoomBtn = document.getElementById('navCinemaRoomBtn');
  const navMovieShort = document.getElementById('navMovieShort');
  const streamingHomeView = document.getElementById('streamingHomeView');
  const cinemaRoomView = document.getElementById('cinemaRoomView');

  const globalSearchInput = document.getElementById('globalSearchInput');
  const globalSearchClearBtn = document.getElementById('globalSearchClearBtn');
  const searchResultsSection = document.getElementById('searchResultsSection');
  const searchResultsTitle = document.getElementById('searchResultsTitle');
  const searchResultsGrid = document.getElementById('searchResultsGrid');
  const backToHomeRowsBtn = document.getElementById('backToHomeRowsBtn');

  const heroBanner = document.getElementById('heroBanner');
  const heroRating = document.getElementById('heroRating');
  const heroYear = document.getElementById('heroYear');
  const heroTitle = document.getElementById('heroTitle');
  const heroOverview = document.getElementById('heroOverview');
  const heroWatchNowBtn = document.getElementById('heroWatchNowBtn');
  const heroManageDriveBtn = document.getElementById('heroManageDriveBtn');
  const streamingRowsContainer = document.getElementById('streamingRowsContainer');

  const adminAuthBtn = document.getElementById('adminAuthBtn');
  const adminLoginModal = document.getElementById('adminLoginModal');
  const closeAdminLoginBtn = document.getElementById('closeAdminLoginBtn');
  const adminLoginForm = document.getElementById('adminLoginForm');
  const adminPasswordInput = document.getElementById('adminPasswordInput');
  const adminLoginError = document.getElementById('adminLoginError');

  const driveManagerModal = document.getElementById('driveManagerModal');
  const openDriveManagerBtn = document.getElementById('openDriveManagerBtn');
  const openDriveFromRoomBtn = document.getElementById('openDriveFromRoomBtn');
  const closeDriveManagerBtn = document.getElementById('closeDriveManagerBtn');
  const syncFolderForm = document.getElementById('syncFolderForm');
  const driveFolderUrlInput = document.getElementById('driveFolderUrlInput');
  const driveFolderCategorySelect = document.getElementById('driveFolderCategorySelect');
  const syncFolderSubmitBtn = document.getElementById('syncFolderSubmitBtn');
  const reconcileDriveBtn = document.getElementById('reconcileDriveBtn');
  const syncFolderStatus = document.getElementById('syncFolderStatus');
  const autoSyncStatusBadge = document.getElementById('autoSyncStatusBadge');

  const addSingleMovieForm = document.getElementById('addSingleMovieForm');
  const singleMovieIdInput = document.getElementById('singleMovieIdInput');
  const singleMovieFormHeading = document.getElementById('singleMovieFormHeading');
  const singleMovieTitle = document.getElementById('singleMovieTitle');
  const autoFillMetaBtn = document.getElementById('autoFillMetaBtn');
  const singleMovieUrl = document.getElementById('singleMovieUrl');
  const singleMovieCategory = document.getElementById('singleMovieCategory');
  const singleMovieYear = document.getElementById('singleMovieYear');
  const singleMoviePoster = document.getElementById('singleMoviePoster');
  const singleMovieBackdrop = document.getElementById('singleMovieBackdrop');
  const singleMovieOverview = document.getElementById('singleMovieOverview');
  const saveSingleMovieBtn = document.getElementById('saveSingleMovieBtn');
  const cancelEditMovieBtn = document.getElementById('cancelEditMovieBtn');
  const managerMoviesCount = document.getElementById('managerMoviesCount');
  const managerMoviesList = document.getElementById('managerMoviesList');

  const movieDetailModal = document.getElementById('movieDetailModal');
  const closeDetailModal = document.getElementById('closeDetailModal');
  const detailBackdrop = document.getElementById('detailBackdrop');
  const detailCategoryBadge = document.getElementById('detailCategoryBadge');
  const detailRatingBadge = document.getElementById('detailRatingBadge');
  const detailYearBadge = document.getElementById('detailYearBadge');
  const detailTitle = document.getElementById('detailTitle');
  const detailOverview = document.getElementById('detailOverview');
  const playDriveMovieNowBtn = document.getElementById('playDriveMovieNowBtn');
  const editDriveMovieBtn = document.getElementById('editDriveMovieBtn');
  const deleteDriveMovieBtn = document.getElementById('deleteDriveMovieBtn');

  const roomNameDisplay = document.getElementById('roomNameDisplay');
  const seatCountBadge = document.getElementById('seatCountBadge');
  const copyInviteBtn = document.getElementById('copyInviteBtn');
  const toggleLightsBtn = document.getElementById('toggleLightsBtn');
  const toggleControlModeBtn = document.getElementById('toggleControlModeBtn');
  const toggleChatToolbarBtn = document.getElementById('toggleChatToolbarBtn');
  const collapseChatBtn = document.getElementById('collapseChatBtn');
  const floatingOpenChatBtn = document.getElementById('floatingOpenChatBtn');
  const chatUnreadBadge = document.getElementById('chatUnreadBadge');
  const playerChatToggleBtn = document.getElementById('playerChatToggleBtn');
  const chatSidebar = document.getElementById('chatSidebar');

  const lightsOverlay = document.getElementById('lightsOverlay');
  const clapperSyncBtn = document.getElementById('clapperSyncBtn');
  const useNativeStreamBtn = document.getElementById('useNativeStreamBtn');
  const useDrivePreviewBtn = document.getElementById('useDrivePreviewBtn');

  const screenWrapper = document.getElementById('screenWrapper');
  const playerBackToCatalogBtn = document.getElementById('playerBackToCatalogBtn');
  const drivePreviewIframe = document.getElementById('drivePreviewIframe');
  const cineNativePlayerContainer = document.getElementById('cineNativePlayerContainer');
  const nativeVideo = document.getElementById('nativeVideo');
  const compatSidecarAudio = document.getElementById('compatSidecarAudio');
  const adminMoviesHealthList = document.getElementById('adminMoviesHealthList');
  const healthSummaryBadge = document.getElementById('healthSummaryBadge');
  const refreshMoviesHealthBtn = document.getElementById('refreshMoviesHealthBtn');
  const playerPosterOverlay = document.getElementById('playerPosterOverlay');
  const playerPosterBackdrop = document.getElementById('playerPosterBackdrop');
  const playerPosterTitle = document.getElementById('playerPosterTitle');
  const playerPosterSubtitle = document.getElementById('playerPosterSubtitle');
  const nativeLoadingBadge = document.getElementById('nativeLoadingBadge');
  const nativeErrorBanner = document.getElementById('nativeErrorBanner');
  const nativeErrorText = document.getElementById('nativeErrorText');
  const nativeErrorRetryBtn = document.getElementById('nativeErrorRetryBtn');
  const nativeAudioDiagBanner = document.getElementById('nativeAudioDiagBanner');
  const nativeAudioDiagTitle = document.getElementById('nativeAudioDiagTitle');
  const nativeAudioDiagDesc = document.getElementById('nativeAudioDiagDesc');
  const switchCompatibleAudioBtn = document.getElementById('switchCompatibleAudioBtn');
  const dismissAudioDiagBtn = document.getElementById('dismissAudioDiagBtn');
  const audioTrackSection = document.getElementById('audioTrackSection');
  const audioCodecBadgeInfo = document.getElementById('audioCodecBadgeInfo');
  const audioTracksListContainer = document.getElementById('audioTracksListContainer');
  const embeddedSubtitlesSection = document.getElementById('embeddedSubtitlesSection');
  const embeddedSubtitlesContainer = document.getElementById('embeddedSubtitlesContainer');
  const subtitleFileInput = document.getElementById('subtitleFileInput');
  const subtitleClearBtn = document.getElementById('subtitleClearBtn');
  const nativeSourcesDrawer = document.getElementById('nativeSourcesDrawer');
  const closeSourcesDrawerBtn = document.getElementById('closeSourcesDrawerBtn');
  const nativeCenterPlayBtn = document.getElementById('nativeCenterPlayBtn');
  const cineCustomControls = document.getElementById('cineCustomControls');
  const cineSeekWrapper = document.getElementById('cineSeekWrapper');
  const seekPreviewTooltip = document.getElementById('seekPreviewTooltip');
  const seekPreviewSprite = document.getElementById('seekPreviewSprite');
  const seekPreviewImg = document.getElementById('seekPreviewImg');
  const seekPreviewPlaceholder = document.getElementById('seekPreviewPlaceholder');
  const seekPreviewStatusText = document.getElementById('seekPreviewStatusText');
  const seekPreviewTime = document.getElementById('seekPreviewTime');
  const nativeBufferBar = document.getElementById('nativeBufferBar');
  const nativeProgressFill = document.getElementById('nativeProgressFill');
  const nativeSeekBar = document.getElementById('nativeSeekBar');
  const nativePlayPauseBtn = document.getElementById('nativePlayPauseBtn');
  const nativeRewindBtn = document.getElementById('nativeRewindBtn');
  const nativeForwardBtn = document.getElementById('nativeForwardBtn');
  const nativeMuteBtn = document.getElementById('nativeMuteBtn');
  const nativeVolumeBar = document.getElementById('nativeVolumeBar');
  const nativeTimeLabel = document.getElementById('nativeTimeLabel');
  const nativeSettingsGearBtn = document.getElementById('nativeSettingsGearBtn');
  const nativeCastSyncBtn = document.getElementById('nativeCastSyncBtn');
  const nativeFullscreenBtn = document.getElementById('nativeFullscreenBtn');
  const screenReactionsLayer = document.getElementById('screenReactionsLayer');

  const syncModeIndicator = document.getElementById('syncModeIndicator');
  const syncTimerDisplay = document.getElementById('syncTimerDisplay');
  const resyncMeBtn = document.getElementById('resyncMeBtn');
  const syncDelaySecondsBadge = document.getElementById('syncDelaySecondsBadge');
  const roomNowPlayingBanner = document.getElementById('roomNowPlayingBanner');
  const sessionReplacedBanner = document.getElementById('sessionReplacedBanner');
  const sessionReplacedText = document.getElementById('sessionReplacedText');
  const reclaimSessionBtn = document.getElementById('reclaimSessionBtn');
  const joinSessionAutoplayOverlay = document.getElementById('joinSessionAutoplayOverlay');
  const joinSessionPlayBtn = document.getElementById('joinSessionPlayBtn');
  const nativeErrorSyncHostBtn = document.getElementById('nativeErrorSyncHostBtn');
  const seatingAuditoriumTitle = document.getElementById('seatingAuditoriumTitle');
  const seatRowsContainer = document.getElementById('seatRowsContainer');
  const chatNoticesLayer = document.getElementById('chatNoticesLayer');

  const currentMoviePoster = document.getElementById('currentMoviePoster');
  const currentMovieIds = document.getElementById('currentMovieIds');
  const currentMovieHeading = document.getElementById('currentMovieHeading');
  const currentMovieOverview = document.getElementById('currentMovieOverview');

  const onlineFriendsCount = document.getElementById('onlineFriendsCount');
  const chatMessages = document.getElementById('chatMessages');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');

  const clapperOverlay = document.getElementById('clapperOverlay');
  const clapperCount = document.getElementById('clapperCount');
  const clapperSub = document.getElementById('clapperSub');

  let currentUserRole = 'user'; 
  let adminToken = localStorage.getItem('cine_pompeia_admin_token') || '';

  function getAdminAuthHeaders(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (adminToken) {
      headers.Authorization = `Bearer ${adminToken}`;
    }
    return headers;
  }

  function isAdminUser() {
    return currentUserRole === 'admin' && Boolean(adminToken);
  }

  function updateAdminUiVisibility() {
    const adminActive = isAdminUser();
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.classList.toggle('hidden', !adminActive);
    });
    if (!adminActive && driveManagerModal) {
      driveManagerModal.classList.add('hidden');
    }
    if (adminAuthBtn) {
      adminAuthBtn.textContent = adminActive ? '👑 Admin Ativo (Sair)' : '🔐 Admin';
      adminAuthBtn.classList.toggle('btn-gold', adminActive);
      adminAuthBtn.classList.toggle('btn-secondary', !adminActive);
    }
  }

  async function verifyAdminSessionWithBackend() {
    if (!adminToken) {
      currentUserRole = 'user';
      updateAdminUiVisibility();
      return false;
    }
    try {
      const res = await fetch('/api/auth/me', {
        headers: getAdminAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.authenticated && data.role === 'admin') {
          currentUserRole = 'admin';
          updateAdminUiVisibility();
          return true;
        }
      }
    } catch (_) {}
    adminToken = '';
    currentUserRole = 'user';
    localStorage.removeItem('cine_pompeia_admin_token');
    updateAdminUiVisibility();
    return false;
  }

  if (adminAuthBtn) {
    adminAuthBtn.addEventListener('click', async () => {
      if (isAdminUser()) {
        if (confirm('Deseja sair do modo Administrador e voltar para Usuário Comum?')) {
          try {
            await fetch('/api/auth/logout', {
              method: 'POST',
              headers: getAdminAuthHeaders()
            });
          } catch (_) {}
          adminToken = '';
          currentUserRole = 'user';
          localStorage.removeItem('cine_pompeia_admin_token');
          updateAdminUiVisibility();
          renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
        }
      } else if (adminLoginModal) {
        adminLoginError.classList.add('hidden');
        adminPasswordInput.value = '';
        adminLoginModal.classList.remove('hidden');
        adminPasswordInput.focus();
      }
    });
  }

  if (closeAdminLoginBtn) {
    closeAdminLoginBtn.addEventListener('click', () => adminLoginModal.classList.add('hidden'));
  }

  function resolveAdminLoginErrorMessage(status, data) {
    if (status === 401) return 'Senha incorreta.';
    if (status === 429) return 'Muitas tentativas. Aguarde e tente de novo.';
    if (status === 503 && data && data.code === 'admin_not_configured') {
      return 'Administração não configurada no servidor.';
    }
    if (!status || status >= 500) {
      return 'Não foi possível falar com o servidor.';
    }
    if (status === 400 && data && data.error) {
      return String(data.error);
    }
    return 'Não foi possível falar com o servidor.';
  }

  if (adminLoginForm) {
    adminLoginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      adminLoginError.classList.add('hidden');
      const password = adminPasswordInput.value.trim();
      if (!password) return;

      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || !data.token) {
          adminLoginError.textContent = resolveAdminLoginErrorMessage(res.status, data);
          adminLoginError.classList.remove('hidden');
          return;
        }
        adminToken = data.token;
        currentUserRole = 'admin';
        localStorage.setItem('cine_pompeia_admin_token', adminToken);
        adminLoginModal.classList.add('hidden');
        adminPasswordInput.value = '';
        updateAdminUiVisibility();
        renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
      } catch (_) {
        adminLoginError.textContent = 'Não foi possível falar com o servidor.';
        adminLoginError.classList.remove('hidden');
      }
    });
  }

  let isChatCollapsed = localStorage.getItem('cine_pompeia_chat_collapsed') === 'true';
  let unreadChatCount = 0;

  function applyChatCollapsedState(collapsed) {
    isChatCollapsed = Boolean(collapsed);
    try {
      localStorage.setItem('cine_pompeia_chat_collapsed', isChatCollapsed ? 'true' : 'false');
    } catch (_) {}

    if (cinemaRoomView) {
      cinemaRoomView.classList.toggle('chat-collapsed', isChatCollapsed);
    }
    if (toggleChatToolbarBtn) {
      toggleChatToolbarBtn.textContent = isChatCollapsed ? '💬 Mostrar Chat' : '💬 Ocultar Chat';
      toggleChatToolbarBtn.setAttribute('aria-expanded', isChatCollapsed ? 'false' : 'true');
    }
    if (floatingOpenChatBtn) {
      floatingOpenChatBtn.classList.toggle('hidden', !isChatCollapsed);
      floatingOpenChatBtn.setAttribute('aria-expanded', isChatCollapsed ? 'false' : 'true');
    }
    if (playerChatToggleBtn) {
      playerChatToggleBtn.title = isChatCollapsed ? 'Mostrar Chat Lateral' : 'Ocultar Chat Lateral';
      playerChatToggleBtn.style.opacity = isChatCollapsed ? '0.55' : '1';
    }
    if (!isChatCollapsed) {
      unreadChatCount = 0;
      if (chatUnreadBadge) {
        chatUnreadBadge.textContent = '0';
        chatUnreadBadge.classList.add('hidden');
      }
    }
  }

  function toggleChatSidebar() {
    applyChatCollapsedState(!isChatCollapsed);
  }

  if (toggleChatToolbarBtn) toggleChatToolbarBtn.addEventListener('click', toggleChatSidebar);
  if (collapseChatBtn) collapseChatBtn.addEventListener('click', () => applyChatCollapsedState(true));
  if (floatingOpenChatBtn) floatingOpenChatBtn.addEventListener('click', () => applyChatCollapsedState(false));
  if (playerChatToggleBtn) playerChatToggleBtn.addEventListener('click', toggleChatSidebar);

  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'c' || e.key === 'C') {
      if (cinemaRoomView && !cinemaRoomView.classList.contains('hidden')) {
        toggleChatSidebar();
      }
    }
  });

  applyChatCollapsedState(isChatCollapsed);
  verifyAdminSessionWithBackend();

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function extractDriveFileId(input) {
    const str = String(input || '').trim();
    if (!str) return null;
    if (/^[a-zA-Z0-9_-]{25,55}$/.test(str)) return str;
    const m1 = str.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (m1 && m1[1]) return m1[1];
    const m2 = str.match(/\/gdrive\/stream\/([a-zA-Z0-9_-]+)/);
    if (m2 && m2[1]) return m2[1];
    const m3 = str.match(/\/api\/videos\/([a-zA-Z0-9_-]+)\//);
    if (m3 && m3[1]) return m3[1];
    const m4 = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (m4 && m4[1]) return m4[1];
    return null;
  }

  function extractDriveFolderId(input) {
    const str = String(input || '').trim();
    if (!str) return null;
    if (/^[a-zA-Z0-9_-]{25,55}$/.test(str)) return str;
    const matchFolder = str.match(/\/folders\/([a-zA-Z0-9_-]+)/);
    if (matchFolder && matchFolder[1]) return matchFolder[1];
    const matchIdParam = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (matchIdParam && matchIdParam[1]) return matchIdParam[1];
    return null;
  }

  function parseMovieFilenameClient(filename) {
    let clean = String(filename || '')
      .replace(/&amp;/gi, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/gi, '"')
      .replace(/\.(mp4|mkv|webm|avi|mov|m4v)$/i, '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[._]/g, ' ')
      .replace(/^\s*\d{1,3}\s*[-.]\s*/, '');

    const yearMatch = clean.match(/\b(19\d{2}|20\d{2})\b/);
    const year = yearMatch ? yearMatch[1] : '';

    clean = clean
      .replace(
        /\b(open\s*matte|imax|remastered|1080p|720p|2160p|4k|blu-?ray|web-?dl|webrip|hdrip|x264|x265|h264|h265|hevc|aac|ac3|dual|dublado|legendado|pt-?br|5\.1|brshares)\b.*/i,
        ''
      )
      .replace(/\(\s*(19\d{2}|20\d{2})\s*\)/g, '')
      .replace(/\([^)]*\)/g, '')
      .replace(/\b(19\d{2}|20\d{2})\b/g, '')
      .replace(/[-–—]+\s*$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      title: clean || filename,
      year: year || new Date().getFullYear().toString()
    };
  }

  function isCloudHost() {
    const h = window.location.hostname;
    return h !== 'localhost' && h !== '127.0.0.1';
  }

  function getOptimalPlayerType() {
    
    return 'native';
  }

  function loadLocalMoviesBackup() {
    const merged = new Map();
    for (const m of DEFAULT_LOCAL_MOVIES) {
      merged.set(m.id, m);
    }
    try {
      const saved = localStorage.getItem('cine_pompeia_drive_movies_v2');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          for (const m of parsed) {
            if (m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2') {
              merged.set(m.id, m);
            }
          }
        }
      }
    } catch (_) {}
    return Array.from(merged.values());
  }

  function saveLocalMoviesBackup(movies) {
    try {
      localStorage.setItem('cine_pompeia_drive_movies_v2', JSON.stringify(movies));
    } catch (_) {}
  }

  const entryPortalView = document.getElementById('entryPortalView');
  const navPortalBtn = document.getElementById('navPortalBtn');
  const navWatchTogetherBtn = document.getElementById('navWatchTogetherBtn');
  const navLivesBtn = document.getElementById('navLivesBtn');
  const portalCardMovies = document.getElementById('portalCardMovies');
  const portalCardWatchTogether = document.getElementById('portalCardWatchTogether');
  const portalCardLives = document.getElementById('portalCardLives');
  const roomPillEl = document.querySelector('.room-pill');

  let hasLoadedMoviesCatalog = false;
  let hasAutoJoinedDefaultRoom = false;

  function ensureMoviesCatalogLoaded() {
    if (hasLoadedMoviesCatalog) return;
    hasLoadedMoviesCatalog = true;
    loadDriveStreamingCatalog('all', '');
    loadActiveRooms();
  }

  function getSavedSeatForRoom(roomId) {
    if (!roomId) return -1;
    try {
      const persisted = localStorage.getItem(`cp_seat_${roomId}`);
      const val = persisted !== null ? persisted : sessionStorage.getItem(`cine_pompeia_seat_${roomId}`);
      const num = val !== null ? Number(val) : -1;
      return Number.isInteger(num) && num >= 0 && num < 200 ? num : -1;
    } catch (_) {
      return -1;
    }
  }

  function saveSeatForRoom(roomId, seatIndex) {
    if (!roomId || !Number.isInteger(Number(seatIndex)) || Number(seatIndex) < 0) return;
    try {
      localStorage.setItem(`cp_seat_${roomId}`, String(seatIndex));
      sessionStorage.setItem(`cine_pompeia_seat_${roomId}`, String(seatIndex));
    } catch (_) {}
  }

  function nowServer() {
    return Date.now() + clockOffsetMs;
  }

  function normalizePlaybackSnapshot(pb) {
    if (!pb || typeof pb !== 'object') {
      return {
        status: 'paused',
        currentTime: 0,
        playbackRate: 1,
        serverTimestamp: nowServer(),
        receivedAtLocalMs: Date.now()
      };
    }
    const rawTs = Number(pb.serverTimestamp || pb.timestamp || 0);
    return {
      ...pb,
      status: ['playing', 'seeking'].includes(pb.status) ? pb.status : 'paused',
      currentTime: Math.max(0, Number(pb.currentTime) || 0),
      playbackRate: Number(pb.playbackRate) > 0 ? Number(pb.playbackRate) : 1,
      serverTimestamp: rawTs > 0 ? rawTs : nowServer(),
      receivedAtLocalMs: typeof pb.receivedAtLocalMs === 'number' ? pb.receivedAtLocalMs : Date.now()
    };
  }

  function computeExpectedMediaTime(playback) {
    if (!playback) return 0;
    const base = Math.max(0, Number(playback.currentTime) || 0);
    const rate = Number(playback.playbackRate) > 0 ? Number(playback.playbackRate) : 1;
    if (playback.status === 'playing' && !playback.isBuffering) {
      const serverTs = Number(playback.serverTimestamp || playback.timestamp || 0);
      let elapsedSec = 0;
      if (hasCalibratedClock && serverTs > 0) {
        elapsedSec = Math.max(0, (nowServer() - serverTs) / 1000);
      } else if (typeof playback.receivedAtLocalMs === 'number' && playback.receivedAtLocalMs > 0) {
        const leadMs = Number(playback.startInMs) > 0 ? Number(playback.startInMs) : 0;
        elapsedSec = Math.max(0, (Date.now() - playback.receivedAtLocalMs - leadMs) / 1000);
      } else if (serverTs > 0) {
        elapsedSec = Math.max(0, (Date.now() - serverTs) / 1000);
      }
      return base + elapsedSec * rate;
    }
    return base;
  }

  function hasFreshFilmClock(playback) {
    const connected = socket?.connected || roomWs?.readyState === WebSocket.OPEN ||
      (useServerlessP2P && (isP2PHost || guestConnToHost?.open));
    return Boolean(connected && !isSessionReplaced && playback &&
      nowServer() - (playback.sampledAt ?? playback.serverTimestamp) < 6000);
  }

  function measureRealDriftSec(playback = roomState && roomState.playback) {
    if (!hasFreshFilmClock(playback) || nativeVideo.readyState < 2) return NaN;
    const expected = computeExpectedMediaTime(playback);
    const cur = Number(nativeVideo && nativeVideo.currentTime) || 0;
    return cur - expected;
  }

  function amIHost(state = roomState) {
    if (!state) return false;
    const myCid = getOrCreateClientId();
    if (myCid && state.hostClientId) return state.hostClientId === myCid;
    if (myPublicId && state.hostPublicId) return state.hostPublicId === myPublicId;
    return Boolean(mySocketId && state.hostSocketId === mySocketId);
  }

  function isMySeatOccupant(seatData) {
    if (!seatData) return false;
    const myCid = getOrCreateClientId();
    if (myCid && seatData.clientId) return seatData.clientId === myCid;
    if (myPublicId && seatData.publicId) return seatData.publicId === myPublicId;
    return Boolean(mySocketId && seatData.socketId === mySocketId);
  }

  function isHostSeatOccupant(seatData, state = roomState) {
    if (!seatData || !state) return false;
    if (state.hostClientId && seatData.clientId) return seatData.clientId === state.hostClientId;
    if (state.hostPublicId && seatData.publicId) return seatData.publicId === state.hostPublicId;
    return Boolean(state.hostSocketId && seatData.socketId === state.hostSocketId);
  }

  function dedupeRoomSeats(seatsArr) {
    if (!Array.isArray(seatsArr)) return { seats: [], uniqueCount: 0, connectedCount: 0 };
    const result = seatsArr.slice();
    const seenByKey = new Map();

    for (let i = 0; i < result.length; i++) {
      const seat = result[i];
      if (!seat || typeof seat !== 'object') {
        result[i] = null;
        continue;
      }
      const key = seat.clientId || seat.publicId || seat.socketId || `seat_${i}`;
      if (!seenByKey.has(key)) {
        seenByKey.set(key, i);
      } else {
        const prevIdx = seenByKey.get(key);
        const prevSeat = result[prevIdx];
        const prevConnected = Boolean(prevSeat && prevSeat.connected !== false && prevSeat.disconnected !== true);
        const currConnected = Boolean(seat.connected !== false && seat.disconnected !== true);
        const prevJoined = Number(prevSeat && prevSeat.joinedAt) || 0;
        const currJoined = Number(seat.joinedAt) || 0;
        const replacePrev = (!prevConnected && currConnected) || (prevConnected === currConnected && currJoined > prevJoined);
        if (replacePrev) {
          result[prevIdx] = null;
          seenByKey.set(key, i);
        } else {
          result[i] = null;
        }
      }
    }

    let uniqueCount = 0;
    let connectedCount = 0;
    for (let i = 0; i < result.length; i++) {
      const s = result[i];
      if (s) {
        uniqueCount += 1;
        if (s.connected !== false && s.disconnected !== true) {
          connectedCount += 1;
        }
      }
    }
    return { seats: result, uniqueCount, connectedCount };
  }

  function resolveSeatLayoutRows(state) {
    const seatsArr = Array.isArray(state && state.seats) ? state.seats : [];
    const maxSeats = Number(state && state.maxSeats) || seatsArr.length || 20;
    const rawRows = state && state.seatLayout && Array.isArray(state.seatLayout.rows) ? state.seatLayout.rows : null;
    const rows = [];

    if (rawRows && rawRows.length > 0) {
      let cursor = 0;
      rawRows.forEach((r, rIdx) => {
        const rowLabel = String((r && r.label) || String.fromCharCode(65 + rIdx));
        const rowName = String((r && r.name) || `FILEIRA ${rowLabel}`);
        const items = [];
        if (Array.isArray(r && r.seats)) {
          r.seats.forEach((entry, cIdx) => {
            if (typeof entry === 'number') {
              items.push({ index: entry, label: `${rowLabel}${cIdx + 1}` });
            } else if (entry && typeof entry === 'object') {
              const sIdx = Number.isInteger(entry.seatIndex) ? entry.seatIndex : Number.isInteger(entry.index) ? entry.index : cursor;
              items.push({ index: sIdx, label: String(entry.label || `${rowLabel}${cIdx + 1}`) });
            }
            cursor += 1;
          });
        } else {
          const count = Math.max(1, Number(r && r.seats) || 5);
          for (let c = 0; c < count && cursor < maxSeats; c++) {
            items.push({ index: cursor, label: `${rowLabel}${c + 1}` });
            cursor += 1;
          }
        }
        if (items.length > 0) {
          rows.push({ label: rowLabel, name: rowName, items });
        }
      });
      if (rows.length > 0) return { maxSeats, rows };
    }

    const colsPerRow = maxSeats <= 12 ? Math.max(1, Math.ceil(maxSeats / 2)) : 5;
    const rowCount = Math.ceil(maxSeats / colsPerRow);
    const defaultTierNames = ['VIP', 'MASTER', 'PRIME', 'CLUB', 'BALCÃO'];
    for (let r = 0; r < rowCount; r++) {
      const rowLabel = String.fromCharCode(65 + r);
      const rowName = defaultTierNames[r] || `SETOR ${rowLabel}`;
      const items = [];
      for (let c = 0; c < colsPerRow; c++) {
        const idx = r * colsPerRow + c;
        if (idx >= maxSeats) break;
        items.push({ index: idx, label: `${rowLabel}${c + 1}` });
      }
      rows.push({ label: rowLabel, name: rowName, items });
    }
    return { maxSeats, rows };
  }

  function getSeatLabelForIndex(state, seatIndex) {
    if (!Number.isInteger(seatIndex) || seatIndex < 0) return '';
    const { rows } = resolveSeatLayoutRows(state);
    for (const row of rows) {
      for (const item of row.items) {
        if (item.index === seatIndex) return item.label;
      }
    }
    const fallbackRow = String.fromCharCode(65 + Math.floor(seatIndex / 5));
    return `${fallbackRow}${(seatIndex % 5) + 1}`;
  }

  function emitRealtimeWithAck(event, payload, callback, timeoutMs = 4000) {
    if (!useServerlessP2P && socket && socket.connected) {
      let settled = false;
      const t = setTimeout(() => {
        if (!settled) {
          settled = true;
          if (callback) callback(null);
        }
      }, timeoutMs);
      socket.emit(event, payload, (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        if (callback) callback(res);
      });
      return true;
    }
    if (roomWs && roomWs.readyState === WebSocket.OPEN) {
      const ackId = `ack_${++wsAckSeq}_${Date.now()}`;
      const timer = setTimeout(() => {
        wsPendingAcks.delete(ackId);
        if (callback) callback(null);
      }, timeoutMs);
      wsPendingAcks.set(ackId, { callback, timer });
      try {
        roomWs.send(JSON.stringify({ event, type: event, payload, ackId }));
        return true;
      } catch (_) {
        clearTimeout(timer);
        wsPendingAcks.delete(ackId);
      }
    }
    return false;
  }

  const clockProbeHistory = [];
  function applyBestClockSample() {
    const samples = clockProbeHistory;
    const cutoff = Date.now() - 90000;
    for (let i = samples.length - 1; i >= 0; i--) if (samples[i].t0 < cutoff) samples.splice(i, 1);
    if (!samples.length) return;
    // Relógio do aparelho mudou (ajuste automático, suspensão): descarta medições antigas que não batem mais.
    const latest = samples.reduce((a, b) => (b.t0 > a.t0 ? b : a));
    const offsetOf = (x) => x.serverNow - (x.t0 + x.rtt / 2);
    if (samples.length > 1 && latest.rtt < 1000 && Math.abs(offsetOf(latest) - clockOffsetMs) > 500 + latest.rtt) {
      samples.splice(0, samples.length, latest);
    }
    samples.sort((a, b) => a.rtt - b.rtt);
    if (samples.length > 30) samples.length = 30;
    const best = samples[0];
    clockOffsetMs = best.serverNow - (best.t0 + best.rtt / 2);
    hasCalibratedClock = true;
  }
  function noteClockSample(t0, serverNow) {
    if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) return;
    clockProbeHistory.push({ t0, rtt: Math.max(0, Date.now() - t0), serverNow });
    applyBestClockSample();
  }
  function calibrateServerClock() {
    if (!clockRecalibrationInterval) {
      clockRecalibrationInterval = setInterval(() => {
        if (!roomState || isSessionReplaced) return;
        if (socket?.connected || roomWs?.readyState === WebSocket.OPEN) {
          calibrateServerClock();
        }
      }, CLOCK_RECALIBRATION_INTERVAL_MS);
    }
    const samples = clockProbeHistory;
    let completed = 0;
    const totalProbes = 6;
    const finishProbe = () => {
      completed += 1;
      // Guarda as medições dos últimos minutos e usa a de menor ida e volta (a menos afetada por fila
      // ou CPU ocupada). Uma rodada ruim não estraga mais o relógio de quem já tinha uma boa medição.
      applyBestClockSample();
      if (completed < totalProbes) {
        setTimeout(runSingleProbe, 70);
      }
    };
    const runSingleProbe = () => {
      if (isSessionReplaced) return;
      const t0 = Date.now();
      const sent = emitRealtimeWithAck(
        'clock_ping',
        { clientTime: t0 },
        (ack) => {
          const t1 = Date.now();
          const sNow = ack && (typeof ack.serverNow === 'number' ? ack.serverNow : typeof ack.serverTimestamp === 'number' ? ack.serverTimestamp : null);
          if (sNow !== null) {
            samples.push({ t0, rtt: Math.max(0, t1 - t0), serverNow: sNow });
          }
          finishProbe();
        },
        1500
      );
      if (!sent) return;
    };
    runSingleProbe();
  }

  function closeActiveRoomTransport({ keepSocketIo = false } = {}) {
    if (roomWsReconnectTimer) {
      clearTimeout(roomWsReconnectTimer);
      roomWsReconnectTimer = null;
    }
    if (p2pRetryTimer) {
      clearTimeout(p2pRetryTimer);
      p2pRetryTimer = null;
    }
    if (p2pPruneTimer) {
      clearInterval(p2pPruneTimer);
      p2pPruneTimer = null;
    }
    if (roomWs) {
      try {
        roomWs.onopen = null;
        roomWs.onmessage = null;
        roomWs.onclose = null;
        roomWs.onerror = null;
        roomWs.close();
      } catch (_) {}
      roomWs = null;
    }
    if (guestConnToHost) {
      try { guestConnToHost.close(); } catch (_) {}
      guestConnToHost = null;
    }
    for (const c of hostConnections.values()) {
      try { c.close(); } catch (_) {}
    }
    hostConnections.clear();
    if (peerInstance) {
      try { peerInstance.destroy(); } catch (_) {}
      peerInstance = null;
    }
    isP2PHost = false;
    if (!keepSocketIo && socket && socket.connected) {
      try { socket.disconnect(); } catch (_) {}
    }
  }

  function connectWorkerRoomWebSocket(creds, onInitialJoinDone) {
    if (rtConfig.isLocal || rtConfig.blockedPreviewToProd || isSessionReplaced) return false;
    const wsBase = rtConfig.backendOrigin.replace(/^http/i, 'ws').replace(/\/+$/, '');
    const wsUrl = `${wsBase}/api/rooms/${encodeURIComponent(creds.roomId)}/ws`;
    closeActiveRoomTransport({ keepSocketIo: true });
    let initialResolved = false;
    try {
      const ws = new WebSocket(wsUrl);
      roomWs = ws;
      const openTimeout = setTimeout(() => {
        if (!initialResolved && ws.readyState !== WebSocket.OPEN) {
          initialResolved = true;
          try { ws.close(); } catch (_) {}
          if (onInitialJoinDone) onInitialJoinDone(null);
        }
      }, 3000);

      ws.onopen = () => {
        clearTimeout(openTimeout);
        useServerlessP2P = false;
        const joinT0 = Date.now();
        emitRealtimeWithAck(
          'join_room',
          {
            roomId: creds.roomId,
            resumeToken: getFilmResumeToken(creds.roomId),
            roomName: creds.roomId,
            password: creds.password || '',
            inviteCode: creds.password || '',
            userName: creds.userName,
            avatar: creds.avatar,
            preferredSeat: getSavedSeatForRoom(creds.roomId),
            clientId: getOrCreateClientId()
          },
          (ack) => {
            if (!initialResolved) {
              initialResolved = true;
              if (onInitialJoinDone) onInitialJoinDone(ack, joinT0);
              else if (ack?.success) handleJoinRoomAck(ack, creds, joinT0, false);
            } else if (ack && ack.success) {
              handleJoinRoomAck(ack, creds, joinT0, false);
            }
            calibrateServerClock();
          },
          4500
        );
      };

      ws.onmessage = (ev) => {
        if (ws !== roomWs) return;
        let msg = null;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (!msg) return;
        if (msg.ackId && wsPendingAcks.has(msg.ackId)) {
          const rec = wsPendingAcks.get(msg.ackId);
          clearTimeout(rec.timer);
          wsPendingAcks.delete(msg.ackId);
          if (rec.callback) rec.callback(msg.data !== undefined ? msg.data : msg);
          return;
        }
        const evName = msg.event || msg.type;
        const evData = msg.data !== undefined ? msg.data : msg.payload !== undefined ? msg.payload : msg;
        if (evName) handleIncomingRoomEvent(evName, evData);
      };

      ws.onclose = () => {
        if (!initialResolved) {
          initialResolved = true;
          clearTimeout(openTimeout);
          if (onInitialJoinDone) { onInitialJoinDone(null); return; }
        }
        if (isSessionReplaced || !activeRoomCredentials) return;
        if (roomWsReconnectTimer) clearTimeout(roomWsReconnectTimer);
        roomWsReconnectTimer = setTimeout(() => {
          if (!isSessionReplaced && activeRoomCredentials) {
            connectWorkerRoomWebSocket(activeRoomCredentials, null);
          }
        }, 1500);
      };

      ws.onerror = () => {};
      return true;
    } catch (_) {
      if (onInitialJoinDone) onInitialJoinDone(null);
      return false;
    }
  }

  function handleJoinRoomAck(response, creds, joinSentAtMs, navigateToCinema = true) {
    if (!response || !response.success || !response.room) return false;
    if (response.resumeToken) {
      try { sessionStorage.setItem('cp_resume_' + response.room.id, response.resumeToken); } catch {}
    }
    if (response.mySocketId) mySocketId = response.mySocketId;
    if (response.myPublicId) myPublicId = response.myPublicId;
    if (response.resumed !== undefined || response.myPublicId !== undefined) {
      serverContractV2 = true;
    }
    if (typeof response.serverNow === 'number') noteClockSample(joinSentAtMs || Date.now(), response.serverNow);
    joinInFlightKey = '';
    joinInFlightAt = 0;
    activeRoomCredentials = {
      roomId: response.room.id || creds.roomId,
      password: creds.password || '',
      userName: creds.userName,
      avatar: creds.avatar
    };
    const seatsArr = Array.isArray(response.room.seats) ? response.room.seats : [];
    const mySeatObj = seatsArr.find((s) => isMySeatOccupant(s));
    if (mySeatObj && Number.isInteger(mySeatObj.seatIndex)) {
      saveSeatForRoom(activeRoomCredentials.roomId, mySeatObj.seatIndex);
    }
    if (useServerlessP2P) ensureRoomBroadcastChannel(activeRoomCredentials.roomId);
    if (lobbyModal) lobbyModal.classList.add('hidden');
    if (sessionReplacedBanner) sessionReplacedBanner.classList.add('hidden');

    if (navigateToCinema) {
      const targetPath = '/filmes';
      const query = new URLSearchParams({ room: activeRoomCredentials.roomId });
      if (rtConfig.isVercelPreview && new URLSearchParams(location.search).has('api')) query.set('api', rtConfig.backendOrigin);
      const newUrl = targetPath + '?' + query;
      try { window.history.replaceState({ path: newUrl }, '', newUrl); } catch (_) {}
      switchMainView('cinema', { pushUrl: false });
    }

    applyRoomState(response.room, { fromJoinAck: true });
    if (!amIHost(roomState)) applyAuthoritativePlaybackToGuest(roomState.playback, { forceImmediateSeek: true });
    if (pendingMediaAfterJoin && iCanControl()) {
      const toSend = pendingMediaAfterJoin;
      pendingMediaAfterJoin = null;
      sendRoomAction('change_media', toSend);
    }
    calibrateServerClock();
    return true;
  }

  function performJoinRoomRequest(creds, { navigateToCinema = true, onError = null } = {}) {
    if (isSessionReplaced) return;
    const roomId = String(creds.roomId || 'SALA-POMPEIA').trim().toUpperCase();
    const cleanCreds = {
      roomId,
      password: creds.password || '',
      userName: String(creds.userName || '').trim(),
      avatar: creds.avatar || selectedAvatar || '🍿'
    };
    if (!cleanCreds.userName) return;

    const reqKey = `${cleanCreds.roomId}:${cleanCreds.userName}:${cleanCreds.password}`;
    if (joinInFlightKey === reqKey && Date.now() - joinInFlightAt < 1800) return;
    joinInFlightKey = reqKey;
    joinInFlightAt = Date.now();

    const joinPayload = {
      roomId: cleanCreds.roomId,
      resumeToken: getFilmResumeToken(cleanCreds.roomId),
      roomName: cleanCreds.roomId,
      password: cleanCreds.password,
      inviteCode: cleanCreds.password,
      userName: cleanCreds.userName,
      avatar: cleanCreds.avatar,
      preferredSeat: getSavedSeatForRoom(cleanCreds.roomId),
      clientId: getOrCreateClientId()
    };

    const handleJoinAuthOrError = (errMsg, requiresAuth = false) => {
      joinInFlightKey = '';
      joinInFlightAt = 0;
      const finalMsg = errMsg || (requiresAuth ? 'Informe a senha ou código de convite para entrar nesta sala.' : '');
      if (requiresAuth && lobbyModal) {
        lobbyModal.classList.remove('hidden');
        if (roomIdInput && cleanCreds.roomId) roomIdInput.value = cleanCreds.roomId;
        if (roomPasswordInput) {
          roomPasswordInput.placeholder = 'Senha ou código de convite';
          roomPasswordInput.focus();
        }
      }
      if (finalMsg) {
        if (onError) onError(finalMsg);
        else if (lobbyError && lobbyModal) {
          lobbyError.textContent = finalMsg;
          lobbyError.classList.remove('hidden');
          lobbyModal.classList.remove('hidden');
        }
      }
    };

    const tryFallbackOrError = (errMsg, requiresAuth = false) => {
      if (errMsg || requiresAuth) {
        handleJoinAuthOrError(errMsg, requiresAuth);
        return;
      }
      if (rtConfig.isLocal) {
        joinInFlightKey = '';
        joinInFlightAt = 0;
        if (onError) onError('Servidor local desconectado. Tentando reconectar...');
        activeRoomCredentials = cleanCreds;
        return;
      }
      const triedWs = connectWorkerRoomWebSocket(cleanCreds, function onWsJoin(wsAck, wsT0) {
        // Sala cheia só por lugares guardados para quem acabou de sair: espera o lugar vencer e tenta de novo.
        if (wsAck && wsAck.error && Number(wsAck.retryAfterMs) > 0 && Number(wsAck.retryAfterMs) <= 20000 && !isSessionReplaced) {
          try { roomWs && roomWs.close(); } catch (_) {}
          roomWs = null;
          if (onError) onError(`Sala cheia. Um lugar libera em ${Math.ceil(Number(wsAck.retryAfterMs) / 1000)} s, entrando em seguida...`);
          setTimeout(() => connectWorkerRoomWebSocket(cleanCreds, onWsJoin), Number(wsAck.retryAfterMs));
          return;
        }
        if (wsAck && (wsAck.error || wsAck.authRequired || wsAck.code === 'auth_required' || wsAck.code === 'invite_required' || wsAck.code === 'unauthorized')) {
          const needsAuth = Boolean(wsAck.authRequired || wsAck.code === 'auth_required' || wsAck.code === 'invite_required' || wsAck.code === 'unauthorized');
          handleJoinAuthOrError(wsAck.error, needsAuth);
          return;
        }
        if (wsAck && handleJoinRoomAck(wsAck, cleanCreds, wsT0, navigateToCinema)) {
          return;
        }
        joinInFlightKey = '';
        joinInFlightAt = 0;
        handleJoinAuthOrError('Conexão com a sala indisponível. Tente novamente.', false);
      });
      if (!triedWs) {
        joinInFlightKey = '';
        joinInFlightAt = 0;
        if (rtConfig.blockedPreviewToProd) {
          startServerlessP2PRoom(cleanCreds.roomId, cleanCreds.userName, cleanCreds.avatar, navigateToCinema, pendingMediaAfterJoin);
        } else {
          handleJoinAuthOrError('Conexão com a sala indisponível. Tente novamente.', false);
        }
      }
    };

    if (!useServerlessP2P && socket) {
      if (socket.connected) {
        const joinT0 = Date.now();
        emitRealtimeWithAck(
          'join_room',
          joinPayload,
          (response) => {
            if (response && (response.error || response.authRequired || response.code === 'auth_required' || response.code === 'invite_required' || response.code === 'unauthorized')) {
              const needsAuth = Boolean(response.authRequired || response.code === 'auth_required' || response.code === 'invite_required' || response.code === 'unauthorized');
              tryFallbackOrError(response.error, needsAuth);
              return;
            }
            if (response && handleJoinRoomAck(response, cleanCreds, joinT0, navigateToCinema)) {
              return;
            }
            tryFallbackOrError('');
          },
          4500
        );
        return;
      }
      if (rtConfig.isLocal) {
        activeRoomCredentials = { ...cleanCreds, pendingCinemaNavigation: Boolean(navigateToCinema) };
        socket.connect();
        return;
      }
    }

    tryFallbackOrError('');
  }

  let roomBroadcastChannel = null;
  function ensureRoomBroadcastChannel(roomId) {
    if (!roomId || typeof BroadcastChannel !== 'function') return;
    const channelName = `cine_pompeia_room_${roomId}`;
    if (roomBroadcastChannel && roomBroadcastChannel.name === channelName) return;
    if (roomBroadcastChannel) {
      try { roomBroadcastChannel.close(); } catch (_) {}
    }
    roomBroadcastChannel = new BroadcastChannel(channelName);
    roomBroadcastChannel.onmessage = (ev) => {
      const msg = ev && ev.data;
      if (!msg || msg.originId === mySocketId) return;
      if (msg.event === 'seat_reaction' && msg.data) {
        handleIncomingRoomEvent('seat_reaction', msg.data);
      } else if (msg.event === 'select_seat' && isP2PHost && msg.senderId) {
        handleP2PActionAsHost(msg.senderId, 'select_seat', msg.data || {});
      } else if (msg.event === 'room_state' && msg.data && !isP2PHost) {
        applyRoomState(msg.data);
      }
    };
  }

  function ensureDefaultCinemaSession(initialMedia = null) {
    if (roomState || hasAutoJoinedDefaultRoom) return;
    if (initialMedia) pendingMediaAfterJoin = initialMedia;
    if (!hasConfirmedUserIdentity()) {
      if (lobbyModal) lobbyModal.classList.remove('hidden');
      return;
    }
    const urlRoom = new URLSearchParams(window.location.search).get('room');
    const targetRoom = (urlRoom || (roomIdInput && roomIdInput.value.trim()) || '').toUpperCase();
    if (!targetRoom) {
      if (lobbyModal) lobbyModal.classList.remove('hidden');
      return;
    }
    hasAutoJoinedDefaultRoom = true;
    const ident = getSavedUserIdentity();
    selectedAvatar = ident.avatar || selectedAvatar;
    performJoinRoomRequest(
      { roomId: targetRoom, password: roomPasswordInput ? roomPasswordInput.value : '', userName: ident.name, avatar: selectedAvatar },
      {
        navigateToCinema: Boolean(urlRoom || initialMedia),
        onError: (msg) => {
          hasAutoJoinedDefaultRoom = false;
          if (lobbyError && lobbyModal) {
            lobbyError.textContent = msg;
            lobbyError.classList.remove('hidden');
            lobbyModal.classList.remove('hidden');
          }
        }
      }
    );
  }

  function stopMoviePlaybackQuietly() {
    try {
      if (!nativeVideo.paused) nativeVideo.pause();
      if (compatSidecarAudio && !compatSidecarAudio.paused) compatSidecarAudio.pause();
    } catch (_) {}
    if (drivePreviewIframe && drivePreviewIframe.src !== 'about:blank') {
      drivePreviewIframe.src = 'about:blank';
    }
    if (typeof resetSeekPreviewCaptureState === 'function') {
      resetSeekPreviewCaptureState();
    }
    lastLoadedMediaSignature = '';
  }

  function updateBrowserRoute(targetPath, pushUrl = true) {
    if (!pushUrl) return;
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (currentFull === targetPath) return;
    try {
      window.history.pushState({ path: targetPath }, '', targetPath);
    } catch (_) {}
  }

  function switchMainView(view, options = {}) {
    const pushUrl = options.pushUrl !== false;

    if (view === 'portal') {
      stopMoviePlaybackQuietly();
      if (window.CineWatchTogether) {
        window.CineWatchTogether.leaveView();
      }
      document.body.classList.add('portal-active');
      document.body.classList.remove('experience-movies', 'experience-watch-together', 'wt-section-lives');
      document.title = 'Pompeia — O que vamos assistir hoje?';
      if (entryPortalView) entryPortalView.classList.remove('hidden');
      triggerPortalIntroOnce();
      streamingHomeView.classList.add('hidden');
      cinemaRoomView.classList.add('hidden');
      if (lobbyModal) lobbyModal.classList.add('hidden');
      if (navPortalBtn) navPortalBtn.classList.add('active');
      navCatalogBtn.classList.remove('active');
      navCinemaRoomBtn.classList.remove('active');
      if (navWatchTogetherBtn) navWatchTogetherBtn.classList.remove('active');
    if (navLivesBtn) navLivesBtn.classList.remove('active');
      updateBrowserRoute('/', pushUrl);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    document.body.classList.remove('portal-active');
    if (entryPortalView) entryPortalView.classList.add('hidden');
    if (navPortalBtn) navPortalBtn.classList.remove('active');

    if (view === 'watch-together' || view === 'lives') {
      const isLives = view === 'lives';
      stopMoviePlaybackQuietly();
      document.body.classList.remove('experience-movies');
      document.body.classList.add('experience-watch-together');
      document.body.classList.toggle('wt-section-lives', isLives);
      document.title = isLives ? 'Pompeia — Lives' : 'Pompeia — Assistir Outros Conteúdos';

      streamingHomeView.classList.add('hidden');
      cinemaRoomView.classList.add('hidden');
      navCatalogBtn.classList.remove('active');
      navCinemaRoomBtn.classList.remove('active');
      if (navWatchTogetherBtn) navWatchTogetherBtn.classList.toggle('active', !isLives);
      if (navLivesBtn) navLivesBtn.classList.toggle('active', isLives);
      if (lobbyModal && !lobbyModal.classList.contains('hidden')) {
        lobbyModal.classList.add('hidden');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (window.CineWatchTogether) {
        window.CineWatchTogether.enterView({ ...options, pushUrl, mode: isLives ? 'lives' : 'default' });
      }
      return;
    }

    document.body.classList.remove('experience-watch-together', 'wt-section-lives');
    document.body.classList.add('experience-movies');
    document.title = 'Pompeia — Filmes';

    if (window.CineWatchTogether) {
      window.CineWatchTogether.leaveView();
    }
    if (navWatchTogetherBtn) navWatchTogetherBtn.classList.remove('active');
    if (navLivesBtn) navLivesBtn.classList.remove('active');

    ensureMoviesCatalogLoaded();

    const roomParam = new URLSearchParams(window.location.search).get('room');
    const filmesUrl = roomParam ? `/filmes?room=${encodeURIComponent(roomParam)}` : '/filmes';
    updateBrowserRoute(filmesUrl, pushUrl);

    if (view === 'cinema') {
      if (!roomState) ensureDefaultCinemaSession();
      streamingHomeView.classList.add('hidden');
      cinemaRoomView.classList.remove('hidden');
      navCinemaRoomBtn.classList.add('active');
      navCatalogBtn.classList.remove('active');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (roomState && !lastLoadedMediaSignature) {
        updatePlayerMedia(roomState.media, roomState.playback);
      }
    } else {
      stopMoviePlaybackQuietly();

      cinemaRoomView.classList.add('hidden');
      streamingHomeView.classList.remove('hidden');
      triggerCatalogIntroOnce();
      navCatalogBtn.classList.add('active');
      navCinemaRoomBtn.classList.remove('active');

      if (options.showLobbyIfUnjoined && !roomState) {
        if (hasConfirmedUserIdentity() && roomParam) {
          ensureDefaultCinemaSession();
        } else if (lobbyModal) {
          lobbyModal.classList.remove('hidden');
        }
      }
    }
  }

  const navigateToPortal = () => switchMainView('portal', { pushUrl: true });
  logoHomeBtn.addEventListener('click', navigateToPortal);
  logoHomeBtn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      navigateToPortal();
    }
  });
  if (navPortalBtn) navPortalBtn.addEventListener('click', navigateToPortal);
  const wtBackToPortalBtn = document.getElementById('wtBackToPortalBtn');
  if (wtBackToPortalBtn) wtBackToPortalBtn.addEventListener('click', navigateToPortal);
  navCatalogBtn.addEventListener('click', () => switchMainView('catalog', { pushUrl: true }));
  navCinemaRoomBtn.addEventListener('click', () => switchMainView('cinema', { pushUrl: true }));
  if (navWatchTogetherBtn) {
    navWatchTogetherBtn.addEventListener('click', () => switchMainView('watch-together', { pushUrl: true }));
  }
  if (navLivesBtn) {
    navLivesBtn.addEventListener('click', () => switchMainView('lives', { pushUrl: true }));
  }
  playerBackToCatalogBtn.addEventListener('click', () => switchMainView('catalog', { pushUrl: true }));

  if (portalCardMovies) {
    portalCardMovies.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      portalCardMovies.classList.add('is-activating');
      setTimeout(() => {
        portalCardMovies.classList.remove('is-activating');
        switchMainView('catalog', { pushUrl: true });
      }, 90);
    });
  }

  if (portalCardWatchTogether) {
    portalCardWatchTogether.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      portalCardWatchTogether.classList.add('is-activating');
      setTimeout(() => {
        portalCardWatchTogether.classList.remove('is-activating');
        switchMainView('watch-together', { pushUrl: true });
      }, 90);
    });
  }

  if (portalCardLives) {
    portalCardLives.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      portalCardLives.classList.add('is-activating');
      setTimeout(() => {
        portalCardLives.classList.remove('is-activating');
        switchMainView('lives', { pushUrl: true });
      }, 90);
    });
  }

  if (roomPillEl && lobbyModal) {
    roomPillEl.style.cursor = 'pointer';
    roomPillEl.addEventListener('click', () => {
      loadActiveRooms();
      lobbyModal.classList.remove('hidden');
    });
  }

  function syncViewFromCurrentUrl() {
    const pathname = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(window.location.search);
    const roomQuery = params.get('room');

    if (window.CineWatchTogether) {
      const wtInfo = window.CineWatchTogether.isWatchTogetherPath(pathname);
      if (wtInfo && wtInfo.isWatchTogetherRoute) {
        switchMainView(wtInfo.mode === 'lives' ? 'lives' : 'watch-together', { roomId: wtInfo.roomId, pushUrl: false });
        return true;
      }
    }

    if (pathname === '/filmes' || pathname.startsWith('/filmes/')) {
      switchMainView('catalog', { pushUrl: false, showLobbyIfUnjoined: Boolean(roomQuery) });
      return true;
    }

    if (pathname === '/' && roomQuery) {
      switchMainView('catalog', { pushUrl: false, showLobbyIfUnjoined: true });
      return true;
    }

    switchMainView('portal', { pushUrl: false });
    return true;
  }

  window.addEventListener('popstate', () => {
    syncViewFromCurrentUrl();
  });

  function cleanupRoomConnectionsOnUnload() {
    if (hasCleanedUpUnload) return;
    hasCleanedUpUnload = true;
    const leavePayload = {
      roomId: (roomState && roomState.id) || (activeRoomCredentials && activeRoomCredentials.roomId) || '',
      clientId: getOrCreateClientId()
    };
    try {
      if (leavePayload.roomId) {
        if (!useServerlessP2P && socket && socket.connected) {
          socket.emit('leave_room', leavePayload);
        } else if (roomWs && roomWs.readyState === WebSocket.OPEN) {
          roomWs.send(JSON.stringify({ event: 'leave_room', type: 'leave_room', payload: leavePayload }));
        } else if (guestConnToHost && guestConnToHost.open) {
          guestConnToHost.send({ event: 'leave_room', senderId: mySocketId, clientId: leavePayload.clientId, payload: leavePayload });
        }
      }
    } catch (_) {}
    try {
      if (roomBroadcastChannel) {
        roomBroadcastChannel.close();
        roomBroadcastChannel = null;
      }
    } catch (_) {}
    closeActiveRoomTransport({ keepSocketIo: false });
  }

  window.addEventListener('beforeunload', cleanupRoomConnectionsOnUnload);
  window.addEventListener('pagehide', cleanupRoomConnectionsOnUnload);
  window.addEventListener('pageshow', (ev) => {
    hasCleanedUpUnload = false;
    if (ev && ev.persisted && activeRoomCredentials && !isSessionReplaced) {
      performJoinRoomRequest(activeRoomCredentials, { navigateToCinema: false });
    }
  });

  function sendRoomAction(event, payload) {
    if (isSessionReplaced) return;
    if (event === 'playback_command') payload = { ...payload, sampledAt: nowServer() };
    if (!useServerlessP2P && socket && socket.connected) {
      socket.emit(event, payload);
      return;
    }
    if (roomWs && roomWs.readyState === WebSocket.OPEN) {
      try {
        roomWs.send(JSON.stringify({ event, type: event, payload }));
        return;
      } catch (_) {}
    }
    if (!roomState) {
      ensureDefaultCinemaSession();
      if (!roomState) return;
    }
    if (roomBroadcastChannel && roomState) {
      try {
        if (event === 'send_reaction') {
          const me = roomState.seats.find((s) => isMySeatOccupant(s));
          roomBroadcastChannel.postMessage({
            originId: mySocketId,
            event: 'seat_reaction',
            data: {
              socketId: mySocketId,
              publicId: myPublicId || mySocketId,
              userName: (me && me.name) || getSavedUserIdentity().name || 'Convidado',
              seatIndex: me ? me.seatIndex : -1,
              emoji: (payload && payload.emoji) || '🍿'
            }
          });
        } else if (event === 'select_seat' && !isP2PHost) {
          roomBroadcastChannel.postMessage({ originId: mySocketId, senderId: mySocketId, event, data: payload });
        }
      } catch (_) {}
    }
    if (isP2PHost) {
      handleP2PActionAsHost(mySocketId, event, payload);
    } else if (guestConnToHost && guestConnToHost.open) {
      guestConnToHost.send({ senderId: mySocketId, event, payload });
    }
  }

  function broadcastFromP2PHost(event, data) {
    for (const conn of hostConnections.values()) {
      if (conn && conn.open) {
        try {
          conn.send({ event, data });
        } catch (_) {}
      }
    }
    handleIncomingRoomEvent(event, data);
  }

  const seenNoticeIds = new Set();
  const activeNoticeRecords = [];
  const legacySeatNoticeCooldown = new Map();

  function removeNoticeRecord(rec) {
    if (!rec) return;
    clearTimeout(rec.fadeTimer);
    clearTimeout(rec.removeTimer);
    if (rec.el && rec.el.parentNode) {
      rec.el.parentNode.removeChild(rec.el);
    }
    const idx = activeNoticeRecords.indexOf(rec);
    if (idx >= 0) activeNoticeRecords.splice(idx, 1);
  }

  function showRoomNotice(notice) {
    if (!chatNoticesLayer || !notice || !notice.text) return;
    if (notice.id) {
      if (seenNoticeIds.has(notice.id)) return;
      seenNoticeIds.add(notice.id);
      if (seenNoticeIds.size > 200) {
        const firstKey = seenNoticeIds.values().next().value;
        seenNoticeIds.delete(firstKey);
      }
    }
    while (activeNoticeRecords.length >= 3) {
      removeNoticeRecord(activeNoticeRecords[0]);
    }
    const ttlMs = Math.min(15000, Math.max(600, Number(notice.ttlMs) || 4500));
    const el = document.createElement('div');
    el.className = 'room-notice-item';
    if (notice.kind) el.dataset.noticeKind = String(notice.kind);
    el.textContent = String(notice.text);
    chatNoticesLayer.appendChild(el);

    const reducedMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      el.classList.add('is-visible');
    } else {
      requestAnimationFrame(() => {
        el.classList.add('is-visible');
      });
    }

    const fadeLeadMs = reducedMotion ? 0 : Math.min(240, Math.floor(ttlMs * 0.25));
    const rec = { el, fadeTimer: null, removeTimer: null };
    activeNoticeRecords.push(rec);

    rec.fadeTimer = setTimeout(() => {
      el.classList.remove('is-visible');
      el.classList.add('is-leaving');
    }, Math.max(50, ttlMs - fadeLeadMs));

    rec.removeTimer = setTimeout(() => {
      removeNoticeRecord(rec);
    }, ttlMs + 40);
  }

  function handleSessionReplacedEvent(data) {
    isSessionReplaced = true;
    if (socket) {
      try {
        if (socket.io && socket.io.opts) socket.io.opts.reconnection = false;
        socket.disconnect();
      } catch (_) {}
    }
    if (roomWs) {
      try {
        roomWs.onclose = null;
        roomWs.close();
      } catch (_) {}
      roomWs = null;
    }
    if (roomWsReconnectTimer) {
      clearTimeout(roomWsReconnectTimer);
      roomWsReconnectTimer = null;
    }
    stopMoviePlaybackQuietly();
    const msgText = (data && data.message) || 'Você abriu a sala em outra aba';
    if (sessionReplacedText) sessionReplacedText.textContent = msgText;
    if (sessionReplacedBanner) sessionReplacedBanner.classList.remove('hidden');
  }

  if (reclaimSessionBtn) {
    reclaimSessionBtn.addEventListener('click', () => {
      isSessionReplaced = false;
      if (sessionReplacedBanner) sessionReplacedBanner.classList.add('hidden');
      if (socket && socket.io && socket.io.opts) {
        socket.io.opts.reconnection = true;
      }
      if (activeRoomCredentials) {
        if (socket && !socket.connected) socket.connect();
        performJoinRoomRequest(activeRoomCredentials, { navigateToCinema: true });
      }
    });
  }

  function acceptIncomingPlaybackVersion(playback) {
    if (!playback) return false;
    if (typeof playback.stateVersion === 'number') {
      if (playback.stateVersion < lastAppliedPlaybackVersion) {
        return false;
      }
      lastAppliedPlaybackVersion = playback.stateVersion;
    }
    return true;
  }

  function handleIncomingRoomEvent(event, data) {
    if (!data && event !== 'session_replaced') return;
    if (event === 'session_replaced') {
      handleSessionReplacedEvent(data);
    } else if (event === 'room_notice') {
      serverContractV2 = true;
      showRoomNotice(data);
    } else if (event === 'room_state') {
      applyRoomState(data);
    } else if (event === 'media_changed') {
      if (!roomState) return;
      roomState.media = data.media;
      if (data.playback) {
        lastAppliedPlaybackVersion = typeof data.playback.stateVersion === 'number' ? data.playback.stateVersion : -1;
        roomState.playback = normalizePlaybackSnapshot({
          ...data.playback,
          serverTimestamp: data.playback.serverTimestamp || data.playback.timestamp || nowServer(),
          receivedAtLocalMs: Date.now()
        });
      }
      lastLoadedMediaSignature = '';
      updateRoomMovieMetadataUi(data.media);
      updatePlayerMedia(data.media, roomState.playback);
      switchMainView('cinema', { pushUrl: false });
    } else if (event === 'playback_sync') {
      if (!roomState) return;
      if (!acceptIncomingPlaybackVersion(data)) return;
      roomState.playback = normalizePlaybackSnapshot({
        status: data.status,
        currentTime: Number(data.currentTime) || 0,
        playbackRate: Number(data.playbackRate) > 0 ? Number(data.playbackRate) : 1,
        serverTimestamp: typeof data.serverTimestamp === 'number' ? data.serverTimestamp : (typeof data.timestamp === 'number' ? data.timestamp : nowServer()),
        sampledAt: data.sampledAt,
        stateVersion: data.stateVersion,
        isBuffering: Boolean(data.isBuffering),
        hold: data.hold || null,
        startAt: data.startAt,
        startInMs: data.startInMs,
        receivedAtLocalMs: Date.now()
      });
      if (!data.hold) stopReadinessReporting();
      if (!amIHost(roomState) || data.forceApplyOnHost || (roomUsesReadyBarrier() && (data.hold || data.startAt))) {
        applyAuthoritativePlaybackToGuest(roomState.playback, {
          forceImmediateSeek: true
        });
      } else {
        updateSyncStatusUi(measureRealDriftSec(roomState.playback));
      }
    } else if (event === 'playback_heartbeat') {
      if (!roomState) return;
      if (typeof data.stateVersion === 'number' && data.stateVersion < lastAppliedPlaybackVersion) return;
      const hbStamp = typeof data.serverTimestamp === 'number' ? data.serverTimestamp : (typeof data.timestamp === 'number' ? data.timestamp : nowServer());
      if (hasCalibratedClock && nowServer() - hbStamp > 6000) return;
      if (typeof data.stateVersion === 'number') {
        lastAppliedPlaybackVersion = data.stateVersion;
      }
      const prevStatus = roomState.playback ? roomState.playback.status : null;
      roomState.playback = normalizePlaybackSnapshot({
        status: data.status,
        currentTime: Number(data.currentTime) || 0,
        playbackRate: Number(data.playbackRate) > 0 ? Number(data.playbackRate) : 1,
        serverTimestamp: hbStamp,
        sampledAt: data.sampledAt,
        isBuffering: Boolean(data.isBuffering),
        stateVersion: data.stateVersion,
        hold: data.hold || null,
        startAt: data.startAt,
        startInMs: data.startInMs,
        receivedAtLocalMs: Date.now()
      });
      if (roomUsesReadyBarrier() && data.hold) {
        applyHeldOrScheduledStart(roomState.playback);
        return;
      }
      const liveDrift = measureRealDriftSec(roomState.playback);
      updateSyncStatusUi(liveDrift);
      if (!amIHost(roomState) && !isLoadSequenceActive && nativeVideo.readyState >= 1) {
        if (prevStatus !== roomState.playback.status || Math.abs(liveDrift) > SYNC_DRIFT_HARD_SEEK_SEC) {
          applyAuthoritativePlaybackToGuest(roomState.playback);
        }
      }
    } else if (event === 'clapperboard_countdown') {
      runClapperboardVisual(data);
    } else if (event === 'chat_message') {
      if (data && data.type === 'system') {
        if (!serverContractV2 && data.text) {
          const seatMatch = String(data.text).match(/^(.+?)\s+mudou para a poltrona/i);
          if (seatMatch) {
            const actorKey = seatMatch[1].trim();
            const prevAt = legacySeatNoticeCooldown.get(actorKey) || 0;
            if (Date.now() - prevAt < 3000) return;
            legacySeatNoticeCooldown.set(actorKey, Date.now());
          }
          showRoomNotice({ id: data.id, kind: 'legacy', text: data.text, ttlMs: 4500 });
        }
        return;
      }
      appendChatMessage(data);
    } else if (event === 'seat_reaction') {
      spawnFloatingReaction(data);
    } else if (event === 'catalog_synced') {
      applyCatalogSyncedPayload(data);
    }
  }

  function handleP2PActionAsHost(senderId, event, payload) {
    if (!roomState) return;
    const maxSeats = Number(roomState.maxSeats) || 20;
    const canCtrl = roomState.hostSocketId === senderId || roomState.freeControl;
    const participant = roomState.seats.find((s) => s && s.socketId === senderId);

    if (event === 'select_seat') {
      const idx = Number(payload.seatIndex);
      if (idx >= 0 && idx < maxSeats && (!roomState.seats[idx] || roomState.seats[idx].socketId === senderId)) {
        const oldIdx = roomState.seats.findIndex((s) => s && s.socketId === senderId);
        if (oldIdx >= 0 && participant) {
          roomState.seats[oldIdx] = null;
          participant.seatIndex = idx;
          roomState.seats[idx] = participant;
          if (senderId === mySocketId) saveSeatForRoom(roomState.id, idx);
          const seatLabel = getSeatLabelForIndex(roomState, idx);
          const prevNoticeAt = legacySeatNoticeCooldown.get(senderId) || 0;
          if (Date.now() - prevNoticeAt >= 3000) {
            legacySeatNoticeCooldown.set(senderId, Date.now());
            broadcastRoomNoticeFromP2PHost(`${participant.avatar} ${participant.name} mudou para a poltrona ${seatLabel}.`, 'seat');
          }
          broadcastFromP2PHost('room_state', roomState);
          if (roomBroadcastChannel) {
            try {
              roomBroadcastChannel.postMessage({ originId: mySocketId, event: 'room_state', data: roomState });
            } catch (_) {}
          }
        }
      }
    } else if (event === 'change_media' && canCtrl) {
      roomState.media = { ...roomState.media, ...payload };
      const nextVer = (Number(roomState.playback && roomState.playback.stateVersion) || 0) + 1;
      roomState.playback = { status: 'paused', currentTime: 0, playbackRate: 1, serverTimestamp: Date.now(), stateVersion: nextVer };
      if (participant && payload.title) {
        broadcastRoomNoticeFromP2PHost(`🎬 ${participant.name} colocou no telão: "${roomState.media.title}"`, 'media');
      }
      broadcastFromP2PHost('media_changed', { media: roomState.media, playback: roomState.playback });
      broadcastFromP2PHost('room_state', roomState);
    } else if (event === 'playback_command' && canCtrl) {
      roomState.playback.status = payload.action === 'play' ? 'playing' : payload.action === 'pause' ? 'paused' : roomState.playback.status;
      if (typeof payload.currentTime === 'number') roomState.playback.currentTime = payload.currentTime;
      if (typeof payload.playbackRate === 'number') roomState.playback.playbackRate = payload.playbackRate;
      roomState.playback.serverTimestamp = Date.now();
      roomState.playback.stateVersion = (Number(roomState.playback.stateVersion) || 0) + 1;
      broadcastFromP2PHost('playback_sync', {
        action: payload.action,
        status: roomState.playback.status,
        currentTime: roomState.playback.currentTime,
        playbackRate: roomState.playback.playbackRate,
        serverTimestamp: roomState.playback.serverTimestamp,
        stateVersion: roomState.playback.stateVersion
      });
    } else if (event === 'trigger_clapperboard' && canCtrl) {
      const nextVer = (Number(roomState.playback && roomState.playback.stateVersion) || 0) + 1;
      roomState.playback = { status: 'playing', currentTime: payload.targetTime || 0, playbackRate: 1, serverTimestamp: Date.now(), stateVersion: nextVer };
      broadcastFromP2PHost('clapperboard_countdown', {
        targetTime: payload.targetTime || 0,
        actorName: participant ? participant.name : 'Anfitrião'
      });
    } else if (event === 'toggle_room_setting' && roomState.hostSocketId === senderId) {
      if (payload.setting === 'lights') {
        roomState.lightsOff = !roomState.lightsOff;
        broadcastRoomNoticeFromP2PHost(roomState.lightsOff ? '💡 As luzes foram apagadas.' : '💡 As luzes foram acesas.', 'lights');
      } else if (payload.setting === 'freeControl') {
        roomState.freeControl = !roomState.freeControl;
        broadcastRoomNoticeFromP2PHost(roomState.freeControl ? '🎮 Controle livre ativado!' : '👑 Controle exclusivo do Anfitrião ativado.', 'control');
      }
      broadcastFromP2PHost('room_state', roomState);
    } else if (event === 'transfer_host' && roomState.hostSocketId === senderId) {
      roomState.hostSocketId = payload.targetSocketId;
      roomState.hostPublicId = payload.targetPublicId || payload.targetSocketId;
      broadcastFromP2PHost('room_state', roomState);
    } else if (event === 'send_chat' && participant) {
      const seatLabel = getSeatLabelForIndex(roomState, participant.seatIndex);
      const msg = {
        id: `${Date.now()}-${Math.random()}`,
        type: 'user',
        socketId: senderId,
        publicId: participant.publicId || senderId,
        userName: participant.name,
        avatar: participant.avatar,
        seatLabel,
        text: String(payload.text || '').slice(0, 400),
        timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      };
      roomState.chatHistory.push(msg);
      broadcastFromP2PHost('chat_message', msg);
    } else if (event === 'send_reaction') {
      broadcastFromP2PHost('seat_reaction', {
        socketId: senderId,
        publicId: (participant && participant.publicId) || senderId,
        userName: participant ? participant.name : getSavedUserIdentity().name || 'Anfitrião',
        seatIndex: participant ? participant.seatIndex : -1,
        emoji: payload.emoji || '🍿'
      });
    }
  }

  function broadcastRoomNoticeFromP2PHost(text, kind = 'info') {
    if (!roomState) return;
    const notice = {
      id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      kind,
      text,
      ttlMs: 4500
    };
    broadcastFromP2PHost('room_notice', notice);
  }

  function startServerlessP2PRoom(roomId, userName, avatar, updateUrl = true, initialMedia = null) {
    closeActiveRoomTransport({ keepSocketIo: true });
    useServerlessP2P = true;
    const maxSeats = 20;
    const stableClientId = getOrCreateClientId();
    ensureRoomBroadcastChannel(roomId);
    const firstMovie = initialMedia || allDriveMovies[0] || DEFAULT_LOCAL_MOVIES[0];
    const savedSeat = getSavedSeatForRoom(roomId);
    const initialSeatIndex = savedSeat >= 0 && savedSeat < maxSeats ? savedSeat : 0;
    myPublicId = `pub_${stableClientId}`;
    const myParticipant = {
      socketId: mySocketId,
      clientId: stableClientId,
      publicId: myPublicId,
      name: userName,
      avatar,
      seatIndex: initialSeatIndex,
      connected: true,
      joinedAt: Date.now(),
      lastSeenAt: Date.now()
    };

    const seats = Array(maxSeats).fill(null);
    seats[initialSeatIndex] = myParticipant;

    const initialRoom = {
      id: roomId,
      name: `Sessão ${roomId}`,
      hasPassword: false,
      hostSocketId: mySocketId,
      hostClientId: stableClientId,
      hostPublicId: myPublicId,
      freeControl: false,
      lightsOff: false,
      seats,
      seatLayout: {
        rows: [
          { label: 'A', name: 'VIP', seats: 5 },
          { label: 'B', name: 'MASTER', seats: 5 },
          { label: 'C', name: 'PRIME', seats: 5 },
          { label: 'D', name: 'CLUB', seats: 5 }
        ]
      },
      participantCount: 1,
      maxSeats,
      media: {
        id: firstMovie.id,
        title: firstMovie.title,
        year: firstMovie.year || 'HD',
        category: firstMovie.category || 'Cinema',
        poster: firstMovie.poster,
        backdrop: firstMovie.backdrop || firstMovie.poster,
        overview: firstMovie.overview,
        mediaUrl: firstMovie.mediaUrl || null,
        streamUrl: firstMovie.streamUrl,
        rawUrl: firstMovie.rawUrl,
        duration: firstMovie.duration || 0,
        recommendedCustomPlayerUrl: firstMovie.recommendedCustomPlayerUrl || firstMovie.streamUrl,
        requiresAudioFallbackOrRemux: Boolean(firstMovie.requiresAudioFallbackOrRemux),
        container: firstMovie.container || 'mp4',
        videoCodecs: firstMovie.videoCodecs || [],
        audioCodecs: firstMovie.audioCodecs || [],
        driveFileId: firstMovie.driveFileId || extractDriveFileId(firstMovie.rawUrl),
        playerType: firstMovie.playerType || getOptimalPlayerType(firstMovie.driveFileId || extractDriveFileId(firstMovie.rawUrl))
      },
      playback: {
        status: 'paused',
        currentTime: 0,
        playbackRate: 1,
        serverTimestamp: Date.now(),
        stateVersion: 1
      },
      chatHistory: []
    };

    lobbyModal.classList.add('hidden');
    if (updateUrl) {
      const targetPath = '/filmes';
      const newUrl = `${targetPath}?room=${encodeURIComponent(roomId)}`;
      window.history.replaceState({}, '', newUrl);
      switchMainView('cinema', { pushUrl: false });
    }
    isP2PHost = true;
    applyRoomState(initialRoom, { fromJoinAck: true });
    const initialSeatLabel = getSeatLabelForIndex(initialRoom, initialSeatIndex);
    showRoomNotice({
      id: `welcome_${Date.now()}`,
      kind: 'join',
      text: `${avatar} ${userName} entrou na poltrona ${initialSeatLabel}.`,
      ttlMs: 4500
    });

    if (typeof window.Peer !== 'function') return;
    const hostPeerId = `cine-pompeia-v2-${roomId.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const peerOptions = {
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun2.l.google.com:19302' }
        ]
      }
    };

    try {
      const peer = new window.Peer(hostPeerId, peerOptions);
      peerInstance = peer;

      const removeP2PGuestByKey = (guestKey, { announceLeave = true } = {}) => {
        if (!roomState || !guestKey) return false;
        const oldConn = hostConnections.get(guestKey);
        if (oldConn) {
          hostConnections.delete(guestKey);
          try { if (oldConn.open) oldConn.close(); } catch (_) {}
        }
        const sIdx = roomState.seats.findIndex(
          (s) => s && (s.clientId === guestKey || s.socketId === guestKey)
        );
        if (sIdx >= 0) {
          const leaver = roomState.seats[sIdx];
          if (leaver.clientId === stableClientId || leaver.socketId === mySocketId) return false;
          roomState.seats[sIdx] = null;
          roomState.participantCount = roomState.seats.filter(Boolean).length;
          if (announceLeave) {
            broadcastRoomNoticeFromP2PHost(`${leaver.avatar} ${leaver.name} saiu da sala.`, 'leave');
          }
          broadcastFromP2PHost('room_state', roomState);
          return true;
        }
        return false;
      };

      peer.on('open', () => {
        isP2PHost = true;
        if (p2pPruneTimer) clearInterval(p2pPruneTimer);
        p2pPruneTimer = setInterval(() => {
          if (!isP2PHost || !roomState || !Array.isArray(roomState.seats)) return;
          const now = Date.now();
          let changed = false;
          for (let i = 0; i < roomState.seats.length; i++) {
            const seat = roomState.seats[i];
            if (!seat) continue;
            const key = seat.clientId || seat.socketId;
            if (key === stableClientId || seat.socketId === mySocketId) continue;
            const c = hostConnections.get(key);
            const lastSeen = Number(seat.lastSeenAt || seat.joinedAt) || 0;
            if (!c || !c.open || (lastSeen > 0 && now - lastSeen > P2P_STALE_TIMEOUT_MS)) {
              hostConnections.delete(key);
              try { if (c && c.open) c.close(); } catch (_) {}
              roomState.seats[i] = null;
              changed = true;
            }
          }
          if (changed) {
            roomState.participantCount = roomState.seats.filter(Boolean).length;
            broadcastFromP2PHost('room_state', roomState);
          }
        }, 5000);
      });

      peer.on('connection', (conn) => {
        conn.on('data', (msg) => {
          if (!msg) return;
          if (msg.event === 'guest_hello') {
            const guestClientId = typeof msg.clientId === 'string' && msg.clientId.trim() ? msg.clientId.trim() : msg.guestId;
            if (!guestClientId) return;

            const existingIdx = roomState.seats.findIndex(
              (s) => s && (s.clientId === guestClientId || s.socketId === msg.guestId)
            );
            const prevConn = hostConnections.get(guestClientId);
            if (prevConn && prevConn !== conn) {
              try { prevConn.close(); } catch (_) {}
            }

            let seatIdx = existingIdx;
            if (seatIdx === -1) {
              const pref = Number(msg.preferredSeat);
              if (Number.isInteger(pref) && pref >= 0 && pref < maxSeats && !roomState.seats[pref]) {
                seatIdx = pref;
              } else {
                seatIdx = roomState.seats.findIndex((s) => s === null);
              }
            }
            if (seatIdx === -1) {
              conn.send({ event: 'room_full', data: { error: 'Sala cheia' } });
              return;
            }

            const guestPart = {
              socketId: msg.guestId || guestClientId,
              clientId: guestClientId,
              publicId: `pub_${guestClientId}`,
              name: msg.userName || 'Convidado',
              avatar: msg.avatar || '🍿',
              seatIndex: seatIdx,
              connected: true,
              joinedAt: existingIdx >= 0 && roomState.seats[existingIdx] ? roomState.seats[existingIdx].joinedAt : Date.now(),
              lastSeenAt: Date.now()
            };
            roomState.seats[seatIdx] = guestPart;
            roomState.participantCount = roomState.seats.filter(Boolean).length;
            hostConnections.set(guestClientId, conn);

            if (roomState.media && roomState.media.playerType !== 'drive_preview') {
              roomState.playback = normalizePlaybackSnapshot({
                status: nativeVideo.paused ? 'paused' : 'playing',
                currentTime: nativeVideo.currentTime || 0,
                playbackRate: nativeVideo.playbackRate || 1,
                serverTimestamp: Date.now(),
                stateVersion: (Number(roomState.playback && roomState.playback.stateVersion) || 0) + 1
              });
            }

            if (existingIdx === -1) {
              const seatLabel = getSeatLabelForIndex(roomState, seatIdx);
              broadcastRoomNoticeFromP2PHost(`${guestPart.avatar} ${guestPart.name} entrou na poltrona ${seatLabel}.`, 'join');
            }
            broadcastFromP2PHost('room_state', roomState);
            conn.send({ event: 'catalog_synced', data: { movies: allDriveMovies } });
          } else if (msg.event === 'presence_heartbeat') {
            const hbKey = (msg.payload && msg.payload.clientId) || msg.clientId || msg.senderId;
            if (hbKey && roomState && Array.isArray(roomState.seats)) {
              const seat = roomState.seats.find((s) => s && (s.clientId === hbKey || s.socketId === hbKey));
              if (seat) {
                seat.lastSeenAt = Date.now();
                seat.connected = true;
              }
            }
          } else if (msg.event === 'leave_room') {
            const leaveKey = (msg.payload && msg.payload.clientId) || msg.clientId || msg.senderId;
            removeP2PGuestByKey(leaveKey, { announceLeave: true });
          } else {
            handleP2PActionAsHost(msg.senderId || conn.peer, msg.event, msg.payload);
          }
        });

        conn.on('close', () => {
          for (const [gKey, c] of hostConnections.entries()) {
            if (c === conn) {
              removeP2PGuestByKey(gKey, { announceLeave: true });
              break;
            }
          }
        });
      });

      peer.on('error', (err) => {
        if (err && err.type === 'unavailable-id') {
          isP2PHost = false;
          if (p2pPruneTimer) {
            clearInterval(p2pPruneTimer);
            p2pPruneTimer = null;
          }
          try { peer.destroy(); } catch (_) {}
          const guestPeer = new window.Peer(peerOptions);
          peerInstance = guestPeer;
          guestPeer.on('open', () => {
            const connectToHost = () => {
              if (p2pRetryTimer) {
                clearTimeout(p2pRetryTimer);
                p2pRetryTimer = null;
              }
              if (guestConnToHost) {
                if (guestConnToHost.open) return;
                try { guestConnToHost.close(); } catch (_) {}
                guestConnToHost = null;
              }
              const conn = guestPeer.connect(hostPeerId, { reliable: true });
              guestConnToHost = conn;
              let helloAcked = false;

              conn.on('open', () => {
                if (p2pRetryTimer) {
                  clearTimeout(p2pRetryTimer);
                  p2pRetryTimer = null;
                }
                conn.send({
                  event: 'guest_hello',
                  guestId: mySocketId,
                  clientId: stableClientId,
                  preferredSeat: getSavedSeatForRoom(roomId),
                  userName,
                  avatar
                });
              });
              conn.on('data', (packet) => {
                helloAcked = true;
                if (p2pRetryTimer) {
                  clearTimeout(p2pRetryTimer);
                  p2pRetryTimer = null;
                }
                if (packet && packet.event) {
                  handleIncomingRoomEvent(packet.event, packet.data);
                }
              });
              conn.on('close', () => {
                if (guestConnToHost === conn) {
                  guestConnToHost = null;
                  if (!isSessionReplaced && !hasCleanedUpUnload && activeRoomCredentials) {
                    if (p2pRetryTimer) clearTimeout(p2pRetryTimer);
                    p2pRetryTimer = setTimeout(connectToHost, 2000);
                  }
                }
              });

              p2pRetryTimer = setTimeout(() => {
                if (!helloAcked && !conn.open && guestConnToHost === conn && !hasCleanedUpUnload) {
                  try { conn.close(); } catch (_) {}
                  guestConnToHost = null;
                  connectToHost();
                }
              }, 4500);
            };

            connectToHost();
          });
        }
      });
    } catch (_) {}
  }

  function renderCatalogFromMoviesList(moviesList, category = 'all', query = '') {
    currentCategory = category || 'all';
    renderCategoryFilterBar(moviesList, currentCategory);

    let filtered = [...moviesList].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

    if (currentCategory && currentCategory !== 'all') {
      filtered = filtered.filter((m) => matchesCatalogCategory(m, currentCategory));
    }
    if (query) {
      const q = query.toLowerCase();
      filtered = filtered.filter(
        (m) =>
          (m.title || '').toLowerCase().includes(q) ||
          getMovieGenresList(m).some((g) => g.toLowerCase().includes(q)) ||
          (m.year || '').includes(q)
      );
    }

    renderManagerMoviesList(moviesList);

    if (query) {
      heroBanner.classList.add('hidden');
      streamingRowsContainer.classList.add('hidden');
      searchResultsSection.classList.remove('hidden');
      const catLabel = currentCategory && currentCategory !== 'all'
        ? ` em ${currentCategory === '__novidades__' ? 'Novidades' : currentCategory}`
        : '';
      searchResultsTitle.textContent = `🔍 Resultados para "${query}"${catLabel}`;
      searchResultsGrid.innerHTML =
        filtered.length > 0
          ? filtered.map((m) => createPosterCardHtml(m)).join('')
          : '<div class="empty-catalog-state"><span class="empty-catalog-icon">🎬</span><h3>Nenhum filme encontrado</h3><p>Nenhum filme encontrado com esse termo no catálogo.</p></div>';
      bindPosterCardClicks(searchResultsGrid);
      return;
    }

    searchResultsSection.classList.add('hidden');
    heroBanner.classList.remove('hidden');
    streamingRowsContainer.classList.remove('hidden');

    const heroSource = currentCategory && currentCategory !== 'all' && filtered.length > 0 ? filtered : moviesList;
    updateHeroCarouselCatalog(heroSource, { resetOrder: Boolean(currentCategory && currentCategory !== 'all') });

    if (currentCategory && currentCategory !== 'all') {
      renderFilteredCategoryGrid(currentCategory, filtered);
      return;
    }

    const rows = Array.isArray(serverHomeRows)
      ? buildCatalogRowsFromServer(serverHomeRows, moviesList)
      : buildLocalCatalogRows(moviesList);

    renderStreamingRows(rows);
  }

  // --- Hero Carousel Controller (6-8 shuffled movies, GPU-only fade+zoom, swipe, preload) ---
  const HERO_AUTOPLAY_MS = 6000;
  const heroSlideLayerA = document.getElementById('heroSlideLayerA');
  const heroSlideLayerB = document.getElementById('heroSlideLayerB');
  const heroPrevBtn = document.getElementById('heroPrevBtn');
  const heroNextBtn = document.getElementById('heroNextBtn');
  const heroContent = document.getElementById('heroContent');
  const heroTopBadge = document.getElementById('heroTopBadge');
  const heroCarouselIndicators = document.getElementById('heroCarouselIndicators');

  let heroCarouselSlides = [];
  let heroSlideIndex = 0;
  let heroActiveLayer = 'A';
  let heroAutoplayTimer = null;
  let heroTransitionTimer = null;
  let heroIsHoverPaused = false;
  let heroIsFocusPaused = false;
  let heroIsModalPaused = false;
  let heroVisitSlideIds = null;
  const heroPreloadedUrls = new Set();

  function isUsableHeroImageUrl(url) {
    if (typeof url !== 'string') return false;
    const t = url.trim();
    if (!t || t.includes('placehold.co') || t.includes('/assets/poster-placeholder.svg')) return false;
    return true;
  }

  function resizeHeroTmdbUrl(url, size = 'w1280') {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    const m = trimmed.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    return m ? `${m[1]}${size}${m[3]}` : trimmed;
  }

  function getHeroMediaCandidates(movie) {
    if (!movie) return { primary: '/assets/poster-placeholder.svg', isPosterFallback: true, fallbackPoster: '/assets/poster-placeholder.svg' };
    const backdropRaw = [movie.backdrop, movie.backdropUrl, movie.backdropLocal].find(isUsableHeroImageUrl) || '';
    const posterRaw = [movie.posterLocal, movie.poster, movie.posterUrl].find(isUsableHeroImageUrl) || '';
    if (backdropRaw) {
      return {
        primary: resizeHeroTmdbUrl(backdropRaw, 'w1280'),
        isPosterFallback: false,
        fallbackPoster: posterRaw ? resizeHeroTmdbUrl(posterRaw, 'w500') : '/assets/poster-placeholder.svg'
      };
    }
    if (posterRaw) {
      const posterUrl = resizeHeroTmdbUrl(posterRaw, 'w500');
      return {
        primary: posterUrl,
        isPosterFallback: true,
        fallbackPoster: posterUrl
      };
    }
    return {
      primary: '/assets/poster-placeholder.svg',
      isPosterFallback: true,
      fallbackPoster: '/assets/poster-placeholder.svg'
    };
  }

  function preloadHeroImage(url) {
    if (!url || heroPreloadedUrls.has(url)) return;
    heroPreloadedUrls.add(url);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
  }

  function shuffleArrayFisherYates(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function buildHeroCarouselSlides(moviesList) {
    const source = Array.isArray(moviesList) ? moviesList : [];
    const eligible = source.filter((m) => {
      if (!m || !m.id) return false;
      return isUsableHeroImageUrl(m.backdrop || m.backdropUrl || m.backdropLocal) ||
        isUsableHeroImageUrl(m.posterLocal || m.poster || m.posterUrl);
    });
    const pool = eligible.length > 0 ? eligible : source.slice(0, 8);
    if (pool.length <= 1) return pool;

    const scored = pool.map((m) => {
      const isNew = isNewReleaseMovie(m) ? 1 : 0;
      const ratingStr = getHonestMovieRating(m);
      const ratingNum = ratingStr ? parseFloat(ratingStr) : 0;
      const hasBackdrop = isUsableHeroImageUrl(m.backdrop || m.backdropUrl || m.backdropLocal) ? 1 : 0;
      const isFeatured = m.featured ? 1 : 0;
      const score = (isNew * 100) + (Number.isFinite(ratingNum) ? ratingNum * 10 : 0) + (hasBackdrop * 15) + (isFeatured * 5);
      return { movie: m, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const targetCount = Math.min(8, Math.max(Math.min(6, scored.length), Math.min(8, scored.length)));
    // Soft franchise diversity: avoid repeating the same franchise prefix when other strong movies exist
    const selected = [];
    const deferred = [];
    const seenFranchise = new Set();
    const franchiseKey = (title) =>
      String(title || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .join(' ');
    for (const entry of scored) {
      if (selected.length >= targetCount) break;
      const key = franchiseKey(entry.movie.title);
      if (key && seenFranchise.has(key)) {
        deferred.push(entry.movie);
      } else {
        if (key) seenFranchise.add(key);
        selected.push(entry.movie);
      }
    }
    while (selected.length < targetCount && deferred.length > 0) {
      selected.push(deferred.shift());
    }
    return shuffleArrayFisherYates(selected);
  }

  function applyHeroLayerMedia(layerEl, movie) {
    if (!layerEl) return;
    const media = getHeroMediaCandidates(movie);
    const renderVisual = (url, posterFallback) => {
      layerEl.classList.toggle('is-poster-fallback', Boolean(posterFallback));
      const safeCssUrl = String(url || '/assets/poster-placeholder.svg').replace(/'/g, '%27');
      if (posterFallback) {
        layerEl.innerHTML = `<div class="hero-slide-bg" style="background-image:url('${safeCssUrl}')"></div><img class="hero-slide-poster-fg" src="${escapeHtml(url)}" alt="" decoding="async" />`;
      } else {
        layerEl.innerHTML = `<div class="hero-slide-bg" style="background-image:url('${safeCssUrl}')"></div>`;
      }
    };

    renderVisual(media.primary, media.isPosterFallback);
    if (!media.isPosterFallback && media.primary !== media.fallbackPoster) {
      const probe = new Image();
      probe.onerror = () => {
        if (layerEl.dataset.movieId === String(movie?.id || '')) {
          renderVisual(media.fallbackPoster, true);
        }
      };
      probe.src = media.primary;
    }
    layerEl.dataset.movieId = String(movie?.id || '');
  }

  function renderHeroIndicators() {
    if (!heroCarouselIndicators) return;
    const count = heroCarouselSlides.length;
    const multi = count > 1;
    heroCarouselIndicators.classList.toggle('hidden', !multi);
    if (heroPrevBtn) heroPrevBtn.classList.toggle('hidden', !multi);
    if (heroNextBtn) heroNextBtn.classList.toggle('hidden', !multi);
    if (!multi) {
      heroCarouselIndicators.replaceChildren();
      return;
    }
    heroCarouselIndicators.innerHTML = heroCarouselSlides
      .map((m, idx) => {
        const title = sanitizeDisplayTitle(m.title || `Filme ${idx + 1}`);
        const activeCls = idx === heroSlideIndex ? ' is-active' : '';
        return `<button type="button" class="hero-indicator${activeCls}" role="tab" aria-selected="${idx === heroSlideIndex ? 'true' : 'false'}" aria-label="Ir para destaque ${idx + 1}: ${escapeHtml(title)}" data-hero-index="${idx}"><span class="hero-indicator-track"><span class="hero-indicator-fill"></span></span></button>`;
      })
      .join('');
  }

  function updateHeroIndicatorsActive(activeIdx) {
    if (!heroCarouselIndicators) return;
    const buttons = heroCarouselIndicators.querySelectorAll('.hero-indicator');
    buttons.forEach((btn, idx) => {
      const isActive = idx === activeIdx;
      btn.classList.remove('is-active');
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      if (isActive) {
        void btn.offsetWidth;
        btn.classList.add('is-active');
      }
    });
  }

  function isHeroAutoplayBlocked() {
    return (
      heroIsHoverPaused ||
      heroIsFocusPaused ||
      heroIsModalPaused ||
      document.hidden ||
      heroCarouselSlides.length <= 1 ||
      !heroBanner ||
      heroBanner.classList.contains('hidden') ||
      (streamingHomeView && streamingHomeView.classList.contains('hidden'))
    );
  }

  function syncHeroPausedClass() {
    if (!heroBanner) return;
    heroBanner.classList.toggle('is-paused', isHeroAutoplayBlocked());
  }

  function stopHeroAutoplayTimer() {
    if (heroAutoplayTimer) {
      clearTimeout(heroAutoplayTimer);
      heroAutoplayTimer = null;
    }
  }

  function scheduleHeroAutoplay() {
    stopHeroAutoplayTimer();
    syncHeroPausedClass();
    if (isHeroAutoplayBlocked()) return;
    heroAutoplayTimer = setTimeout(() => {
      if (!isHeroAutoplayBlocked()) {
        showHeroSlide(heroSlideIndex + 1);
      }
    }, HERO_AUTOPLAY_MS);
  }

  function applyHeroMovieText(hero) {
    if (!hero) return;
    if (heroTopBadge) {
      heroTopBadge.textContent = isNewReleaseMovie(hero) ? 'NOVIDADE' : 'EM DESTAQUE';
    }
    const heroGenreBadge = document.getElementById('heroGenreBadge');
    const heroGenre = getPrimaryGenre(hero);
    if (heroGenreBadge) {
      heroGenreBadge.textContent = heroGenre;
      heroGenreBadge.classList.toggle('hidden', !heroGenre);
    }
    const honestHeroRating = getHonestMovieRating(hero);
    if (heroRating) {
      heroRating.textContent = honestHeroRating ? `⭐ ${honestHeroRating}` : '';
      heroRating.classList.toggle('hidden', !honestHeroRating);
    }
    if (heroYear) {
      heroYear.textContent = hero.year || '';
      heroYear.classList.toggle('hidden', !hero.year);
    }
    if (heroTitle) heroTitle.textContent = sanitizeDisplayTitle(hero.title);
    if (heroOverview) heroOverview.textContent = hero.overview || '';
  }

  function getCineMotion() {
    const motion = window.CineMotion;
    return motion && motion.enabled ? motion : null;
  }

  function showHeroSlide(targetIndex, { instant = false, cause = 'auto' } = {}) {
    const total = heroCarouselSlides.length;
    if (!total || !heroBanner) return;
    const nextIdx = ((targetIndex % total) + total) % total;
    const hero = heroCarouselSlides[nextIdx];
    const direction = targetIndex < heroSlideIndex ? -1 : 1;
    heroSlideIndex = nextIdx;
    currentHeroMovie = hero;

    const motion = getCineMotion();
    if (motion && heroSlideLayerA && heroSlideLayerB) {
      const incoming = heroActiveLayer === 'A' ? heroSlideLayerB : heroSlideLayerA;
      const outgoing = heroActiveLayer === 'A' ? heroSlideLayerA : heroSlideLayerB;
      if (instant) {
        applyHeroLayerMedia(outgoing, hero);
        outgoing.classList.add('is-active');
        incoming.classList.remove('is-active');
      } else {
        applyHeroLayerMedia(incoming, hero);
        incoming.classList.add('is-active');
        outgoing.classList.remove('is-active');
        heroActiveLayer = heroActiveLayer === 'A' ? 'B' : 'A';
      }
      heroBanner.style.backgroundImage = 'none';
      motion.heroChange({
        incoming: instant ? outgoing : incoming,
        outgoing: instant ? incoming : outgoing,
        direction,
        cause,
        movie: hero,
        instant,
        applyText: () => applyHeroMovieText(hero)
      });
      updateHeroIndicatorsActive(nextIdx);
      if (total > 1) {
        preloadHeroImage(getHeroMediaCandidates(heroCarouselSlides[(nextIdx + 1) % total]).primary);
        preloadHeroImage(getHeroMediaCandidates(heroCarouselSlides[(nextIdx - 1 + total) % total]).primary);
      }
      scheduleHeroAutoplay();
      return;
    }

    if (heroSlideLayerA && heroSlideLayerB) {
      const incoming = heroActiveLayer === 'A' ? heroSlideLayerB : heroSlideLayerA;
      const outgoing = heroActiveLayer === 'A' ? heroSlideLayerA : heroSlideLayerB;
      if (instant) {
        applyHeroLayerMedia(outgoing, hero);
        outgoing.classList.add('is-active');
        incoming.classList.remove('is-active');
      } else {
        applyHeroLayerMedia(incoming, hero);
        void incoming.offsetWidth;
        incoming.classList.add('is-active');
        outgoing.classList.remove('is-active');
        heroActiveLayer = heroActiveLayer === 'A' ? 'B' : 'A';
      }
      heroBanner.style.backgroundImage = 'none';
    } else {
      const media = getHeroMediaCandidates(hero);
      heroBanner.style.backgroundImage = `url('${media.primary}')`;
    }

    if (heroContent && !instant) {
      clearTimeout(heroTransitionTimer);
      heroContent.classList.add('is-transitioning');
      heroTransitionTimer = setTimeout(() => {
        applyHeroMovieText(hero);
        heroContent.classList.remove('is-transitioning');
      }, 140);
    } else {
      applyHeroMovieText(hero);
    }

    updateHeroIndicatorsActive(nextIdx);

    if (total > 1) {
      const preloadNext = heroCarouselSlides[(nextIdx + 1) % total];
      const preloadPrev = heroCarouselSlides[(nextIdx - 1 + total) % total];
      preloadHeroImage(getHeroMediaCandidates(preloadNext).primary);
      preloadHeroImage(getHeroMediaCandidates(preloadPrev).primary);
    }

    scheduleHeroAutoplay();
  }

  function updateHeroCarouselCatalog(moviesList, { resetOrder = false, preferredId = null } = {}) {
    if (!heroBanner) return;
    const list = Array.isArray(moviesList) ? moviesList : [];
    if (list.length === 0) {
      heroCarouselSlides = [];
      currentHeroMovie = null;
      stopHeroAutoplayTimer();
      heroBanner.classList.add('hidden');
      return;
    }

    heroBanner.classList.remove('hidden');

    if (!resetOrder && Array.isArray(heroVisitSlideIds) && heroVisitSlideIds.length > 0) {
      const byId = new Map(list.map((m) => [m.id, m]));
      const refreshed = heroVisitSlideIds.map((id) => byId.get(id)).filter(Boolean);
      if (refreshed.length >= Math.min(6, list.length)) {
        heroCarouselSlides = refreshed;
      } else {
        heroCarouselSlides = buildHeroCarouselSlides(list);
        heroVisitSlideIds = heroCarouselSlides.map((m) => m.id);
      }
    } else {
      heroCarouselSlides = buildHeroCarouselSlides(list);
      if (!resetOrder) {
        heroVisitSlideIds = heroCarouselSlides.map((m) => m.id);
      }
    }

    if (preferredId) {
      const idx = heroCarouselSlides.findIndex((m) => m.id === preferredId);
      if (idx >= 0) {
        heroSlideIndex = idx;
      } else {
        const prefMovie = list.find((m) => m.id === preferredId);
        if (prefMovie) {
          heroCarouselSlides = [prefMovie, ...heroCarouselSlides.filter((m) => m.id !== preferredId)].slice(0, 8);
          heroSlideIndex = 0;
        }
      }
    } else if (heroSlideIndex >= heroCarouselSlides.length) {
      heroSlideIndex = 0;
    }

    renderHeroIndicators();
    showHeroSlide(heroSlideIndex, { instant: true });
  }

  if (heroPrevBtn) {
    heroPrevBtn.addEventListener('click', () => {
      if (heroCarouselSlides.length > 1) showHeroSlide(heroSlideIndex - 1, { cause: 'user' });
    });
  }

  if (heroNextBtn) {
    heroNextBtn.addEventListener('click', () => {
      if (heroCarouselSlides.length > 1) showHeroSlide(heroSlideIndex + 1, { cause: 'user' });
    });
  }

  if (heroCarouselIndicators) {
    heroCarouselIndicators.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('.hero-indicator') : null;
      if (!btn) return;
      const idx = Number(btn.dataset.heroIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < heroCarouselSlides.length) {
        showHeroSlide(idx, { cause: 'user' });
      }
    });
  }

  if (heroBanner) {
    heroBanner.addEventListener('mouseenter', () => {
      heroIsHoverPaused = true;
      stopHeroAutoplayTimer();
      syncHeroPausedClass();
    });
    heroBanner.addEventListener('mouseleave', () => {
      heroIsHoverPaused = false;
      scheduleHeroAutoplay();
    });
    heroBanner.addEventListener('focusin', () => {
      heroIsFocusPaused = true;
      stopHeroAutoplayTimer();
      syncHeroPausedClass();
    });
    heroBanner.addEventListener('focusout', (e) => {
      if (!heroBanner.contains(e.relatedTarget)) {
        heroIsFocusPaused = false;
        scheduleHeroAutoplay();
      }
    });

    let heroTouchStartX = 0;
    let heroTouchStartY = 0;
    let heroTouchActive = false;

    heroBanner.addEventListener(
      'touchstart',
      (e) => {
        if (!e.touches || e.touches.length !== 1 || heroCarouselSlides.length <= 1) return;
        heroTouchStartX = e.touches[0].clientX;
        heroTouchStartY = e.touches[0].clientY;
        heroTouchActive = true;
        stopHeroAutoplayTimer();
      },
      { passive: true }
    );

    heroBanner.addEventListener(
      'touchend',
      (e) => {
        if (!heroTouchActive || !e.changedTouches || !e.changedTouches.length) return;
        heroTouchActive = false;
        const dx = e.changedTouches[0].clientX - heroTouchStartX;
        const dy = e.changedTouches[0].clientY - heroTouchStartY;
        if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          showHeroSlide(dx < 0 ? heroSlideIndex + 1 : heroSlideIndex - 1, { cause: 'user' });
        } else {
          scheduleHeroAutoplay();
        }
      },
      { passive: true }
    );
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopHeroAutoplayTimer();
      syncHeroPausedClass();
    } else {
      scheduleHeroAutoplay();
    }
  });

  let lastKnownCatalogReconciledAt = null;
  let lastKnownCatalogCount = -1;
  const CP_ADMIN_TOMBSTONES_KEY = 'cp_admin_tombstones_v1';
  const adminHealthByMovieId = new Map();
  let removedTombstones = [];
  let pickerOpenedForEditForm = false;

  function loadStoredTombstones() {
    try {
      const raw = localStorage.getItem(CP_ADMIN_TOMBSTONES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function persistStoredTombstones(list) {
    try {
      localStorage.setItem(CP_ADMIN_TOMBSTONES_KEY, JSON.stringify(list.slice(0, 120)));
    } catch (_) {}
  }

  removedTombstones = loadStoredTombstones();

  const FORBIDDEN_PUBLIC_GENRE_VALUES = new Set([
    'auto',
    'filme',
    'filmes',
    'google drive',
    'drive',
    'filmes do google drive',
    'filmes no google drive',
    'google drive hd',
    'sem categoria',
    'outros',
    'hd',
    'unknown',
    'desconhecido',
    'n/a',
    'none',
    'null',
    'undefined'
  ]);

  function sanitizeDisplayTitle(title) {
    const raw = String(title || '').trim();
    if (!raw) return '';
    if (raw.endsWith('...')) return raw;
    return raw.replace(/[\s.,;:\-–—/|]+$/, '').trim() || raw;
  }

  function normalizePublicGenre(value) {
    const str = String(value || '').trim();
    if (!str) return '';
    const lower = str.toLowerCase();
    if (FORBIDDEN_PUBLIC_GENRE_VALUES.has(lower) || lower.includes('google drive')) {
      return '';
    }
    return str;
  }

  function getPrimaryGenre(movie) {
    if (!movie) return '';
    const primary = normalizePublicGenre(movie.primaryGenre);
    if (primary) return primary;
    if (Array.isArray(movie.genres)) {
      for (const g of movie.genres) {
        const clean = normalizePublicGenre(g);
        if (clean) return clean;
      }
    }
    return normalizePublicGenre(movie.category);
  }

  let serverHomeRows = null;

  function getMovieGenresList(movie) {
    if (!movie) return [];
    const seen = new Set();
    const out = [];
    const pushGenre = (raw) => {
      const clean = normalizePublicGenre(raw);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };
    if (Array.isArray(movie.genres) && movie.genres.length > 0) {
      for (const g of movie.genres) pushGenre(g);
    }
    if (out.length === 0) {
      pushGenre(movie.primaryGenre);
      pushGenre(movie.category);
    }
    return out;
  }

  // Prateleiras do catálogo (espelha shelfGenres em src/shared/genre-engine.mjs): o TMDB dá vários
  // gêneros por filme, então cada filme entra só nas prateleiras principais. Animação fica só em
  // Animação; os outros ficam nos dois primeiros gêneros. Gêneros travados no admin valem como estão.
  const CATALOG_SHELF_MAX_GENRES = 2;
  const NEW_RELEASE_DAYS = 7;

  function getMovieShelfGenres(movie) {
    const genres = getMovieGenresList(movie);
    if (!movie || movie.genresLocked) return genres;
    const animation = genres.find((g) => g.toLowerCase() === 'animação');
    if (animation) return [animation];
    return genres.slice(0, CATALOG_SHELF_MAX_GENRES);
  }

  function catalogAddedAt(movie) {
    const value = movie?.addedAt;
    return typeof value === 'number' && Number.isFinite(value) ? value : Date.parse(value) || 0;
  }

  function isNewReleaseMovie(movie) {
    const now = Date.now();
    const addedAt = catalogAddedAt(movie);
    return addedAt >= now - NEW_RELEASE_DAYS * 86400_000 && addedAt <= now;
  }

  function matchesCatalogCategory(movie, category) {
    if (!category || category === 'all') return true;
    if (category === '__novidades__' || String(category).toLowerCase() === 'novidades') {
      return isNewReleaseMovie(movie);
    }
    const target = String(category).trim().toLowerCase();
    return getMovieShelfGenres(movie).some((g) => g.toLowerCase() === target);
  }

  function buildLocalCatalogRows(moviesList) {
    const sorted = [...(Array.isArray(moviesList) ? moviesList : [])].sort(
      (a, b) => catalogAddedAt(b) - catalogAddedAt(a)
    );
    if (sorted.length === 0) return [];
    const rows = [];
    rows.push({
      id: 'recent',
      title: 'Adicionados recentemente',
      kind: 'recent',
      items: sorted.filter(movie => catalogAddedAt(movie) > 0).slice(0, 20)
    });

    const novidades = sorted.filter((m) => isNewReleaseMovie(m));
    if (novidades.length > 0) {
      rows.unshift({
        id: 'novidades',
        title: 'Novidades',
        kind: 'new',
        items: novidades
      });
    }

    const genreMap = new Map();
    for (const m of sorted) {
      const genres = getMovieShelfGenres(m);
      for (const g of genres) {
        if (!genreMap.has(g)) genreMap.set(g, []);
        const list = genreMap.get(g);
        if (!list.some((existing) => existing.id === m.id)) {
          list.push(m);
        }
      }
    }
    const sortedGenreNames = Array.from(genreMap.keys()).sort((a, b) =>
      genreMap.get(b).length - genreMap.get(a).length || a.localeCompare(b, 'pt-BR'));
    for (const gName of sortedGenreNames) {
      const items = genreMap.get(gName);
      if (items && items.length > 0) {
        rows.push({
          id: `genre_${gName.toLowerCase().replace(/\s+/g, '_')}`,
          title: gName,
          kind: 'genre',
          items
        });
      }
    }

    const others = sorted.filter(movie => getMovieGenresList(movie).length === 0);
    if (others.length) rows.push({ id: 'others', title: 'Outros', kind: 'other', items: others });

    rows.push({
      id: 'all_movies',
      title: 'Todos os filmes',
      kind: 'all',
      items: sorted
    });
    return rows.filter(row => row.items.length);
  }

  function buildCatalogRowsFromServer(serverRows, moviesList) {
    if (!Array.isArray(serverRows) || serverRows.length === 0) {
      return buildLocalCatalogRows(moviesList);
    }
    const byId = new Map((Array.isArray(moviesList) ? moviesList : []).map((m) => [m.id, m]));
    const resolved = [];
    for (const row of serverRows) {
      if (!row || !row.title || !Array.isArray(row.movieIds)) continue;
      const items = [];
      const seen = new Set();
      for (const id of row.movieIds) {
        if (seen.has(id)) continue;
        const movie = byId.get(id);
        if (movie) {
          seen.add(id);
          items.push(movie);
        }
      }
      if (items.length > 0) {
        resolved.push({
          id: String(row.id || row.title),
          title: String(row.title),
          kind: String(row.kind || 'genre'),
          items
        });
      }
    }
    return resolved.length > 0 ? resolved : buildLocalCatalogRows(moviesList);
  }

  function formatCardSubtitle(movie) {
    if (!movie) return '';
    const rawYear = String(movie.year || '').trim();
    const year = rawYear && rawYear.toLowerCase() !== 'hd' ? rawYear : '';
    const genre = getPrimaryGenre(movie);
    if (year && genre) return `${year} • ${genre}`;
    return year || genre || '';
  }

  function getHonestMovieRating(movie) {
    if (!movie || movie.rating === null || movie.rating === undefined || typeof movie.rating === 'boolean') {
      return null;
    }
    const str = String(movie.rating).trim();
    if (!str) return null;
    const num = Number(str);
    if (!Number.isFinite(num) || num < 0 || num > 10) return null;
    const pSrc = String(movie.posterSource || '').toLowerCase();
    const mSrc = String(movie.metadataSource || '').toLowerCase();
    const isUnverified =
      pSrc.includes('itunes') ||
      mSrc.includes('itunes') ||
      (!movie.tmdbId &&
        !movie.manualOverride &&
        (movie.identificationStatus === 'pending' ||
          mSrc === 'pending_review' ||
          pSrc === 'ffmpeg_frame_fallback' ||
          movie.metadataStatus === 'pending' ||
          movie.metadataStatus === 'unknown'));
    if (isUnverified && Math.abs(num - 8) < 0.001) {
      return null;
    }
    return num.toFixed(1);
  }

  function applySingleMovieLiveUpdate(updatedMovie) {
    if (!updatedMovie || !updatedMovie.id) return;
    const brokenSet = window.__cpBrokenPosterMovieIds;
    if (brokenSet && typeof brokenSet.delete === 'function') {
      brokenSet.delete(updatedMovie.id);
    }
    const idx = allDriveMovies.findIndex((m) => m.id === updatedMovie.id);
    if (idx >= 0) {
      const prev = allDriveMovies[idx];
      const prevGenresKey = getMovieGenresList(prev).join('|');
      const nextMerged = { ...prev, ...updatedMovie };
      const nextGenresKey = getMovieGenresList(nextMerged).join('|');
      const catChanged =
        String(prev.category || '') !== String(nextMerged.category || '') ||
        String(prev.primaryGenre || '') !== String(nextMerged.primaryGenre || '') ||
        String(prev.year || '') !== String(nextMerged.year || '') ||
        prevGenresKey !== nextGenresKey;
      const activeQuery = globalSearchInput ? globalSearchInput.value.trim() : '';
      allDriveMovies[idx] = nextMerged;
      const trailerChanged = prev.trailer_key !== nextMerged.trailer_key || String(prev.trailer_alternatives) !== String(nextMerged.trailer_alternatives) || prev.trailer?.youtubeId !== nextMerged.trailer?.youtubeId ||
        prev.trailer?.start !== nextMerged.trailer?.start || prev.trailer?.end !== nextMerged.trailer?.end;
      const searchAffected = Boolean(
        activeQuery &&
          (String(prev.title || '') !== String(allDriveMovies[idx].title || '') ||
            String(prev.year || '') !== String(allDriveMovies[idx].year || ''))
      );
      saveLocalMoviesBackup(allDriveMovies);
      if (catChanged || searchAffected || trailerChanged) {
        if (catChanged) serverHomeRows = null;
        renderCatalogFromMoviesList(allDriveMovies, currentCategory, activeQuery);
      } else {
        updateMovieCardInCatalogDomInPlace(allDriveMovies[idx], prev);
        if (currentHeroMovie && currentHeroMovie.id === updatedMovie.id) {
          currentHeroMovie = null;
          syncHeroBannerWithActiveCatalog();
        }
        renderManagerMoviesList(allDriveMovies);
      }
    } else {
      allDriveMovies.unshift(updatedMovie);
      saveLocalMoviesBackup(allDriveMovies);
      renderCatalogFromMoviesList(allDriveMovies, currentCategory, globalSearchInput ? globalSearchInput.value.trim() : '');
    }
  }

  function applyCatalogSyncedPayload(data) {
    if (!data || typeof data !== 'object') return;
    if (data.movie && data.movie.id && !Array.isArray(data.movies)) {
      applySingleMovieLiveUpdate(data.movie);
      return;
    }
    if (!Array.isArray(data.movies)) return;
    const incoming = data.movies.filter((m) => m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2');
    const prevById = new Map(allDriveMovies.map((m) => [m.id, m]));
    const sameOrderAndCategories =
      incoming.length === allDriveMovies.length &&
      incoming.every((m, idx) => {
        const prev = allDriveMovies[idx];
        return prev && prev.id === m.id && String(prev.category || '') === String(m.category || '') &&
          String(prev.year || '') === String(m.year || '') && getMovieGenresList(prev).join('|') === getMovieGenresList(m).join('|') &&
          String(prev.trailer_key || '') === String(m.trailer_key || '') && String(prev.trailer_alternatives) === String(m.trailer_alternatives) && prev.trailer?.youtubeId === m.trailer?.youtubeId && prev.trailer?.start === m.trailer?.start && prev.trailer?.end === m.trailer?.end;
      });

    if (!sameOrderAndCategories) serverHomeRows = null;
    allDriveMovies = incoming;
    saveLocalMoviesBackup(allDriveMovies);

    if (sameOrderAndCategories && streamingRowsContainer && streamingRowsContainer.querySelectorAll('.stream-card').length > 0) {
      for (const m of allDriveMovies) {
        updateMovieCardInCatalogDomInPlace(m, prevById.get(m.id));
      }
      if (currentHeroMovie) {
        const updatedHero = allDriveMovies.find((x) => x.id === currentHeroMovie.id);
        if (updatedHero) {
          currentHeroMovie = null;
          syncHeroBannerWithActiveCatalog();
        }
      }
      renderManagerMoviesList(allDriveMovies);
      return;
    }

    renderCatalogFromMoviesList(allDriveMovies, currentCategory, globalSearchInput ? globalSearchInput.value.trim() : '');
  }

  function isMovieTombstonedLocally(movieId, driveFileId) {
    return removedTombstones.some(
      (t) => (movieId && t.id === movieId) || (driveFileId && t.driveFileId && t.driveFileId === driveFileId)
    );
  }

  function mergeServerTombstones(serverList, { authoritative = false } = {}) {
    if (!Array.isArray(serverList)) return;
    const prevById = new Map();
    for (const item of removedTombstones) {
      if (item && item.id) prevById.set(item.id, item);
    }
    const nextById = authoritative ? new Map() : new Map(prevById);
    for (const srv of serverList) {
      if (!srv) continue;
      const tid = srv.id || (srv.driveFileId ? `drive_${srv.driveFileId}` : '');
      if (!tid) continue;
      const prev = prevById.get(tid) || {};
      const srvReason = String(srv.reason || '').trim();
      const prevCustomReason =
        prev.reason && prev.reason !== 'removed_by_admin' && prev.reason !== 'Excluído pelo administrador'
          ? prev.reason
          : '';
      const humanReason =
        !srvReason || srvReason === 'removed_by_admin'
          ? prevCustomReason || 'Excluído pelo administrador'
          : srvReason;
      const srvDriveSt =
        (srv.drive && typeof srv.drive === 'object' ? srv.drive.status : '') ||
        srv.driveState ||
        srv.driveAction ||
        prev.driveState ||
        'catalog_only';
      nextById.set(tid, {
        ...prev,
        ...srv,
        id: tid,
        title: srv.title || prev.title || srv.fileName || tid,
        removedAt: srv.removedAt || srv.deletedAt || prev.removedAt || new Date().toISOString(),
        reason: humanReason,
        driveState: srvDriveSt === 'skipped_no_credentials' ? 'catalog_only' : srvDriveSt
      });
    }
    removedTombstones = Array.from(nextById.values()).sort(
      (a, b) => new Date(b.removedAt || 0).getTime() - new Date(a.removedAt || 0).getTime()
    );
    persistStoredTombstones(removedTombstones);
  }

  // Última resposta do catálogo guardada no navegador: a aba Filmes desenha as capas na hora a partir dela
  // e só redesenha quando o servidor devolver algo diferente.
  const CATALOG_SNAPSHOT_KEY = 'cine_pompeia_catalog_snapshot_v1';
  let catalogSnapshotUsed = false;

  function readCatalogSnapshot() {
    try {
      return localStorage.getItem(CATALOG_SNAPSHOT_KEY) || '';
    } catch (_) {
      return '';
    }
  }

  function writeCatalogSnapshot(rawText) {
    try {
      if (rawText && rawText.length < 1_500_000) localStorage.setItem(CATALOG_SNAPSHOT_KEY, rawText);
    } catch (_) {}
  }

  function renderCatalogSnapshot(snapshotText, category, query) {
    if (!snapshotText) return false;
    try {
      const data = JSON.parse(snapshotText);
      if (!Array.isArray(data?.movies) || data.movies.length === 0) return false;
      const list = data.movies.filter(
        (m) => m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2' && m.status !== 'unavailable'
      );
      if (list.length === 0) return false;
      serverHomeRows = Array.isArray(data.homeRows) ? data.homeRows : null;
      allDriveMovies = list;
      try {
        window.__pompeiaCatalogMovies = allDriveMovies;
        window.dispatchEvent(new CustomEvent('pompeia:catalog', { detail: allDriveMovies }));
      } catch (_) {}
      renderCatalogFromMoviesList(allDriveMovies, category, query);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function fetchCatalogPayloadText() {
    // index.html já disparou esta requisição no <head>, antes de baixar os scripts.
    const early = window.__cpCatalogPrefetch;
    const earlyFresh = Date.now() - (Number(window.__cpCatalogPrefetchAt) || 0) < 60_000;
    // Mantém a promessa para a vitrine do portal (evita uma 2ª requisição), mas recargas futuras buscam de novo.
    window.__cpCatalogPrefetchAt = 0;
    if (early && earlyFresh && typeof early.then === 'function') {
      const text = await early.catch(() => null);
      if (text) return text;
    }
    const params = new URLSearchParams({ category: 'all', query: '', layout: 'ids' });
    const res = await fetch(`/api/drive/catalog?${params}`, { cache: 'no-cache' });
    return res && res.ok ? res.text() : '';
  }

  async function loadDriveStreamingCatalog(category = 'all', query = '') {
    currentCategory = category;
    let loadedFromServer = false;
    const mergedMap = new Map();
    let snapshotText = '';
    let renderedFromSnapshot = false;
    if (!catalogSnapshotUsed) {
      catalogSnapshotUsed = true;
      snapshotText = readCatalogSnapshot();
      renderedFromSnapshot = renderCatalogSnapshot(snapshotText, category, query);
    }
    let serverRawText = '';

    try {
      if (!renderedFromSnapshot) serverHomeRows = null;
      const rawText = await fetchCatalogPayloadText();
      {
        if (rawText) {
          serverRawText = rawText;
          serverHomeRows = null;
          const data = JSON.parse(rawText);
          if (Array.isArray(data.homeRows)) {
            serverHomeRows = data.homeRows;
          } else {
            const legacyHome = await fetch('/api/catalog/home').then(r => r.ok ? r.json() : null).catch(() => null);
            serverHomeRows = Array.isArray(legacyHome?.rows) ? legacyHome.rows : null;
          }
          if (data.lastReconciledAt) lastKnownCatalogReconciledAt = data.lastReconciledAt;
          if (Array.isArray(data.movies)) {
            loadedFromServer = true;
            lastKnownCatalogCount = data.movies.length;
            const activeIds = new Set();
            const activeDriveIds = new Set();
            for (const m of data.movies) {
              if (m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2' && m.status !== 'unavailable') {
                activeIds.add(m.id);
                if (m.driveFileId) activeDriveIds.add(m.driveFileId);
                mergedMap.set(m.id, m);
              }
            }
            if (removedTombstones.length > 0) {
              const cleaned = removedTombstones.filter(
                (t) => !activeIds.has(t.id) && (!t.driveFileId || !activeDriveIds.has(t.driveFileId))
              );
              if (cleaned.length !== removedTombstones.length) {
                removedTombstones = cleaned;
                persistStoredTombstones(removedTombstones);
              }
            }
          }
        }
      }
    } catch (_) {}

    if (!loadedFromServer && !renderedFromSnapshot) {
      try {
        const staticRes = await fetch('/drive_catalog.json', { cache: 'no-store' });
        if (staticRes.ok) {
          const staticData = await staticRes.json();
          if (Array.isArray(staticData.movies)) {
            loadedFromServer = true;
            for (const m of staticData.movies) {
              if (m && m.id && m.status !== 'unavailable' && !isMovieTombstonedLocally(m.id, m.driveFileId)) {
                mergedMap.set(m.id, m);
              }
            }
          }
        }
      } catch (_) {}
    }

    if (!loadedFromServer && !renderedFromSnapshot) {
      const localSaved = loadLocalMoviesBackup();
      for (const m of localSaved) {
        if (m && m.id && m.status !== 'unavailable' && !isMovieTombstonedLocally(m.id, m.driveFileId)) {
          mergedMap.set(m.id, m);
        }
      }
    }

    if (renderedFromSnapshot && !loadedFromServer) return;
    allDriveMovies = Array.from(mergedMap.values());
    saveLocalMoviesBackup(allDriveMovies);
    if (serverRawText) writeCatalogSnapshot(serverRawText);
    try {
      window.__pompeiaCatalogMovies = allDriveMovies;
      window.dispatchEvent(new CustomEvent('pompeia:catalog', { detail: allDriveMovies }));
    } catch (_) {}
    // Mesmo conteúdo que já está na tela (vindo do cache local): não redesenha nem reinicia animações.
    if (renderedFromSnapshot && serverRawText && serverRawText === snapshotText) return;
    renderCatalogFromMoviesList(allDriveMovies, currentCategory, query);
  }

  function buildDefaultPompeiaPosterSvg(title) {
    const safeTitle = String(title || 'Pompeia')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .slice(0, 42);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750" viewBox="0 0 500 750"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#11131d"/><stop offset="100%" stop-color="#1b1f32"/></linearGradient></defs><rect width="500" height="750" fill="url(#g)"/><rect x="24" y="24" width="452" height="702" rx="18" fill="none" stroke="rgba(229,169,60,0.32)" stroke-width="2"/><text x="250" y="340" text-anchor="middle" fill="#e5a93c" font-family="sans-serif" font-size="20" font-weight="700" letter-spacing="4">POMPEIA</text><text x="250" y="390" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="22" font-weight="600">${safeTitle}</text></svg>`;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }

  function extractYoutubeIdCandidate(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
    const match = trimmed.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return match ? match[1] : '';
  }

  function resolveMovieTrailerKey(item) {
    if (!item) return null;
    const explicit = extractYoutubeIdCandidate(item.trailerYoutubeId);
    if (explicit) return explicit;
    const direct = extractYoutubeIdCandidate(item.trailer_key);
    if (direct) return direct;
    const nested = extractYoutubeIdCandidate(item.trailer?.youtubeId);
    if (nested) return nested;
    return null;
  }

  function resolveCardBackdropPreviewUrl(item) {
    const raw = String(item?.backdrop || item?.backdropUrl || item?.poster || item?.posterLocal || '').trim();
    if (!raw || raw.includes('placehold.co')) return '';
    const m = raw.match(/^(https:\/\/image\.tmdb\.org\/t\/p\/)([^/]+)(\/.+)$/);
    if (m) return `${m[1]}w780${m[3]}`;
    return raw;
  }

  function createPosterCardHtml(item, isPriority = false) {
    const fileId = item.driveFileId || extractDriveFileId(item.rawUrl || item.streamUrl || '') || '';
    const displayTitle = sanitizeDisplayTitle(item.title);
    const subtitle = formatCardSubtitle(item);
    const posterHtml =
      typeof window.renderPoster === 'function'
        ? window.renderPoster(item, { title: displayTitle, year: item.year, priority: Boolean(isPriority) })
        : `<img src="${escapeHtml(item.posterLocal || item.poster || '/assets/poster-placeholder.svg')}" alt="${escapeHtml(displayTitle)}" width="342" height="513" ${isPriority ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"'} decoding="async" />`;
    const honestRating = getHonestMovieRating(item);
    const ratingBadgeHtml = honestRating
      ? `<span class="stream-card-rating">⭐ ${escapeHtml(honestRating)}</span>`
      : '';
    const trailerKey = resolveMovieTrailerKey(item);
    const alternatives = (item.trailer_alternatives || []).filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id) && id !== trailerKey).slice(0, 2);
    const backdropThumb = resolveCardBackdropPreviewUrl(item);
    const trailerAttrs = trailerKey
      ? ` data-trailer-key="${trailerKey}" data-trailer-id="${trailerKey}" data-trailer-alternatives="${alternatives.join(',')}" data-trailer-title="${escapeHtml(displayTitle)}" data-start="${Number(item.trailer?.start) || 5}" data-end="${Number(item.trailer?.end) || 35}"`
      : ' data-trailer-key=""';
    const backdropAttr = backdropThumb ? ` data-backdrop="${escapeHtml(backdropThumb)}"` : '';
    const ariaSuffix = subtitle ? ` (${subtitle})` : '';
    return `
      <article class="stream-card"${trailerAttrs}${backdropAttr} data-id="${escapeHtml(item.id)}" data-file-id="${escapeHtml(fileId)}" tabindex="0" role="button" aria-label="${escapeHtml(displayTitle)}${escapeHtml(ariaSuffix)}">
        <div class="stream-card-poster">
          ${posterHtml}
          <div class="trailer-slot" aria-hidden="true"></div>
          ${ratingBadgeHtml}
          <div class="stream-card-hover">
            <div class="card-hover-meta">
              <div class="card-hover-title">${escapeHtml(displayTitle)}</div>
              <div class="card-hover-sub">${escapeHtml(subtitle)}</div>
            </div>
            <div class="card-hover-actions">
              <button type="button" class="card-quick-play-btn" data-action="play" aria-label="Assistir ${escapeHtml(displayTitle)} agora">▶ Assistir</button>
              <button type="button" class="card-quick-info-btn" data-action="details" aria-label="Detalhes de ${escapeHtml(displayTitle)}">Detalhes</button>
            </div>
          </div>
        </div>
        <div class="stream-card-info">
          <div class="stream-card-title" title="${escapeHtml(displayTitle)}">${escapeHtml(displayTitle)}</div>
          <div class="stream-card-year" title="${escapeHtml(subtitle)}">${escapeHtml(subtitle)}</div>
        </div>
      </article>
    `;
  }

  function bindPosterCardClicks(container) {
    if (!container) return;
    container.querySelectorAll('img.poster-img').forEach((posterImg) => {
      if (posterImg.complete) {
        if (posterImg.naturalWidth > 0) {
          if (typeof window.handlePosterLoad === 'function') window.handlePosterLoad(posterImg);
        } else {
          if (typeof window.handlePosterFallback === 'function') window.handlePosterFallback(posterImg);
        }
      }
    });

    if (container.dataset.cardDelegated === '1') return;
    container.dataset.cardDelegated = '1';

    container.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('[data-trailer-watch],[data-trailer-sound],[data-trailer-preview-btn]')) return;
      const card = target.closest('.stream-card');
      if (!card || !container.contains(card)) return;
      const found = allDriveMovies.find((m) => m.id === card.dataset.id);
      if (!found) return;
      if (target.closest('.card-quick-play-btn')) {
        e.stopPropagation();
        projectDriveMovieToRoom(found);
        return;
      }
      if (target.closest('.card-quick-info-btn')) {
        e.stopPropagation();
        openMovieDetailModal(found);
        return;
      }
      openMovieDetailModal(found);
    });

    container.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target;
      if (!target || !target.classList || !target.classList.contains('stream-card')) return;
      e.preventDefault();
      const found = allDriveMovies.find((m) => m.id === target.dataset.id);
      if (found) openMovieDetailModal(found);
    });
  }

  function renderStreamingRows(rows) {
    if (!rows || rows.length === 0) {
      streamingRowsContainer.innerHTML = `
        <div class="empty-catalog-state">
          <span class="empty-catalog-icon">🍿</span>
          <h3>Catálogo vazio</h3>
          <p>Nenhum filme disponível no momento. Assim que novos títulos forem adicionados, eles aparecerão aqui organizados por categoria.</p>
          <button id="emptyStateAddBtn" class="btn-gold btn-large admin-only ${isAdminUser() ? '' : 'hidden'}">Gerenciar catálogo</button>
        </div>
      `;
      const btn = document.getElementById('emptyStateAddBtn');
      if (btn) btn.addEventListener('click', () => driveManagerModal.classList.remove('hidden'));
      return;
    }

    streamingRowsContainer.innerHTML = rows
      .filter((r) => Array.isArray(r.items) && r.items.length > 0)
      .map((row, rowIdx) => {
        const cardsHtml = row.items.map((item, itemIdx) => createPosterCardHtml(item, rowIdx === 0 && itemIdx < 8)).join('');

        return `
          <div class="catalog-row" data-row-id="${escapeHtml(row.id || '')}" data-row-kind="${escapeHtml(row.kind || 'genre')}">
            <div class="row-header">
              <h3 class="row-title">${escapeHtml(row.title)}</h3>
            </div>
            <div class="row-scroll-wrapper">
              <button class="row-arrow left" aria-label="Rolar para a esquerda">‹</button>
              <div class="row-track" tabindex="0" aria-label="${escapeHtml(row.title)}">${cardsHtml}</div>
              <button class="row-arrow right" aria-label="Rolar para a direita">›</button>
            </div>
          </div>
        `;
      })
      .join('');

    streamingRowsContainer.querySelectorAll('.row-scroll-wrapper').forEach((wrapper) => {
      const track = wrapper.querySelector('.row-track');
      const leftBtn = wrapper.querySelector('.row-arrow.left');
      const rightBtn = wrapper.querySelector('.row-arrow.right');

      const scrollStep = () => Math.max(380, Math.floor(track.clientWidth * 0.78));
      const scrollRow = (delta) => {
        const motion = getCineMotion();
        if (motion && motion.scrollTrack(track, delta)) return;
        track.scrollBy({ left: delta, behavior: 'smooth' });
      };
      leftBtn.addEventListener('click', () => scrollRow(-scrollStep()));
      rightBtn.addEventListener('click', () => scrollRow(scrollStep()));
      track.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          scrollRow(-240);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          scrollRow(240);
        }
      });
    });

    bindPosterCardClicks(streamingRowsContainer);
    if (typeof observeCatalogRowEntrances === 'function') {
      observeCatalogRowEntrances(streamingRowsContainer);
    }
  }

  heroWatchNowBtn.addEventListener('click', () => {
    if (!currentHeroMovie) return;
    projectDriveMovieToRoom(currentHeroMovie);
  });

  const heroDetailsBtn = document.getElementById('heroDetailsBtn');
  if (heroDetailsBtn) {
    heroDetailsBtn.addEventListener('click', () => {
      if (!currentHeroMovie) return;
      openMovieDetailModal(currentHeroMovie);
    });
  }

  heroManageDriveBtn.addEventListener('click', () => {
    driveManagerModal.classList.remove('hidden');
  });

  const catalogCategoryBar = document.getElementById('catalogCategoryBar');

  function renderCategoryFilterBar(moviesList, activeCategory = 'all') {
    if (!catalogCategoryBar) return;
    const list = Array.isArray(moviesList) ? moviesList : [];
    const novidadesCount = list.filter((m) => isNewReleaseMovie(m)).length;
    const genreCounts = new Map();
    for (const m of list) {
      for (const g of getMovieShelfGenres(m)) {
        genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
      }
    }

    const chips = [{ id: 'all', label: 'Todos', count: list.length }];
    if (novidadesCount > 0) {
      chips.push({ id: '__novidades__', label: 'Novidades', count: novidadesCount });
    }
    Array.from(genreCounts.entries())
      .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))
      .forEach(([label, count]) => {
        if (count > 0) chips.push({ id: label, label, count });
      });

    const hasActive = chips.some((c) => c.id === activeCategory);
    if (!hasActive) {
      currentCategory = 'all';
    }
    const effectiveActive = hasActive ? activeCategory : 'all';

    catalogCategoryBar.innerHTML = chips
      .map((chip) => {
        const isActive = chip.id === effectiveActive;
        return `<button type="button" class="platform-pill${isActive ? ' active' : ''}" role="tab" aria-selected="${isActive ? 'true' : 'false'}" tabindex="${isActive ? '0' : '-1'}" data-category="${escapeHtml(chip.id)}"><span class="category-chip-label">${escapeHtml(chip.label)}</span><span class="category-chip-count">${chip.count}</span></button>`;
      })
      .join('');
  }

  function renderFilteredCategoryGrid(category, filteredMovies) {
    const label = category === '__novidades__' ? 'Novidades' : category;
    const count = Array.isArray(filteredMovies) ? filteredMovies.length : 0;
    streamingRowsContainer.innerHTML = `
      <div class="catalog-filtered-section" data-active-category="${escapeHtml(category)}">
        <div class="catalog-filtered-header">
          <h3 class="row-title">${escapeHtml(label)} <span class="catalog-filtered-count">(${count})</span></h3>
          <button type="button" id="resetCategoryFilterBtn" class="btn-secondary btn-sm">← Ver todas as categorias</button>
        </div>
        ${
          count > 0
            ? `<div class="poster-grid">${filteredMovies.map((item, idx) => createPosterCardHtml(item, idx < 6)).join('')}</div>`
            : '<div class="empty-catalog-state"><span class="empty-catalog-icon">🎞️</span><h3>Categoria vazia</h3><p>Nenhum filme encontrado nesta categoria.</p></div>'
        }
      </div>
    `;
    const resetBtn = document.getElementById('resetCategoryFilterBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        currentCategory = 'all';
        const q = globalSearchInput ? globalSearchInput.value.trim() : '';
        renderCatalogFromMoviesList(allDriveMovies, 'all', q);
      });
    }
    bindPosterCardClicks(streamingRowsContainer);
    if (typeof observeCatalogRowEntrances === 'function') {
      observeCatalogRowEntrances(streamingRowsContainer);
    }
  }

  function selectCatalogCategoryChip(categoryId, focusSelected = false) {
    currentCategory = categoryId || 'all';
    const q = globalSearchInput ? globalSearchInput.value.trim() : '';
    renderCatalogFromMoviesList(allDriveMovies, currentCategory, q);
    if (focusSelected && catalogCategoryBar) {
      const activeBtn = catalogCategoryBar.querySelector(`.platform-pill[data-category="${CSS.escape(currentCategory)}"]`);
      if (activeBtn) {
        activeBtn.focus();
        activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      }
    }
  }

  if (catalogCategoryBar) {
    catalogCategoryBar.addEventListener('click', (e) => {
      const pill = e.target.closest('.platform-pill');
      if (!pill || !catalogCategoryBar.contains(pill)) return;
      selectCatalogCategoryChip(pill.dataset.category || 'all', false);
    });

    catalogCategoryBar.addEventListener('keydown', (e) => {
      const pills = Array.from(catalogCategoryBar.querySelectorAll('.platform-pill'));
      if (pills.length === 0) return;
      const currentIdx = pills.indexOf(document.activeElement);
      if (currentIdx < 0) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % pills.length;
      else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + pills.length) % pills.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = pills.length - 1;
      else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectCatalogCategoryChip(pills[currentIdx].dataset.category || 'all', true);
        return;
      }
      if (nextIdx >= 0) {
        e.preventDefault();
        pills.forEach((p, idx) => p.setAttribute('tabindex', idx === nextIdx ? '0' : '-1'));
        pills[nextIdx].focus();
        pills[nextIdx].scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      }
    });
  }

  globalSearchInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimer);
    const q = globalSearchInput.value.trim();
    globalSearchClearBtn.classList.toggle('hidden', !q);
    searchDebounceTimer = setTimeout(() => {
      switchMainView('catalog');
      renderCatalogFromMoviesList(allDriveMovies, currentCategory, q);
    }, 200);
  });

  globalSearchClearBtn.addEventListener('click', () => {
    globalSearchInput.value = '';
    globalSearchClearBtn.classList.add('hidden');
    renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
  });

  backToHomeRowsBtn.addEventListener('click', () => {
    globalSearchInput.value = '';
    globalSearchClearBtn.classList.add('hidden');
    renderCatalogFromMoviesList(allDriveMovies, 'all', '');
  });

  const renameDriveFileCheckbox = document.getElementById('renameDriveFileCheckbox');
  const editCoverPreviewImg = document.getElementById('editCoverPreviewImg');
  const editCoverValidationMsg = document.getElementById('editCoverValidationMsg');
  const editSaveStatusRow = document.getElementById('editSaveStatusRow');
  const saveStatusCatalogBadge = document.getElementById('saveStatusCatalogBadge');
  const saveStatusDriveBadge = document.getElementById('saveStatusDriveBadge');
  const coverFileUploadInput = document.getElementById('coverFileUploadInput');
  let pendingUploadedCoverDataUrl = '';
  let pendingUploadedCoverBlob = null;
  let adminDriveApiV2Available = false;

  function setCoverPreviewState(srcUrl, messageText, stateKind = '') {
    if (editCoverPreviewImg) {
      editCoverPreviewImg.onerror = () => {
        editCoverPreviewImg.onerror = null;
        editCoverPreviewImg.src = '/assets/poster-placeholder.svg';
      };
      editCoverPreviewImg.src = srcUrl || '/assets/poster-placeholder.svg';
    }
    if (editCoverValidationMsg) {
      editCoverValidationMsg.textContent = messageText || '';
      editCoverValidationMsg.classList.remove('error', 'ok');
      if (stateKind === 'error' || stateKind === 'ok') {
        editCoverValidationMsg.classList.add(stateKind);
      }
    }
  }

  const CANONICAL_MOVIE_GENRES = [
    'Ação',
    'Aventura',
    'Animação',
    'Comédia',
    'Crime',
    'Documentário',
    'Drama',
    'Família',
    'Fantasia',
    'Ficção científica',
    'Guerra',
    'História',
    'Mistério',
    'Música',
    'Romance',
    'Suspense',
    'Terror',
    'Faroeste'
  ];
  const MAX_MOVIE_GENRES = 3;
  const singleMovieGenresPicker = document.getElementById('singleMovieGenresPicker');
  const singleMovieGenresCount = document.getElementById('singleMovieGenresCount');
  const singleMovieGenresLocked = document.getElementById('singleMovieGenresLocked');
  let selectedEditGenres = [];
  let editGenresChanged = false;

  function syncEditGenresUi() {
    if (singleMovieGenresCount) {
      singleMovieGenresCount.textContent = `${selectedEditGenres.length}/${MAX_MOVIE_GENRES} selecionados`;
    }
    if (!singleMovieGenresPicker) return;
    const atLimit = selectedEditGenres.length >= MAX_MOVIE_GENRES;
    singleMovieGenresPicker.innerHTML = CANONICAL_MOVIE_GENRES.map((genre) => {
      const selected = selectedEditGenres.includes(genre);
      const disabled = !selected && atLimit;
      return `<button type="button" class="admin-genre-chip${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}" data-genre="${escapeHtml(genre)}" aria-pressed="${selected ? 'true' : 'false'}"${disabled ? ' disabled' : ''}>${escapeHtml(genre)}</button>`;
    }).join('');
    if (singleMovieCategory) {
      if (selectedEditGenres.length > 0 && Array.from(singleMovieCategory.options).some((o) => o.value === selectedEditGenres[0])) {
        singleMovieCategory.value = selectedEditGenres[0];
      } else if (selectedEditGenres.length === 0) {
        singleMovieCategory.value = 'Auto';
      }
    }
  }

  function setSelectedEditGenres(genres) {
    const clean = [];
    const seen = new Set();
    for (const raw of Array.isArray(genres) ? genres : []) {
      const match = CANONICAL_MOVIE_GENRES.find((g) => g.toLowerCase() === String(raw || '').trim().toLowerCase());
      if (match && !seen.has(match) && clean.length < MAX_MOVIE_GENRES) {
        seen.add(match);
        clean.push(match);
      }
    }
    selectedEditGenres = clean;
    editGenresChanged = false;
    syncEditGenresUi();
  }

  if (singleMovieGenresPicker) {
    syncEditGenresUi();
    singleMovieGenresPicker.addEventListener('click', (e) => {
      const btn = e.target.closest('.admin-genre-chip');
      if (!btn || btn.disabled) return;
      const genre = btn.dataset.genre;
      if (!genre) return;
      editGenresChanged = true;
      if (selectedEditGenres.includes(genre)) {
        selectedEditGenres = selectedEditGenres.filter((g) => g !== genre);
      } else if (selectedEditGenres.length < MAX_MOVIE_GENRES) {
        selectedEditGenres = [...selectedEditGenres, genre];
      }
      syncEditGenresUi();
    });
  }

  function resetSingleMovieForm() {
    if (singleMovieIdInput) singleMovieIdInput.value = '';
    if (singleMovieFormHeading) singleMovieFormHeading.textContent = 'Adicionar / Editar Filme do Google Drive';
    if (cancelEditMovieBtn) cancelEditMovieBtn.classList.add('hidden');
    if (saveSingleMovieBtn) saveSingleMovieBtn.textContent = '➕ Salvar no Catálogo do Drive';
    singleMovieTitle.value = '';
    singleMovieUrl.value = '';
    singleMovieYear.value = '';
    singleMoviePoster.value = '';
    singleMovieBackdrop.value = '';
    singleMovieOverview.value = '';
    setSelectedEditGenres([]);
    if (singleMovieGenresLocked) singleMovieGenresLocked.checked = false;
    pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
    if (coverFileUploadInput) coverFileUploadInput.value = '';
    if (renameDriveFileCheckbox) renameDriveFileCheckbox.checked = false;
    if (editSaveStatusRow) editSaveStatusRow.classList.add('hidden');
    setCoverPreviewState('/assets/poster-placeholder.svg', 'Nenhuma alteração pendente de capa.');
  }

  function populateSingleMovieFormForEdit(movie) {
    if (!isAdminUser()) return;
    if (singleMovieIdInput) singleMovieIdInput.value = movie.id;
    if (singleMovieFormHeading) singleMovieFormHeading.textContent = `✏️ Editando: ${movie.title}`;
    if (cancelEditMovieBtn) cancelEditMovieBtn.classList.remove('hidden');
    if (saveSingleMovieBtn) saveSingleMovieBtn.textContent = '💾 Salvar Alterações do Filme';
    singleMovieTitle.value = movie.title || '';
    singleMovieUrl.value = movie.rawUrl || (movie.driveFileId ? `https://drive.google.com/file/d/${movie.driveFileId}/view` : movie.streamUrl || '');
    setSelectedEditGenres(getMovieGenresList(movie));
    if (singleMovieGenresLocked) singleMovieGenresLocked.checked = Boolean(movie.genresLocked);
    if (selectedEditGenres.length === 0) {
      singleMovieCategory.value = movie.category || 'Auto';
    }
    singleMovieYear.value = movie.year || '';
    singleMoviePoster.value = movie.poster || '';
    singleMovieBackdrop.value = movie.backdrop || '';
    singleMovieOverview.value = movie.overview || '';
    pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
    if (coverFileUploadInput) coverFileUploadInput.value = '';
    if (renameDriveFileCheckbox) renameDriveFileCheckbox.checked = false;
    if (editSaveStatusRow) editSaveStatusRow.classList.add('hidden');
    setCoverPreviewState(movie.poster || '/assets/poster-placeholder.svg', 'Capa atual carregada para pré-visualização.');
    switchAdminSection('edit');
    driveManagerModal.classList.remove('hidden');
    singleMovieTitle.focus();
  }

  if (cancelEditMovieBtn) {
    cancelEditMovieBtn.addEventListener('click', resetSingleMovieForm);
  }

  async function loadAdminMoviesHealth(forceRun = false) {
    if (!adminMoviesHealthList || !isAdminUser()) return;
    if (healthSummaryBadge) healthSummaryBadge.textContent = 'verificando...';
    const kpiContainer = document.getElementById('audiovisualAuditKpis');
    adminMoviesHealthList.innerHTML =
      '<p style="font-size:0.78rem; color:var(--text-muted);">Analisando integridade audiovisual dos filmes...</p>';
    try {
      const [resHealth, resAudit] = await Promise.all([
        fetch('/api/admin/movies-health', { headers: getAdminAuthHeaders() }),
        fetch(forceRun ? '/api/admin/audiovisual-audit/run' : '/api/admin/audiovisual-audit', {
          method: forceRun ? 'POST' : 'GET',
          headers: getAdminAuthHeaders()
        }).catch(() => null)
      ]);
      if (!resHealth.ok) throw new Error('Falha ao carregar saúde');
      const data = await resHealth.json();
      const auditData = resAudit && resAudit.ok ? await resAudit.json() : null;
      const s = data.summary || {};
      const as = (auditData && auditData.summary) || null;
      const q = (auditData && auditData.queue) || null;

      if (healthSummaryBadge) {
        healthSummaryBadge.textContent = as
          ? `${as.approved || 0}/${as.totalAudited || s.total || 0} Aprovados • ${as.attention || 0} Atenção • ${as.seekAudioFailures || 0} Falha pós-seek • ${as.fixAvailable || 0} Correção Disponível`
          : `${s.ready || 0}/${s.total || 0} Prontos • ${s.partial || 0} Parciais • ${s.error || 0} Erros`;
      }

      if (kpiContainer && as) {
        const lastTime = as.lastAuditAt ? new Date(as.lastAuditAt).toLocaleTimeString('pt-BR') : '-';
        const nextTime = as.nextScheduledAuditAt ? new Date(as.nextScheduledAuditAt).toLocaleTimeString('pt-BR') : '-';
        kpiContainer.innerHTML = `
          <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <div style="color:var(--text-secondary);">Cadastrados / Auditados</div>
            <strong style="color:var(--text-primary);">${as.totalRegistered || 0} / ${as.totalAudited || 0}</strong>
          </div>
          <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <div style="color:var(--text-secondary);">Aprovados / Atenção</div>
            <strong style="color:var(--status-success-text);">${as.approved || 0}</strong> / <strong style="color:var(--status-warning-text);">${as.attention || 0}</strong>
          </div>
          <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <div style="color:var(--text-secondary);">Correção / Críticos</div>
            <strong style="color:var(--accent-text);">${as.fixAvailable || 0}</strong> / <strong style="color:var(--status-danger-text);">${as.criticalError || 0}</strong>
          </div>
          <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <div style="color:var(--text-secondary);">Falha de áudio após seek</div>
            <strong style="color:${(as.seekAudioFailures || 0) > 0 ? 'var(--status-warning-text)' : 'var(--status-success-text)'};">${as.seekAudioFailures || 0}</strong>
          </div>
          <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <div style="color:var(--text-secondary);">Fila Idempotente / DLQ</div>
            <strong style="color:var(--text-primary);">${q ? q.completedVersionsCount : 0} ok • ${q ? q.dlqCount : 0} dlq</strong>
          </div>
          <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
            <div style="color:var(--text-secondary);">Última / Próxima (Cron 15m)</div>
            <strong style="color:var(--text-primary);">${escapeHtml(lastTime)} → ${escapeHtml(nextTime)}</strong>
          </div>
        `;
      }

      const auditByFileId = new Map();
      if (auditData && Array.isArray(auditData.items)) {
        for (const it of auditData.items) auditByFileId.set(it.fileId, it);
      }

      const list = Array.isArray(data.movies) ? data.movies : [];
      adminHealthByMovieId.clear();
      for (const m of list) {
        const aItem = auditByFileId.get(m.driveFileId) || null;
        adminHealthByMovieId.set(m.id, { health: m, audit: aItem });
        if (m.driveFileId) adminHealthByMovieId.set(`drive_${m.driveFileId}`, { health: m, audit: aItem });
      }
      if (typeof renderManagerMoviesList === 'function') {
        renderManagerMoviesList(allDriveMovies);
      }
      if (typeof renderMovieIdentList === 'function' && currentIdentSummary) {
        renderMovieIdentList();
      }
      adminMoviesHealthList.innerHTML = list
        .map((m) => {
          const aItem = auditByFileId.get(m.driveFileId) || null;
          const catMovie = allDriveMovies.find((cm) => cm.id === m.id || (m.driveFileId && cm.driveFileId === m.driveFileId)) || m;
          const coverDiag = evaluateMovieCoverDiagnosis(catMovie, { health: m, audit: aItem });

          const rawMetaSt = String(m.metadataStatus || (aItem && aItem.metadataStatus) || '').toLowerCase();
          let metaBadge = { cls: 'unknown', text: 'Metadados: Desconhecido' };
          if (rawMetaSt === 'verified' || rawMetaSt === 'ok' || Boolean(catMovie.tmdbId || catMovie.manualOverride)) {
            metaBadge = { cls: 'ok', text: 'Metadados: ✔ Verificados' };
          } else if (rawMetaSt === 'review' || rawMetaSt === 'ambiguous' || catMovie.identificationStatus === 'ambiguous') {
            metaBadge = { cls: 'warn', text: 'Metadados: ⚠ Revisar' };
          } else if (rawMetaSt === 'pending' || catMovie.identificationStatus === 'pending') {
            metaBadge = { cls: 'info', text: 'Metadados: ⏳ Pendente' };
          }

          let coverStageBadge = { cls: 'unknown', text: 'Capa: Desconhecido' };
          if (coverDiag.state === 'verified') coverStageBadge = { cls: 'ok', text: 'Capa: ✔ Verificada' };
          else if (coverDiag.state === 'pending') coverStageBadge = { cls: 'info', text: 'Capa: ⏳ Pendente' };
          else if (coverDiag.state === 'review') coverStageBadge = { cls: 'warn', text: 'Capa: ⚠ Revisar' };
          else if (coverDiag.state === 'missing') coverStageBadge = { cls: 'danger', text: 'Capa: ✖ Sem capa' };

          const rawAudioSt = String(m.audioStatus || (aItem && aItem.audioStatus) || '').trim();
          const codecsProbed = Boolean(m.stages && m.stages.codecs === true);
          let audioStageBadge = { cls: 'unknown', text: 'Áudio: Desconhecido' };
          if (rawAudioSt) {
            const lowerAud = rawAudioSt.toLowerCase();
            if (lowerAud.includes('erro') || lowerAud.includes('incompat') || lowerAud.includes('failed')) {
              audioStageBadge = { cls: 'danger', text: `Áudio: ✖ ${rawAudioSt}` };
            } else if (lowerAud.includes('aten') || lowerAud.includes('warn') || lowerAud.includes('pendent')) {
              audioStageBadge = { cls: 'warn', text: `Áudio: ⚠ ${rawAudioSt}` };
            } else if (lowerAud.includes('desconhecid') || lowerAud.includes('unknown') || lowerAud.includes('aguard')) {
              audioStageBadge = { cls: 'unknown', text: 'Áudio: Desconhecido' };
            } else if (codecsProbed || Boolean(aItem && aItem.probed)) {
              audioStageBadge = { cls: 'ok', text: `Áudio: ✔ ${rawAudioSt}` };
            }
          } else if (codecsProbed) {
            audioStageBadge =
              m.compatibleVersionAvailable === false
                ? { cls: 'danger', text: 'Áudio: ✖ Sem versão compatível' }
                : { cls: 'ok', text: `Áudio: ✔ ${m.audioCodec || 'Verificado'}` };
          }

          const rawThumbSt = String(m.thumbnailsStatus || (aItem && aItem.previewStatus) || '').toLowerCase();
          let thumbStageBadge = { cls: 'unknown', text: 'Miniaturas: Desconhecido' };
          if (rawThumbSt === 'verified' || rawThumbSt === 'ok' || Boolean(m.stages && m.stages.thumbnails === true) || m.thumbnailsGenerated === true) {
            thumbStageBadge = { cls: 'ok', text: 'Miniaturas: ✔ Geradas' };
          } else if (rawThumbSt === 'pending' || rawThumbSt === 'pendente') {
            thumbStageBadge = { cls: 'info', text: 'Miniaturas: ⏳ Pendente' };
          } else if (rawThumbSt === 'missing' || rawThumbSt === 'ausente') {
            thumbStageBadge = { cls: 'warn', text: 'Miniaturas: ✖ Ausentes' };
          }

          const allStagesVerified =
            metaBadge.cls === 'ok' &&
            coverStageBadge.cls === 'ok' &&
            audioStageBadge.cls === 'ok' &&
            thumbStageBadge.cls === 'ok';
          const hasAnyDanger =
            coverStageBadge.cls === 'danger' || audioStageBadge.cls === 'danger' || Boolean(aItem && aItem.seekAudioFailure);
          const hasAnyWarn =
            metaBadge.cls === 'warn' || coverStageBadge.cls === 'warn' || audioStageBadge.cls === 'warn';

          let overallHonestLabel = 'Verificação parcial / Desconhecido';
          let badgeColor = 'var(--text-secondary)';
          if (hasAnyDanger) {
            overallHonestLabel = 'Requer correção';
            badgeColor = 'var(--status-danger-text)';
          } else if (hasAnyWarn) {
            overallHonestLabel = 'Atenção / Revisar';
            badgeColor = 'var(--status-warning-text)';
          } else if (allStagesVerified) {
            overallHonestLabel = '✔ Verificado';
            badgeColor = 'var(--status-success-text)';
          }

          const seekAudioRaw = aItem && aItem.seekAudioStatus ? String(aItem.seekAudioStatus) : 'Desconhecido';
          const durationRaw = aItem && aItem.durationStatus ? String(aItem.durationStatus) : 'Desconhecido';
          const hasSeekFail = Boolean(aItem && aItem.seekAudioFailure);
          return `
            <div class="addon-row-item" data-audit-movie-id="${escapeHtml(m.id)}" style="flex-direction:column; align-items:stretch; gap:5px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <strong style="font-size:0.8rem;">${escapeHtml(m.title)} (${escapeHtml(m.year || 'Sem ano')})</strong>
                <span style="font-size:0.72rem; font-weight:700; color:${badgeColor};">${escapeHtml(overallHonestLabel)}</span>
              </div>
              <div class="audit-stage-badges">
                <span class="admin-badge ${metaBadge.cls}" data-stage="metadata">${escapeHtml(metaBadge.text)}</span>
                <span class="admin-badge ${coverStageBadge.cls}" data-stage="poster">${escapeHtml(coverStageBadge.text)}</span>
                <span class="admin-badge ${audioStageBadge.cls}" data-stage="audio">${escapeHtml(audioStageBadge.text)}</span>
                <span class="admin-badge ${thumbStageBadge.cls}" data-stage="thumbnails">${escapeHtml(thumbStageBadge.text)}</span>
              </div>
              <div style="font-size:0.7rem; color:var(--text-muted); display:flex; flex-wrap:wrap; gap:8px;">
                <span>📦 ${escapeHtml(m.container ? String(m.container).toUpperCase() : 'Desconhecido')}${m.fileSizeMB ? ` (${m.fileSizeMB} MB)` : ''}</span>
                <span style="${hasSeekFail ? 'color:#fb923c;font-weight:700;' : ''}">⏩ Áudio pós-seek: ${escapeHtml(seekAudioRaw)}</span>
                <span>⏱️ Duração: ${escapeHtml(durationRaw)}</span>
              </div>
            </div>
          `;
        })
        .join('');
    } catch (_) {
      if (healthSummaryBadge) healthSummaryBadge.textContent = 'indisponível';
      adminMoviesHealthList.innerHTML =
        '<p style="font-size:0.78rem; color:#fca5a5;">Não foi possível consultar a integridade audiovisual.</p>';
    }
  }

  if (refreshMoviesHealthBtn) {
    refreshMoviesHealthBtn.addEventListener('click', () => loadAdminMoviesHealth(false));
  }
  const runAudiovisualAuditBtn = document.getElementById('runAudiovisualAuditBtn');
  if (runAudiovisualAuditBtn) {
    runAudiovisualAuditBtn.addEventListener('click', () => loadAdminMoviesHealth(true));
  }

  const runBatchIdentifyBtn = document.getElementById('runBatchIdentifyBtn');
  const refreshMovieIdentBtn = document.getElementById('refreshMovieIdentBtn');
  const movieIdentSummaryBadge = document.getElementById('movieIdentSummaryBadge');
  const movieIdentLastSyncText = document.getElementById('movieIdentLastSyncText');
  const batchIdentifyProgress = document.getElementById('batchIdentifyProgress');
  const batchIdentifyItemResults = document.getElementById('batchIdentifyItemResults');
  const movieIdentKpis = document.getElementById('movieIdentKpis');
  const movieIdentList = document.getElementById('movieIdentList');
  const identificationHistoryList = document.getElementById('identificationHistoryList');
  const tmdbPickerModal = document.getElementById('tmdbPickerModal');
  const closeTmdbPickerBtn = document.getElementById('closeTmdbPickerBtn');
  const tmdbPickerTitle = document.getElementById('tmdbPickerTitle');
  const tmdbPickerSubtitle = document.getElementById('tmdbPickerSubtitle');
  const tmdbPickerSearchForm = document.getElementById('tmdbPickerSearchForm');
  const tmdbPickerQueryInput = document.getElementById('tmdbPickerQueryInput');
  const tmdbPickerYearInput = document.getElementById('tmdbPickerYearInput');
  const tmdbPickerResults = document.getElementById('tmdbPickerResults');
  const tmdbManualCoverUploadInput = document.getElementById('tmdbManualCoverUploadInput');
  const tmdbManualPosterInput = document.getElementById('tmdbManualPosterInput');
  const tmdbManualPreviewImg = document.getElementById('tmdbManualPreviewImg');
  const tmdbManualValidationMsg = document.getElementById('tmdbManualValidationMsg');
  const saveManualPosterBtn = document.getElementById('saveManualPosterBtn');

  let currentIdentSummary = null;
  let currentIdentFilter = 'all';
  let activePickerMovieId = null;
  let batchPollTimer = null;
  let pendingModalManualDataUrl = '';

  function evaluateMovieCoverDiagnosis(movie = {}, healthRec = null) {
    const brokenSet = window.__cpBrokenPosterMovieIds;
    const loadedSet = window.__cpVerifiedLoadedMovieIds;
    const isBrokenInDom = Boolean(brokenSet && movie.id && brokenSet.has(movie.id));
    const isLoadedInDom = Boolean(loadedSet && movie.id && loadedSet.has(movie.id));
    const srvPosterSt = String(movie.posterStatus || (healthRec && healthRec.health && healthRec.health.posterStatus) || '').toLowerCase();
    const identSt = String(movie.identificationStatus || '').toLowerCase();
    const pSource = String(movie.posterSource || movie.posterOrigin || '').toLowerCase();
    const isLocked = Boolean(movie.posterLocked || movie.manualOverride || identSt === 'manual_locked');
    const cands = Array.isArray(movie.candidates)
      ? movie.candidates
      : Array.isArray(movie.matchCandidates)
      ? movie.matchCandidates
      : [];

    let originLabel = 'Não definida';
    if (isLocked || pSource.includes('manual')) originLabel = 'Manual';
    else if (pSource.includes('tmdb') || Boolean(movie.tmdbId)) originLabel = 'TMDB';
    else if (pSource.includes('drive') || pSource.includes('ffmpeg') || pSource.includes('local') || movie.posterLocal) originLabel = 'Drive';

    const hasCandidateUrl = typeof window.buildPosterChain === 'function' ? window.buildPosterChain(movie).length > 0 : Boolean(movie.posterLocal || movie.poster);
    const isUnverifiedFallbackPath =
      !isLoadedInDom &&
      !movie.posterLocal &&
      String(movie.poster || '').includes('/media_cache/') &&
      String(movie.poster || '').includes('poster_fallback.jpg') &&
      (pSource === 'ffmpeg_frame_fallback' || identSt === 'pending' || !movie.tmdbId);

    let state = 'missing';
    if (!isLocked && (srvPosterSt === 'review' || identSt === 'ambiguous' || (cands.length > 0 && !movie.tmdbId))) {
      state = 'review';
    } else if (srvPosterSt === 'missing' || identSt === 'error' || movie.missingCover === true) {
      state = 'missing';
    } else if (srvPosterSt === 'pending') {
      state = 'pending';
    } else if (isBrokenInDom) {
      state = 'missing';
    } else if (!hasCandidateUrl) {
      state = identSt === 'pending' ? 'pending' : 'missing';
    } else if (isUnverifiedFallbackPath || (identSt === 'pending' && !isLocked && !movie.tmdbId)) {
      state = 'pending';
    } else if (
      srvPosterSt === 'verified' ||
      srvPosterSt === 'ok' ||
      isLocked ||
      pSource.includes('tmdb') ||
      Boolean(movie.tmdbId) ||
      isLoadedInDom
    ) {
      state = 'verified';
    }

    let badgeText = '✖ sem capa';
    let badgeCls = 'danger';
    if (state === 'verified') {
      badgeText = '✔ capa verificada';
      badgeCls = 'ok';
    } else if (state === 'pending') {
      badgeText = '⏳ pendente';
      badgeCls = 'info';
    } else if (state === 'review') {
      badgeText = '⚠ revisar';
      badgeCls = 'warn';
    }

    let reasonPtBr = String(movie.reasonPtBr || movie.identificationError || '').trim();
    if (!reasonPtBr) {
      if (state === 'verified') {
        reasonPtBr = isLocked
          ? 'Capa definida manualmente e travada contra sobrescrita automática.'
          : originLabel === 'TMDB'
          ? 'Correspondência oficial do TMDB confirmada.'
          : 'Miniatura local/Drive carregada e verificada.';
      } else if (state === 'review') {
        reasonPtBr =
          cands.length > 0
            ? `${cands.length} candidato(s) encontrado(s) — clique em um candidato abaixo para aplicar.`
            : 'Correspondência duvidosa; revise manualmente o título.';
      } else if (state === 'pending') {
        reasonPtBr = 'Aguardando identificação automática ou escolha manual.';
      } else {
        reasonPtBr = isBrokenInDom
          ? 'A URL da capa falhou ao carregar no navegador (exibindo placeholder com título).'
          : 'Nenhuma capa válida encontrada para este filme.';
      }
    }

    return {
      state,
      badgeText,
      badgeCls,
      originLabel,
      reasonPtBr,
      posterLocked: isLocked,
      candidates: cands.slice(0, 5)
    };
  }

  function buildUnifiedCoverItems() {
    const summaryItems = Array.isArray(currentIdentSummary && currentIdentSummary.items) ? currentIdentSummary.items : [];
    const byId = new Map();
    for (const catMv of allDriveMovies) {
      if (catMv && catMv.id) byId.set(catMv.id, { ...catMv });
    }
    for (const sItem of summaryItems) {
      if (!sItem || !sItem.id) continue;
      const prev = byId.get(sItem.id) || {};
      byId.set(sItem.id, { ...prev, ...sItem, poster: sItem.poster || prev.poster, posterLocal: sItem.posterLocal || prev.posterLocal });
    }
    return Array.from(byId.values()).map((item) => {
      const hRec = adminHealthByMovieId.get(item.id) || (item.driveFileId ? adminHealthByMovieId.get(`drive_${item.driveFileId}`) : null);
      const diag = evaluateMovieCoverDiagnosis(item, hRec);
      return { ...item, _coverDiag: diag };
    });
  }

  function renderCoverSummaryKpis(enrichedItems) {
    const counts = { verified: 0, pending: 0, review: 0, missing: 0, locked: 0 };
    for (const it of enrichedItems) {
      const st = it._coverDiag.state;
      if (counts[st] !== undefined) counts[st] += 1;
      if (it._coverDiag.posterLocked) counts.locked += 1;
    }
    if (movieIdentSummaryBadge) {
      movieIdentSummaryBadge.textContent = `${counts.verified} OK • ${counts.pending} pendentes • ${counts.review} revisar • ${counts.missing} sem capa`;
    }
    if (movieIdentKpis) {
      movieIdentKpis.innerHTML = `
        <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
          <div style="color:var(--text-secondary);">✔ Capas OK</div>
          <strong id="kpiCoversVerified" style="color:var(--status-success-text);">${counts.verified}</strong>
        </div>
        <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
          <div style="color:var(--text-secondary);">⏳ Pendentes</div>
          <strong id="kpiCoversPending" style="color:var(--accent-text);">${counts.pending}</strong>
        </div>
        <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
          <div style="color:var(--text-secondary);">⚠ Para revisar</div>
          <strong id="kpiCoversReview" style="color:var(--status-warning-text);">${counts.review}</strong>
        </div>
        <div style="background:var(--surface-2); padding:6px 10px; border-radius:var(--radius-sm); border:1px solid var(--border-subtle);">
          <div style="color:var(--text-secondary);">✖ Sem capa</div>
          <strong id="kpiCoversMissing" style="color:${counts.missing > 0 ? 'var(--status-danger-text)' : 'var(--text-secondary)'};">${counts.missing}</strong>
        </div>
      `;
    }
  }

  async function applyCandidateSelectionForMovie(movieId, cand) {
    if (!movieId || !cand) return false;
    const payload = cand.posterOnly
      ? {
          poster: cand.poster,
          posterSource: cand.posterSource || 'manual_custom',
          metadataSource: cand.metadataSource || undefined,
          manualOverride: true,
          posterLocked: true
        }
      : { ...cand, manualOverride: true, posterLocked: true };
    let res;
    try {
      res = await fetch(`/api/admin/movie-identification/select/${encodeURIComponent(movieId)}`, {
        method: 'POST',
        headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });
    } catch (_) {
      alert('Não foi possível falar com o servidor para salvar a capa.');
      return false;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      alert(translateAdminDriveError(res.status, data));
      return false;
    }
    const existingMv = allDriveMovies.find((m) => m.id === movieId) || { id: movieId };
    const updatedMovie = (data && data.movie) || {
      ...existingMv,
      title: cand.posterOnly ? existingMv.title : cand.title || existingMv.title,
      year: cand.posterOnly ? existingMv.year : cand.year || existingMv.year,
      poster: cand.poster || existingMv.poster,
      backdrop: cand.posterOnly ? existingMv.backdrop : cand.backdrop || existingMv.backdrop,
      overview: cand.posterOnly ? existingMv.overview : cand.overview || existingMv.overview,
      rating: cand.posterOnly ? existingMv.rating : cand.rating !== undefined ? cand.rating : existingMv.rating,
      tmdbId: cand.posterOnly ? existingMv.tmdbId : cand.tmdbId || cand.id || true,
      posterSource: cand.posterSource || 'tmdb_manual_select',
      metadataSource: cand.metadataSource || (cand.posterOnly ? existingMv.metadataSource : 'tmdb_manual_select'),
      identificationStatus: 'manual_locked',
      posterStatus: 'verified',
      metadataStatus: 'verified',
      manualOverride: true,
      posterLocked: true
    };
    applySingleMovieLiveUpdate(updatedMovie);
    if (isP2PHost) {
      broadcastFromP2PHost('catalog_synced', { movies: allDriveMovies });
    }
    await loadMovieIdentificationSummary();
    return true;
  }

  function renderMovieIdentList() {
    if (!movieIdentList) return;
    const enriched = buildUnifiedCoverItems();
    renderCoverSummaryKpis(enriched);

    const filtered = enriched.filter((m) => {
      const d = m._coverDiag;
      if (currentIdentFilter === 'verified') return d.state === 'verified';
      if (currentIdentFilter === 'pending') return d.state === 'pending';
      if (currentIdentFilter === 'review' || currentIdentFilter === 'ambiguous') return d.state === 'review';
      if (currentIdentFilter === 'missing') return d.state === 'missing';
      if (currentIdentFilter === 'locked') return d.posterLocked;
      return true;
    });

    if (filtered.length === 0) {
      movieIdentList.innerHTML = '<p style="font-size:0.78rem; color:var(--text-muted);">Nenhum filme neste filtro.</p>';
      return;
    }

    movieIdentList.innerHTML = filtered
      .map((m) => {
        const d = m._coverDiag;
        const thumbHtml =
          typeof window.renderPoster === 'function'
            ? `<div style="width:40px;flex-shrink:0;border-radius:5px;overflow:hidden;">${window.renderPoster(m, { title: m.title, compact: true })}</div>`
            : '';
        const lockPill = d.posterLocked ? '<span class="admin-badge info">🔒 Travada</span>' : '';
        const inlineCandsHtml =
          d.candidates.length > 0
            ? `<div class="ident-candidates-strip" role="group" aria-label="Candidatos em 1 clique para ${escapeHtml(m.title)}">
                ${d.candidates
                  .map(
                    (c, cIdx) => `
                  <button type="button" class="ident-candidate-card inline-cand-pick-btn" data-movie-id="${escapeHtml(m.id)}" data-cand-idx="${cIdx}">
                    ${c.poster ? `<img src="${escapeHtml(c.poster)}" alt="${escapeHtml(c.title || m.title)}" class="ident-candidate-thumb" loading="lazy" />` : ''}
                    <div style="min-width:0;">
                      <div style="font-size:0.75rem; font-weight:700; color:#fff;">${escapeHtml(c.title || 'Candidato')} ${c.year ? `(${escapeHtml(c.year)})` : ''}</div>
                      <div class="ident-candidate-synopsis">${escapeHtml(c.overview || 'Clique para escolher esta capa.')}</div>
                    </div>
                  </button>`
                  )
                  .join('')}
              </div>`
            : '';

        return `
          <div class="addon-row-item" data-ident-movie-id="${escapeHtml(m.id)}" style="flex-direction:column; align-items:stretch; gap:6px;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap;">
              <div style="display:flex; gap:0.6rem; align-items:center; min-width:0;">
                ${thumbHtml}
                <div style="min-width:0;">
                  <strong style="font-size:0.81rem; color:#fff;">${escapeHtml(m.title)} ${m.year ? `(${escapeHtml(m.year)})` : ''}</strong>
                  <div style="font-size:0.7rem; color:var(--text-muted); margin-top:1px;">Origem: <strong style="color:#e2e8f0;">${escapeHtml(d.originLabel)}</strong> • Motivo: ${escapeHtml(d.reasonPtBr)}</div>
                </div>
              </div>
              <div style="display:flex; gap:0.35rem; align-items:center; flex-wrap:wrap;">
                <span class="admin-badge ${d.badgeCls}" data-cover-state="${escapeHtml(d.state)}">${escapeHtml(d.badgeText)}</span>
                ${lockPill}
              </div>
            </div>
            <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
              <button type="button" class="btn-secondary btn-sm ident-action-btn" data-ident-action="identify" data-movie-id="${escapeHtml(m.id)}">🔄 Reidentificar</button>
              <button type="button" class="btn-secondary btn-sm ident-action-btn" data-ident-action="picker" data-movie-id="${escapeHtml(m.id)}">🖼 Capa manual / TMDB (${d.candidates.length})</button>
              <button type="button" class="btn-secondary btn-sm ident-action-btn" data-ident-action="toggle-lock" data-movie-id="${escapeHtml(m.id)}">${d.posterLocked ? '🔓 Destravar' : '🔒 Travar Capa'}</button>
            </div>
            ${inlineCandsHtml}
          </div>
        `;
      })
      .join('');

    const byMovieId = new Map(filtered.map((x) => [x.id, x]));

    movieIdentList.querySelectorAll('.inline-cand-pick-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mid = btn.dataset.movieId;
        const item = byMovieId.get(mid);
        const cand = item && item._coverDiag && item._coverDiag.candidates[Number(btn.dataset.candIdx)];
        if (!mid || !cand) return;
        btn.disabled = true;
        const ok = await applyCandidateSelectionForMovie(mid, cand);
        if (!ok && btn.isConnected) btn.disabled = false;
      });
    });

    movieIdentList.querySelectorAll('.ident-action-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.identAction;
        const movieId = btn.dataset.movieId;
        if (!movieId) return;
        const item = byMovieId.get(movieId);
        if (action === 'identify') {
          const origLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = '⏳ Reidentificando...';
          try {
            const res = await fetch(`/api/admin/movie-identification/identify/${encodeURIComponent(movieId)}`, {
              method: 'POST',
              headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ force: true })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.error) {
              alert(translateAdminDriveError(res.status, data));
              return;
            }
            if (data && data.movie) {
              applySingleMovieLiveUpdate(data.movie);
            }
            await loadMovieIdentificationSummary();
          } finally {
            btn.disabled = false;
            btn.textContent = origLabel;
          }
        } else if (action === 'picker') {
          if (item) openTmdbPickerModal(item);
        } else if (action === 'toggle-lock') {
          if (!item) return;
          const nextLocked = !item._coverDiag.posterLocked;
          const payload = nextLocked
            ? { poster: item.posterLocal || item.poster, title: item.title, manualOverride: true, posterLocked: true }
            : { unlockOnly: true, posterLocked: false };
          const res = await fetch(`/api/admin/movie-identification/select/${encodeURIComponent(movieId)}`, {
            method: 'POST',
            headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(payload)
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.error) {
            alert(translateAdminDriveError(res.status, data));
            return;
          }
          const updated = (data && data.movie) || { ...item, posterLocked: nextLocked, manualOverride: nextLocked };
          applySingleMovieLiveUpdate(updated);
          await loadMovieIdentificationSummary();
        }
      });
    });
  }

  function setModalManualPreview(srcUrl, msgText, kind = '') {
    if (tmdbManualPreviewImg) {
      tmdbManualPreviewImg.onerror = () => {
        tmdbManualPreviewImg.onerror = null;
        tmdbManualPreviewImg.src = '/assets/poster-placeholder.svg';
      };
      tmdbManualPreviewImg.src = srcUrl || '/assets/poster-placeholder.svg';
    }
    if (tmdbManualValidationMsg) {
      tmdbManualValidationMsg.textContent = msgText || '';
      tmdbManualValidationMsg.classList.remove('error', 'ok');
      if (kind === 'error' || kind === 'ok') tmdbManualValidationMsg.classList.add(kind);
    }
  }

  function renderTmdbPickerCandidates(candidates, movieId) {
    if (!tmdbPickerResults) return;
    if (!Array.isArray(candidates) || candidates.length === 0) {
      tmdbPickerResults.innerHTML = '<p style="font-size:0.78rem; color:var(--text-muted);">Nenhuma correspondência encontrada. Pesquise outro termo acima ou envie/cole uma capa manual abaixo.</p>';
      return;
    }
    const topFive = candidates.slice(0, 5);
    tmdbPickerResults.innerHTML = topFive
      .map((c, idx) => {
        const confPct = c.confidence ? `${Math.round(c.confidence * 100)}%` : '-';
        const displayHeading = c.displayTitle || c.title || 'Candidato';
        return `
          <div class="addon-row-item" style="justify-content:space-between; align-items:center; gap:0.65rem;">
            <div style="display:flex; gap:0.6rem; align-items:center; min-width:0;">
              ${c.poster ? `<img src="${escapeHtml(c.poster)}" alt="${escapeHtml(displayHeading)}" style="width:42px; height:63px; object-fit:cover; border-radius:6px; flex-shrink:0;" />` : ''}
              <div style="min-width:0;">
                <strong style="font-size:0.82rem; color:#fff;">${escapeHtml(displayHeading)} ${c.year ? `(${escapeHtml(c.year)})` : ''}</strong>
                <div style="font-size:0.7rem; color:var(--text-muted);">${escapeHtml(c.originalTitle || '')} • Confiança: ${confPct}</div>
                <div style="font-size:0.7rem; color:#cbd5e1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:340px;">${escapeHtml(c.overview || '')}</div>
              </div>
            </div>
            <button type="button" class="btn-gold btn-sm pick-tmdb-cand-btn" data-cand-idx="${idx}">Escolher</button>
          </div>
        `;
      })
      .join('');

    tmdbPickerResults.querySelectorAll('.pick-tmdb-cand-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cand = topFive[Number(btn.dataset.candIdx)];
        if (!cand) return;
        if (pickerOpenedForEditForm) {
          pickerOpenedForEditForm = false;
          if (cand.poster) singleMoviePoster.value = cand.poster;
          if (cand.backdrop) singleMovieBackdrop.value = cand.backdrop;
          pendingUploadedCoverDataUrl = '';
          pendingUploadedCoverBlob = null;
          setCoverPreviewState(cand.poster || cand.backdrop || '/assets/poster-placeholder.svg', 'Capa aplicada à pré-visualização. Clique em Salvar para gravar.', 'ok');
          if (tmdbPickerModal) tmdbPickerModal.classList.add('hidden');
          return;
        }
        if (!movieId) return;
        btn.disabled = true;
        btn.textContent = 'Aplicando...';
        const ok = await applyCandidateSelectionForMovie(movieId, cand);
        if (ok) {
          if (tmdbPickerModal) tmdbPickerModal.classList.add('hidden');
        } else if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = 'Escolher';
        }
      });
    });
  }

  function openTmdbPickerModal(item, { forEditForm = false } = {}) {
    if (!tmdbPickerModal) return;
    pickerOpenedForEditForm = Boolean(forEditForm);
    activePickerMovieId = (item && item.id) || '__form_picker__';
    pendingModalManualDataUrl = '';
    if (tmdbManualCoverUploadInput) tmdbManualCoverUploadInput.value = '';
    if (tmdbPickerTitle) tmdbPickerTitle.textContent = `Capas e correspondência: ${(item && item.title) || 'Filme'}`;
    if (tmdbPickerSubtitle) tmdbPickerSubtitle.textContent = (item && (item.fileName || item.year)) || '';
    if (tmdbPickerQueryInput) tmdbPickerQueryInput.value = (item && item.title) || '';
    if (tmdbPickerYearInput) tmdbPickerYearInput.value = (item && item.year) || '';
    const currentPoster = (item && (item.posterLocal || item.poster)) || '';
    if (tmdbManualPosterInput) tmdbManualPosterInput.value = currentPoster.startsWith('data:') ? '' : currentPoster;
    setModalManualPreview(currentPoster || '/assets/poster-placeholder.svg', 'JPG, PNG ou WebP até 5 MB, ou URL HTTPS válida.');

    const sceneCands = [];
    const hRec =
      item &&
      (adminHealthByMovieId.get(item.id) ||
        (item.driveFileId ? adminHealthByMovieId.get(`drive_${item.driveFileId}`) : null));
    const hasVerifiedScene = Boolean(
      (item && item.scenePosterUrl) ||
        (hRec && hRec.health && hRec.health.stages && hRec.health.stages.thumbnails === true) ||
        (hRec && hRec.audit && hRec.audit.previewVerified === true)
    );
    if (item && item.driveFileId && hasVerifiedScene) {
      const sceneUrl = item.scenePosterUrl || `/media_cache/${encodeURIComponent(item.driveFileId)}/poster_fallback.jpg`;
      sceneCands.push({
        displayTitle: `${item.title || 'Cena'} — Quadro Extraído`,
        year: item.year || '',
        originalTitle: 'Cena verificada do arquivo',
        poster: sceneUrl,
        overview: 'Miniatura de cena verificada gerada a partir do arquivo de vídeo.',
        posterSource: 'drive_scene_manual',
        posterOnly: true,
        confidence: 1
      });
    }
    const baseCands = Array.isArray(item && (item.candidates || item.matchCandidates))
      ? item.candidates || item.matchCandidates
      : [];
    renderTmdbPickerCandidates([...baseCands, ...sceneCands], activePickerMovieId);
    tmdbPickerModal.classList.remove('hidden');
  }

  if (closeTmdbPickerBtn && tmdbPickerModal) {
    closeTmdbPickerBtn.addEventListener('click', () => {
      pickerOpenedForEditForm = false;
      tmdbPickerModal.classList.add('hidden');
    });
  }

  if (tmdbManualPosterInput) {
    tmdbManualPosterInput.addEventListener('input', () => {
      const val = tmdbManualPosterInput.value.trim();
      pendingModalManualDataUrl = '';
      if (!val) {
        setModalManualPreview('/assets/poster-placeholder.svg', 'Informe uma URL ou envie uma imagem.');
        return;
      }
      if (!/^(https?:\/\/|\/|data:image\/)/i.test(val)) {
        setModalManualPreview('/assets/poster-placeholder.svg', 'URL inválida. Use https://... ou caminho local /...', 'error');
        return;
      }
      setModalManualPreview(val, 'Pré-visualização pronta para salvar e travar.', 'ok');
    });
  }

  if (tmdbManualCoverUploadInput) {
    tmdbManualCoverUploadInput.addEventListener('change', () => {
      const file = tmdbManualCoverUploadInput.files && tmdbManualCoverUploadInput.files[0];
      if (!file) return;
      const allowed = ['image/jpeg', 'image/png', 'image/webp'];
      if (!allowed.includes(file.type)) {
        tmdbManualCoverUploadInput.value = '';
        pendingModalManualDataUrl = '';
        setModalManualPreview('/assets/poster-placeholder.svg', 'Formato inválido. Use JPG, PNG ou WebP.', 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        tmdbManualCoverUploadInput.value = '';
        pendingModalManualDataUrl = '';
        setModalManualPreview('/assets/poster-placeholder.svg', 'Arquivo acima de 5 MB. Escolha uma imagem menor.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 500;
          const maxH = 750;
          let w = img.naturalWidth || maxW;
          let h = img.naturalHeight || maxH;
          if (w > maxW || h > maxH) {
            const ratio = Math.min(maxW / w, maxH / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          pendingModalManualDataUrl = canvas.toDataURL('image/jpeg', 0.86);
          setModalManualPreview(pendingModalManualDataUrl, `Imagem validada (${Math.max(1, Math.round(file.size / 1024))} KB) pronta para travar.`, 'ok');
        };
        img.onerror = () => {
          pendingModalManualDataUrl = '';
          setModalManualPreview('/assets/poster-placeholder.svg', 'Não foi possível decodificar a imagem enviada.', 'error');
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  if (tmdbPickerSearchForm) {
    tmdbPickerSearchForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activePickerMovieId) return;
      const q = (tmdbPickerQueryInput && tmdbPickerQueryInput.value.trim()) || '';
      const y = (tmdbPickerYearInput && tmdbPickerYearInput.value.trim()) || '';
      if (!q) return;
      tmdbPickerResults.innerHTML = '<p style="font-size:0.78rem; color:var(--text-muted);">Consultando TMDB...</p>';
      const params = new URLSearchParams({ query: q });
      if (y) params.set('year', y);
      const res = await fetch(`/api/admin/movie-identification/search?${params.toString()}`, {
        headers: getAdminAuthHeaders()
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        tmdbPickerResults.innerHTML = `<p style="font-size:0.78rem; color:#fca5a5;">${escapeHtml(translateAdminDriveError(res.status, data))}</p>`;
        return;
      }
      renderTmdbPickerCandidates(data.candidates || [], activePickerMovieId);
    });
  }

  if (saveManualPosterBtn) {
    saveManualPosterBtn.addEventListener('click', async () => {
      const posterUrl = (pendingModalManualDataUrl || (tmdbManualPosterInput && tmdbManualPosterInput.value.trim()) || '').trim();
      if (!posterUrl || !/^(https?:\/\/|\/|data:image\/)/i.test(posterUrl)) {
        setModalManualPreview('/assets/poster-placeholder.svg', 'Informe uma URL válida ou envie JPG, PNG ou WebP.', 'error');
        return;
      }
      if (pickerOpenedForEditForm) {
        pickerOpenedForEditForm = false;
        singleMoviePoster.value = posterUrl;
        pendingUploadedCoverDataUrl = pendingModalManualDataUrl || '';
        pendingUploadedCoverBlob = null;
        setCoverPreviewState(posterUrl, 'Capa manual aplicada à pré-visualização. Clique em Salvar para gravar.', 'ok');
        if (tmdbPickerModal) tmdbPickerModal.classList.add('hidden');
        return;
      }
      if (!activePickerMovieId) return;
      const ok = await applyCandidateSelectionForMovie(activePickerMovieId, {
        poster: posterUrl,
        metadataSource: 'manual_custom',
        posterSource: 'manual_custom'
      });
      if (ok && tmdbPickerModal) tmdbPickerModal.classList.add('hidden');
    });
  }

  document.querySelectorAll('.ident-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentIdentFilter = btn.dataset.identFilter || 'all';
      document.querySelectorAll('.ident-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderMovieIdentList();
    });
  });

  function updateBatchProgressUi(job) {
    if (!batchIdentifyProgress) return;
    if (!job) {
      batchIdentifyProgress.classList.add('hidden');
      if (batchIdentifyItemResults) batchIdentifyItemResults.classList.add('hidden');
      return;
    }
    batchIdentifyProgress.classList.remove('hidden');
    const total = Number(job.total ?? job.queued) || 0;
    const processed = Number(job.processed) || 0;
    if (job.status === 'queued' || job.started === true) {
      batchIdentifyProgress.textContent = `⏳ Fila de capas iniciada em segundo plano: ${total} filme(s) aguardando verificação.`;
      return;
    }
    const pct = total > 0 ? Math.round((processed / total) * 100) : 100;
    const statusLabel = job.status === 'running' ? '⏳ Corrigindo capas em segundo plano' : '✅ Correção de capas concluída';
    batchIdentifyProgress.textContent = `${statusLabel}: ${processed}/${total} (${pct}%) • Verificadas: ${job.autoMatched || 0} • Para revisar: ${job.ambiguous || 0} • Pendentes: ${job.pending || 0} • Falhas: ${job.errors || 0}`;

    if (batchIdentifyItemResults) {
      const results = Array.isArray(job.results) ? job.results : Array.isArray(job.items) ? job.items : [];
      if (results.length > 0) {
        batchIdentifyItemResults.classList.remove('hidden');
        batchIdentifyItemResults.innerHTML = results
          .map((r) => {
            const st = String(r.status || r.outcome || '').toLowerCase();
            let icon = '⏳';
            if (st.includes('verified') || st.includes('matched') || st === 'ok' || st === 'updated') icon = '✔';
            else if (st.includes('locked')) icon = '🔒';
            else if (st.includes('review') || st.includes('ambiguous')) icon = '⚠';
            else if (st.includes('error') || st.includes('missing') || st.includes('fail')) icon = '✖';
            return `<div class="admin-bulk-result-item"><span><strong>${escapeHtml(r.title || r.id || 'Filme')}:</strong> ${icon} ${escapeHtml(r.reasonPtBr || r.detail || r.reason || r.status || 'Processado')}</span></div>`;
          })
          .join('');
      }
    }
  }

  let coversStatusRouteSupported = null;

  // Sem a chave do TMDB no Worker, filmes novos ficam com o quadro do vídeo como capa.
  function renderTmdbConfigWarning(tmdbConfigured) {
    if (!movieIdentKpis) return;
    let box = document.getElementById('tmdbConfigWarning');
    if (tmdbConfigured !== false) {
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement('p');
      box.id = 'tmdbConfigWarning';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'font-size:0.78rem;line-height:1.4;padding:10px 12px;border-radius:8px;background:rgba(229,9,20,0.12);border:1px solid rgba(229,9,20,0.45);margin:0 0 12px;';
      movieIdentKpis.parentNode.insertBefore(box, movieIdentKpis);
    }
    box.textContent = 'A chave do TMDB não chegou ao servidor, então as capas não são reconhecidas sozinhas. ' +
      'Na Cloudflare, abra o Worker cine-pomp → Settings → Variables and Secrets (não a parte de Build) e adicione o segredo ' +
      'TMDB_READ_ACCESS_TOKEN com o "Token de leitura da API" do TMDB.';
  }

  async function loadMovieIdentificationSummary() {
    if (!movieIdentKpis || !isAdminUser()) return;
    try {
      const [coversRes, summaryRes] = await Promise.all([
        coversStatusRouteSupported === false
          ? Promise.resolve(null)
          : fetch('/api/admin/covers/status', { headers: getAdminAuthHeaders(), cache: 'no-store' }).catch(() => null),
        fetch('/api/admin/movie-identification/summary', { headers: getAdminAuthHeaders(), cache: 'no-store' }).catch(() => null)
      ]);
      if (coversRes && (coversRes.status === 404 || coversRes.status === 501)) {
        coversStatusRouteSupported = false;
      } else if (coversRes && coversRes.ok) {
        coversStatusRouteSupported = true;
      }
      const coversData = coversRes && coversRes.ok ? await coversRes.json().catch(() => null) : null;
      const summaryData = summaryRes && summaryRes.ok ? await summaryRes.json().catch(() => null) : null;
      const data =
        coversData || summaryData
          ? {
              ...(summaryData || {}),
              ...(coversData || {}),
              items: Array.isArray(coversData && coversData.items)
                ? coversData.items
                : Array.isArray(summaryData && summaryData.items)
                ? summaryData.items
                : []
            }
          : null;
      if (!data) {
        currentIdentSummary = { items: [] };
        renderMovieIdentList();
        return;
      }
      currentIdentSummary = data;

      if (movieIdentLastSyncText) {
        movieIdentLastSyncText.textContent = `Última verificação: ${data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('pt-BR') : 'Nesta sessão'}`;
      }

      renderTmdbConfigWarning(data.tmdbConfigured);
      updateBatchProgressUi(data.activeJob);
      renderMovieIdentList();

      if (identificationHistoryList) {
        const hist = Array.isArray(data.history) ? data.history : [];
        identificationHistoryList.innerHTML = hist.length
          ? hist.map((h) => `<div class="addon-row-item" style="font-size:0.72rem;"><span>${escapeHtml(new Date(h.startedAt).toLocaleString('pt-BR'))} • ${escapeHtml(h.reason)}</span><span>${h.autoMatched || 0}/${h.total || 0} ok • ${h.errors || 0} falhas</span></div>`).join('')
          : '<p style="font-size:0.74rem; color:var(--text-muted);">Nenhum lote executado ainda nesta sessão.</p>';
      }

      if (data.activeJob && data.activeJob.status === 'running' && !batchPollTimer) {
        batchPollTimer = setInterval(async () => {
          const stRes = await fetch('/api/admin/movie-identification/status', { headers: getAdminAuthHeaders() }).catch(() => null);
          const st = stRes && stRes.ok ? await stRes.json() : null;
          if (st && st.activeJob) {
            updateBatchProgressUi(st.activeJob);
            if (st.activeJob.status !== 'running') {
              clearInterval(batchPollTimer);
              batchPollTimer = null;
              await loadMovieIdentificationSummary();
              const catRes = await fetch('/api/drive/catalog?category=all&query=&layout=ids', { cache: 'no-store' }).catch(() => null);
              if (catRes && catRes.ok) {
                const catData = await catRes.json().catch(() => null);
                if (catData && Array.isArray(catData.movies)) {
                  applyCatalogSyncedPayload({ movies: catData.movies });
                }
              }
            }
          }
        }, 1200);
      }
    } catch (_) {}
  }

  let posterStateSyncTimer = null;
  window.addEventListener('cp:poster-state', () => {
    if (driveManagerModal && !driveManagerModal.classList.contains('hidden') && isAdminUser()) {
      if (posterStateSyncTimer) clearTimeout(posterStateSyncTimer);
      posterStateSyncTimer = setTimeout(() => {
        posterStateSyncTimer = null;
        if (driveManagerModal && !driveManagerModal.classList.contains('hidden') && isAdminUser()) {
          renderMovieIdentList();
          renderManagerMoviesList(allDriveMovies);
        }
      }, 120);
    }
  });

  if (refreshMovieIdentBtn) {
    refreshMovieIdentBtn.addEventListener('click', () => loadMovieIdentificationSummary());
  }

  if (runBatchIdentifyBtn) {
    runBatchIdentifyBtn.addEventListener('click', async () => {
      if (!isAdminUser()) return;
      runBatchIdentifyBtn.disabled = true;
      runBatchIdentifyBtn.textContent = '⏳ Corrigindo capas...';
      try {
        const res = await fetch('/api/admin/movie-identification/run-batch', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ checkBrokenImages: true })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(translateAdminDriveError(res.status, data));
          return;
        }
        const job =
          data.activeJob ||
          data.job ||
          (res.status === 202 || data.started === true
            ? { status: 'queued', started: true, queued: data.queued || 0, total: data.queued || 0, results: [] }
            : {
                status: 'completed',
                processed: data.processed ?? allDriveMovies.length,
                total: data.total ?? allDriveMovies.length,
                autoMatched: data.autoMatched ?? 0,
                ambiguous: data.ambiguous ?? 0,
                pending: data.pending ?? 0,
                errors: data.errors ?? 0,
                results: data.results || data.items || []
              });
        updateBatchProgressUi(job);
        if (Array.isArray(data.movies)) {
          applyCatalogSyncedPayload({ movies: data.movies });
        } else {
          const catRes = await fetch('/api/drive/catalog?category=all&query=&layout=ids', { cache: 'no-store' }).catch(() => null);
          if (catRes && catRes.ok) {
            const catData = await catRes.json().catch(() => null);
            if (catData && Array.isArray(catData.movies)) {
              applyCatalogSyncedPayload({ movies: catData.movies });
            }
          }
        }
        await loadMovieIdentificationSummary();
      } finally {
        runBatchIdentifyBtn.disabled = false;
        runBatchIdentifyBtn.textContent = '✨ Corrigir todas as capas';
      }
    });
  }

  const adminDriveStatusBanner = document.getElementById('adminDriveStatusBanner');
  const adminDriveStatusText = document.getElementById('adminDriveStatusText');
  const adminDriveRunbookLink = document.getElementById('adminDriveRunbookLink');
  const connectDriveBtn = document.getElementById('connectDriveBtn');
  const disconnectDriveBtn = document.getElementById('disconnectDriveBtn');
  const refreshDriveStatusBtn = document.getElementById('refreshDriveStatusBtn');
  const adminTabActiveBtn = document.getElementById('adminTabActiveBtn');
  const adminTabRemovedBtn = document.getElementById('adminTabRemovedBtn');
  const adminActiveMoviesPanel = document.getElementById('adminActiveMoviesPanel');
  const adminRemovedMoviesPanel = document.getElementById('adminRemovedMoviesPanel');
  const removedMoviesCountEl = document.getElementById('removedMoviesCount');
  const removedMoviesListEl = document.getElementById('removedMoviesList');
  const mgrSelectAllVisibleCheckbox = document.getElementById('mgrSelectAllVisibleCheckbox');
  const mgrSearchFilterInput = document.getElementById('mgrSearchFilterInput');
  const mgrFilterAllBtn = document.getElementById('mgrFilterAllBtn');
  const mgrFilterUncategorizedBtn = document.getElementById('mgrFilterUncategorizedBtn');
  const mgrUncategorizedCount = document.getElementById('mgrUncategorizedCount');
  const mgrClassifyAllGenresBtn = document.getElementById('mgrClassifyAllGenresBtn');
  const mgrClassifyAllStatus = document.getElementById('mgrClassifyAllStatus');
  const mgrFilterAudioIssuesBtn = document.getElementById('mgrFilterAudioIssuesBtn');
  const mgrAudioIssuesCount = document.getElementById('mgrAudioIssuesCount');
  let mgrOnlyUncategorized = false;
  const adminBulkActionBar = document.getElementById('adminBulkActionBar');
  const adminBulkSelectedCount = document.getElementById('adminBulkSelectedCount');
  const adminBulkDeleteBtn = document.getElementById('adminBulkDeleteBtn');
  const adminBulkClearBtn = document.getElementById('adminBulkClearBtn');
  const adminBulkResultsPanel = document.getElementById('adminBulkResultsPanel');
  const adminDeleteConfirmModal = document.getElementById('adminDeleteConfirmModal');
  const closeDeleteModalBtn = document.getElementById('closeDeleteModalBtn');
  const cancelDeleteModalBtn = document.getElementById('cancelDeleteModalBtn');
  const confirmDeleteModalBtn = document.getElementById('confirmDeleteModalBtn');
  const deleteModalTargetSummary = document.getElementById('deleteModalTargetSummary');
  const deleteModeTrashRadio = document.getElementById('deleteModeTrashRadio');
  const deleteModePermanentRadio = document.getElementById('deleteModePermanentRadio');
  const deleteModalReadOnlyHint = document.getElementById('deleteModalReadOnlyHint');
  const deleteModalReasonInput = document.getElementById('deleteModalReasonInput');
  const permanentDeleteConfirmWrap = document.getElementById('permanentDeleteConfirmWrap');
  const permanentDeleteExpectedTitle = document.getElementById('permanentDeleteExpectedTitle');
  const permanentDeleteConfirmInput = document.getElementById('permanentDeleteConfirmInput');
  const adminUndoToast = document.getElementById('adminUndoToast');
  const adminUndoToastText = document.getElementById('adminUndoToastText');
  const adminUndoToastBtn = document.getElementById('adminUndoToastBtn');
  const openCoverTmdbPickerBtn = document.getElementById('openCoverTmdbPickerBtn');
  const coverTabUrlPane = document.getElementById('coverTabUrlPane');
  const coverTabUploadPane = document.getElementById('coverTabUploadPane');
  const uploadReplaceContextBanner = document.getElementById('uploadReplaceContextBanner');
  const uploadReplaceContextText = document.getElementById('uploadReplaceContextText');
  const cancelReplaceModeBtn = document.getElementById('cancelReplaceModeBtn');
  const adminResumableUploadForm = document.getElementById('adminResumableUploadForm');
  const uploadReplaceMovieIdInput = document.getElementById('uploadReplaceMovieIdInput');
  const uploadVideoTitleInput = document.getElementById('uploadVideoTitleInput');
  const uploadVideoYearInput = document.getElementById('uploadVideoYearInput');
  const uploadVideoCategorySelect = document.getElementById('uploadVideoCategorySelect');
  const uploadVideoFileInput = document.getElementById('uploadVideoFileInput');
  const startResumableUploadBtn = document.getElementById('startResumableUploadBtn');
  const pauseUploadBtn = document.getElementById('pauseUploadBtn');
  const resumeUploadBtn = document.getElementById('resumeUploadBtn');
  const retryUploadBtn = document.getElementById('retryUploadBtn');
  const cancelResumableUploadBtn = document.getElementById('cancelResumableUploadBtn');
  const uploadProgressBox = document.getElementById('uploadProgressBox');
  const uploadProgressBarFill = document.getElementById('uploadProgressBarFill');
  const uploadProgressLabel = document.getElementById('uploadProgressLabel');
  const uploadStatusMessage = document.getElementById('uploadStatusMessage');

  let adminDriveState = { writable: false, canDeletePermanently: false, mode: 'read_only', checked: false };
  const selectedManagerMovieIds = new Set();
  let mgrOnlyAudioIssues = false;
  let mgrSearchQuery = '';
  let pendingDeleteTargets = [];
  let undoToastTimer = null;
  let lastDeletedTombstoneIds = [];
  const bulkResultsRecords = new Map();
  let activeUploadSession = null;
  let uploadRequestInFlight = false;
  const uploadPlayNowBtn = document.getElementById('uploadPlayNowBtn');
  const adminUploadDock = document.getElementById('adminUploadDock');
  const adminUploadDockTitle = document.getElementById('adminUploadDockTitle');
  const adminUploadDockTrack = document.getElementById('adminUploadDockTrack');
  const adminUploadDockBar = document.getElementById('adminUploadDockBar');
  const adminUploadDockText = document.getElementById('adminUploadDockText');
  const adminUploadDockPlayBtn = document.getElementById('adminUploadDockPlayBtn');
  const adminUploadDockOpenBtn = document.getElementById('adminUploadDockOpenBtn');
  const adminUploadDockCloseBtn = document.getElementById('adminUploadDockCloseBtn');
  const adminNavUploadBadge = document.getElementById('adminNavUploadBadge');
  const adminSectionButtons = Array.from(document.querySelectorAll('[data-admin-section]'));
  const adminSectionPanels = Array.from(document.querySelectorAll('[data-admin-section-panel]'));
  let currentAdminSection = 'movies';
  // Estado do envio exibido fora do painel (aviso flutuante + selo na aba "Enviar filme").
  // phase: idle | uploading | paused | finalizing | error | done
  let uploadDockState = { phase: 'idle', title: '', pct: 0, text: '', movieId: '', dismissed: false };
  const UPLOAD_TITLE_PREFIX_RE = /^(?:⬆ \d+% · |✔ Enviado · )/;

  function switchAdminSection(name) {
    if (!adminSectionPanels.some((panel) => panel.dataset.adminSectionPanel === name)) name = 'movies';
    currentAdminSection = name;
    adminSectionButtons.forEach((btn) => {
      const isActive = btn.dataset.adminSection === name;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    adminSectionPanels.forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.adminSectionPanel !== name);
    });
    if (name === 'upload' && (uploadDockState.phase === 'done' || uploadDockState.phase === 'error')) {
      uploadDockState.dismissed = true;
    }
    renderUploadDock();
  }

  adminSectionButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchAdminSection(btn.dataset.adminSection));
  });

  function isUploadSectionOnScreen() {
    return Boolean(driveManagerModal && !driveManagerModal.classList.contains('hidden') && currentAdminSection === 'upload');
  }

  function setDocumentTitleUploadPrefix(prefix) {
    const base = String(document.title || '').replace(UPLOAD_TITLE_PREFIX_RE, '');
    document.title = prefix ? `${prefix}${base}` : base;
  }

  function renderUploadDock() {
    const st = uploadDockState;
    const busy = st.phase === 'uploading' || st.phase === 'paused' || st.phase === 'finalizing';
    if (adminNavUploadBadge) {
      let badge = '';
      if (st.phase === 'uploading' || st.phase === 'finalizing') badge = `${st.pct}%`;
      else if (st.phase === 'paused') badge = '⏸';
      else if (st.phase === 'error') badge = '⚠';
      else if (st.phase === 'done' && !st.dismissed) badge = '✔';
      adminNavUploadBadge.textContent = badge;
      adminNavUploadBadge.classList.toggle('hidden', !badge);
      adminNavUploadBadge.dataset.phase = st.phase;
    }
    if (!adminUploadDock) return;
    const visible = st.phase !== 'idle' && !st.dismissed && isAdminUser() && !isUploadSectionOnScreen();
    adminUploadDock.classList.toggle('hidden', !visible);
    adminUploadDock.dataset.phase = st.phase;
    if (!visible) return;
    const safeTitle = st.title || 'filme';
    if (adminUploadDockTitle) {
      adminUploadDockTitle.textContent =
        st.phase === 'done' ? `✔ "${safeTitle}" está pronto!`
          : st.phase === 'error' ? `⚠ Envio de "${safeTitle}" parou`
            : st.phase === 'paused' ? `⏸ "${safeTitle}" pausado`
              : st.phase === 'finalizing' ? `⏳ Finalizando "${safeTitle}"…`
                : `⬆ Enviando "${safeTitle}"`;
    }
    if (adminUploadDockTrack) adminUploadDockTrack.classList.toggle('hidden', st.phase === 'done');
    if (adminUploadDockBar) adminUploadDockBar.style.width = `${st.pct}%`;
    if (adminUploadDockText) adminUploadDockText.textContent = st.text || '';
    const movie = st.movieId ? allDriveMovies.find((m) => m.id === st.movieId) : null;
    if (adminUploadDockPlayBtn) adminUploadDockPlayBtn.classList.toggle('hidden', !(st.phase === 'done' && movie));
    if (adminUploadDockOpenBtn) {
      adminUploadDockOpenBtn.textContent = st.phase === 'done' ? 'Ver no painel' : st.phase === 'error' ? 'Resolver' : 'Ver envio';
    }
    if (adminUploadDockCloseBtn) adminUploadDockCloseBtn.classList.toggle('hidden', busy);
  }

  function setUploadDockState(patch) {
    uploadDockState = { ...uploadDockState, ...patch };
    const st = uploadDockState;
    if (st.phase === 'uploading' || st.phase === 'finalizing') setDocumentTitleUploadPrefix(`⬆ ${st.pct}% · `);
    else if (st.phase === 'done' && document.hidden) setDocumentTitleUploadPrefix('✔ Enviado · ');
    else setDocumentTitleUploadPrefix('');
    if (uploadPlayNowBtn) {
      const movie = st.movieId ? allDriveMovies.find((m) => m.id === st.movieId) : null;
      uploadPlayNowBtn.classList.toggle('hidden', !(st.phase === 'done' && movie));
    }
    renderUploadDock();
  }

  function notifyUploadFinished(title, replaced) {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
        const n = new Notification('Cine Pompeia — envio concluído', {
          body: replaced ? `O arquivo de "${title}" foi substituído.` : `"${title}" foi enviado e já está no catálogo.`,
          icon: '/favicon.svg',
          tag: 'cine-pomp-upload'
        });
        n.onclick = () => { try { window.focus(); n.close(); } catch (_) {} };
      }
    } catch (_) {}
  }

  function requestUploadNotificationPermission() {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    } catch (_) {}
  }

  function playUploadedMovieNow() {
    const movie = uploadDockState.movieId ? allDriveMovies.find((m) => m.id === uploadDockState.movieId) : null;
    if (!movie) return;
    uploadDockState.dismissed = true;
    if (driveManagerModal) driveManagerModal.classList.add('hidden');
    renderUploadDock();
    projectDriveMovieToRoom(movie);
  }

  if (uploadPlayNowBtn) uploadPlayNowBtn.addEventListener('click', playUploadedMovieNow);
  if (adminUploadDockPlayBtn) adminUploadDockPlayBtn.addEventListener('click', playUploadedMovieNow);
  if (adminUploadDockCloseBtn) {
    adminUploadDockCloseBtn.addEventListener('click', () => {
      uploadDockState.dismissed = true;
      setDocumentTitleUploadPrefix('');
      renderUploadDock();
    });
  }
  if (adminUploadDockOpenBtn) {
    adminUploadDockOpenBtn.addEventListener('click', () => {
      if (uploadDockState.phase === 'done' && uploadDockState.movieId) {
        openDriveManager({ section: 'movies' });
        const movie = allDriveMovies.find((m) => m.id === uploadDockState.movieId);
        if (movie && mgrSearchFilterInput) {
          mgrSearchFilterInput.value = movie.title || '';
          mgrSearchFilterInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        uploadDockState.dismissed = true;
        renderUploadDock();
        return;
      }
      openDriveManager({ section: 'upload' });
    });
  }
  if (driveManagerModal && typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => renderUploadDock()).observe(driveManagerModal, { attributes: true, attributeFilter: ['class'] });
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && uploadDockState.phase === 'done') setDocumentTitleUploadPrefix('');
  });
  // Fechar ou recarregar a aba do navegador interrompe o envio: pede confirmação nesse caso.
  window.addEventListener('beforeunload', (event) => {
    const session = activeUploadSession;
    if (!session || !isAdminUser()) return;
    if (session.offset >= session.file.size && !uploadRequestInFlight && uploadDockState.phase !== 'finalizing') return;
    event.preventDefault();
    event.returnValue = 'Um filme ainda está sendo enviado. Se sair agora, o envio será interrompido.';
    return event.returnValue;
  });

  function sanitizeClientErrorText(raw) {
    return String(raw || '')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, '[credencial omitida]')
      .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1[omitido]')
      .replace(/[A-Za-z0-9_-]{38,}/g, '[id]')
      .trim();
  }

  function translateAdminDriveError(status, data) {
    const code = String((data && (data.code || data.reason)) || '').toLowerCase();
    const rawMsg = sanitizeClientErrorText((data && (data.error || data.message)) || '');
    if (status === 401 || code === 'unauthorized') {
      return 'Sessão administrativa expirada ou inválida. Faça login novamente.';
    }
    if (code === 'insufficientfilepermissions' || code === 'drive_permission_denied' || status === 403) {
      return 'Sem permissão de escrita na pasta do Google Drive. Compartilhe a pasta com a conta de serviço como Editor.';
    }
    if (code === 'missing_drive_credentials' || code === 'service_account_missing' || code === 'read_only') {
      return 'Credencial de escrita do Google Drive não configurada (modo somente leitura).';
    }
    if (code === 'folder_not_found' || code === 'wrong_folder' || code === 'notfound' || status === 404) {
      return rawMsg || 'Pasta ou arquivo não encontrado no Google Drive. Verifique a pasta configurada.';
    }
    if (code === 'catalog_conflict' || status === 409) {
      return rawMsg || 'O catálogo mudou durante a operação. Tente de novo.';
    }
    if (status === 429 || code === 'rate_limited') {
      return 'Muitas solicitações seguidas ao Google Drive. Aguarde alguns segundos e tente de novo.';
    }
    if (code === 'cover_backup_unavailable') {
      return 'Armazenamento de backup de capas indisponível no servidor para executar o reparo em lote.';
    }
    if (status === 501 || code === 'not_implemented') {
      return 'Recurso ainda não habilitado no servidor.';
    }
    if (!status || status >= 500 || code === 'temporary_failure') {
      return rawMsg || 'Falha temporária de comunicação com o servidor ou Google Drive. Tente de novo.';
    }
    return rawMsg || 'Não foi possível concluir a operação.';
  }

  async function loadAdminDriveStatus() {
    if (!adminDriveStatusBanner || !isAdminUser()) return;
    adminDriveStatusBanner.classList.remove('writable', 'readonly', 'error');
    adminDriveStatusBanner.classList.add('readonly');
    if (adminDriveStatusText) adminDriveStatusText.textContent = 'Verificando permissão do Google Drive...';
    try {
      const res = await fetch('/api/admin/drive/status', {
        headers: getAdminAuthHeaders(),
        cache: 'no-store'
      });
      const data = await res.json().catch(() => ({}));
      if (adminDriveRunbookLink && data && typeof data.docsUrl === 'string' && /^https:\/\//i.test(data.docsUrl.trim())) {
        adminDriveRunbookLink.href = data.docsUrl.trim();
      }
      if (res.status === 404 || res.status === 501) {
        adminDriveApiV2Available = false;
        adminDriveState = { writable: false, mode: 'read_only', checked: true };
        adminDriveStatusBanner.classList.remove('writable', 'error');
        adminDriveStatusBanner.classList.add('readonly');
        adminDriveStatusText.textContent = 'Somente leitura ⚠️: configurar conta de serviço (veja docs/ADMIN_DRIVE.md)';
        return;
      }
      adminDriveApiV2Available = res.ok;
      if (!res.ok || data.status === 'error') {
        adminDriveState = { writable: false, mode: 'error', checked: true };
        adminDriveStatusBanner.classList.remove('writable', 'readonly');
        adminDriveStatusBanner.classList.add('error');
        adminDriveStatusText.textContent = `⚠ Estado do Drive: ${translateAdminDriveError(res.status, data)}`;
        return;
      }
      const isWritable = Boolean(
        data.write === true || data.writable === true || data.writeEnabled === true || data.mode === 'read_write'
      );
      adminDriveState = {
        writable: isWritable,
        canDeletePermanently: isWritable && data.canDeletePermanently === true,
        mode: isWritable ? 'read_write' : 'read_only',
        checked: true
      };
      adminDriveStatusBanner.classList.remove('writable', 'readonly', 'error');
      const oauth = data.oauth || {};
      adminDriveState.canUpload = data.upload === true;
      if (connectDriveBtn) connectDriveBtn.classList.toggle('hidden', !oauth.available || (oauth.connected && isWritable));
      if (connectDriveBtn) connectDriveBtn.textContent = oauth.connected ? '🔗 Reconectar Google Drive' : '🔗 Conectar Google Drive';
      if (disconnectDriveBtn) disconnectDriveBtn.classList.toggle('hidden', oauth.source !== 'painel');
      if (isWritable) {
        adminDriveStatusBanner.classList.add('writable');
        adminDriveStatusText.textContent = data.upload === true
          ? 'Drive conectado ✅ Envie e remova filmes por aqui.'
          : 'Drive: remoção liberada ✅ (envio de filmes exige conectar a conta dona da pasta)';
      } else if (oauth.available && !oauth.connected) {
        adminDriveStatusBanner.classList.add('readonly');
        adminDriveStatusText.textContent = 'Drive não conectado: clique em "Conectar Google Drive" para enviar e remover filmes por aqui.';
      } else {
        adminDriveStatusBanner.classList.add('readonly');
        adminDriveStatusText.textContent = oauth.connected
          ? `Drive conectado, mas sem acesso à pasta do catálogo. ${data.detail || ''}`.trim()
          : 'Somente leitura ⚠️: falta configurar o login do Google no servidor (veja docs/ADMIN_DRIVE.md)';
      }
    } catch (_) {
      adminDriveState = { writable: false, mode: 'error', checked: true };
      adminDriveStatusBanner.classList.remove('writable', 'readonly');
      adminDriveStatusBanner.classList.add('error');
      adminDriveStatusText.textContent = '⚠ Estado do Drive: Não foi possível falar com o servidor.';
    } finally {
      if (pendingDeleteTargets.length) updateDeleteModalButtonState();
    }
  }

  if (refreshDriveStatusBtn) {
    refreshDriveStatusBtn.addEventListener('click', () => loadAdminDriveStatus());
  }

  if (connectDriveBtn) {
    connectDriveBtn.addEventListener('click', async () => {
      connectDriveBtn.disabled = true;
      try {
        const res = await fetch('/api/admin/drive/oauth/start', { method: 'POST', headers: getAdminAuthHeaders() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || typeof data.url !== 'string' || !data.url.startsWith('https://accounts.google.com/')) {
          adminDriveStatusText.textContent = `⚠ ${translateAdminDriveError(res.status, data)}`;
          return;
        }
        window.location.assign(data.url);
      } catch (_) {
        adminDriveStatusText.textContent = '⚠ Não foi possível falar com o servidor.';
      } finally {
        connectDriveBtn.disabled = false;
      }
    });
  }

  if (disconnectDriveBtn) {
    disconnectDriveBtn.addEventListener('click', async () => {
      if (!window.confirm('Desconectar a conta Google do Cine Pompeia? Envio e remoção no Drive param até conectar de novo.')) return;
      await fetch('/api/admin/drive/oauth/disconnect', { method: 'POST', headers: getAdminAuthHeaders() }).catch(() => null);
      loadAdminDriveStatus();
    });
  }

  // Retorno do consentimento do Google (/filmes?drive=conectado|erro|cancelado|sem-permissao).
  (() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('drive');
    if (!result) return;
    params.delete('drive');
    const clean = window.location.pathname + (params.toString() ? `?${params}` : '') + window.location.hash;
    window.history.replaceState(null, '', clean);
    const messages = {
      conectado: '✔ Google Drive conectado! Agora você pode enviar e remover filmes pelo painel.',
      cancelado: 'Conexão com o Google Drive cancelada.',
      'sem-permissao': '⚠ Marque a permissão de acesso ao Google Drive na tela do Google e tente de novo.',
      erro: '⚠ Não foi possível conectar o Google Drive. Tente de novo.'
    };
    const text = messages[result];
    if (text) window.setTimeout(() => window.alert(text), 300);
  })();

  async function loadAdminRemovedMovies() {
    if (!isAdminUser()) return;
    try {
      let res = await fetch('/api/drive/removed', { headers: getAdminAuthHeaders(), cache: 'no-store' });
      if (res.status === 404) {
        res = await fetch('/api/admin/drive/removed', { headers: getAdminAuthHeaders(), cache: 'no-store' });
      }
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const list = Array.isArray(data) ? data : data.removedMovies || data.items || [];
        mergeServerTombstones(list, { authoritative: true });
      }
    } catch (_) {}
    renderRemovedMoviesTab();
  }

  function switchAdminCatalogTab(tabName) {
    if (tabName === 'upload') {
      switchAdminSection('upload');
      return;
    }
    const isAct = tabName === 'active';
    const isRem = tabName === 'removed';
    if (adminTabActiveBtn) {
      adminTabActiveBtn.classList.toggle('active', isAct);
      adminTabActiveBtn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
    if (adminTabRemovedBtn) {
      adminTabRemovedBtn.classList.toggle('active', isRem);
      adminTabRemovedBtn.setAttribute('aria-selected', isRem ? 'true' : 'false');
    }
    if (adminActiveMoviesPanel) adminActiveMoviesPanel.classList.toggle('hidden', !isAct);
    if (adminRemovedMoviesPanel) adminRemovedMoviesPanel.classList.toggle('hidden', !isRem);
    if (isRem) renderRemovedMoviesTab();
  }

  if (adminTabActiveBtn) adminTabActiveBtn.addEventListener('click', () => switchAdminCatalogTab('active'));
  if (adminTabRemovedBtn) adminTabRemovedBtn.addEventListener('click', () => switchAdminCatalogTab('removed'));

  document.querySelectorAll('.admin-cover-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const mode = tabBtn.dataset.coverTab;
      if (mode === 'tmdb') {
        const editingId = singleMovieIdInput ? singleMovieIdInput.value.trim() : '';
        const existing = allDriveMovies.find((m) => m.id === editingId) || {
          id: editingId || '__new__',
          title: singleMovieTitle.value.trim(),
          year: singleMovieYear.value.trim(),
          poster: singleMoviePoster.value.trim(),
          driveFileId: extractDriveFileId(singleMovieUrl.value.trim())
        };
        openTmdbPickerModal(existing, { forEditForm: true });
        return;
      }
      document.querySelectorAll('.admin-cover-tab').forEach((b) => {
        if (b.dataset.coverTab !== 'tmdb') b.classList.toggle('active', b === tabBtn);
      });
      if (coverTabUrlPane) coverTabUrlPane.classList.toggle('hidden', mode !== 'url');
      if (coverTabUploadPane) coverTabUploadPane.classList.toggle('hidden', mode !== 'upload');
    });
  });

  if (singleMoviePoster) {
    singleMoviePoster.addEventListener('input', () => {
      const val = singleMoviePoster.value.trim();
      pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
      if (!val) {
        setCoverPreviewState('/assets/poster-placeholder.svg', 'Capa será preenchida automaticamente se deixada vazia.');
        return;
      }
      if (!/^(https?:\/\/|\/|data:image\/)/i.test(val)) {
        setCoverPreviewState('/assets/poster-placeholder.svg', 'URL inválida. Use https://... ou caminho /assets/...', 'error');
        return;
      }
      setCoverPreviewState(val, 'Pré-visualização da URL pronta para salvar.', 'ok');
    });
  }

  if (coverFileUploadInput) {
    coverFileUploadInput.addEventListener('change', () => {
      const file = coverFileUploadInput.files && coverFileUploadInput.files[0];
      if (!file) return;
      const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
      if (!allowedTypes.includes(file.type)) {
        coverFileUploadInput.value = '';
        pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
        setCoverPreviewState('/assets/poster-placeholder.svg', 'Formato inválido. Envie JPG, PNG ou WebP.', 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        coverFileUploadInput.value = '';
        pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
        setCoverPreviewState('/assets/poster-placeholder.svg', 'Imagem acima do limite de 5 MB. Escolha um arquivo menor.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const rawDataUrl = String(reader.result || '');
        const img = new Image();
        img.onload = () => {
          const maxW = 500;
          const maxH = 750;
          let w = img.naturalWidth || maxW;
          let h = img.naturalHeight || maxH;
          if (w > maxW || h > maxH) {
            const ratio = Math.min(maxW / w, maxH / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(
            (blob) => {
              pendingUploadedCoverBlob = blob || null;
            },
            'image/jpeg',
            0.86
          );
          pendingUploadedCoverDataUrl = canvas.toDataURL('image/jpeg', 0.86);
          singleMoviePoster.value = pendingUploadedCoverDataUrl;
          setCoverPreviewState(pendingUploadedCoverDataUrl, `Imagem validada (${Math.round(file.size / 1024)} KB) pronta para salvar.`, 'ok');
        };
        img.onerror = () => {
          pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
          setCoverPreviewState('/assets/poster-placeholder.svg', 'Não foi possível ler a imagem enviada.', 'error');
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function computeMovieAudioIssueBadges(movie) {
    const badges = [];
    const tracks = Array.isArray(movie && movie.audioTracks) ? movie.audioTracks : [];
    const codecs = Array.isArray(movie && movie.audioCodecs) ? movie.audioCodecs.map((c) => String(c).toLowerCase()) : [];
    const healthRec = adminHealthByMovieId.get(movie.id) || (movie.driveFileId ? adminHealthByMovieId.get(`drive_${movie.driveFileId}`) : null);
    const hItem = healthRec && healthRec.health;
    const aItem = healthRec && healthRec.audit;

    const allUnsupportedByTracks = tracks.length > 0 && tracks.every((t) => t.browserSupported === false);
    const hasCompatibleVersion = hItem?.compatibleVersionAvailable === true ||
      movie.compatibleVersionAvailable === true ||
      Boolean(movie.compatMp4Url || movie.sidecarAudioHlsUrl || movie.sidecarAudioUrl) ||
      Boolean(movie.recommendedCustomPlayerUrl?.includes('/media_cache/'));
    const incompatibleCodecOnly =
      codecs.length > 0 &&
      codecs.every((c) => /ac-?3|eac-?3|ec-3|dts|truehd|mlp/.test(c));
    const healthSaysIncompatible = hItem?.compatibleVersionAvailable === false;
    if (!hasCompatibleVersion && (allUnsupportedByTracks || incompatibleCodecOnly ||
        (movie.requiresAudioFallbackOrRemux && healthSaysIncompatible))) {
      badges.push({ code: 'no_compat_audio', label: 'Sem áudio compatível', cls: 'danger' });
    }

    if (tracks.length > 0) {
      const langs = tracks.map((t) => String(t.language || '').trim().toLowerCase());
      const hasPt = langs.some((l) => l === 'pt' || l === 'por' || l.startsWith('pt-'));
      const hasEn = langs.some((l) => l === 'en' || l === 'eng' || l.startsWith('en-'));
      const allUnknown = langs.every((l) => !l || l === 'und' || l === 'unknown' || l === 'unk');
      if (hasEn && !hasPt) {
        badges.push({ code: 'english_only', label: 'Áudio em inglês', cls: 'warn' });
      }
      if (allUnknown) {
        badges.push({ code: 'lang_unknown', label: 'Idioma não identificado', cls: 'warn' });
      }
    } else if (movie.originalLanguage && String(movie.originalLanguage).toLowerCase() === 'en' && movie.audioLanguageStatus === 'english_only') {
      badges.push({ code: 'english_only', label: 'Áudio em inglês', cls: 'warn' });
    }

    const compatMode = (hItem && hItem.compatibleMode) || '';
    const hasTruncatedAudio =
      Boolean(aItem && aItem.seekAudioFailure) ||
      compatMode.includes('truncated') ||
      Boolean(aItem && String(aItem.durationStatus || '').toLowerCase().includes('diverg')) ||
      Boolean(movie.possibleTruncatedAudio);
    if (hasTruncatedAudio) {
      badges.push({ code: 'truncated_audio', label: 'Possível áudio cortado', cls: 'danger' });
    }
    return badges;
  }

  function getFilteredManagerMovies(movies) {
    const q = mgrSearchQuery.trim().toLowerCase();
    return movies.filter((m) => {
      if (q && !String(m.title || '').toLowerCase().includes(q) && !String(m.year || '').toLowerCase().includes(q)) {
        return false;
      }
      if (mgrOnlyUncategorized && getMovieGenresList(m).length > 0) {
        return false;
      }
      if (mgrOnlyAudioIssues) {
        return computeMovieAudioIssueBadges(m).length > 0;
      }
      return true;
    });
  }

  function updateBulkActionBarUi() {
    for (const selId of Array.from(selectedManagerMovieIds)) {
      if (!allDriveMovies.some((m) => m.id === selId)) {
        selectedManagerMovieIds.delete(selId);
      }
    }
    const count = selectedManagerMovieIds.size;
    if (adminBulkActionBar) {
      adminBulkActionBar.classList.toggle('hidden', count === 0);
    }
    if (adminBulkSelectedCount) {
      adminBulkSelectedCount.textContent = count === 1 ? '1 selecionado' : `${count} selecionados`;
    }
    if (mgrSelectAllVisibleCheckbox) {
      const visible = getFilteredManagerMovies(allDriveMovies);
      mgrSelectAllVisibleCheckbox.checked = visible.length > 0 && visible.every((m) => selectedManagerMovieIds.has(m.id));
    }
  }

  function removeMovieCardsFromCatalogDomInPlace(movieId) {
    document.querySelectorAll(`.stream-card[data-id="${CSS.escape(movieId)}"]`).forEach((el) => {
      el.remove();
    });
  }

  function updateMovieCardInCatalogDomInPlace(movie, prevMovie = null) {
    const newChain = typeof window.buildPosterChain === 'function' ? window.buildPosterChain(movie).join('|') : String(movie.poster || '');
    const oldChain = prevMovie
      ? typeof window.buildPosterChain === 'function'
        ? window.buildPosterChain(prevMovie).join('|')
        : String(prevMovie.poster || '')
      : null;
    const honestRating = getHonestMovieRating(movie);

    const displayTitle = sanitizeDisplayTitle(movie.title);
    const subText = formatCardSubtitle(movie);
    document.querySelectorAll(`.stream-card[data-id="${CSS.escape(movie.id)}"]`).forEach((card) => {
      card.setAttribute('aria-label', subText ? `${displayTitle} (${subText})` : displayTitle);
      const titleEl = card.querySelector('.stream-card-title');
      if (titleEl) {
        titleEl.textContent = displayTitle;
        titleEl.title = displayTitle;
      }
      const hoverTitle = card.querySelector('.card-hover-title');
      if (hoverTitle) hoverTitle.textContent = displayTitle;
      const yearEl = card.querySelector('.stream-card-year');
      if (yearEl) {
        yearEl.textContent = subText;
        yearEl.title = subText;
      }
      const hoverSub = card.querySelector('.card-hover-sub');
      if (hoverSub) hoverSub.textContent = subText;

      const posterWrap = card.querySelector('.stream-card-poster');
      const existingRatingEl = card.querySelector('.stream-card-rating');
      if (honestRating) {
        if (existingRatingEl) {
          existingRatingEl.textContent = `⭐ ${honestRating}`;
        } else if (posterWrap) {
          const span = document.createElement('span');
          span.className = 'stream-card-rating';
          span.textContent = `⭐ ${honestRating}`;
          const hoverEl = posterWrap.querySelector('.stream-card-hover');
          posterWrap.insertBefore(span, hoverEl || null);
        }
      } else if (existingRatingEl) {
        existingRatingEl.remove();
      }

      if (oldChain === null || oldChain !== newChain || String((prevMovie && prevMovie.title) || '') !== String(movie.title || '')) {
        const oldFrame = card.querySelector('.poster-frame');
        if (oldFrame && typeof window.renderPoster === 'function') {
          const tmp = document.createElement('div');
          tmp.innerHTML = window.renderPoster(movie, { title: movie.title, year: movie.year, priority: true });
          const nextFrame = tmp.firstElementChild;
          if (nextFrame) oldFrame.replaceWith(nextFrame);
        } else {
          const img = card.querySelector('img.poster-img');
          if (img && (movie.posterLocal || movie.poster)) {
            img.removeAttribute('srcset');
            img.src = movie.posterLocal || movie.poster;
          }
        }
      }
    });
  }

  function formatDriveStateHumanLabel(driveState) {
    const st = String(driveState || '').toLowerCase();
    if (st === 'trashed' || st === 'trash') return '✔ Enviado para a lixeira';
    if (st === 'moved_to_removed_folder' || st === 'moved_to_removed' || st === 'moved') return '↪ Movido para _Removidos';
    if (st === 'queued' || st === 'pending') return '⏳ Na fila para tentar de novo no Drive';
    if (st === 'deleted_permanently' || st === 'permanent') return '🗑️ Excluído definitivamente do Drive';
    return '📋 Removido apenas do catálogo (Drive somente leitura)';
  }

  function renderBulkResultsPanel() {
    if (!adminBulkResultsPanel) return;
    if (bulkResultsRecords.size === 0) {
      adminBulkResultsPanel.classList.add('hidden');
      adminBulkResultsPanel.innerHTML = '';
      return;
    }
    adminBulkResultsPanel.classList.remove('hidden');
    adminBulkResultsPanel.innerHTML = Array.from(bulkResultsRecords.values())
      .map((rec) => {
        const retryBtnHtml =
          rec.state === 'failed'
            ? `<button type="button" class="btn-secondary btn-xs retry-bulk-item-btn" data-movie-id="${escapeHtml(rec.id)}">Tentar de novo</button>`
            : '';
        return `
          <div class="admin-bulk-result-item" data-result-movie-id="${escapeHtml(rec.id)}">
            <span><strong>${escapeHtml(rec.title)}:</strong> ${escapeHtml(rec.label)}</span>
            ${retryBtnHtml}
          </div>
        `;
      })
      .join('');

    adminBulkResultsPanel.querySelectorAll('.retry-bulk-item-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.dataset.movieId;
        const rec = bulkResultsRecords.get(mid);
        if (!rec || !rec.movieSnapshot) return;
        bulkResultsRecords.set(mid, { ...rec, state: 'retrying', label: '⏳ Tentando de novo' });
        renderBulkResultsPanel();
        executeMoviesDeletion([rec.movieSnapshot], {
          mode: rec.mode || 'trash',
          reason: rec.reason || '',
          confirmTitle: rec.confirmTitle || '',
          isRetry: true
        });
      });
    });
  }

  function showUndoDeleteToast(tombstoneIds, labelText) {
    lastDeletedTombstoneIds = Array.isArray(tombstoneIds) ? tombstoneIds.filter(Boolean) : [tombstoneIds].filter(Boolean);
    if (!adminUndoToast || lastDeletedTombstoneIds.length === 0) return;
    if (undoToastTimer) clearTimeout(undoToastTimer);
    if (adminUndoToastText) adminUndoToastText.textContent = labelText || 'Filme excluído.';
    adminUndoToast.classList.remove('hidden');
    undoToastTimer = setTimeout(() => {
      adminUndoToast.classList.add('hidden');
      lastDeletedTombstoneIds = [];
    }, 10000);
  }

  async function restoreTombstoneMovie(tombstoneId) {
    if (!isAdminUser() || !tombstoneId) return;
    const tomb = removedTombstones.find((t) => t.id === tombstoneId);
    if (!tomb) return;

    let restoredMovie = null;
    try {
      const res = await fetch(`/api/drive/movies/${encodeURIComponent(tombstoneId)}/restore`, {
        method: 'POST',
        headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ id: tombstoneId, driveFileId: tomb.driveFileId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(translateAdminDriveError(res.status, data));
        return;
      }
      if (res.status === 202 || data.drive?.status === 'queued') {
        alert('Restauração aguardando o Google Drive. O filme reaparecerá após a confirmação.');
        return;
      }
      if (!data.movie?.id) {
        alert('O servidor não confirmou a restauração do filme.');
        return;
      }
      restoredMovie = data.movie;
    } catch (_) {
      alert('Não foi possível falar com o servidor para restaurar o filme.');
      return;
    }

    removedTombstones = removedTombstones.filter((t) => t.id !== tombstoneId);
    persistStoredTombstones(removedTombstones);
    lastDeletedTombstoneIds = lastDeletedTombstoneIds.filter((id) => id !== tombstoneId);
    if (adminUndoToast && lastDeletedTombstoneIds.length === 0) {
      adminUndoToast.classList.add('hidden');
    }

    if (!allDriveMovies.some((m) => m.id === restoredMovie.id)) {
      allDriveMovies.unshift(restoredMovie);
    }
    saveLocalMoviesBackup(allDriveMovies);
    renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
    renderManagerMoviesList(allDriveMovies);
    renderRemovedMoviesTab();
  }

  if (adminUndoToastBtn) {
    adminUndoToastBtn.addEventListener('click', async () => {
      const batch = lastDeletedTombstoneIds.slice();
      lastDeletedTombstoneIds = [];
      if (adminUndoToast) adminUndoToast.classList.add('hidden');
      for (const tid of batch) {
        await restoreTombstoneMovie(tid);
      }
    });
  }

  function renderRemovedMoviesTab() {
    if (removedMoviesCountEl) removedMoviesCountEl.textContent = String(removedTombstones.length);
    if (!removedMoviesListEl) return;
    if (removedTombstones.length === 0) {
      removedMoviesListEl.innerHTML =
        '<p style="font-size:0.8rem; color:var(--text-muted);">Nenhum filme removido registrado.</p>';
      return;
    }
    removedMoviesListEl.innerHTML = removedTombstones
      .map((t) => {
        const dt = t.removedAt ? new Date(t.removedAt).toLocaleString('pt-BR') : '-';
        const isPerm = String(t.driveState || '').includes('permanent');
        return `
          <div class="addon-row-item" data-tombstone-id="${escapeHtml(t.id)}">
            <div style="min-width:0;">
              <strong style="color:#fff;">${escapeHtml(t.title)} ${t.year ? `(${escapeHtml(t.year)})` : ''}</strong>
              <div style="font-size:0.71rem; color:var(--text-muted);">Data: ${escapeHtml(dt)} • Motivo: ${escapeHtml(t.reason || 'Exclusão administrativa')}</div>
              <div style="font-size:0.71rem; color:#cbd5e1; margin-top:2px;">Estado no Drive: ${escapeHtml(formatDriveStateHumanLabel(t.driveState))}</div>
            </div>
            <div style="flex-shrink:0;">
              ${
                isPerm
                  ? '<span class="admin-badge danger">Definitivo</span>'
                  : `<button type="button" class="btn-gold btn-xs restore-tombstone-btn" data-id="${escapeHtml(t.id)}">↩ Restaurar</button>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    removedMoviesListEl.querySelectorAll('.restore-tombstone-btn').forEach((btn) => {
      btn.addEventListener('click', () => restoreTombstoneMovie(btn.dataset.id));
    });
  }

  function syncHeroBannerWithActiveCatalog(preferredId) {
    if (!heroBanner) return;
    updateHeroCarouselCatalog(allDriveMovies, {
      resetOrder: false,
      preferredId: preferredId || (currentHeroMovie ? currentHeroMovie.id : null)
    });
  }

  function updateDeleteModalButtonState() {
    if (!confirmDeleteModalBtn) return;
    const canPermDelete = adminDriveState.canDeletePermanently === true && pendingDeleteTargets.length === 1;
    if (deleteModePermanentRadio) {
      deleteModePermanentRadio.disabled = !canPermDelete;
      if (!canPermDelete && deleteModePermanentRadio.checked) {
        deleteModePermanentRadio.checked = false;
        if (deleteModeTrashRadio) deleteModeTrashRadio.checked = true;
      }
    }
    const isPerm = Boolean(canPermDelete && deleteModePermanentRadio && deleteModePermanentRadio.checked);
    if (permanentDeleteConfirmWrap) permanentDeleteConfirmWrap.classList.toggle('hidden', !isPerm);
    if (deleteModalReadOnlyHint) {
      deleteModalReadOnlyHint.classList.toggle('hidden', adminDriveState.writable);
    }
    const batchHint = document.getElementById('permanentDeleteBatchHint');
    if (batchHint) batchHint.classList.toggle('hidden', pendingDeleteTargets.length <= 1);
    if (isPerm) {
      const expected = permanentDeleteExpectedTitle ? permanentDeleteExpectedTitle.textContent.trim() : '';
      const typed = permanentDeleteConfirmInput ? permanentDeleteConfirmInput.value.trim() : '';
      confirmDeleteModalBtn.textContent = '🗑️ Excluir definitivamente do Drive';
      confirmDeleteModalBtn.className = 'btn-danger-solid btn-sm';
      confirmDeleteModalBtn.disabled = !expected || typed !== expected;
    } else {
      confirmDeleteModalBtn.textContent = !adminDriveState.writable
        ? 'Remover do catálogo'
        : pendingDeleteTargets.length > 1
          ? `🗑️ Mover ${pendingDeleteTargets.length} para a lixeira`
          : '🗑️ Mover para a lixeira';
      confirmDeleteModalBtn.className = 'btn-gold btn-sm';
      confirmDeleteModalBtn.disabled = false;
    }
  }

  function openAdminDeleteModal(moviesArr) {
    if (!isAdminUser() || !Array.isArray(moviesArr) || moviesArr.length === 0) return;
    pendingDeleteTargets = moviesArr.slice();
    const firstTitle = String(moviesArr[0].title || '').trim();
    if (deleteModalTargetSummary) {
      deleteModalTargetSummary.textContent =
        moviesArr.length === 1
          ? `Filme selecionado: "${firstTitle}"`
          : `${moviesArr.length} filmes selecionados (incluindo "${firstTitle}")`;
    }
    if (deleteModeTrashRadio) deleteModeTrashRadio.checked = true;
    if (deleteModePermanentRadio) deleteModePermanentRadio.checked = false;
    if (deleteModalReasonInput) deleteModalReasonInput.value = '';
    if (permanentDeleteExpectedTitle) permanentDeleteExpectedTitle.textContent = firstTitle;
    if (permanentDeleteConfirmInput) permanentDeleteConfirmInput.value = '';
    updateDeleteModalButtonState();
    if (adminDeleteConfirmModal) adminDeleteConfirmModal.classList.remove('hidden');
  }

  function closeAdminDeleteModal() {
    pendingDeleteTargets = [];
    if (adminDeleteConfirmModal) adminDeleteConfirmModal.classList.add('hidden');
  }

  if (closeDeleteModalBtn) closeDeleteModalBtn.addEventListener('click', closeAdminDeleteModal);
  if (cancelDeleteModalBtn) cancelDeleteModalBtn.addEventListener('click', closeAdminDeleteModal);
  if (deleteModeTrashRadio) deleteModeTrashRadio.addEventListener('change', updateDeleteModalButtonState);
  if (deleteModePermanentRadio) deleteModePermanentRadio.addEventListener('change', updateDeleteModalButtonState);
  if (permanentDeleteConfirmInput) permanentDeleteConfirmInput.addEventListener('input', updateDeleteModalButtonState);

  async function deleteSingleItemRequest(movie, { mode, reason, confirmTitle }) {
    const isPerm = mode === 'permanent';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await fetch(`/api/drive/movies/${encodeURIComponent(movie.id)}`, {
        method: 'DELETE',
        headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          mode,
          permanent: isPerm,
          confirm: isPerm ? confirmTitle : undefined,
          reason,
          confirmTitle
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && attempt < 2) {
        await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
        continue;
      }
      return { status: res.status, ok: res.ok, data };
    }
    return { status: 409, ok: false, data: { code: 'catalog_conflict' } };
  }

  async function executeMoviesDeletion(moviesToDelete, { mode = 'trash', reason = '', confirmTitle = '', isRetry = false } = {}) {
    if (!isAdminUser() || !Array.isArray(moviesToDelete) || moviesToDelete.length === 0) return;
    if (mode === 'permanent' && (adminDriveState.canDeletePermanently !== true || moviesToDelete.length !== 1 ||
        !confirmTitle || confirmTitle !== String(moviesToDelete[0].title || '').trim())) return;
    if (!isRetry) bulkResultsRecords.clear();

    const originalPositions = new Map(allDriveMovies.map((movie, index) => [movie.id, index]));
    const originalHeroId = currentHeroMovie?.id;
    const removedDomPlacements = new Map();
    const catalogNodes = Array.from(document.querySelectorAll('.stream-card[data-id]'));
    for (const mv of moviesToDelete) {
      selectedManagerMovieIds.delete(mv.id);
      allDriveMovies = allDriveMovies.filter((x) => x.id !== mv.id);
      const existingNodes = catalogNodes.filter((node) => node.dataset.id === mv.id)
        .map((node) => ({ node, parent: node.parentNode, following: catalogNodes.slice(catalogNodes.indexOf(node) + 1) }));
      removedDomPlacements.set(mv.id, existingNodes);
      removeMovieCardsFromCatalogDomInPlace(mv.id);
      if (managerMoviesList) {
        const rowEl = managerMoviesList.querySelector(`.addon-row-item[data-movie-id="${CSS.escape(mv.id)}"]`);
        if (rowEl) rowEl.remove();
      }
      bulkResultsRecords.set(mv.id, {
        id: mv.id,
        title: mv.title,
        state: 'pending',
        label: isRetry ? '⏳ Tentando de novo' : '⏳ Processando...',
        movieSnapshot: mv,
        mode,
        reason,
        confirmTitle
      });
    }
    if (managerMoviesCount) managerMoviesCount.textContent = String(allDriveMovies.length);
    syncHeroBannerWithActiveCatalog();
    saveLocalMoviesBackup(allDriveMovies);
    updateBulkActionBarUi();
    renderBulkResultsPanel();

    let perItemOutcomes = null;
    if (moviesToDelete.length > 1) {
      try {
        const bulkRes = await fetch('/api/drive/movies/bulk-delete', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            ids: moviesToDelete.map((m) => m.id),
            mode: 'trash',
            permanent: false,
            reason
          })
        });
        if (bulkRes.ok) {
          const bulkData = await bulkRes.json().catch(() => ({}));
          if (Array.isArray(bulkData.results)) {
            perItemOutcomes = new Map();
            for (const r of bulkData.results) {
              perItemOutcomes.set(r.id || r.removedId, {
                ok: Boolean(r.success !== false && !r.error),
                status: r.status || (r.error ? 502 : 200),
                data: r
              });
            }
          }
        } else if (bulkRes.status !== 404 && bulkRes.status !== 405) {
          const errData = await bulkRes.json().catch(() => ({}));
          perItemOutcomes = new Map();
          for (const mv of moviesToDelete) {
            perItemOutcomes.set(mv.id, { ok: false, status: bulkRes.status, data: errData });
          }
        }
      } catch (_) {}
    }

    const reversibleTombstoneIds = [];
    let successCount = 0;

    for (const mv of moviesToDelete) {
      let outcome = perItemOutcomes ? perItemOutcomes.get(mv.id) : null;
      if (!outcome) {
        try {
          outcome = await deleteSingleItemRequest(mv, { mode, reason, confirmTitle });
          if (!outcome.ok && outcome.status >= 500 && !isRetry) {
            bulkResultsRecords.set(mv.id, {
              ...bulkResultsRecords.get(mv.id),
              state: 'retrying',
              label: '⏳ Tentando de novo'
            });
            renderBulkResultsPanel();
            outcome = await deleteSingleItemRequest(mv, { mode, reason, confirmTitle });
          }
        } catch (_) {
          outcome = { ok: false, status: 0, data: {} };
        }
      }

      if (outcome && (outcome.ok || (outcome.data?.success === true && outcome.data.removedId))) {
        successCount += 1;
        const rawSrvAction =
          (outcome.data && outcome.data.drive && outcome.data.drive.status) ||
          (outcome.data && (outcome.data.driveAction || outcome.data.driveState)) ||
          'catalog_only';
        const srvAction = rawSrvAction === 'skipped_no_credentials' ? 'catalog_only' : rawSrvAction;
        let resultLabel = '✔ Enviado para a lixeira';
        if (srvAction === 'moved_to_removed_folder' || srvAction === 'moved_to_removed' || srvAction === 'moved') {
          resultLabel = '↪ Movido para _Removidos';
        } else if (srvAction === 'queued') {
          resultLabel = '⏳ Tentando de novo';
        } else if (srvAction === 'deleted_permanently') {
          resultLabel = '✔ Excluído definitivamente do Drive';
        } else if (srvAction === 'failed') {
          resultLabel = `⚠ Removido do catálogo. Drive: ${translateAdminDriveError(0, { error: outcome.data?.drive?.detail })}`;
        } else if (srvAction === 'catalog_only') {
          resultLabel = '✔ Removido apenas do catálogo';
        }

        bulkResultsRecords.set(mv.id, {
          id: mv.id,
          title: mv.title,
          state: 'ok',
          label: resultLabel,
          movieSnapshot: mv,
          mode,
          reason,
          confirmTitle
        });

        const tomb = (outcome.data && outcome.data.tombstone) || {
          id: mv.id,
          driveFileId: mv.driveFileId || extractDriveFileId(mv.rawUrl || mv.streamUrl || ''),
          title: mv.title,
          year: mv.year,
          category: mv.category,
          poster: mv.poster,
          backdrop: mv.backdrop,
          overview: mv.overview,
          rawUrl: mv.rawUrl,
          removedAt: new Date().toISOString(),
          reason: reason || 'Excluído pelo administrador',
          driveState: srvAction
        };
        mergeServerTombstones([tomb]);
        if (mode !== 'permanent' && srvAction !== 'deleted_permanently') {
          reversibleTombstoneIds.push(tomb.id);
        }
      } else {
        const failReason = translateAdminDriveError(outcome ? outcome.status : 0, outcome ? outcome.data : {});
        const originalIndex = originalPositions.get(mv.id) ?? Infinity;
        if (!allDriveMovies.some((x) => x.id === mv.id)) {
          const nextIndex = allDriveMovies.findIndex((movie) => (originalPositions.get(movie.id) ?? Infinity) > originalIndex);
          allDriveMovies.splice(nextIndex < 0 ? allDriveMovies.length : nextIndex, 0, mv);
        }
        const placements = removedDomPlacements.get(mv.id) || [];
        for (const p of placements) {
          if (p.parent && p.parent.isConnected) {
            const refNode = p.following.find((node) => node.parentNode === p.parent) || null;
            p.parent.insertBefore(p.node, refNode);
          }
        }
        syncHeroBannerWithActiveCatalog(mv.id === originalHeroId ? originalHeroId : undefined);
        saveLocalMoviesBackup(allDriveMovies);
        renderManagerMoviesList(allDriveMovies);
        bulkResultsRecords.set(mv.id, {
          id: mv.id,
          title: mv.title,
          state: 'failed',
          label: `⚠ Falhou: ${failReason}`,
          movieSnapshot: mv,
          mode,
          reason,
          confirmTitle
        });
      }
    }

    if (managerMoviesCount) managerMoviesCount.textContent = String(allDriveMovies.length);
    if (removedMoviesCountEl) removedMoviesCountEl.textContent = String(removedTombstones.length);
    renderBulkResultsPanel();

    if (successCount > 0) {
      if (reversibleTombstoneIds.length > 0) {
        const toastMsg =
          reversibleTombstoneIds.length === 1
            ? 'Filme excluído.'
            : `${reversibleTombstoneIds.length} filmes excluídos.`;
        showUndoDeleteToast(reversibleTombstoneIds, toastMsg);
      }
      if (movieDetailModal && !movieDetailModal.classList.contains('hidden')) {
        closeMovieDetailModal();
      }
    }
  }

  if (confirmDeleteModalBtn) {
    confirmDeleteModalBtn.addEventListener('click', () => {
      if (pendingDeleteTargets.length === 0) return;
      const mode = deleteModePermanentRadio && deleteModePermanentRadio.checked ? 'permanent' : 'trash';
      const reason = deleteModalReasonInput ? deleteModalReasonInput.value.trim() : '';
      const confirmTitle = permanentDeleteConfirmInput ? permanentDeleteConfirmInput.value.trim() : '';
      const targets = pendingDeleteTargets.slice();
      closeAdminDeleteModal();
      executeMoviesDeletion(targets, { mode, reason, confirmTitle });
    });
  }

  if (mgrSearchFilterInput) {
    mgrSearchFilterInput.addEventListener('input', () => {
      mgrSearchQuery = mgrSearchFilterInput.value || '';
      renderManagerMoviesList(allDriveMovies);
    });
  }
  function updateMgrFilterButtonsUi() {
    const isAll = !mgrOnlyAudioIssues && !mgrOnlyUncategorized;
    if (mgrFilterAllBtn) mgrFilterAllBtn.classList.toggle('active', isAll);
    if (mgrFilterUncategorizedBtn) mgrFilterUncategorizedBtn.classList.toggle('active', mgrOnlyUncategorized);
    if (mgrFilterAudioIssuesBtn) mgrFilterAudioIssuesBtn.classList.toggle('active', mgrOnlyAudioIssues);
  }
  if (mgrFilterAllBtn) {
    mgrFilterAllBtn.addEventListener('click', () => {
      mgrOnlyAudioIssues = false;
      mgrOnlyUncategorized = false;
      updateMgrFilterButtonsUi();
      renderManagerMoviesList(allDriveMovies);
    });
  }
  if (mgrFilterUncategorizedBtn) {
    mgrFilterUncategorizedBtn.addEventListener('click', () => {
      mgrOnlyUncategorized = !mgrOnlyUncategorized;
      if (mgrOnlyUncategorized) mgrOnlyAudioIssues = false;
      updateMgrFilterButtonsUi();
      renderManagerMoviesList(allDriveMovies);
    });
  }
  if (mgrFilterAudioIssuesBtn) {
    mgrFilterAudioIssuesBtn.addEventListener('click', () => {
      mgrOnlyAudioIssues = !mgrOnlyAudioIssues;
      if (mgrOnlyAudioIssues) mgrOnlyUncategorized = false;
      updateMgrFilterButtonsUi();
      renderManagerMoviesList(allDriveMovies);
    });
  }
  if (mgrClassifyAllGenresBtn) {
    mgrClassifyAllGenresBtn.addEventListener('click', async () => {
      if (!isAdminUser()) return;
      mgrClassifyAllGenresBtn.disabled = true;
      if (mgrClassifyAllStatus) {
        mgrClassifyAllStatus.classList.remove('hidden');
        mgrClassifyAllStatus.textContent = '⏳ Classificando gêneros de todos os filmes...';
      }
      try {
        const res = await fetch('/api/admin/genres/classify-all', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (mgrClassifyAllStatus) {
            mgrClassifyAllStatus.textContent = `⚠ Não foi possível classificar todos (${res.status === 404 ? 'rota de classificação indisponível no servidor' : data.error || `HTTP ${res.status}`}).`;
          }
          return;
        }
        const updatedMovies = Array.isArray(data.movies) ? data.movies : [];
        if (updatedMovies.length > 0) {
          serverHomeRows = null;
          for (const mv of updatedMovies) {
            if (mv && mv.id) {
              const idx = allDriveMovies.findIndex((item) => item.id === mv.id);
              if (idx >= 0) allDriveMovies[idx] = { ...allDriveMovies[idx], ...mv };
            }
          }
          saveLocalMoviesBackup(allDriveMovies);
          renderCatalogFromMoviesList(allDriveMovies, currentCategory, globalSearchInput ? globalSearchInput.value.trim() : '');
        } else {
          await loadDriveStreamingCatalog(currentCategory, globalSearchInput ? globalSearchInput.value.trim() : '');
        }
        if (data.queued > 0 && !updatedMovies.length) {
          if (mgrClassifyAllStatus) mgrClassifyAllStatus.textContent = `⏳ ${data.queued} filme(s) na fila de classificação.`;
          return;
        }
        const updated = Number(data.updated ?? data.classified ?? updatedMovies.length ?? 0);
        const skipped = Number(data.skipped ?? data.locked ?? 0);
        const failed = Number(data.failed ?? data.errors ?? 0);
        const total = Number(data.total ?? data.processed ?? allDriveMovies.length);
        if (mgrClassifyAllStatus) {
          mgrClassifyAllStatus.textContent = `✔ Classificação concluída (${total} analisados): ${updated} atualizados • ${skipped} ignorados/travados • ${failed} falhas.`;
        }
      } catch (_) {
        if (mgrClassifyAllStatus) {
          mgrClassifyAllStatus.textContent = '⚠ Erro de conexão ao classificar todos os filmes.';
        }
      } finally {
        mgrClassifyAllGenresBtn.disabled = false;
      }
    });
  }
  if (mgrSelectAllVisibleCheckbox) {
    mgrSelectAllVisibleCheckbox.addEventListener('change', () => {
      const visible = getFilteredManagerMovies(allDriveMovies);
      if (mgrSelectAllVisibleCheckbox.checked) {
        for (const m of visible) selectedManagerMovieIds.add(m.id);
      } else {
        for (const m of visible) selectedManagerMovieIds.delete(m.id);
      }
      renderManagerMoviesList(allDriveMovies);
    });
  }
  if (adminBulkClearBtn) {
    adminBulkClearBtn.addEventListener('click', () => {
      selectedManagerMovieIds.clear();
      renderManagerMoviesList(allDriveMovies);
    });
  }
  if (adminBulkDeleteBtn) {
    adminBulkDeleteBtn.addEventListener('click', () => {
      const selectedMovies = allDriveMovies.filter((m) => selectedManagerMovieIds.has(m.id));
      if (selectedMovies.length > 0) openAdminDeleteModal(selectedMovies);
    });
  }

  function openReplaceMovieUploadTab(movie) {
    if (!movie) return;
    switchAdminCatalogTab('upload');
    if (activeUploadSession || uploadRequestInFlight) return;
    clearReplaceMovieUploadMode();
    if (uploadReplaceMovieIdInput) uploadReplaceMovieIdInput.value = movie.id;
    if (uploadVideoTitleInput) uploadVideoTitleInput.value = movie.title || '';
    if (uploadVideoYearInput) uploadVideoYearInput.value = movie.year || '';
    const category = movie.category || movie.legacyCategory;
    if (uploadVideoCategorySelect && category) {
      if (!Array.from(uploadVideoCategorySelect.options).some((option) => option.value === category)) {
        const option = new Option(category, category);
        option.dataset.replacementCategory = 'true';
        uploadVideoCategorySelect.add(option);
      }
      uploadVideoCategorySelect.value = category;
    }
    if (uploadReplaceContextBanner) uploadReplaceContextBanner.classList.remove('hidden');
    if (uploadReplaceContextText) {
      uploadReplaceContextText.textContent = `🔄 Substituindo arquivo de "${movie.title}" — título e capa serão preservados e o arquivo antigo irá para a lixeira do Drive.`;
    }
    if (startResumableUploadBtn) startResumableUploadBtn.textContent = '🔄 Substituir arquivo';
  }

  function clearReplaceMovieUploadMode() {
    if (uploadReplaceMovieIdInput) uploadReplaceMovieIdInput.value = '';
    uploadVideoCategorySelect?.querySelectorAll('[data-replacement-category]').forEach((option) => option.remove());
    if (uploadReplaceContextBanner) uploadReplaceContextBanner.classList.add('hidden');
    if (startResumableUploadBtn) startResumableUploadBtn.textContent = '☁️ Enviar filme';
  }

  if (cancelReplaceModeBtn) {
    cancelReplaceModeBtn.addEventListener('click', clearReplaceMovieUploadMode);
  }

  function updateUploadControls() {
    const locked = Boolean(activeUploadSession || uploadRequestInFlight);
    const transferring = uploadRequestInFlight || activeUploadSession?.resuming || activeUploadSession?.transferring;
    if (startResumableUploadBtn) startResumableUploadBtn.disabled = locked;
    if (cancelReplaceModeBtn) cancelReplaceModeBtn.disabled = locked;
    if (resumeUploadBtn) resumeUploadBtn.disabled = Boolean(transferring);
    if (retryUploadBtn) retryUploadBtn.disabled = Boolean(transferring);
    if (cancelResumableUploadBtn) {
      cancelResumableUploadBtn.classList.toggle('hidden', !activeUploadSession || Boolean(transferring));
    }
  }

  async function pumpResumableUploadSession(session) {
    if (activeUploadSession !== session || session.paused || session.transferring) return;
    session.transferring = true;
    updateUploadControls();
    try {
      await transferResumableUpload(session);
    } finally {
      session.transferring = false;
      updateUploadControls();
    }
  }

  async function transferResumableUpload(session) {
    session.aborted = false;
    if (pauseUploadBtn) pauseUploadBtn.classList.remove('hidden');
    if (resumeUploadBtn) resumeUploadBtn.classList.add('hidden');
    if (retryUploadBtn) retryUploadBtn.classList.add('hidden');
    if (uploadProgressBox) uploadProgressBox.classList.remove('hidden');
    if (uploadStatusMessage) uploadStatusMessage.classList.add('hidden');

    const total = session.file.size;
    const chunkSize = session.chunkSize || 2 * 1024 * 1024;

    while (session.offset < total && !session.paused) {
      const end = Math.min(total, session.offset + chunkSize);
      const chunkBlob = session.file.slice(session.offset, end);
      const controller = new AbortController();
      session.controller = controller;
      try {
        const putRes = await fetch(session.uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': session.file.type || 'video/mp4',
            'Content-Range': `bytes ${session.offset}-${end - 1}/${total}`
          },
          body: chunkBlob,
          signal: controller.signal
        });
        if (putRes.status === 308 || (putRes.status >= 200 && putRes.status < 300)) {
          const previousOffset = session.offset;
          await applyResumableUploadResponse(session, putRes, end);
          if (session.offset <= previousOffset) throw new Error('O Drive não confirmou o bloco enviado.');
          const pct = Math.min(100, Math.round((session.offset / total) * 100));
          if (uploadProgressBarFill) uploadProgressBarFill.style.width = `${pct}%`;
          const progressText = `${pct}% (${(session.offset / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)`;
          if (uploadProgressLabel) uploadProgressLabel.textContent = progressText;
          setUploadDockState({ phase: 'uploading', pct, text: progressText });
        } else {
          const errBody = await putRes.json().catch(() => ({}));
          throw new Error(translateAdminDriveError(putRes.status, errBody));
        }
      } catch (err) {
        if (session.paused || (err && err.name === 'AbortError')) {
          if (uploadProgressLabel) uploadProgressLabel.textContent += ' • Pausado';
          setUploadDockState({ phase: 'paused', text: 'Envio pausado. Abra o envio para retomar.' });
          return;
        }
        if (pauseUploadBtn) pauseUploadBtn.classList.add('hidden');
        if (retryUploadBtn) retryUploadBtn.classList.remove('hidden');
        if (uploadStatusMessage) {
          uploadStatusMessage.classList.remove('hidden');
          uploadStatusMessage.style.background = 'rgba(239,68,68,0.18)';
          uploadStatusMessage.style.color = '#fca5a5';
          uploadStatusMessage.textContent = `⚠ Falhou durante o envio: ${sanitizeClientErrorText(err && err.message) || 'Falha de rede.'}`;
        }
        setUploadDockState({
          phase: 'error',
          dismissed: false,
          text: 'A conexão caiu durante o envio. Clique em Resolver e depois em "Tentar de novo": ele continua de onde parou.'
        });
        return;
      }
    }

    if (session.offset >= total) {
      if (pauseUploadBtn) pauseUploadBtn.classList.add('hidden');
      setUploadDockState({ phase: 'finalizing', pct: 100, text: 'Arquivo enviado. Cadastrando no catálogo…' });
      try {
        const compRes = await fetch('/api/admin/drive/uploads/complete', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            sessionId: session.sessionId,
            driveFileId: session.uploadedDriveFileId || undefined,
            title: session.title,
            year: session.year,
            category: session.category,
            replaceMovieId: session.replaceMovieId || undefined,
            trashOldFile: Boolean(session.replaceMovieId)
          })
        });
        const compData = await compRes.json().catch(() => ({}));
        if (!compRes.ok) {
          throw new Error(translateAdminDriveError(compRes.status, compData));
        }
        let finishedMovieId = '';
        if (compData.movie) {
          const idx = allDriveMovies.findIndex((m) => m.id === (session.replaceMovieId || compData.movie.id));
          finishedMovieId = idx >= 0 ? allDriveMovies[idx].id : compData.movie.id;
          if (idx >= 0) {
            const prevMovie = allDriveMovies[idx];
            allDriveMovies[idx] = {
              ...prevMovie,
              ...compData.movie,
              title: session.replaceMovieId ? prevMovie.title : compData.movie.title,
              poster: session.replaceMovieId ? prevMovie.poster : compData.movie.poster
            };
            updateMovieCardInCatalogDomInPlace(allDriveMovies[idx]);
          } else {
            allDriveMovies.unshift(compData.movie);
            renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
          }
          saveLocalMoviesBackup(allDriveMovies);
          renderManagerMoviesList(allDriveMovies);
        }
        if (uploadStatusMessage) {
          uploadStatusMessage.classList.remove('hidden');
          uploadStatusMessage.style.background = 'rgba(16,185,129,0.2)';
          uploadStatusMessage.style.color = '#86efac';
          uploadStatusMessage.textContent = session.replaceMovieId
            ? '✔ Arquivo substituído com sucesso! Título e capa mantidos e versão antiga enviada para a lixeira.'
            : '✔ Filme enviado ao Google Drive e adicionado ao catálogo!';
        }
        activeUploadSession = null;
        clearReplaceMovieUploadMode();
        if (uploadVideoFileInput) uploadVideoFileInput.value = '';
        if (uploadVideoTitleInput) uploadVideoTitleInput.value = '';
        if (uploadVideoYearInput) uploadVideoYearInput.value = '';
        setUploadDockState({
          phase: 'done',
          pct: 100,
          dismissed: false,
          movieId: finishedMovieId,
          text: session.replaceMovieId
            ? 'Arquivo substituído com sucesso. Já pode testar.'
            : 'Enviado com sucesso e já está no catálogo. Já pode testar.'
        });
        notifyUploadFinished(session.title, Boolean(session.replaceMovieId));
      } catch (err) {
        setUploadDockState({
          phase: 'error',
          dismissed: false,
          text: 'O arquivo chegou ao Drive, mas falhou ao cadastrar no catálogo. Clique em Resolver e tente de novo.'
        });
        if (retryUploadBtn) retryUploadBtn.classList.remove('hidden');
        if (uploadStatusMessage) {
          uploadStatusMessage.classList.remove('hidden');
          uploadStatusMessage.style.background = 'rgba(239,68,68,0.18)';
          uploadStatusMessage.style.color = '#fca5a5';
          uploadStatusMessage.textContent = `⚠ Falhou ao finalizar envio: ${sanitizeClientErrorText(err && err.message)}`;
        }
      }
    }
  }

  // Preenche título e ano a partir do nome do arquivo (ex.: "Duna.Parte.Dois.2024.1080p.mkv").
  if (uploadVideoFileInput) {
    uploadVideoFileInput.addEventListener('change', () => {
      const file = uploadVideoFileInput.files && uploadVideoFileInput.files[0];
      if (!file || (uploadReplaceMovieIdInput && uploadReplaceMovieIdInput.value)) return;
      const base = file.name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ');
      const year = /\b(19\d{2}|20\d{2})\b/.exec(base);
      const title = (year ? base.slice(0, year.index) : base).replace(/\b(1080p|720p|2160p|4k|dublado|legendado|bluray|web-?dl)\b.*$/i, '').trim();
      if (uploadVideoTitleInput && !uploadVideoTitleInput.value.trim()) uploadVideoTitleInput.value = title || base;
      if (uploadVideoYearInput && !uploadVideoYearInput.value.trim() && year) uploadVideoYearInput.value = year[1];
    });
  }

  if (adminResumableUploadForm) {
    adminResumableUploadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isAdminUser() || uploadRequestInFlight || activeUploadSession) return;
      const file = uploadVideoFileInput && uploadVideoFileInput.files && uploadVideoFileInput.files[0];
      if (!file) return;
      const replaceMovieId = uploadReplaceMovieIdInput ? uploadReplaceMovieIdInput.value.trim() : '';
      const title = (uploadVideoTitleInput && uploadVideoTitleInput.value.trim()) || file.name.replace(/\.[a-z0-9]{2,4}$/i, '');
      const year = uploadVideoYearInput ? uploadVideoYearInput.value.trim() : '';
      const category = uploadVideoCategorySelect ? uploadVideoCategorySelect.value : 'Filmes do Google Drive';

      if (uploadStatusMessage) {
        uploadStatusMessage.classList.remove('hidden');
        uploadStatusMessage.style.background = 'var(--accent-soft)';
        uploadStatusMessage.style.color = 'var(--accent-text)';
        uploadStatusMessage.textContent = '⏳ Iniciando sessão retomável no Google Drive...';
      }

      uploadRequestInFlight = true;
      updateUploadControls();
      requestUploadNotificationPermission();
      setUploadDockState({ phase: 'uploading', title, pct: 0, movieId: '', dismissed: false, text: 'Preparando o envio no Google Drive…' });
      if (uploadPlayNowBtn) uploadPlayNowBtn.classList.add('hidden');
      let sessionStarted = false;
      try {
        const res = await fetch('/api/admin/drive/uploads/session', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type || 'video/mp4',
            sizeBytes: file.size,
            title,
            year,
            category,
            replaceMovieId: replaceMovieId || undefined,
            trashOldFile: Boolean(replaceMovieId)
          })
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 404 || res.status === 501) {
          uploadStatusMessage.style.background = 'rgba(245,158,11,0.15)';
          uploadStatusMessage.style.color = '#fde68a';
          uploadStatusMessage.textContent =
            'Envio direto retomável aguarda liberação da rota /api/admin/drive/uploads/session no servidor (veja docs/ADMIN_DRIVE.md).';
          return;
        }
        if (!res.ok || !data.uploadUrl) {
          uploadStatusMessage.style.background = 'rgba(239,68,68,0.18)';
          uploadStatusMessage.style.color = '#fca5a5';
          uploadStatusMessage.textContent = `⚠ ${translateAdminDriveError(res.status, data)}`;
          return;
        }
        activeUploadSession = {
          sessionId: data.sessionId || `up_${Date.now()}`,
          uploadUrl: data.uploadUrl,
          chunkSize: Number(data.chunkSizeBytes) || 2 * 1024 * 1024,
          file,
          title,
          year,
          category,
          replaceMovieId,
          offset: 0,
          paused: false,
          controller: null,
          uploadedDriveFileId: ''
        };
        sessionStarted = true;
        await pumpResumableUploadSession(activeUploadSession);
      } catch (_) {
        uploadStatusMessage.style.background = 'rgba(239,68,68,0.18)';
        uploadStatusMessage.style.color = '#fca5a5';
        uploadStatusMessage.textContent = '⚠ Não foi possível falar com o servidor para iniciar o envio.';
      } finally {
        uploadRequestInFlight = false;
        updateUploadControls();
        if (!sessionStarted && uploadDockState.phase === 'uploading') {
          setUploadDockState({ phase: 'error', dismissed: false, text: 'Não foi possível iniciar o envio. Clique em Resolver para ver o motivo.' });
        }
      }
    });
  }

  if (pauseUploadBtn) {
    pauseUploadBtn.addEventListener('click', () => {
      if (!activeUploadSession) return;
      activeUploadSession.paused = true;
      if (activeUploadSession.controller) {
        try { activeUploadSession.controller.abort(); } catch (_) {}
      }
      pauseUploadBtn.classList.add('hidden');
      if (resumeUploadBtn) resumeUploadBtn.classList.remove('hidden');
    });
  }

  async function applyResumableUploadResponse(session, response, sentEnd = 0) {
    if (response.ok) {
      const data = await response.json().catch(() => ({}));
      session.uploadedDriveFileId = data.id || session.uploadedDriveFileId;
      session.offset = session.file.size;
      return;
    }
    if (response.status !== 308) throw new Error('Não foi possível confirmar o progresso no Drive.');
    const range = response.headers.get('Range');
    // Se o navegador não expuser o cabeçalho Range, o 308 após um bloco completo confirma o bloco.
    if (!range && sentEnd > session.offset) { session.offset = sentEnd; return; }
    const match = range && /^bytes=0-(\d+)$/i.exec(range.trim());
    const offset = match ? Number(match[1]) + 1 : 0;
    if ((range && !match) || offset >= session.file.size) throw new Error('Posição de envio inválida no Drive.');
    session.offset = offset;
  }

  async function resumeAdminUpload() {
    const session = activeUploadSession;
    if (!session?.uploadUrl || session.resuming || session.transferring) return;
    session.resuming = true;
    updateUploadControls();
    try {
      if (session.offset < session.file.size) {
        const probe = await fetch(session.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Range': `bytes */${session.file.size}` }
        });
        await applyResumableUploadResponse(session, probe);
      }
      if (activeUploadSession !== session) return;
      session.paused = false;
      const pct = Math.min(100, Math.round((session.offset / session.file.size) * 100));
      setUploadDockState({ phase: 'uploading', pct, dismissed: false, text: `Retomando do ponto em que parou (${pct}%)…` });
      await pumpResumableUploadSession(session);
    } catch (_) {
      if (activeUploadSession === session && uploadStatusMessage) {
        uploadStatusMessage.classList.remove('hidden');
        uploadStatusMessage.textContent = '⚠ Não foi possível consultar o progresso do envio. Tente novamente.';
      }
    } finally {
      session.resuming = false;
      updateUploadControls();
    }
  }

  if (resumeUploadBtn) resumeUploadBtn.addEventListener('click', resumeAdminUpload);
  if (retryUploadBtn) retryUploadBtn.addEventListener('click', resumeAdminUpload);
  if (cancelResumableUploadBtn) {
    cancelResumableUploadBtn.addEventListener('click', () => {
      const session = activeUploadSession;
      if (!session || uploadRequestInFlight || session.resuming || session.transferring) return;
      activeUploadSession = null;
      setUploadDockState({ phase: 'idle', pct: 0, text: '', movieId: '' });
      if (resumeUploadBtn) resumeUploadBtn.classList.add('hidden');
      if (retryUploadBtn) retryUploadBtn.classList.add('hidden');
      if (uploadProgressBox) uploadProgressBox.classList.add('hidden');
      if (uploadStatusMessage) {
        uploadStatusMessage.classList.remove('hidden');
        uploadStatusMessage.textContent = session.offset >= session.file.size
          ? 'Cadastro cancelado neste painel. O arquivo enviado pode permanecer no Drive.'
          : 'Envio cancelado neste painel.';
      }
      updateUploadControls();
    });
  }

  function openDriveManager(options = {}) {
    if (!isAdminUser()) {
      if (adminLoginModal) adminLoginModal.classList.remove('hidden');
      return;
    }
    if (syncFolderStatus) syncFolderStatus.classList.add('hidden');
    // Não limpa o formulário de edição se o admin só fechou o painel no meio de uma edição.
    if (!singleMovieIdInput || !singleMovieIdInput.value) resetSingleMovieForm();
    switchAdminCatalogTab('active');
    const uploadBusy = Boolean(activeUploadSession || uploadRequestInFlight);
    const requested = typeof options.section === 'string' ? options.section : '';
    switchAdminSection(requested || (uploadBusy ? 'upload' : currentAdminSection));
    renderManagerMoviesList(allDriveMovies);
    renderRemovedMoviesTab();
    driveManagerModal.classList.remove('hidden');
    loadAdminDriveStatus();
    loadAdminRemovedMovies();
    loadMovieIdentificationSummary();
    loadAdminMoviesHealth();
  }

  openDriveManagerBtn.addEventListener('click', () => openDriveManager());
  openDriveFromRoomBtn.addEventListener('click', () => openDriveManager());
  closeDriveManagerBtn.addEventListener('click', () => driveManagerModal.classList.add('hidden'));

  function renderManagerMoviesList(movies) {
    if (managerMoviesCount) managerMoviesCount.textContent = String(movies.length);
    if (removedMoviesCountEl) removedMoviesCountEl.textContent = String(removedTombstones.length);
    const totalWithAudioIssues = movies.filter((m) => computeMovieAudioIssueBadges(m).length > 0).length;
    if (mgrAudioIssuesCount) mgrAudioIssuesCount.textContent = String(totalWithAudioIssues);
    const totalUncategorized = movies.filter((m) => getMovieGenresList(m).length === 0).length;
    if (mgrUncategorizedCount) mgrUncategorizedCount.textContent = String(totalUncategorized);

    const visibleMovies = getFilteredManagerMovies(movies);
    updateBulkActionBarUi();

    if (visibleMovies.length === 0) {
      managerMoviesList.innerHTML =
        '<p style="font-size:0.8rem; color:var(--text-muted);">Nenhum filme encontrado para o filtro selecionado.</p>';
      return;
    }

    const adminControls = isAdminUser();
    managerMoviesList.innerHTML = visibleMovies
      .map((m) => {
        const coverDiag = evaluateMovieCoverDiagnosis(m, adminHealthByMovieId.get(m.id));
        const posterBadge = `<span class="admin-badge ${coverDiag.badgeCls}">${escapeHtml(coverDiag.badgeText)}</span>`;
        const issueBadgesHtml = computeMovieAudioIssueBadges(m)
          .map((b) => `<span class="admin-badge ${b.cls} audio-issue-badge" data-issue="${escapeHtml(b.code)}">${escapeHtml(b.label)}</span>`)
          .join('');
        const tracks = Array.isArray(m.audioTracks) ? m.audioTracks : [];
        const tracksSummary =
          tracks.length > 0
            ? tracks
                .map((t, idx) => {
                  const lang = t.language || 'und';
                  const conf = t.languageConfidence || t.languageEvidence || 'unknown';
                  const compat = t.browserSupported === false ? 'incompatível' : 'OK';
                  return `#${idx + 1} ${lang} (${conf}, ${compat})`;
                })
                .join(' • ')
            : 'Áudio: verificar no player';
        const defaultTrackSelect =
          adminControls && tracks.length > 0
            ? `<select class="admin-default-track-select" data-movie-id="${escapeHtml(m.id)}" aria-label="Faixa padrão de ${escapeHtml(m.title)}">
                ${tracks
                  .map(
                    (t, idx) =>
                      `<option value="${idx}"${Number(m.defaultAudioTrack) === idx ? ' selected' : ''}>Padrão: ${escapeHtml(formatAudioTrackDisplayLabel(t, idx))}</option>`
                  )
                  .join('')}
              </select>`
            : '';
        const thumbHtml =
          typeof window.renderPoster === 'function'
            ? `<div style="width:34px;flex-shrink:0;border-radius:4px;overflow:hidden;">${window.renderPoster(m, { title: m.title, compact: true })}</div>`
            : `<img src="${escapeHtml(m.poster || '/assets/poster-placeholder.svg')}" alt="${escapeHtml(m.title)}" style="width:34px;height:51px;object-fit:cover;border-radius:4px;" />`;
        const isChecked = selectedManagerMovieIds.has(m.id) ? ' checked' : '';

        return `
        <div class="addon-row-item" data-movie-id="${escapeHtml(m.id)}">
          <div style="display:flex; align-items:center; gap:0.6rem; min-width:0;">
            ${
              adminControls
                ? `<input type="checkbox" class="mgr-select-checkbox" data-id="${escapeHtml(m.id)}" aria-label="Selecionar ${escapeHtml(m.title)}"${isChecked} />`
                : ''
            }
            ${thumbHtml}
            <div style="min-width:0;">
              <strong>${escapeHtml(sanitizeDisplayTitle(m.title))} (${escapeHtml(m.year || '')})</strong>
              <div style="font-size:0.72rem; color:var(--text-muted);">${escapeHtml(getMovieGenresList(m).join(', ') || 'Sem categoria')}${m.genresLocked ? ' 🔒' : ''}</div>
              <div class="admin-audio-meta">
                ${posterBadge}
                ${issueBadgesHtml}
                <span class="admin-badge" title="${escapeHtml(tracksSummary)}">${escapeHtml(tracksSummary.slice(0, 56))}</span>
                ${defaultTrackSelect}
              </div>
            </div>
          </div>
          <div style="display:flex; gap:0.35rem; flex-shrink:0; align-items:center; flex-wrap:wrap;">
            <button type="button" class="btn-blue-pill btn-xs play-mgr-btn" data-id="${escapeHtml(m.id)}">▶ Projetar</button>
            ${
              adminControls
                ? `<button type="button" class="btn-secondary btn-xs classify-mgr-btn" data-id="${escapeHtml(m.id)}" title="Classificar gêneros automaticamente">✨ Classificar</button>
                   <button type="button" class="btn-secondary btn-xs replace-mgr-btn" data-id="${escapeHtml(m.id)}" title="Substituir arquivo de vídeo mantendo título e capa">🔄 Substituir</button>
                   <button type="button" class="btn-secondary btn-xs edit-mgr-btn" data-id="${escapeHtml(m.id)}" title="Editar Filme">✏️</button>
                   <button type="button" class="btn-secondary btn-xs del-mgr-btn" data-id="${escapeHtml(m.id)}" style="color:#fca5a5;" title="Excluir Filme">🗑️</button>`
                : ''
            }
          </div>
        </div>
      `;
      })
      .join('');

    managerMoviesList.querySelectorAll('.classify-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!isAdminUser()) return;
        const movieId = btn.dataset.id;
        if (!movieId) return;
        const prevText = btn.textContent;
        btn.disabled = true;
        btn.textContent = '⏳...';
        try {
          const res = await fetch(`/api/admin/genres/classify/${encodeURIComponent(movieId)}`, {
            method: 'POST',
            headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({})
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            if (mgrClassifyAllStatus) {
              mgrClassifyAllStatus.classList.remove('hidden');
              mgrClassifyAllStatus.textContent = `⚠ Classificação falhou (${res.status === 404 ? 'rota indisponível no servidor' : data.error || `HTTP ${res.status}`}).`;
            }
            return;
          }
          const updatedMovie = data.movie || (Array.isArray(data.genres) ? { id: movieId, genres: data.genres, primaryGenre: data.primaryGenre || data.genres[0] || '', category: data.primaryGenre || data.genres[0] || '' } : null);
          if (!updatedMovie && data.queued > 0 && mgrClassifyAllStatus) {
            mgrClassifyAllStatus.classList.remove('hidden');
            mgrClassifyAllStatus.textContent = '⏳ Filme na fila de classificação.';
          }
          if (updatedMovie) {
            applySingleMovieLiveUpdate(updatedMovie);
            if (mgrClassifyAllStatus) {
              mgrClassifyAllStatus.classList.remove('hidden');
              const gList = getMovieGenresList(updatedMovie);
              mgrClassifyAllStatus.textContent = gList.length > 0
                ? `✔ Classificado: ${sanitizeDisplayTitle(updatedMovie.title || movieId)} → ${gList.join(', ')}.`
                : `ℹ Nenhum gênero identificado para ${sanitizeDisplayTitle(updatedMovie.title || movieId)}.`;
            }
          }
        } catch (_) {
          if (mgrClassifyAllStatus) {
            mgrClassifyAllStatus.classList.remove('hidden');
            mgrClassifyAllStatus.textContent = '⚠ Erro de conexão ao classificar o filme.';
          }
        } finally {
          btn.disabled = false;
          btn.textContent = prevText;
        }
      });
    });

    managerMoviesList.querySelectorAll('.mgr-select-checkbox').forEach((cb) => {
      cb.addEventListener('change', () => {
        const mid = cb.dataset.id;
        if (cb.checked) selectedManagerMovieIds.add(mid);
        else selectedManagerMovieIds.delete(mid);
        updateBulkActionBarUi();
      });
    });

    managerMoviesList.querySelectorAll('.admin-default-track-select').forEach((sel) => {
      sel.addEventListener('change', async () => {
        if (!isAdminUser()) return;
        const movieId = sel.dataset.movieId;
        const trackIdx = Number(sel.value);
        try {
          const res = await fetch(`/api/admin/movies/${encodeURIComponent(movieId)}/audio-default`, {
            method: 'PATCH',
            headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ defaultAudioTrack: trackIdx })
          });
          if (!res.ok) {
            showAudioDiagBanner('Rota de faixa padrão ainda não habilitada no servidor.', false);
          }
        } catch (_) {}
      });
    });

    managerMoviesList.querySelectorAll('.play-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const movie = allDriveMovies.find((x) => x.id === btn.dataset.id);
        if (movie) {
          driveManagerModal.classList.add('hidden');
          projectDriveMovieToRoom(movie);
        }
      });
    });

    managerMoviesList.querySelectorAll('.replace-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!isAdminUser()) return;
        const movie = allDriveMovies.find((x) => x.id === btn.dataset.id);
        if (movie) openReplaceMovieUploadTab(movie);
      });
    });

    managerMoviesList.querySelectorAll('.edit-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!isAdminUser()) return;
        const movie = allDriveMovies.find((x) => x.id === btn.dataset.id);
        if (movie) populateSingleMovieFormForEdit(movie);
      });
    });

    managerMoviesList.querySelectorAll('.del-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!isAdminUser()) return;
        const movie = allDriveMovies.find((x) => x.id === btn.dataset.id);
        if (movie) openAdminDeleteModal([movie]);
      });
    });
  }

  syncFolderForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdminUser()) return;
    const folderUrl = driveFolderUrlInput.value.trim();
    if (!folderUrl) return;

    syncFolderStatus.classList.remove('hidden');
    syncFolderStatus.style.background = 'var(--accent-soft)';
    syncFolderStatus.style.color = 'var(--accent-text)';
    syncFolderStatus.textContent = '⏳ Escaneando pasta do Google Drive (respeitando lápides de exclusão)...';
    syncFolderSubmitBtn.disabled = true;

    try {
      const res = await fetch('/api/drive/sync-folder', {
        method: 'POST',
        headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          folderUrl,
          defaultCategory: driveFolderCategorySelect?.value || 'Auto'
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
        syncFolderStatus.style.color = '#fca5a5';
        syncFolderStatus.textContent = translateAdminDriveError(res.status, data);
        return;
      }

      if (Array.isArray(data.movies)) {
        serverHomeRows = null;
        allDriveMovies = data.movies.filter(
          (m) => m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2' && !isMovieTombstonedLocally(m.id, m.driveFileId)
        );
        saveLocalMoviesBackup(allDriveMovies);
      }
      const removedMsg = data.removedCount ? `, ${data.removedCount} removido(s)` : '';
      syncFolderStatus.style.background = 'rgba(16, 185, 129, 0.2)';
      syncFolderStatus.style.color = '#34d399';
      syncFolderStatus.textContent = `✅ Pasta sincronizada! ${data.discoveredCount || 0} vídeo(s) na pasta (${data.addedCount || 0} novo(s)${removedMsg}).`;
      driveFolderUrlInput.value = '';
      renderCatalogFromMoviesList(allDriveMovies, 'all', '');
      renderManagerMoviesList(allDriveMovies);
      if (isP2PHost) {
        broadcastFromP2PHost('catalog_synced', { movies: allDriveMovies });
      }
    } catch (_) {
      syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
      syncFolderStatus.style.color = '#fca5a5';
      syncFolderStatus.textContent = 'Não foi possível falar com o servidor para sincronizar a pasta.';
    } finally {
      syncFolderSubmitBtn.disabled = false;
    }
  });

  if (reconcileDriveBtn) {
    reconcileDriveBtn.addEventListener('click', async () => {
      if (!isAdminUser()) return;
      syncFolderStatus.classList.remove('hidden');
      syncFolderStatus.style.background = 'var(--accent-soft)';
      syncFolderStatus.style.color = 'var(--accent-text)';
      syncFolderStatus.textContent = '🧹 Verificando integridade dos arquivos no Google Drive...';
      reconcileDriveBtn.disabled = true;

      try {
        const res = await fetch('/api/drive/reconcile', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            folderUrl: driveFolderUrlInput.value.trim() || undefined
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) {
          syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
          syncFolderStatus.style.color = '#fca5a5';
          syncFolderStatus.textContent = translateAdminDriveError(res.status, data);
        } else {
          if (Array.isArray(data.movies)) {
            serverHomeRows = null;
            allDriveMovies = data.movies.filter((m) => m && m.id && !isMovieTombstonedLocally(m.id, m.driveFileId));
            saveLocalMoviesBackup(allDriveMovies);
            renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
            renderManagerMoviesList(allDriveMovies);
          }
          syncFolderStatus.style.background = 'rgba(16, 185, 129, 0.2)';
          syncFolderStatus.style.color = '#34d399';
          syncFolderStatus.textContent = `✅ Reconciliação concluída! ${data.removedCount || 0} filme(s) indisponível(is) removido(s), ${data.addedCount || 0} novo(s) adicionado(s). Total: ${allDriveMovies.length} filmes.`;
        }
      } catch (_) {
        syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
        syncFolderStatus.style.color = '#fca5a5';
        syncFolderStatus.textContent = 'Não foi possível falar com o servidor durante a reconciliação.';
      } finally {
        reconcileDriveBtn.disabled = false;
      }
    });
  }

  async function fetchClientMovieMeta(title) {
    try {
      const res = await fetch(`/api/drive/autofill?title=${encodeURIComponent(title)}`);
      if (res.ok) return await res.json();
    } catch (_) {}
    return null;
  }

  autoFillMetaBtn.addEventListener('click', async () => {
    const title = singleMovieTitle.value.trim();
    if (!title) {
      singleMovieTitle.focus();
      return;
    }

    const prevText = autoFillMetaBtn.textContent;
    autoFillMetaBtn.textContent = '⏳ Buscando...';
    const data = await fetchClientMovieMeta(title);
    if (data) {
      if (data.title) singleMovieTitle.value = data.title;
      if (data.year) singleMovieYear.value = data.year;
      if (data.poster) {
        singleMoviePoster.value = data.poster;
        pendingUploadedCoverDataUrl = '';
    pendingUploadedCoverBlob = null;
        setCoverPreviewState(data.poster, 'Capa encontrada automaticamente.', 'ok');
      }
      if (data.backdrop) singleMovieBackdrop.value = data.backdrop;
      if (data.overview) singleMovieOverview.value = data.overview;
      if (data.category) singleMovieCategory.value = data.category;
      autoFillMetaBtn.textContent = '✅ Capa Preenchida!';
    } else {
      autoFillMetaBtn.textContent = '⚠️ Preencha manual';
    }
    setTimeout(() => {
      autoFillMetaBtn.textContent = prevText;
    }, 2000);
  });

  function setEditSaveStatusBadges({ catalogState, catalogText, driveState, driveText }) {
    if (editSaveStatusRow) editSaveStatusRow.classList.remove('hidden');
    if (saveStatusCatalogBadge) {
      saveStatusCatalogBadge.className = `admin-save-pill ${catalogState || ''}`.trim();
      saveStatusCatalogBadge.textContent = catalogText;
    }
    if (saveStatusDriveBadge) {
      saveStatusDriveBadge.className = `admin-save-pill ${driveState || ''}`.trim();
      saveStatusDriveBadge.textContent = driveText;
    }
  }

  addSingleMovieForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdminUser()) return;
    const editingId = singleMovieIdInput ? singleMovieIdInput.value.trim() : '';
    const title = singleMovieTitle.value.trim();
    const rawUrl = singleMovieUrl.value.trim();
    if (!title || !rawUrl) return;

    const posterVal = (pendingUploadedCoverDataUrl || singleMoviePoster.value).trim();
    if (posterVal && !/^(https?:\/\/|\/|data:image\/)/i.test(posterVal)) {
      setCoverPreviewState('/assets/poster-placeholder.svg', 'Corrija a URL da capa antes de salvar.', 'error');
      return;
    }
    const renameInDrive = Boolean(renameDriveFileCheckbox && renameDriveFileCheckbox.checked);
    const chosenGenres = selectedEditGenres.slice(0, MAX_MOVIE_GENRES);
    const primaryGenreVal = chosenGenres[0] || normalizePublicGenre(singleMovieCategory.value) || '';
    const genresLockedVal = Boolean(singleMovieGenresLocked && singleMovieGenresLocked.checked);
    const genreUpdates = !editingId || editGenresChanged
      ? { category: primaryGenreVal || singleMovieCategory.value, genres: chosenGenres, primaryGenre: primaryGenreVal }
      : {};

    setEditSaveStatusBadges({
      catalogState: 'pending',
      catalogText: 'Catálogo: ⏳ salvando...',
      driveState: 'pending',
      driveText: renameInDrive ? 'Salvo no Drive ⏳' : 'Drive: verificando...'
    });

    try {
      const endpoint = editingId
        ? `/api/drive/movies/${encodeURIComponent(editingId)}`
        : '/api/drive/movies';
      const method = editingId ? 'PUT' : 'POST';

      let res;
      if (editingId && adminDriveApiV2Available && pendingUploadedCoverBlob) {
        const fd = new FormData();
        fd.append('posterFile', pendingUploadedCoverBlob, 'poster.jpg');
        fd.append(
          'metadata',
          JSON.stringify({
            title,
            rawUrl,
            ...genreUpdates,
            genresLocked: genresLockedVal,
            year: singleMovieYear.value.trim(),
            backdrop: singleMovieBackdrop.value.trim(),
            overview: singleMovieOverview.value.trim(),
            rename: renameInDrive,
            renameDriveFile: renameInDrive
          })
        );
        res = await fetch(endpoint, {
          method,
          headers: getAdminAuthHeaders(),
          body: fd
        });
      } else {
        const tmdbPathMatch = /^https?:\/\/image\.tmdb\.org\/t\/p\/[^/]+(\/.+)$/i.exec(posterVal);
        const existingObj = editingId ? allDriveMovies.find((m) => m.id === editingId) : null;
        const posterChanged = !existingObj || String(existingObj.poster || '').trim() !== posterVal;
        const payload = {
          title,
          rawUrl,
          ...genreUpdates,
          genresLocked: genresLockedVal,
          year: singleMovieYear.value.trim(),
          poster: posterVal,
          backdrop: singleMovieBackdrop.value.trim(),
          overview: singleMovieOverview.value.trim(),
          autoFetchCover: !editingId && !posterVal,
          rename: renameInDrive,
          renameDriveFile: renameInDrive
        };
        if (editingId && adminDriveApiV2Available && posterChanged) {
          if (tmdbPathMatch) payload.tmdbPosterPath = tmdbPathMatch[1];
          else if (/^https:\/\//i.test(posterVal)) payload.posterUrl = posterVal;
        }
        res = await fetch(endpoint, {
          method,
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(payload)
        });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok && !(data.success === true && data.movie)) {
        setEditSaveStatusBadges({
          catalogState: 'warn',
          catalogText: `Catálogo ⚠: ${translateAdminDriveError(res.status, data)}`,
          driveState: 'warn',
          driveText: 'Salvo no Drive ⚠ (não executado)'
        });
        return;
      }

      const driveSync = data.driveSync || data.drive || null;
      let driveBadgeState = 'warn';
      let driveBadgeText = 'Salvo no Drive ⚠ (somente leitura)';
      if (driveSync && (driveSync.status === 'saved' || driveSync.status === 'renamed' || driveSync.status === 'updated')) {
        driveBadgeState = 'ok';
        driveBadgeText = 'Salvo no Drive ✔';
      } else if (driveSync && ['pending', 'queued'].includes(driveSync.status)) {
        driveBadgeState = 'pending';
        driveBadgeText = 'Salvo no Drive ⏳';
      } else if (driveSync && driveSync.status === 'failed') {
        driveBadgeState = 'warn';
        driveBadgeText = `Salvo no Drive ⚠ (${translateAdminDriveError(0, { error: driveSync.error || driveSync.detail })})`;
      }

      setEditSaveStatusBadges({
        catalogState: 'ok',
        catalogText: 'Salvo no catálogo ✔',
        driveState: driveBadgeState,
        driveText: driveBadgeText
      });

      const rawSavedMovie = data.movie;
      if (rawSavedMovie) {
        const savedMovie = {
          ...rawSavedMovie,
          genres: Array.isArray(rawSavedMovie.genres) ? rawSavedMovie.genres : chosenGenres,
          primaryGenre: rawSavedMovie.primaryGenre || primaryGenreVal,
          genresLocked: typeof rawSavedMovie.genresLocked === 'boolean' ? rawSavedMovie.genresLocked : genresLockedVal
        };
        if (!editingId) {
          removedTombstones = removedTombstones.filter(
            (t) => t.id !== savedMovie.id && (!savedMovie.driveFileId || t.driveFileId !== savedMovie.driveFileId)
          );
          persistStoredTombstones(removedTombstones);
        }
        applySingleMovieLiveUpdate(savedMovie);

        if (isP2PHost) {
          broadcastFromP2PHost('catalog_synced', { movies: allDriveMovies });
        }

        if (!editingId) {
          resetSingleMovieForm();
          driveManagerModal.classList.add('hidden');
          projectDriveMovieToRoom(savedMovie);
        } else if (renameDriveFileCheckbox) {
          renameDriveFileCheckbox.checked = false;
        }
      }
    } catch (_) {
      setEditSaveStatusBadges({
        catalogState: 'warn',
        catalogText: 'Catálogo ⚠: Não foi possível falar com o servidor.',
        driveState: 'warn',
        driveText: 'Salvo no Drive ⚠'
      });
    }
  });

  const detailKenBurnsLayer = document.getElementById('detailKenBurnsLayer');
  const detailFallbackBlur = document.getElementById('detailFallbackBlur');
  const detailFallbackImg = document.getElementById('detailFallbackImg');
  const detailTrailerMount = document.getElementById('detailTrailerMount');
  const detailTrailerSoundBtn = document.getElementById('detailTrailerSoundBtn');
  let detailTrailerTimer = null;
  let detailTrailerFailTimer = null;
  let detailYtPlayer = null;
  let detailTrailerIframe = null;
  let detailTrailerMuted = true;
  let detailTrailerToken = 0;

  function updateDetailSoundButtonUi(muted) {
    detailTrailerMuted = Boolean(muted);
    if (!detailTrailerSoundBtn) return;
    detailTrailerSoundBtn.setAttribute('aria-pressed', String(!detailTrailerMuted));
    detailTrailerSoundBtn.textContent = detailTrailerMuted ? '🔇 Ligar som' : '🔊 Desligar som';
  }

  function destroyDetailModalTrailer() {
    detailTrailerToken += 1;
    clearTimeout(detailTrailerTimer);
    clearTimeout(detailTrailerFailTimer);
    detailTrailerTimer = null;
    detailTrailerFailTimer = null;
    try {
      detailYtPlayer?.mute?.();
      detailYtPlayer?.stopVideo?.();
      detailYtPlayer?.destroy?.();
    } catch (_) {}
    detailYtPlayer = null;
    if (detailTrailerIframe) {
      try {
        detailTrailerIframe.src = 'about:blank';
      } catch (_) {}
      detailTrailerIframe = null;
    }
    if (detailBackdrop) {
      detailBackdrop.classList.remove('has-trailer');
    }
    if (detailTrailerMount) {
      detailTrailerMount.classList.remove('is-playing');
      detailTrailerMount.setAttribute('aria-hidden', 'true');
      detailTrailerMount.replaceChildren();
    }
    if (detailTrailerSoundBtn) {
      detailTrailerSoundBtn.classList.add('hidden');
      updateDetailSoundButtonUi(true);
    }
  }

  function closeMovieDetailModal() {
    destroyDetailModalTrailer();
    if (movieDetailModal) movieDetailModal.classList.add('hidden');
    heroIsModalPaused = false;
    scheduleHeroAutoplay();
  }

  function buildDetailFallbackSteps(movie) {
    const steps = [];
    const seen = new Set();
    const pushStep = (rawUrl, isPoster, tmdbSize) => {
      if (typeof rawUrl !== 'string') return;
      const trimmed = rawUrl.trim();
      if (!trimmed || trimmed.includes('placehold.co')) return;
      const url = tmdbSize ? resizeHeroTmdbUrl(trimmed, tmdbSize) : trimmed;
      if (seen.has(url)) return;
      seen.add(url);
      steps.push({ url, isPoster });
    };
    pushStep(movie?.backdrop, false, 'w1280');
    pushStep(movie?.backdropUrl, false, 'w1280');
    pushStep(movie?.backdropLocal, false, null);
    pushStep(movie?.posterLocal, true, null);
    pushStep(movie?.poster, true, 'w500');
    pushStep(movie?.posterUrl, true, 'w500');
    pushStep('/assets/poster-placeholder.svg', true, null);
    return steps;
  }

  function applyDetailFallbackVisual(movie) {
    const steps = buildDetailFallbackSteps(movie);
    if (!detailFallbackImg || !detailKenBurnsLayer) {
      const fallbackUrl = steps[0]?.url || '/assets/poster-placeholder.svg';
      if (detailBackdrop) detailBackdrop.style.backgroundImage = `url('${fallbackUrl}')`;
      return;
    }

    detailKenBurnsLayer.style.backgroundImage = 'none';
    if (detailBackdrop) detailBackdrop.style.backgroundImage = 'none';
    detailFallbackImg.style.display = 'block';
    detailFallbackImg.alt = sanitizeDisplayTitle(movie?.title || 'Capa do filme');

    let stepIdx = 0;
    const applyStep = (idx) => {
      if (idx >= steps.length) {
        detailFallbackImg.style.display = 'none';
        if (detailFallbackBlur) detailFallbackBlur.classList.add('hidden');
        detailKenBurnsLayer.classList.remove('is-poster-fallback');
        return;
      }
      const step = steps[idx];
      const safeCssUrl = step.url.replace(/'/g, '%27');
      detailKenBurnsLayer.classList.toggle('is-poster-fallback', Boolean(step.isPoster));
      if (detailFallbackBlur) {
        if (step.isPoster) {
          detailFallbackBlur.style.backgroundImage = `url('${safeCssUrl}')`;
          detailFallbackBlur.classList.remove('hidden');
        } else {
          detailFallbackBlur.classList.add('hidden');
        }
      }
      detailFallbackImg.onload = () => {
        const isPortrait =
          detailFallbackImg.naturalWidth > 0 &&
          detailFallbackImg.naturalHeight > detailFallbackImg.naturalWidth;
        const useBlur = Boolean(step.isPoster || isPortrait);
        detailKenBurnsLayer.classList.toggle('is-poster-fallback', useBlur);
        if (detailFallbackBlur) {
          if (useBlur) {
            detailFallbackBlur.style.backgroundImage = `url('${safeCssUrl}')`;
            detailFallbackBlur.classList.remove('hidden');
          } else {
            detailFallbackBlur.classList.add('hidden');
          }
        }
      };
      detailFallbackImg.onerror = () => {
        stepIdx = idx + 1;
        applyStep(stepIdx);
      };
      detailFallbackImg.src = step.url;
    };

    applyStep(0);
    detailKenBurnsLayer.style.animation = 'none';
    void detailKenBurnsLayer.offsetWidth;
    detailKenBurnsLayer.style.animation = '';
  }

  function mountDetailModalTrailer(movie) {
    destroyDetailModalTrailer();
    const primaryKey = resolveMovieTrailerKey(movie);
    if (!primaryKey) return;
    const saveData = Boolean(navigator.connection && navigator.connection.saveData);
    if (saveData || !detailTrailerMount) return;

    const queueKeys = [
      primaryKey,
      ...((movie.trailer_alternatives || [])
        .map(extractYoutubeIdCandidate)
        .filter((k) => k && k !== primaryKey)
        .slice(0, 2))
    ];
    const token = ++detailTrailerToken;

    const tryKeyAt = (idx) => {
      if (detailTrailerToken !== token || idx >= queueKeys.length) {
        destroyDetailModalTrailer();
        return;
      }
      const key = queueKeys[idx];
      if (detailBackdrop) detailBackdrop.classList.remove('has-trailer');
      detailTrailerMount.classList.remove('is-playing');
      detailTrailerMount.replaceChildren();
      detailTrailerIframe = null;
      updateDetailSoundButtonUi(true);

      const iframe = document.createElement('iframe');
      const embedUrl = new URL(`https://www.youtube-nocookie.com/embed/${key}`);
      const params = {
        autoplay: '1',
        mute: '1',
        controls: '1',
        rel: '0',
        modestbranding: '1',
        playsinline: '1',
        enablejsapi: '1'
      };
      if (window.location && /^https?:/.test(window.location.origin)) {
        params.origin = window.location.origin;
      }
      embedUrl.search = new URLSearchParams(params).toString();
      iframe.src = embedUrl.href;
      iframe.title = `Trailer de ${sanitizeDisplayTitle(movie.title)}`;
      iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      iframe.allowFullscreen = true;
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      detailTrailerIframe = iframe;

      let revealed = false;
      const revealPlaying = () => {
        if (detailTrailerToken !== token || revealed) return;
        revealed = true;
        clearTimeout(detailTrailerFailTimer);
        if (detailBackdrop) detailBackdrop.classList.add('has-trailer');
        detailTrailerMount.classList.add('is-playing');
        detailTrailerMount.setAttribute('aria-hidden', 'false');
        if (detailTrailerSoundBtn) {
          detailTrailerSoundBtn.classList.remove('hidden');
          updateDetailSoundButtonUi(detailTrailerMuted);
        }
      };

      iframe.addEventListener('error', () => {
        if (detailTrailerToken === token) tryKeyAt(idx + 1);
      });

      let iframeLoaded = false;
      iframe.addEventListener('load', () => {
        iframeLoaded = true;
        if (detailTrailerToken !== token) return;
        // If YT API isn't available or hasn't signaled within 1.2s after iframe load, reveal interactive embed
        setTimeout(() => {
          if (detailTrailerToken === token && !revealed && iframeLoaded) {
            revealPlaying();
          }
        }, 1200);
      });

      detailTrailerMount.appendChild(iframe);

      clearTimeout(detailTrailerFailTimer);
      detailTrailerFailTimer = setTimeout(() => {
        if (detailTrailerToken === token && !revealed) {
          tryKeyAt(idx + 1);
        }
      }, 6000);

      const attachYt = () => {
        if (detailTrailerToken !== token || !window.YT?.Player) return false;
        try {
          detailYtPlayer?.destroy?.();
        } catch (_) {}
        try {
          detailYtPlayer = new window.YT.Player(iframe, {
            events: {
              onReady: (ev) => {
                if (detailTrailerToken !== token) return;
                try {
                  ev.target.mute();
                  ev.target.playVideo?.();
                } catch (_) {}
                revealPlaying();
              },
              onError: () => {
                if (detailTrailerToken === token) tryKeyAt(idx + 1);
              },
              onStateChange: (ev) => {
                if (detailTrailerToken !== token) return;
                if (ev.data === 1 || ev.data === 3 || ev.data === 5) revealPlaying();
              }
            }
          });
          return true;
        } catch (_) {
          return false;
        }
      };

      if (!attachYt()) {
        const scriptUrl = 'https://www.youtube.com/iframe_api';
        if (![...document.scripts].some((s) => s.src === scriptUrl)) {
          const sc = document.createElement('script');
          sc.async = true;
          sc.src = scriptUrl;
          document.head.appendChild(sc);
        }
        let checks = 0;
        const poll = setInterval(() => {
          checks += 1;
          if (detailTrailerToken !== token) {
            clearInterval(poll);
            return;
          }
          if (attachYt()) {
            clearInterval(poll);
          } else if (checks > 40) {
            clearInterval(poll);
            if (iframeLoaded) revealPlaying();
          }
        }, 50);
      }
    };

    detailTrailerTimer = setTimeout(() => {
      if (movieDetailModal && !movieDetailModal.classList.contains('hidden')) {
        tryKeyAt(0);
      }
    }, 120);
  }

  if (detailTrailerSoundBtn) {
    detailTrailerSoundBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const currentlyMuted =
        detailYtPlayer && typeof detailYtPlayer.isMuted === 'function'
          ? Boolean(detailYtPlayer.isMuted())
          : detailTrailerMuted;
      const nextMuted = !currentlyMuted;
      try {
        if (detailYtPlayer) {
          if (nextMuted) detailYtPlayer.mute?.();
          else detailYtPlayer.unMute?.();
        }
      } catch (_) {}
      try {
        if (detailTrailerIframe && detailTrailerIframe.contentWindow) {
          detailTrailerIframe.contentWindow.postMessage(
            JSON.stringify({ event: 'command', func: nextMuted ? 'mute' : 'unMute', args: [] }),
            '*'
          );
        }
      } catch (_) {}
      updateDetailSoundButtonUi(nextMuted);
    });
  }

  function openMovieDetailModal(movie) {
    if (typeof window.__cpStopCardTrailer === 'function') {
      window.__cpStopCardTrailer();
    }
    heroIsModalPaused = true;
    stopHeroAutoplayTimer();
    syncHeroPausedClass();
    selectedDetailMovie = movie;
    applyDetailFallbackVisual(movie);
    const detailGenre = getPrimaryGenre(movie);
    if (detailCategoryBadge) {
      detailCategoryBadge.textContent = detailGenre;
      detailCategoryBadge.classList.toggle('hidden', !detailGenre);
    }
    const honestDetailRating = getHonestMovieRating(movie);
    if (detailRatingBadge) {
      detailRatingBadge.textContent = honestDetailRating ? `⭐ ${honestDetailRating}` : '';
      detailRatingBadge.classList.toggle('hidden', !honestDetailRating);
    }
    detailYearBadge.textContent = movie.year || '';
    detailTitle.textContent = sanitizeDisplayTitle(movie.title);
    detailOverview.textContent = movie.overview || '';

    const detailRichMeta = document.getElementById('detailRichMeta');
    if (detailRichMeta) {
      const pills = [];
      const cleanGenres = getMovieGenresList(movie);
      if (cleanGenres.length > 0) {
        pills.push(`🎭 ${cleanGenres.slice(0, 3).join(', ')}`);
      }
      const mins = Number(movie.runtimeMinutes || 0) || (Number(movie.duration || 0) > 60 ? Math.round(Number(movie.duration) / 60) : 0);
      if (mins > 0) {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        pills.push(`⏱️ ${h > 0 ? `${h}h ${m}min` : `${m}min`}`);
      }
      if (movie.originalLanguage) {
        pills.push(`🌐 Idioma: ${String(movie.originalLanguage).toUpperCase()}`);
      }
      if (movie.originalTitle && movie.originalTitle !== movie.title) {
        pills.push(`🎬 Original: ${movie.originalTitle}`);
      }
      if (pills.length > 0) {
        detailRichMeta.innerHTML = pills.map((p) => `<span class="detail-rich-pill">${escapeHtml(p)}</span>`).join('');
        detailRichMeta.classList.remove('hidden');
      } else {
        detailRichMeta.innerHTML = '';
        detailRichMeta.classList.add('hidden');
      }
    }
    updateAdminUiVisibility();
    movieDetailModal.classList.remove('hidden');
    mountDetailModalTrailer(movie);
    // Pré-carrega o storyboard denso (~250 KB) enquanto o usuário vê os detalhes do filme:
    // ao clicar em Assistir Agora, o preview da barra já estará 100% pronto em 0 ms.
    const detailFileId = movie && (movie.driveFileId || extractDriveFileId(movie.rawUrl || movie.streamUrl));
    if (detailFileId && typeof preloadThumbnailMetaForVideo === 'function') {
      preloadThumbnailMetaForVideo(detailFileId);
    }
  }

  closeDetailModal.addEventListener('click', closeMovieDetailModal);
  if (movieDetailModal) {
    movieDetailModal.addEventListener('click', (e) => {
      if (e.target === movieDetailModal) closeMovieDetailModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && movieDetailModal && !movieDetailModal.classList.contains('hidden')) {
      closeMovieDetailModal();
    }
  });

  function projectDriveMovieToRoom(movie) {
    if (roomState && !iCanControl()) {
      alert('Apenas o Anfitrião (👑) pode trocar o filme em cartaz na sala.');
      return;
    }

    const driveFileId = movie.driveFileId || extractDriveFileId(movie.rawUrl || movie.streamUrl);
    const mediaPayload = {
      id: movie.id,
      title: movie.title,
      year: movie.year || '',
      category: getPrimaryGenre(movie) || '',
      poster: movie.poster,
      backdrop: movie.backdrop || movie.poster,
      overview: movie.overview,
      mediaUrl: movie.mediaUrl || null,
      streamUrl: movie.streamUrl,
      rawUrl: movie.rawUrl,
      driveFileId,
      defaultAudioTrack: Number.isInteger(movie.defaultAudioTrack) ? movie.defaultAudioTrack : null,
      duration: movie.duration || 0,
      recommendedCustomPlayerUrl: movie.recommendedCustomPlayerUrl || movie.streamUrl,
      requiresAudioFallbackOrRemux: Boolean(movie.requiresAudioFallbackOrRemux),
      container: movie.container || 'mp4',
      videoCodecs: movie.videoCodecs || [],
      audioCodecs: movie.audioCodecs || [],
      playerType: getOptimalPlayerType(driveFileId)
    };
    const initialPlayback = {
      status: 'playing',
      currentTime: 0,
      playbackRate: 1,
      serverTimestamp: Date.now()
    };

    if (!roomState) {
      ensureDefaultCinemaSession(mediaPayload);
    }
    if (roomState) {
      roomState.media = mediaPayload;
      roomState.playback = initialPlayback;
    }

    sendRoomAction('change_media', mediaPayload);

    closeMovieDetailModal();
    switchMainView('cinema');
    updatePlayerMedia(mediaPayload, initialPlayback);
  }

  playDriveMovieNowBtn.addEventListener('click', () => {
    if (!selectedDetailMovie) return;
    projectDriveMovieToRoom(selectedDetailMovie);
  });

  if (editDriveMovieBtn) {
    editDriveMovieBtn.addEventListener('click', () => {
      if (!selectedDetailMovie || !isAdminUser()) return;
      closeMovieDetailModal();
      populateSingleMovieFormForEdit(selectedDetailMovie);
    });
  }

  deleteDriveMovieBtn.addEventListener('click', () => {
    if (!selectedDetailMovie || !isAdminUser()) return;
    openAdminDeleteModal([selectedDetailMovie]);
  });

  let currentDiagnostics = null;
  let activeAudioTrackIndex = 0;
  let activeCustomStreamUrl = '';
  let audioDecodeCheckTimer = null;
  let activeMediaAbortController = null;
  let playerState = 'idle'; 
  const clientDiagnosticsCache = new Map(); 
  const clientThumbMetaCache = new Map(); 
  const clientThumbFrameCache = new Map(); 
  const clientSpriteImageCache = new Map(); 

  let compatSidecarAudioActive = false;
  let compatSidecarFileId = '';
  let compatSidecarTrackIdx = 0;
  let compatSidecarOffsetSec = 0;
  let compatSidecarHls = null;
  let compatSidecarCurrentUrl = '';
  let compatSidecarLastHardSeekAt = 0;
  let compatSidecarWaiting = false;
  let compatSidecarWaitingSince = 0;
  let compatSidecarRecoveryAttempts = 0;
  let compatSidecarSeekGen = 0;
  let compatSidecarPostSeekTimer = null;
  let compatSidecarFallbackToNative = false;
  let userAudioMuted = false;
  let userAudioVolume = 1;

  const cineAudioTelemetry = {
    events: [],
    seekAudits: [],
    hardSeeks: 0,
    recoveries: 0,
    log(source, type, detail = {}) {
      this.events.push({
        ts: Date.now(),
        source,
        type,
        vTime: Number((nativeVideo && nativeVideo.currentTime) || 0).toFixed(2),
        aTime: Number((compatSidecarAudio && compatSidecarAudio.currentTime) || 0).toFixed(2),
        ...detail
      });
      if (this.events.length > 200) this.events.shift();
    },
    recordSeekAudit(entry) {
      this.seekAudits.push({ ts: Date.now(), ...entry });
      if (this.seekAudits.length > 50) this.seekAudits.shift();
    }
  };
  window.__cineAudioTelemetry = cineAudioTelemetry;

  function destroyCompatSidecarHls() {
    if (compatSidecarHls) {
      try {
        compatSidecarHls.destroy();
      } catch (_) {}
      compatSidecarHls = null;
    }
  }

  function syncMuteIconUi(muted) {
    if (!nativeMuteBtn) return;
    const highIcon = nativeMuteBtn.querySelector('.icon-vol-high');
    const mutedIcon = nativeMuteBtn.querySelector('.icon-vol-muted');
    if (highIcon && mutedIcon) {
      highIcon.classList.toggle('hidden', Boolean(muted));
      mutedIcon.classList.toggle('hidden', !muted);
    } else {
      nativeMuteBtn.textContent = muted ? '🔇' : '🔊';
    }
    nativeMuteBtn.classList.toggle('is-muted', Boolean(muted));
  }

  function applyAudioMuteAndVolumeUi() {
    const effectivelyMuted = userAudioMuted || userAudioVolume === 0;
    syncMuteIconUi(effectivelyMuted);
    if (nativeVolumeBar) {
      const volVal = effectivelyMuted ? 0 : userAudioVolume;
      nativeVolumeBar.value = String(volVal);
      nativeVolumeBar.style.setProperty('--vol-pct', `${Math.round(volVal * 100)}%`);
    }
    if (compatSidecarAudioActive && compatSidecarAudio && !compatSidecarFallbackToNative) {
      
      if (!nativeVideo.muted) nativeVideo.muted = true;
      compatSidecarAudio.muted = effectivelyMuted;
      compatSidecarAudio.volume = userAudioVolume;
    } else {
      nativeVideo.muted = effectivelyMuted;
      nativeVideo.volume = userAudioVolume;
      if (compatSidecarAudio) {
        compatSidecarAudio.muted = true;
      }
    }
  }

  function stopCompatSidecarAudio() {
    compatSidecarSeekGen++;
    if (compatSidecarPostSeekTimer) {
      clearTimeout(compatSidecarPostSeekTimer);
      compatSidecarPostSeekTimer = null;
    }
    compatSidecarAudioActive = false;
    compatSidecarFileId = '';
    compatSidecarOffsetSec = 0;
    compatSidecarCurrentUrl = '';
    compatSidecarWaiting = false;
    compatSidecarWaitingSince = 0;
    compatSidecarRecoveryAttempts = 0;
    compatSidecarFallbackToNative = false;
    destroyCompatSidecarHls();
    if (compatSidecarAudio) {
      try {
        compatSidecarAudio.pause();
        compatSidecarAudio.removeAttribute('src');
        compatSidecarAudio.load();
      } catch (_) {}
    }
    applyAudioMuteAndVolumeUi();
  }

  function isLiveTranscodedSidecarStream() {
    return Boolean(
      !compatSidecarHls &&
        (compatSidecarCurrentUrl.includes('/audio-stream.m4a') ||
          (compatSidecarAudio && !Number.isFinite(compatSidecarAudio.duration)))
    );
  }

  function videoReadyForSidecar() {
    return !nativeVideo.paused && !nativeVideo.ended && !nativeVideo.seeking &&
      nativeVideo.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
  }

  function reloadLiveSidecarAtPosition(seekSec) {
    if (!compatSidecarAudio || !compatSidecarFileId) return;
    const clampedSec = Math.max(0, Math.floor(seekSec));
    compatSidecarOffsetSec = clampedSec;
    compatSidecarWaiting = false;
    compatSidecarWaitingSince = 0;
    compatSidecarLastHardSeekAt = Date.now();
    const dynUrl = `/api/videos/${encodeURIComponent(compatSidecarFileId)}/audio-stream.m4a?track=${compatSidecarTrackIdx}&start=${clampedSec}`;
    compatSidecarCurrentUrl = dynUrl;
    cineAudioTelemetry.hardSeeks++;
    cineAudioTelemetry.log('sidecar_live', 'reloadAtSeek', { seekSec: clampedSec });
    compatSidecarAudio.src = dynUrl;
    compatSidecarAudio.load();
    if (videoReadyForSidecar()) {
      compatSidecarAudio.play().catch(() => {});
    }
  }

  function schedulePostSeekAudioVerification(targetVideoTime, retryCount = 0) {
    if (compatSidecarPostSeekTimer) {
      clearTimeout(compatSidecarPostSeekTimer);
      compatSidecarPostSeekTimer = null;
    }
    const gen = ++compatSidecarSeekGen;
    compatSidecarPostSeekTimer = setTimeout(() => {
      if (gen !== compatSidecarSeekGen) return;
      if (!videoReadyForSidecar()) return;

      const vTime = Number(nativeVideo.currentTime || 0);
      const aTime = Number((compatSidecarAudio && compatSidecarAudio.currentTime) || 0);
      const effectiveAudioTime = compatSidecarOffsetSec + aTime;

      if (!compatSidecarAudioActive || compatSidecarFallbackToNative) {
        
        const nativeOk = !nativeVideo.paused && (userAudioMuted || !nativeVideo.muted);
        cineAudioTelemetry.recordSeekAudit({
          targetSec: Number(targetVideoTime.toFixed(2)),
          videoTime: Number(vTime.toFixed(2)),
          audioTime: Number(vTime.toFixed(2)),
          mode: compatSidecarFallbackToNative ? 'dual_native_aac_fallback' : 'native',
          recovered: false,
          ok: nativeOk
        });
        return;
      }

      const drift = Math.abs(vTime - effectiveAudioTime);
      const needsRecovery =
        compatSidecarAudio.paused ||
        compatSidecarAudio.readyState < 2 ||
        (Number.isFinite(drift) && drift > 1.25);

      if (!needsRecovery) {
        cineAudioTelemetry.recordSeekAudit({
          targetSec: Number(targetVideoTime.toFixed(2)),
          videoTime: Number(vTime.toFixed(2)),
          audioTime: Number(effectiveAudioTime.toFixed(2)),
          mode: compatSidecarHls ? 'sidecar_hls' : 'sidecar_m4a',
          recovered: retryCount > 0,
          ok: true
        });
        return;
      }

      if (retryCount >= 3) {
        cineAudioTelemetry.log('sidecar', 'postSeekRecoveryExhausted', {
          vTime: Number(vTime.toFixed(2)),
          aTime: Number(effectiveAudioTime.toFixed(2)),
          paused: compatSidecarAudio.paused,
          readyState: compatSidecarAudio.readyState
        });
        cineAudioTelemetry.recordSeekAudit({
          targetSec: Number(targetVideoTime.toFixed(2)),
          videoTime: Number(vTime.toFixed(2)),
          audioTime: Number(effectiveAudioTime.toFixed(2)),
          mode: compatSidecarHls ? 'sidecar_hls' : 'sidecar_m4a',
          recovered: false,
          ok: false
        });
        return;
      }

      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
      compatSidecarRecoveryAttempts++;
      cineAudioTelemetry.recoveries++;
      cineAudioTelemetry.log('sidecar', 'postSeekWatchdogRecover', {
        retryCount: retryCount + 1,
        vTime: Number(vTime.toFixed(2)),
        aTime: Number(effectiveAudioTime.toFixed(2)),
        paused: compatSidecarAudio.paused,
        readyState: compatSidecarAudio.readyState
      });

      const targetAudioTime = Math.max(0, vTime - compatSidecarOffsetSec);
      if (isLiveTranscodedSidecarStream() && drift > 2.5) {
        reloadLiveSidecarAtPosition(vTime);
      } else {
        try {
          if (compatSidecarHls) {
            if (retryCount === 1) {
              compatSidecarHls.recoverMediaError();
            }
            compatSidecarHls.startLoad(targetAudioTime);
          }
          if (compatSidecarAudio.readyState >= 1) {
            compatSidecarAudio.currentTime = targetAudioTime;
          }
          applyAudioMuteAndVolumeUi();
          compatSidecarAudio.play().catch(() => {});
        } catch (_) {}
      }

      schedulePostSeekAudioVerification(vTime, retryCount + 1);
    }, retryCount === 0 ? 1200 : 1500);
  }

  function syncCompatSidecarAudio(forceSeek = false) {
    if (!compatSidecarAudioActive || !compatSidecarAudio) return;

    const baseRate = nativeVideo.playbackRate || 1;
    const videoTime = nativeVideo.currentTime || 0;
    const targetAudioTime = Math.max(0, videoTime - compatSidecarOffsetSec);
    const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const isLiveStream = isLiveTranscodedSidecarStream();
    const maxDur = Number.isFinite(compatSidecarAudio.duration) ? compatSidecarAudio.duration : 0;

    const isDualWithNativeFallback = Boolean(currentDiagnostics && currentDiagnostics.isEbmlRemappableDual);
    if (!compatSidecarHls && !isLiveStream && maxDur > 5) {
      if (targetAudioTime >= maxDur - 0.5) {
        if (isLocalhost) {
          if (Date.now() - compatSidecarLastHardSeekAt > 800) {
            reloadLiveSidecarAtPosition(videoTime);
          }
          return;
        }
        if (isDualWithNativeFallback) {
          if (!compatSidecarFallbackToNative) {
            compatSidecarFallbackToNative = true;
            cineAudioTelemetry.log('sidecar', 'fallback_native_aac', {
              videoTime: Number(videoTime.toFixed(2)),
              maxDur: Number(maxDur.toFixed(2))
            });
          }
          if (!compatSidecarAudio.paused) {
            try {
              compatSidecarAudio.pause();
            } catch (_) {}
          }
          applyAudioMuteAndVolumeUi();
          return;
        }
        if (!compatSidecarAudio.paused) compatSidecarAudio.pause();
        applyAudioMuteAndVolumeUi();
        return;
      } else if (compatSidecarFallbackToNative && targetAudioTime < maxDur - 1.0) {
        
        compatSidecarFallbackToNative = false;
        cineAudioTelemetry.log('sidecar', 'restore_sidecar_from_native', {
          videoTime: Number(videoTime.toFixed(2))
        });
      }
    }

    applyAudioMuteAndVolumeUi();

    if (!videoReadyForSidecar()) {
      compatSidecarAudio.playbackRate = baseRate;
      if (!compatSidecarAudio.paused) {
        try {
          compatSidecarAudio.pause();
        } catch (_) {}
      }
      if (forceSeek && Number.isFinite(targetAudioTime) && !isLiveStream) {
        const limitDur = Number.isFinite(compatSidecarAudio.duration) ? compatSidecarAudio.duration : Infinity;
        if (targetAudioTime < limitDur) {
          try {
            if (compatSidecarAudio.readyState >= 1) {
              compatSidecarAudio.currentTime = targetAudioTime;
            }
            if (compatSidecarHls && compatSidecarAudio.readyState < 3) {
              compatSidecarHls.startLoad(targetAudioTime);
            }
            compatSidecarLastHardSeekAt = Date.now();
          } catch (_) {}
        }
      }
      return;
    }

    if (isLiveStream) {
      const audioTime = compatSidecarAudio.currentTime || 0;
      const liveDrift = Math.abs(targetAudioTime - audioTime);
      const now = Date.now();
      if ((forceSeek && liveDrift > 1.5 && now - compatSidecarLastHardSeekAt > 600) || (liveDrift > 3.5 && now - compatSidecarLastHardSeekAt > 1800)) {
        reloadLiveSidecarAtPosition(videoTime);
        return;
      }
      if (compatSidecarAudio.paused) {
        compatSidecarAudio.play().catch(() => {});
      }
      return;
    }

    if (compatSidecarWaiting && (compatSidecarAudio.readyState >= 2 || Date.now() - compatSidecarWaitingSince > 1500)) {
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
    }

    const skipDriftCorrection = !forceSeek && compatSidecarWaiting;

    if (!skipDriftCorrection && compatSidecarAudio.readyState >= 1) {
      const audioTime = compatSidecarAudio.currentTime || 0;
      const drift = targetAudioTime - audioTime; 
      const absDrift = Math.abs(drift);
      const now = Date.now();

      if (forceSeek || (absDrift > 0.5 && now - compatSidecarLastHardSeekAt > 1200)) {
        try {
          compatSidecarAudio.playbackRate = baseRate;
          compatSidecarAudio.currentTime = targetAudioTime;
          
          if (compatSidecarHls && compatSidecarAudio.readyState < 3) {
            compatSidecarHls.startLoad(targetAudioTime);
          }
          compatSidecarLastHardSeekAt = now;
          cineAudioTelemetry.hardSeeks++;
          cineAudioTelemetry.log('sidecar', 'hardSeek', { drift: Number(drift.toFixed(3)), forceSeek });
        } catch (_) {}
      } else if (absDrift > 0.12) {
        
        const nudge = drift > 0 ? 1.02 : 0.98;
        compatSidecarAudio.playbackRate = Number((baseRate * nudge).toFixed(3));
      } else if (compatSidecarAudio.playbackRate !== baseRate) {
        compatSidecarAudio.playbackRate = baseRate;
      }
    } else if (forceSeek && compatSidecarHls) {
      try {
        compatSidecarHls.startLoad(targetAudioTime);
      } catch (_) {}
    }

    if (compatSidecarAudio.paused) {
      compatSidecarAudio.play().catch(() => {});
    }
  }

  function loadSidecarAudioSource(targetUrl) {
    if (!compatSidecarAudio || !targetUrl) return;
    if (compatSidecarCurrentUrl === targetUrl) return;

    destroyCompatSidecarHls();
    compatSidecarCurrentUrl = targetUrl;
    compatSidecarWaiting = false;
    compatSidecarWaitingSince = 0;
    compatSidecarRecoveryAttempts = 0;
    compatSidecarFallbackToNative = false;

    const isHls = targetUrl.includes('.m3u8');
    if (isHls && window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        backBufferLength: 60,
        startPosition: Math.max(0, nativeVideo.currentTime || 0)
      });
      compatSidecarHls = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(compatSidecarAudio);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        cineAudioTelemetry.log('sidecar_hls', 'manifest_parsed', { targetUrl });
        syncCompatSidecarAudio(true);
      });
      hls.on(window.Hls.Events.ERROR, (_ev, data) => {
        cineAudioTelemetry.log('sidecar_hls', 'error', { type: data.type, details: data.details, fatal: data.fatal });
        if (!data || !data.fatal) return;
        if (compatSidecarRecoveryAttempts >= 3) return;
        compatSidecarRecoveryAttempts++;
        cineAudioTelemetry.recoveries++;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad(Math.max(0, nativeVideo.currentTime || 0));
        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        }
      });
    } else {
      compatSidecarAudio.src = targetUrl;
      compatSidecarAudio.load();
    }
  }

  if (compatSidecarAudio) {
    compatSidecarAudio.addEventListener('waiting', () => {
      compatSidecarWaiting = true;
      compatSidecarWaitingSince = Date.now();
      cineAudioTelemetry.log('sidecar', 'waiting');
    });
    compatSidecarAudio.addEventListener('stalled', () => {
      cineAudioTelemetry.log('sidecar', 'stalled');
      if (compatSidecarHls && compatSidecarRecoveryAttempts < 3) {
        compatSidecarRecoveryAttempts++;
        cineAudioTelemetry.recoveries++;
        try {
          compatSidecarHls.startLoad(Math.max(0, nativeVideo.currentTime || 0));
        } catch (_) {}
      }
    });
    const resumeSidecarIfVideoPlaying = () => {
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
      if (compatSidecarAudioActive && !compatSidecarFallbackToNative && videoReadyForSidecar() && compatSidecarAudio.paused) {
        compatSidecarAudio.play().catch(() => {});
      }
    };
    compatSidecarAudio.addEventListener('loadeddata', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('canplay', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('canplaythrough', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('seeked', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('playing', () => {
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
      cineAudioTelemetry.log('sidecar', 'playing');
    });
    compatSidecarAudio.addEventListener('error', () => {
      const code = compatSidecarAudio.error ? compatSidecarAudio.error.code : 0;
      cineAudioTelemetry.log('sidecar', 'error', { code });
    });
  }

  function normalizeAudioLangCode(lang = '', labelOrTitle = '') {
    const raw = String(lang || '').trim().toLowerCase().replace(/_/g, '-');
    const text = String(labelOrTitle || '').toLowerCase();

    if (raw === 'pt-br' || raw === 'pob' || raw === 'pt-brasil') return 'pt-BR';
    if (raw === 'pt' || raw === 'por') {
      if (/\b(pt-br|ptbr|brasil|brazil)\b/i.test(text)) return 'pt-BR';
      return 'pt';
    }
    if (raw === 'pt-pt') return 'pt-PT';
    if (raw === 'en' || raw === 'eng' || raw === 'en-us' || raw === 'en-gb') return 'en';
    if (raw === 'es' || raw === 'spa') return 'es';
    if (raw === 'ja' || raw === 'jpn') return 'ja';

    if (!raw || raw === 'und' || raw === 'unknown') {
      return 'und';
    }
    return raw;
  }

  function selectPreferredAudioTrackIndex(diagOrTracks = [], options = {}) {
    const isDiagObj = diagOrTracks && !Array.isArray(diagOrTracks) && typeof diagOrTracks === 'object';
    const tracks = isDiagObj
      ? (Array.isArray(diagOrTracks.audioTracks) ? diagOrTracks.audioTracks : [])
      : (Array.isArray(diagOrTracks) ? diagOrTracks : []);
    if (tracks.length === 0) return 0;

    const { savedTrackIndex = null, savedLanguage = null, preferredLang = 'pt-BR' } = options || {};

    if (
      savedTrackIndex !== null &&
      savedTrackIndex !== undefined &&
      Number.isInteger(Number(savedTrackIndex))
    ) {
      const idxNum = Number(savedTrackIndex);
      const matched = tracks.findIndex((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === idxNum);
      if (matched >= 0) {
        const cand = tracks[matched];
        const candLang = normalizeAudioLangCode(cand.language || cand.lang || '', cand.languageLabel || '');
        if (!savedLanguage || savedLanguage === 'und' || candLang === savedLanguage) {
          return Number.isInteger(cand.trackIndex) ? cand.trackIndex : matched;
        }
      }
    }

    if (isDiagObj && diagOrTracks.audioSelection && diagOrTracks.audioSelection.version === 1) {
      const backendPref = diagOrTracks.audioSelection.preferredAudioTrackIndex;
      if (Number.isInteger(backendPref) && tracks.some((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === backendPref)) {
        return backendPref;
      }
    }

    const normalized = tracks.map((t, idx) => {
      const ordinal = Number.isInteger(t.trackIndex) ? t.trackIndex : idx;
      const labelText = `${t.languageLabel || ''} ${t.rawTitle || ''} ${t.title || ''} ${t.label || ''}`;
      const deliveryMode = t.delivery && t.delivery.mode;
      const confidence = String(t.languageConfidence || t.languageEvidence || '').toLowerCase();
      return {
        ordinal,
        lang: normalizeAudioLangCode(t.language || t.lang || '', labelText),
        highConfidence: confidence === 'tag' || confidence === 'title' || confidence === 'confirmed',
        supported:
          deliveryMode === 'sidecar' ||
          deliveryMode === 'remux' ||
          (deliveryMode !== 'unavailable' && (t.browserSupported !== false || Boolean(t.sidecarAudioUrl || t.sidecarAudioHlsUrl || t.streamUrl)))
      };
    });

    const ptBrConfident = normalized.find((t) => t.lang === 'pt-BR' && t.highConfidence && t.supported);
    if (ptBrConfident) return ptBrConfident.ordinal;

    const catalogDefault = isDiagObj && Number.isInteger(Number(diagOrTracks.defaultAudioTrack))
      ? Number(diagOrTracks.defaultAudioTrack)
      : Number.isInteger(Number(options.defaultAudioTrack))
      ? Number(options.defaultAudioTrack)
      : null;
    if (catalogDefault !== null) {
      const defMatch = normalized.find((t) => t.ordinal === catalogDefault && t.supported);
      if (defMatch) return defMatch.ordinal;
    }

    const targetPref = normalizeAudioLangCode(preferredLang, '');
    if (targetPref && targetPref !== 'und') {
      const exactPref = normalized.find((t) => t.lang === targetPref && t.supported) || normalized.find((t) => t.lang === targetPref);
      if (exactPref) return exactPref.ordinal;
    }

    const ptBr = normalized.find((t) => t.lang === 'pt-BR' && t.supported) || normalized.find((t) => t.lang === 'pt-BR');
    if (ptBr) return ptBr.ordinal;

    const ptGeneric = normalized.find((t) => t.lang === 'pt' && t.supported) || normalized.find((t) => t.lang === 'pt');
    if (ptGeneric) return ptGeneric.ordinal;

    const firstSupported = normalized.find((t) => t.supported);
    return firstSupported ? firstSupported.ordinal : normalized[0].ordinal;
  }

  function formatAudioTrackDisplayLabel(track = {}, idx = 0) {
    const rawLang = String(track.language || track.lang || '').toLowerCase();
    const confidence = String(track.languageConfidence || track.languageEvidence || '').toLowerCase();
    const codec = (track.codec || 'AAC').toUpperCase();
    if (rawLang === 'und' || !rawLang || confidence === 'unknown') {
      return `🌐 Faixa ${idx + 1} (${codec}) — idioma não identificado`;
    }
    const resolvedLang = normalizeAudioLangCode(
      rawLang,
      `${track.languageLabel || ''} ${track.rawTitle || ''} ${track.title || ''}`
    );
    if (track.label && resolvedLang !== 'und') {
      return track.label;
    }
    const langLabels = {
      'pt-BR': '🇧🇷 Português (Brasil)',
      pt: '🇧🇷 Português',
      'pt-PT': '🇵🇹 Português (Portugal)',
      en: '🇺🇸 Inglês',
      es: '🇪🇸 Espanhol',
      ja: '🇯🇵 Japonês',
      und: `🌐 Faixa ${idx + 1} (${codec}) — idioma não identificado`
    };
    const baseLabel = langLabels[resolvedLang] || track.languageLabel || `🌐 ${resolvedLang.toUpperCase()}`;
    if (resolvedLang === 'und') return baseLabel;
    const suffix = track.browserSupported === false ? ` • ${codec} → AAC-LC Estéreo` : ` • ${codec}`;
    return `${baseLabel}${suffix}`;
  }

  function getSavedAudioTrackForMovie(fileId) {
    if (!fileId) return null;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_audio_pref_by_movie') || '{}');
      const entry = map[fileId];
      if (entry === undefined || entry === null) return null;
      if (typeof entry === 'object') return entry;
      return { trackIndex: Number(entry), language: null };
    } catch (_) {
      return null;
    }
  }

  function saveAudioTrackForMovie(fileId, trackIdx, trackObj) {
    if (!fileId) return;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_audio_pref_by_movie') || '{}');
      const lang = trackObj
        ? normalizeAudioLangCode(trackObj.language || '', `${trackObj.languageLabel || ''} ${trackObj.rawTitle || ''}`)
        : null;
      map[fileId] = { trackIndex: Number(trackIdx), language: lang };
      localStorage.setItem('cine_pompeia_audio_pref_by_movie', JSON.stringify(map));
      if (lang && lang !== 'und') {
        localStorage.setItem('cine_pompeia_audio_pref_lang', lang);
      }
    } catch (_) {}
  }

  function getPreferredAudioLang() {
    try {
      return localStorage.getItem('cine_pompeia_audio_pref_lang') || 'pt-BR';
    } catch (_) {
      return 'pt-BR';
    }
  }

  function applyNativeAudioTrackSelection(targetIdx, diag) {
    if (!nativeVideo || !nativeVideo.audioTracks || nativeVideo.audioTracks.length <= 1) return false;
    const tracksList = diag && Array.isArray(diag.audioTracks) ? diag.audioTracks : [];
    const trackMeta = tracksList.find((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === targetIdx) || tracksList[targetIdx];
    const targetLang = trackMeta
      ? normalizeAudioLangCode(trackMeta.language || '', `${trackMeta.languageLabel || ''} ${trackMeta.rawTitle || ''} ${trackMeta.title || ''}`)
      : '';

    if (!targetLang || targetLang === 'und') return false;

    let matchedNativeIdx = -1;
    for (let i = 0; i < nativeVideo.audioTracks.length; i += 1) {
      const nLang = normalizeAudioLangCode(nativeVideo.audioTracks[i].language || '', nativeVideo.audioTracks[i].label || '');
      if (nLang === targetLang) {
        matchedNativeIdx = i;
        break;
      }
    }
    if (matchedNativeIdx === -1 && targetLang === 'pt-BR') {
      for (let i = 0; i < nativeVideo.audioTracks.length; i += 1) {
        const nLang = normalizeAudioLangCode(nativeVideo.audioTracks[i].language || '', nativeVideo.audioTracks[i].label || '');
        if (nLang === 'pt') {
          matchedNativeIdx = i;
          break;
        }
      }
    }
    if (matchedNativeIdx >= 0) {
      for (let i = 0; i < nativeVideo.audioTracks.length; i += 1) {
        nativeVideo.audioTracks[i].enabled = i === matchedNativeIdx;
      }
      return true;
    }
    return false;
  }

  function attachCompatSidecarAudio(fileId, trackIdx = 0, diag = null) {
    if (!compatSidecarAudio || !fileId) return false;
    const isTrack0 = trackIdx === 0;
    const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const tracksList = diag && Array.isArray(diag.audioTracks) ? diag.audioTracks : [];
    const selectedMeta = tracksList.find((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === trackIdx) || tracksList[trackIdx];
    const delivery = selectedMeta && selectedMeta.delivery ? selectedMeta.delivery : null;

    let targetUrl = null;
    if (delivery && delivery.mode === 'sidecar' && delivery.url) {
      targetUrl = delivery.url;
    } else if (delivery && delivery.mode === 'remux' && delivery.url && isLocalhost) {
      targetUrl = delivery.url;
    } else {
      const trackSpecificHls = selectedMeta && selectedMeta.sidecarAudioHlsUrl ? selectedMeta.sidecarAudioHlsUrl : null;
      const trackSpecificM4a = selectedMeta && selectedMeta.sidecarAudioUrl ? selectedMeta.sidecarAudioUrl : null;
      const legacyUrl = diag && diag.legacyAudioDelivery && diag.legacyAudioDelivery.url ? diag.legacyAudioDelivery.url : null;
      const hasFullHls = Boolean(trackSpecificHls || (isTrack0 && (legacyUrl || (diag && diag.sidecarAudioHlsUrl))));
      const hasCompleteStaticM4a = Boolean(trackSpecificM4a || (isTrack0 && diag && diag.hasSidecarAudio0 && diag.sidecarAudioComplete !== false));
      const hasAnyStaticM4a = Boolean(trackSpecificM4a || (isTrack0 && diag && diag.hasSidecarAudio0));

      if (hasFullHls) {
        targetUrl = trackSpecificHls || legacyUrl || diag.sidecarAudioHlsUrl;
      } else if (isLocalhost && !hasCompleteStaticM4a) {
        targetUrl = `/api/videos/${encodeURIComponent(fileId)}/audio-stream.m4a?track=${trackIdx}`;
      } else if (hasAnyStaticM4a) {
        targetUrl = trackSpecificM4a || diag.sidecarAudioUrl || `/media_cache/${encodeURIComponent(fileId)}/audio_0.m4a`;
      } else if (isLocalhost) {
        targetUrl = `/api/videos/${encodeURIComponent(fileId)}/audio-stream.m4a?track=${trackIdx}`;
      } else if (legacyUrl && selectedMeta && selectedMeta.browserSupported === false) {
        targetUrl = legacyUrl;
      }
    }

    if (!targetUrl) {
      showAudioDiagBanner(
        '⚠️ Esta faixa não possui sidecar HLS verificado em produção e este navegador não expõe troca nativa de faixas neste container.'
      );
      return false;
    }

    compatSidecarAudioActive = false;
    compatSidecarFileId = fileId;
    compatSidecarTrackIdx = trackIdx;
    compatSidecarOffsetSec = 0;

    const confirmSidecarReady = () => {
      if (compatSidecarCurrentUrl !== targetUrl) return;
      compatSidecarAudioActive = true;
      compatSidecarFallbackToNative = false;
      syncCompatSidecarAudio(true);
      if (syncModeIndicator) {
        updateSyncStatusUi(measureRealDriftSec());
      }
    };

    const restoreNativeOnSidecarFail = () => {
      if (compatSidecarCurrentUrl !== targetUrl) return;
      compatSidecarAudioActive = false;
      compatSidecarFallbackToNative = true;
      applyAudioMuteAndVolumeUi();
      showAudioDiagBanner('⚠️ Falha ao carregar faixa sidecar; mantendo áudio nativo do player.');
    };

    compatSidecarAudio.addEventListener('canplay', confirmSidecarReady, { once: true });
    compatSidecarAudio.addEventListener('error', restoreNativeOnSidecarFail, { once: true });

    loadSidecarAudioSource(targetUrl);
    return true;
  }

  function getEffectiveDuration() {
    if (nativeVideo.duration && Number.isFinite(nativeVideo.duration) && nativeVideo.duration > 0) {
      return nativeVideo.duration;
    }
    if (currentDiagnostics && Number(currentDiagnostics.duration) > 0) {
      return Number(currentDiagnostics.duration);
    }
    if (roomState && roomState.media && Number(roomState.media.duration) > 0) {
      return Number(roomState.media.duration);
    }
    return 0;
  }

  function updatePosterPlaceholderOverlay(show, subtitleText = '') {
    if (!playerPosterOverlay) return;
    if (!show) {
      playerPosterOverlay.classList.add('hidden');
      return;
    }
    const media = roomState && roomState.media ? roomState.media : null;
    if (playerPosterBackdrop && media) {
      const bg = media.backdrop || media.poster || '';
      playerPosterBackdrop.style.backgroundImage = bg ? `url('${bg}')` : 'none';
    }
    if (playerPosterTitle) {
      playerPosterTitle.textContent = media && media.title ? media.title : 'Preparando sessão...';
    }
    if (playerPosterSubtitle && subtitleText) {
      playerPosterSubtitle.textContent = subtitleText.replace(/^⏳\s*/, '');
    }
    playerPosterOverlay.classList.remove('hidden');
  }

  function setPlayerState(nextState, message = '') {
    playerState = nextState;
    if (cineNativePlayerContainer) {
      cineNativePlayerContainer.dataset.playerState = nextState;
    }

    if (nextState === 'loading' || nextState === 'processing') {
      const badgeLabel =
        message ||
        (nextState === 'processing'
          ? '⏳ Preparando áudio compatível AAC-LC...'
          : '⏳ Carregando vídeo...');
      if (nativeLoadingBadge) {
        nativeLoadingBadge.textContent = badgeLabel;
        nativeLoadingBadge.classList.remove('hidden');
      }
      if (nativeErrorBanner) nativeErrorBanner.classList.add('hidden');
      const noFrameReadyYet = nativeVideo.readyState < 2 && (nativeVideo.currentTime || 0) < 0.2;
      updatePosterPlaceholderOverlay(noFrameReadyYet, badgeLabel);
      return;
    }

    if (nextState === 'buffering' || nextState === 'seeking') {
      const badgeLabel =
        message || (nextState === 'seeking' ? '⏳ Buscando cena...' : '⏳ Buffering...');
      if (nativeLoadingBadge) {
        nativeLoadingBadge.textContent = badgeLabel;
        nativeLoadingBadge.classList.remove('hidden');
      }
      updatePosterPlaceholderOverlay(false);
      return;
    }

    if (nextState === 'error') {
      if (nativeLoadingBadge) nativeLoadingBadge.classList.add('hidden');
      updatePosterPlaceholderOverlay(false);
      if (nativeErrorBanner) {
        if (nativeErrorText) {
          nativeErrorText.textContent =
            message || 'Não foi possível reproduzir este vídeo no Player Personalizado.';
        } else {
          nativeErrorBanner.textContent =
            message || 'Não foi possível reproduzir este vídeo no Player Personalizado.';
        }
        nativeErrorBanner.classList.remove('hidden');
      }
      return;
    }

    if (nativeLoadingBadge) nativeLoadingBadge.classList.add('hidden');
    if (nativeErrorBanner) nativeErrorBanner.classList.add('hidden');
    updatePosterPlaceholderOverlay(false);
  }

  function setNativeLoading(isLoading, label = '⏳ Carregando vídeo...') {
    if (isLoading) {
      const targetState = label.includes('Preparando') ? 'processing' : label.includes('Buffering') ? 'buffering' : 'loading';
      setPlayerState(targetState, label);
    } else if (playerState === 'loading' || playerState === 'buffering' || playerState === 'processing' || playerState === 'seeking') {
      setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
    }
  }

  function setNativeError(message) {
    if (!message) {
      if (nativeErrorBanner) nativeErrorBanner.classList.add('hidden');
      if (playerState === 'error') {
        setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
      }
    } else {
      setPlayerState('error', message);
    }
  }

  if (nativeErrorRetryBtn) {
    nativeErrorRetryBtn.addEventListener('click', () => {
      if (!roomState || !roomState.media) return;
      lastLoadedMediaSignature = '';
      activeCustomStreamUrl = '';
      updatePlayerMedia(roomState.media, roomState.playback);
    });
  }

  function hideAudioDiagBanner() {
    if (nativeAudioDiagBanner) nativeAudioDiagBanner.classList.add('hidden');
  }

  let activeMediaFallbackUrls = [];
  let activeMediaFallbackIndex = 0;
  let stalledRecoveryCount = 0;
  let lastStallEventMs = 0;

  function showPlaybackRecoveryBanner(reasonText) {
    const hasAltTracks = Boolean(
      currentDiagnostics &&
        Array.isArray(currentDiagnostics.audioTracks) &&
        currentDiagnostics.audioTracks.length > 1
    );
    const altTrackBtnHtml = hasAltTracks
      ? ' <button type="button" class="btn-secondary btn-xs" data-recovery-action="next-track" style="margin-left:8px;">Tentar outra faixa</button>'
      : '';
    const reloadBtnHtml =
      ' <button type="button" class="btn-secondary btn-xs" data-recovery-action="reload" style="margin-left:6px;">Recarregar</button>';
    showAudioDiagBanner(
      `⚠️ ${escapeHtml(reasonText)}${altTrackBtnHtml}${reloadBtnHtml}`,
      false
    );
    if (nativeAudioDiagDesc) {
      const nextTrackBtn = nativeAudioDiagDesc.querySelector('[data-recovery-action="next-track"]');
      if (nextTrackBtn) {
        nextTrackBtn.addEventListener('click', () => {
          const tracks = (currentDiagnostics && currentDiagnostics.audioTracks) || [];
          if (tracks.length > 1 && roomState && roomState.media) {
            const nextIdx = (activeAudioTrackIndex + 1) % tracks.length;
            const fId =
              roomState.media.driveFileId ||
              extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl);
            if (fId) {
              activeAudioTrackIndex = nextIdx;
              saveAudioTrackForMovie(fId, nextIdx, tracks[nextIdx]);
              activateCompatibleCustomAudio(fId, nextIdx, true);
              renderAudioTrackOptions(currentDiagnostics, fId);
            }
          }
        });
      }
      const reloadBtn = nativeAudioDiagDesc.querySelector('[data-recovery-action="reload"]');
      if (reloadBtn) {
        reloadBtn.addEventListener('click', () => {
          hideAudioDiagBanner();
          stalledRecoveryCount = 0;
          if (roomState && roomState.media) {
            lastLoadedMediaSignature = '';
            activeCustomStreamUrl = '';
            updatePlayerMedia(roomState.media, roomState.playback);
          }
        });
      }
    }
  }

  function showAudioDiagBanner(messageHtml, showFallbackBtn = true) {
    if (!nativeAudioDiagBanner || !nativeAudioDiagDesc) return;
    nativeAudioDiagDesc.innerHTML = messageHtml;
    if (switchCompatibleAudioBtn) {
      switchCompatibleAudioBtn.classList.toggle('hidden', !showFallbackBtn);
    }
    nativeAudioDiagBanner.classList.remove('hidden');
  }

  if (dismissAudioDiagBtn) {
    dismissAudioDiagBtn.addEventListener('click', hideAudioDiagBanner);
  }

  function waitMediaEventOnce(el, eventName, abortToken, timeoutMs = 14000) {
    return new Promise((resolve) => {
      if (abortToken !== activeLoadSeq) {
        resolve(false);
        return;
      }
      if (eventName === 'loadedmetadata' && el.readyState >= 1) {
        resolve(true);
        return;
      }
      if (eventName === 'canplay' && el.readyState >= 3 && !el.seeking) {
        resolve(true);
        return;
      }
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        el.removeEventListener(eventName, onEvt);
        el.removeEventListener('error', onErr);
        resolve(ok && abortToken === activeLoadSeq);
      };
      const onEvt = () => finish(true);
      const onErr = () => finish(false);
      const t = setTimeout(() => finish(false), timeoutMs);
      el.addEventListener(eventName, onEvt, { once: true });
      el.addEventListener('error', onErr, { once: true });
    });
  }

  async function seekAndWaitReady(targetSec, abortToken, { forceSeek = false } = {}) {
    if (abortToken !== activeLoadSeq || nativeVideo.readyState < 1) return false;
    const dur = getEffectiveDuration();
    const clampedTarget =
      dur > 1 ? Math.min(Math.max(0, targetSec), Math.max(0, dur - 0.25)) : Math.max(0, targetSec);
    if (!forceSeek && Math.abs((nativeVideo.currentTime || 0) - clampedTarget) < SYNC_DRIFT_DEADBAND_SEC) {
      if (nativeVideo.readyState < 3) {
        await waitMediaEventOnce(nativeVideo, 'canplay', abortToken, 10000);
      }
      return abortToken === activeLoadSeq;
    }
    isApplyingRemoteSync = true;
    try {
      nativeVideo.currentTime = clampedTarget;
    } catch (_) {
      isApplyingRemoteSync = false;
      return false;
    }
    await waitMediaEventOnce(nativeVideo, 'seeked', abortToken, 10000);
    if (abortToken !== activeLoadSeq) {
      isApplyingRemoteSync = false;
      return false;
    }
    if (nativeVideo.readyState < 3) {
      await waitMediaEventOnce(nativeVideo, 'canplay', abortToken, 10000);
    }
    setTimeout(() => {
      isApplyingRemoteSync = false;
    }, 120);
    return abortToken === activeLoadSeq;
  }

  let waitingForUserAutoplayGesture = false;

  function hideJoinSessionAutoplayOverlay() {
    waitingForUserAutoplayGesture = false;
    if (joinSessionAutoplayOverlay) {
      joinSessionAutoplayOverlay.classList.add('hidden');
    }
  }

  function showJoinSessionAutoplayOverlay() {
    waitingForUserAutoplayGesture = true;
    if (joinSessionAutoplayOverlay) {
      joinSessionAutoplayOverlay.classList.remove('hidden');
    }
  }

  function attemptSynchronizedVideoPlay() {
    if (waitingForUserAutoplayGesture) return;
    if (nativeVideo.paused && roomState && !amIHost(roomState)) alignAfterPlaybackStarts = true;
    hideJoinSessionAutoplayOverlay();
    const p = nativeVideo.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        showJoinSessionAutoplayOverlay();
        nativeVideo.muted = true;
        syncMuteIconUi(true);
        nativeVideo
          .play()
          .then(() => {
            showUnmuteSyncBanner();
          })
          .catch(() => {});
      });
    }
  }

  if (joinSessionPlayBtn) {
    joinSessionPlayBtn.addEventListener('click', async () => {
      hideJoinSessionAutoplayOverlay();
      const unmuteBanner = document.getElementById('unmuteSyncBanner');
      if (unmuteBanner) unmuteBanner.remove();
      userAudioMuted = false;
      if (userAudioVolume === 0) userAudioVolume = 1;
      applyAudioMuteAndVolumeUi();
      const pb = roomState && roomState.playback;
      if (pb && nativeVideo.readyState >= 1) {
        const expected = computeExpectedMediaTime(pb);
        if (Math.abs((nativeVideo.currentTime || 0) - expected) > ROOM_DRIFT_TOLERANCE_SEC) {
          isApplyingRemoteSync = true;
          try {
            nativeVideo.currentTime = expected;
          } catch (_) {}
          setTimeout(() => {
            isApplyingRemoteSync = false;
          }, 150);
        }
      }
      try {
        await nativeVideo.play();
        syncCompatSidecarAudio(false);
      } catch (_) {}
    });
  }

  function clearLoadWatchdogTimer() {
    if (loadWatchdogTimer) {
      clearTimeout(loadWatchdogTimer);
      loadWatchdogTimer = null;
    }
  }

  function armFifteenSecondLoadWatchdog(loadToken) {
    clearLoadWatchdogTimer();
    loadWatchdogTimer = setTimeout(() => {
      if (loadToken !== activeLoadSeq) return;
      if (nativeVideo.readyState >= 3 && !nativeVideo.error) return;
      if (activeMediaFallbackIndex + 1 < activeMediaFallbackUrls.length) {
        activeMediaFallbackIndex += 1;
        const nextUrl = activeMediaFallbackUrls[activeMediaFallbackIndex];
        if (nextUrl && nextUrl !== activeCustomStreamUrl) {
          loadUrlIntoCustomPlayer(
            nextUrl,
            roomState ? roomState.playback : { status: 'paused', currentTime: 0, playbackRate: 1 },
            false
          );
          return;
        }
      }
      isLoadSequenceActive = false;
      setPlayerState(
        'error',
        'O carregamento do filme demorou mais de 15 segundos. Tente novamente ou sincronize com o Anfitrião.'
      );
    }, 15000);
  }

  // Cada requisição ao Drive espera ~1-1,5 s antes do primeiro byte. Com blocos de 8 MB o navegador só
  // mantinha ~30 s de filme à frente e qualquer atraso do Drive virava travada. Blocos de 32 MB deixam
  // minutos de buffer com 4x menos esperas. A prévia de cena continua com blocos pequenos (?chunkMB=4).
  const MAIN_PLAYER_STREAM_CHUNK_MB = 32;

  function withMainPlayerStreamChunk(url) {
    if (!url || typeof url !== 'string') return url;
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.origin !== window.location.origin) return url;
      if (!/^\/api\/(videos\/[a-zA-Z0-9_-]+\/stream|gdrive\/stream\/[a-zA-Z0-9_-]+)$/.test(parsed.pathname)) return url;
      if (parsed.searchParams.has('chunkMB')) return url;
      parsed.searchParams.set('chunkMB', String(MAIN_PLAYER_STREAM_CHUNK_MB));
      return `${parsed.pathname}${parsed.search}`;
    } catch (_) {
      return url;
    }
  }

  function loadUrlIntoCustomPlayer(url, playbackState, preserveCurrentTime = false) {
    if (!url) return;
    const prevCustomStreamUrl = activeCustomStreamUrl;
    activeCustomStreamUrl = url;
    if (prevCustomStreamUrl && prevCustomStreamUrl !== url && typeof resetSeekPreviewCaptureState === 'function') {
      resetSeekPreviewCaptureState();
    }
    const loadToken = ++activeLoadSeq;
    isLoadSequenceActive = true;
    hideJoinSessionAutoplayOverlay();

    const getActiveTargetPlayback = () => {
      if (preserveCurrentTime) {
        return {
          status: !nativeVideo.paused ? 'playing' : 'paused',
          currentTime: nativeVideo.currentTime || 0,
          playbackRate: nativeVideo.playbackRate || 1,
          serverTimestamp: nowServer()
        };
      }
      return (roomState && roomState.playback) || playbackState || { status: 'paused', currentTime: 0, playbackRate: 1 };
    };

    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch (_) {}
      hlsInstance = null;
    }

    updatePosterPlaceholderOverlay(true, '⏳ Sincronizando filme e posição da sala...');
    armFifteenSecondLoadWatchdog(loadToken);

    const finalizeSynchronizedLoad = async () => {
      if (loadToken !== activeLoadSeq) return;
      const metaOk = await waitMediaEventOnce(nativeVideo, 'loadedmetadata', loadToken, 14000);
      if (!metaOk || loadToken !== activeLoadSeq) return;

      const pb1 = getActiveTargetPlayback();
      const targetRate = Number(pb1 && pb1.playbackRate) > 0 ? Number(pb1.playbackRate) : 1;
      isApplyingRemoteSync = true;
      nativeVideo.playbackRate = targetRate;

      const expected1 = computeExpectedMediaTime(pb1);
      // Entrada tardia com a sala rodando: pula direto para o seek antecipado (sem perseguir o relógio).
      const goPredictive = !preserveCurrentTime && roomUsesReadyBarrier() && pb1 && pb1.status === 'playing' &&
        !pb1.hold && !pb1.isBuffering && !isScheduledStart(pb1) && !amIHost(roomState);
      if (goPredictive) {
        // nada: predictiveAlignAndPlay faz o seek no final
      } else if (expected1 > 0.05) {
        await seekAndWaitReady(expected1, loadToken, { forceSeek: true });
      } else if (nativeVideo.readyState < 3) {
        await waitMediaEventOnce(nativeVideo, 'canplay', loadToken, 12000);
      }
      if (loadToken !== activeLoadSeq) return;

      const pb2 = getActiveTargetPlayback();
      const expected2 = computeExpectedMediaTime(pb2);
      const predictiveLater = !preserveCurrentTime && roomUsesReadyBarrier() && pb2 && pb2.status === 'playing' &&
        !pb2.hold && !pb2.isBuffering && !amIHost(roomState);
      if (!predictiveLater && Math.abs((nativeVideo.currentTime || 0) - expected2) >= SYNC_DRIFT_DEADBAND_SEC) {
        await seekAndWaitReady(expected2, loadToken, { forceSeek: true });
      }
      if (nativeVideo.readyState < 2 && !goPredictive) {
        await waitMediaEventOnce(nativeVideo, 'loadeddata', loadToken, 5000);
      }
      if (loadToken !== activeLoadSeq) return;

      clearLoadWatchdogTimer();
      isLoadSequenceActive = false;
      setNativeLoading(false);
      setNativeError('');
      updatePosterPlaceholderOverlay(false);

      if (nativeVideo.volume === 0 && !userAudioMuted) {
        nativeVideo.volume = 1;
        if (nativeVolumeBar) nativeVolumeBar.value = '1';
      }

      const finalPb = getActiveTargetPlayback();
      if (!preserveCurrentTime && roomUsesReadyBarrier() && finalPb && (finalPb.hold || isScheduledStart(finalPb))) {
        applyHeldOrScheduledStart(finalPb);
      } else if (!preserveCurrentTime && roomUsesReadyBarrier() && finalPb && finalPb.status === 'playing' &&
        !finalPb.isBuffering && !amIHost(roomState)) {
        // Entrada tardia: seek antecipado + pequeno buffer, e começa alinhado em vez de perseguir.
        isCorrectionSeeking = true;
        predictiveAlignAndPlay(loadToken, { prebufferSec: 1.5 }).finally(() => { isCorrectionSeeking = false; });
      } else if (finalPb && finalPb.status === 'playing') {
        attemptSynchronizedVideoPlay();
      } else {
        try {
          nativeVideo.pause();
        } catch (_) {}
        setPlayerState('paused');
      }
      updateCustomPlayerUi();
      setTimeout(() => {
        isApplyingRemoteSync = false;
      }, 160);
    };

    const isHls = url.includes('.m3u8');
    if (isHls && window.Hls && window.Hls.isSupported()) {
      setNativeLoading(true, '⏳ Preparando stream HLS compatível...');
      hlsInstance = new window.Hls({
        enableWorker: true,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        startPosition: -1
      });
      hlsInstance.loadSource(url);
      hlsInstance.attachMedia(nativeVideo);
      hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
        finalizeSynchronizedLoad();
      });
      hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
        if (data && data.fatal) {
          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
            hlsInstance.startLoad();
          } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
            hlsInstance.recoverMediaError();
          } else {
            clearLoadWatchdogTimer();
            isLoadSequenceActive = false;
            setNativeLoading(false);
            setNativeError('Erro ao carregar stream HLS no Player Personalizado.');
          }
        }
      });
      return;
    }

    setNativeLoading(true, '⏳ Carregando mídia no Player Personalizado...');
    nativeVideo.src = withMainPlayerStreamChunk(url);
    nativeVideo.load();
    finalizeSynchronizedLoad();
  }

  function activateCompatibleCustomAudio(fileId, trackIdx = 0, preserveTime = true) {
    if (!fileId) return;
    activeAudioTrackIndex = trackIdx;
    hideAudioDiagBanner();

    if (
      currentDiagnostics &&
      currentDiagnostics.browserVideoSupported !== false &&
      currentDiagnostics.container !== 'avi' &&
      (currentDiagnostics.hasSidecarAudio0 || currentDiagnostics.requiresSidecarAudio || trackIdx > 0)
    ) {
      attachCompatSidecarAudio(fileId, trackIdx, currentDiagnostics);
      return;
    }

    let targetUrl = `/api/videos/${encodeURIComponent(fileId)}/stream`;
    if (
      currentDiagnostics &&
      currentDiagnostics.hasCompatMp4 &&
      currentDiagnostics.compatMp4Url
    ) {
      targetUrl = currentDiagnostics.compatMp4Url;
    } else if (
      currentDiagnostics &&
      Array.isArray(currentDiagnostics.audioTracks) &&
      currentDiagnostics.audioTracks[trackIdx] &&
      currentDiagnostics.audioTracks[trackIdx].streamUrl
    ) {
      targetUrl = currentDiagnostics.audioTracks[trackIdx].streamUrl;
    }

    if (activeCustomStreamUrl === targetUrl && !nativeVideo.error) {
      return;
    }

    loadUrlIntoCustomPlayer(
      targetUrl,
      roomState ? roomState.playback : { status: 'paused', currentTime: 0, playbackRate: 1 },
      preserveTime
    );

    if (syncModeIndicator) {
      updateSyncStatusUi(measureRealDriftSec());
    }
  }

  if (switchCompatibleAudioBtn) {
    switchCompatibleAudioBtn.addEventListener('click', () => {
      if (!roomState || !roomState.media) return;
      const fileId =
        roomState.media.driveFileId ||
        extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl);
      if (!fileId) return;
      
      activateCompatibleCustomAudio(fileId, activeAudioTrackIndex, true);
    });
  }

  function renderEmbeddedSubtitleOptions(diag, fileId) {
    if (!embeddedSubtitlesSection || !embeddedSubtitlesContainer) return;
    const subTracks = diag && Array.isArray(diag.subtitleTracks) ? diag.subtitleTracks : [];
    if (subTracks.length === 0) {
      embeddedSubtitlesSection.classList.add('hidden');
      embeddedSubtitlesContainer.innerHTML = '';
      return;
    }

    embeddedSubtitlesSection.classList.remove('hidden');
    embeddedSubtitlesContainer.innerHTML = subTracks
      .map(
        (s) => `
        <button type="button" class="stremio-stream-item" data-vtt-url="${escapeHtml(s.vttUrl)}" data-vtt-label="${escapeHtml(s.label)}" style="text-align:left; border:1px solid rgba(255,255,255,0.1); border-radius:6px; padding:6px 10px; background:rgba(255,255,255,0.04); color:#fff; cursor:pointer;">
          <span class="stremio-stream-title">💬 ${escapeHtml(s.label)}</span>
        </button>
      `
      )
      .join('');

    embeddedSubtitlesContainer.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vttUrl = btn.dataset.vttUrl;
        const label = btn.dataset.vttLabel || 'Legenda';
        if (vttUrl) {
          attachSubtitleVttUrl(vttUrl, label);
          embeddedSubtitlesContainer.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          if (nativeSourcesDrawer) nativeSourcesDrawer.classList.add('hidden');
        }
      });
    });
  }

  function renderAudioTrackOptions(diag, fileId) {
    if (!audioTrackSection || !audioTracksListContainer) return;
    if (audioCodecBadgeInfo && diag) {
      const containerStr = (diag.container || 'mp4').toUpperCase();
      const videoStr = (diag.videoCodecs || []).join(', ') || 'H.264';
      const audioStr = (diag.audioCodecs || []).join(', ') || 'AAC Estéreo';
      const compatTag = diag.requiresAudioFallbackOrRemux ? ' → Convertido p/ AAC-LC Estéreo' : ' (Nativo)';
      audioCodecBadgeInfo.textContent = `${containerStr} • Vídeo: ${videoStr} • Áudio: ${audioStr}${compatTag}`;
    }

    const tracks = [];
    const diagFileName = (diag && diag.fileName) || (roomState && roomState.media && roomState.media.fileName) || '';
    if (diag && Array.isArray(diag.audioTracks) && diag.audioTracks.length > 0) {
      diag.audioTracks.forEach((t, idx) => {
        const ordinal = Number.isInteger(t.trackIndex) ? t.trackIndex : idx;
        tracks.push({
          index: ordinal,
          rawTrack: t,
          label: formatAudioTrackDisplayLabel(t, idx),
          enabled: ordinal === activeAudioTrackIndex,
          mode: (t.delivery && t.delivery.mode) || 'hls_or_compat',
          streamUrl: (t.delivery && t.delivery.url) || t.streamUrl
        });
      });
    } else if (diag && Array.isArray(diag.languages) && diag.languages.length > 0) {
      diag.languages.forEach((lang, idx) => {
        const langCode = typeof lang === 'string' ? lang : lang.code || lang.language || 'und';
        const displayLabel = formatAudioTrackDisplayLabel(
          { language: langCode, languageLabel: typeof lang === 'object' ? lang.label : '', codec: (diag.audioCodecs && diag.audioCodecs[0]) || 'AAC' },
          idx,
          diagFileName
        );
        tracks.push({
          index: idx,
          rawTrack: { language: langCode },
          label: displayLabel,
          enabled: idx === activeAudioTrackIndex,
          mode: 'hls_or_compat'
        });
      });
    }

    if (tracks.length === 0) {
      audioTrackSection.classList.add('hidden');
      return;
    }

    const browserSupportsNativeTrackSwitch = Boolean(nativeVideo && nativeVideo.audioTracks && nativeVideo.audioTracks.length > 1);
    audioTrackSection.classList.remove('hidden');
    audioTracksListContainer.innerHTML = tracks
      .map(
        (t) => `
        <button type="button" class="stremio-stream-item ${t.enabled ? 'active' : ''}" data-track-idx="${t.index}" style="text-align:left; border:1px solid rgba(255,255,255,0.1); border-radius:6px; padding:6px 10px; background:rgba(255,255,255,0.04); color:#fff; cursor:pointer;">
          <span class="stremio-stream-title">${escapeHtml(t.label)}</span>
          ${t.enabled ? '<span class="stremio-pt-badge">ATIVO</span>' : ''}
        </button>
      `
      )
      .join('');

    audioTracksListContainer.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.trackIdx) || 0;
        if (isPortugueseTrackAwaitingConversion(diag, idx)) {
          // Escolher PT antes da conversão não muda nada no navegador; explica em vez de ficar calado.
          showAudioDiagBanner(PREPARING_PORTUGUESE_HTML, false);
          if (fileId && preparedAudioWatchFileId !== fileId) startPreparedAudioWatch(fileId, null);
          if (nativeSourcesDrawer) nativeSourcesDrawer.classList.add('hidden');
          return;
        }
        activeAudioTrackIndex = idx;
        const selectedTrackObj = tracks[idx] ? tracks[idx].rawTrack : null;
        saveAudioTrackForMovie(fileId, idx, selectedTrackObj);

        if (
          browserSupportsNativeTrackSwitch &&
          diag &&
          !diag.requiresAudioFallbackOrRemux &&
          !diag.requiresSidecarAudio
        ) {
          applyNativeAudioTrackSelection(idx, diag);
        } else if (fileId) {
          activateCompatibleCustomAudio(fileId, idx, true);
        }

        renderAudioTrackOptions(diag, fileId);
        if (nativeSourcesDrawer) nativeSourcesDrawer.classList.add('hidden');
      });
    });
  }

  // Enquanto o robô converte o português (AC-3/E-AC-3), o player confere a cada minuto e troca sozinho.
  let preparedAudioWatchTimer = null;
  let preparedAudioWatchFileId = null;

  function stopPreparedAudioWatch() {
    if (preparedAudioWatchTimer) clearTimeout(preparedAudioWatchTimer);
    preparedAudioWatchTimer = null;
    preparedAudioWatchFileId = null;
  }

  function startPreparedAudioWatch(fileId, abortSignal) {
    stopPreparedAudioWatch();
    if (!fileId) return;
    preparedAudioWatchFileId = fileId;
    const startedAt = Date.now();
    const stillWatching = () =>
      preparedAudioWatchFileId === fileId && !(abortSignal && abortSignal.aborted) && Date.now() - startedAt < 4 * 60 * 60 * 1000;
    const tick = async () => {
      preparedAudioWatchTimer = null;
      if (!stillWatching()) return;
      try {
        const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/diagnostics?t=${Date.now()}`, { cache: 'no-store' });
        const diag = res.ok ? await res.json() : null;
        if (!stillWatching()) return;
        if (diag && diag.portugueseStatus === 'prepared' && diag.requiresSidecarAudio) {
          stopPreparedAudioWatch();
          clientDiagnosticsCache.set(fileId, diag);
          currentDiagnostics = diag;
          const savedPref = getSavedAudioTrackForMovie(fileId);
          activeAudioTrackIndex = selectPreferredAudioTrackIndex(diag, {
            savedTrackIndex: savedPref ? savedPref.trackIndex : null,
            savedLanguage: savedPref ? savedPref.language : null,
            preferredLang: getPreferredAudioLang(),
            defaultAudioTrack: null
          });
          renderAudioTrackOptions(diag, fileId);
          hideAudioDiagBanner();
          if (diag.browserVideoSupported !== false && attachCompatSidecarAudio(fileId, activeAudioTrackIndex, diag)) {
            showAudioDiagBanner('✅ <strong>O áudio em português ficou pronto</strong> e o player já trocou para ele.', false);
            setTimeout(() => {
              if (nativeAudioDiagDesc && /ficou pronto/.test(nativeAudioDiagDesc.textContent || '')) hideAudioDiagBanner();
            }, 8000);
          }
          return;
        }
      } catch (_) {}
      if (stillWatching()) preparedAudioWatchTimer = setTimeout(tick, 60000);
    };
    preparedAudioWatchTimer = setTimeout(tick, 60000);
  }

  function isPortugueseTrackAwaitingConversion(diag, idx) {
    if (!diag || diag.portugueseStatus !== 'needs_conversion' || !Array.isArray(diag.audioTracks)) return false;
    const track = diag.audioTracks.find((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === idx) || diag.audioTracks[idx];
    return Boolean(
      track &&
        /^(pt|por)/i.test(String(track.language || '')) &&
        track.delivery &&
        track.delivery.mode === 'unavailable'
    );
  }

  function isCompatVideoPending(diag) {
    return Boolean(diag && diag.videoNeedsCompat && !(diag.compatVideo && diag.compatVideo.status === 'ready'));
  }

  const PREPARING_COMPAT_VIDEO_HTML =
    '🎞️ <strong>Este filme está em 4K HEVC, formato que alguns navegadores não mostram (só o áudio).</strong> Uma versão compatível em 1080p está sendo preparada (leva algumas horas depois do envio). O player troca para ela sozinho quando ficar pronta.';

  let compatVideoWatchTimer = null;
  let compatVideoWatchFileId = null;

  function stopCompatVideoWatch() {
    if (compatVideoWatchTimer) clearTimeout(compatVideoWatchTimer);
    compatVideoWatchTimer = null;
    compatVideoWatchFileId = null;
  }

  function warnIfVideoNotDecoded(fileId, abortSignal) {
    const check = () => {
      if (abortSignal && abortSignal.aborted) return;
      if (compatVideoWatchFileId !== fileId) return;
      // Áudio carregou mas nenhum quadro de vídeo: o navegador não decodifica este codec.
      if (nativeVideo.readyState >= 1 && !nativeVideo.videoWidth) {
        showAudioDiagBanner(PREPARING_COMPAT_VIDEO_HTML, false);
      }
    };
    if (nativeVideo.readyState >= 1) check();
    else nativeVideo.addEventListener('loadedmetadata', check, { once: true });
  }

  function startCompatVideoWatch(fileId, abortSignal) {
    stopCompatVideoWatch();
    if (!fileId) return;
    compatVideoWatchFileId = fileId;
    const startedAt = Date.now();
    const stillWatching = () =>
      compatVideoWatchFileId === fileId && !(abortSignal && abortSignal.aborted) && Date.now() - startedAt < 8 * 60 * 60 * 1000;
    const tick = async () => {
      compatVideoWatchTimer = null;
      if (!stillWatching()) return;
      try {
        const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/diagnostics?t=${Date.now()}`, { cache: 'no-store' });
        const diag = res.ok ? await res.json() : null;
        if (!stillWatching()) return;
        if (diag && diag.compatVideo && diag.compatVideo.status === 'ready' && diag.recommendedCustomPlayerUrl) {
          stopCompatVideoWatch();
          clientDiagnosticsCache.set(fileId, diag);
          currentDiagnostics = diag;
          activeAudioTrackIndex = 0;
          renderAudioTrackOptions(diag, fileId);
          hideAudioDiagBanner();
          const hasStarted = (nativeVideo.currentTime || 0) > 0.5;
          loadUrlIntoCustomPlayer(
            diag.recommendedCustomPlayerUrl,
            roomState ? roomState.playback : { status: 'paused', currentTime: 0, playbackRate: 1 },
            hasStarted
          );
          showAudioDiagBanner('✅ <strong>A versão compatível ficou pronta</strong> e o player já trocou para ela.', false);
          setTimeout(() => {
            if (nativeAudioDiagDesc && /versão compatível ficou pronta/.test(nativeAudioDiagDesc.textContent || '')) hideAudioDiagBanner();
          }, 8000);
          return;
        }
      } catch (_) {}
      if (stillWatching()) compatVideoWatchTimer = setTimeout(tick, 120000);
    };
    compatVideoWatchTimer = setTimeout(tick, 120000);
  }

  const PREPARING_PORTUGUESE_HTML =
    '🔄 <strong>O áudio em português deste filme está sendo convertido.</strong> Leva uns 15 a 30 minutos depois do envio. Enquanto isso toca a faixa compatível, e o player troca para português sozinho quando ficar pronto, sem precisar recarregar.';

  async function probeAndApplyAudioDiagnostics(fileId, initialPlayback, abortSignal) {
    hideAudioDiagBanner();
    stopPreparedAudioWatch();
    stopCompatVideoWatch();
    activeAudioTrackIndex = 0;
    if (!fileId) return;

    try {
      let diag = clientDiagnosticsCache.get(fileId);
      if (!diag) {
        const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/diagnostics`, {
          signal: abortSignal
        });
        if (!res.ok) return;
        diag = await res.json();
        // Português ainda em conversão (ou vídeo compatível ainda sendo gerado): não guardar,
        // para a próxima abertura já pegar a versão pronta.
        if (diag && diag.portugueseStatus !== 'needs_conversion' && !isCompatVideoPending(diag)) clientDiagnosticsCache.set(fileId, diag);
      }
      if (abortSignal && abortSignal.aborted) return;
      currentDiagnostics = diag;

      const savedPref = getSavedAudioTrackForMovie(fileId);
      const catalogDefaultTrack =
        roomState && roomState.media && Number.isInteger(roomState.media.defaultAudioTrack)
          ? roomState.media.defaultAudioTrack
          : null;
      activeAudioTrackIndex = selectPreferredAudioTrackIndex(diag, {
        savedTrackIndex: savedPref ? savedPref.trackIndex : null,
        savedLanguage: savedPref ? savedPref.language : null,
        preferredLang: getPreferredAudioLang(),
        defaultAudioTrack: catalogDefaultTrack
      });

      renderAudioTrackOptions(diag, fileId);
      renderEmbeddedSubtitleOptions(diag, fileId);
      updateCustomPlayerUi();

      const audioTrackList = Array.isArray(diag.audioTracks) ? diag.audioTracks : [];
      const allTracksUnsupported =
        audioTrackList.length > 0 &&
        audioTrackList.every((t) => t && t.browserSupported === false);
      const hasAnyCompatFallback = Boolean(
        diag.recommendedCustomPlayerUrl ||
          diag.hasCompatMp4 ||
          diag.hasSidecarAudio0 ||
          diag.requiresSidecarAudio ||
          audioTrackList.some((t) => t && (t.streamUrl || (t.delivery && t.delivery.url)))
      );
      if (isCompatVideoPending(diag)) {
        // Vídeo em HEVC/H.265 (ex.: 4K HDR): muitos navegadores tocam só o áudio, com tela preta.
        // O robô gera uma versão H.264; avisamos se a imagem não aparecer e trocamos sozinhos quando ficar pronta.
        startCompatVideoWatch(fileId, abortSignal);
        warnIfVideoNotDecoded(fileId, abortSignal);
      }
      if (diag.portugueseStatus === 'needs_conversion' && !diag.requiresSidecarAudio) {
        // Português em AC-3/E-AC-3 ainda não convertido pelo robô de áudio: avisa em vez de fingir que é PT.
        showAudioDiagBanner(PREPARING_PORTUGUESE_HTML, false);
        startPreparedAudioWatch(fileId, abortSignal);
      }
      if (allTracksUnsupported && !hasAnyCompatFallback) {
        showAudioDiagBanner(
          '🔇 <strong>Este filme não tem áudio compatível com seu navegador.</strong> Tente outro navegador ou aguarde a transcodificação AAC.',
          false
        );
      }

      if (!diag.requiresSidecarAudio && !diag.requiresAudioFallbackOrRemux) {
        if (!applyNativeAudioTrackSelection(activeAudioTrackIndex, diag)) {
          nativeVideo.addEventListener(
            'loadedmetadata',
            () => {
              if (!abortSignal || !abortSignal.aborted) {
                applyNativeAudioTrackSelection(activeAudioTrackIndex, diag);
              }
            },
            { once: true }
          );
        }
      }

      if (diag.requiresSidecarAudio && diag.browserVideoSupported !== false) {
        attachCompatSidecarAudio(fileId, activeAudioTrackIndex, diag);
      } else if (diag.requiresAudioFallbackOrRemux && diag.recommendedCustomPlayerUrl) {
        if (activeCustomStreamUrl !== diag.recommendedCustomPlayerUrl) {
          const hasStarted = (nativeVideo.currentTime || 0) > 0.5;
          loadUrlIntoCustomPlayer(diag.recommendedCustomPlayerUrl, initialPlayback, hasStarted);
          if (syncModeIndicator) {
            updateSyncStatusUi(measureRealDriftSec());
          }
        }
      }
    } catch (_) {}
  }

  function switchPlayerRenderer() {
    
    if (drivePreviewIframe) {
      drivePreviewIframe.src = 'about:blank';
      drivePreviewIframe.classList.add('hidden');
    }
    if (cineNativePlayerContainer) {
      cineNativePlayerContainer.classList.remove('hidden');
    }
    if (syncModeIndicator) {
      updateSyncStatusUi(measureRealDriftSec());
    }
  }

  if (useNativeStreamBtn) {
    useNativeStreamBtn.addEventListener('click', () => {
      if (!iCanControl()) return;
      sendRoomAction('change_media', { playerType: 'native' });
    });
  }

  if (useDrivePreviewBtn) {
    useDrivePreviewBtn.addEventListener('click', () => {
      if (!roomState || !roomState.media) return;
      const fileId =
        roomState.media.driveFileId ||
        extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl);
      if (fileId) {
        activateCompatibleCustomAudio(fileId, activeAudioTrackIndex, true);
      }
    });
  }

  let activeSubtitleUrl = null;

  function clearNativeSubtitles() {
    nativeVideo.querySelectorAll('track').forEach((t) => t.remove());
    if (activeSubtitleUrl) {
      try {
        URL.revokeObjectURL(activeSubtitleUrl);
      } catch (_) {}
      activeSubtitleUrl = null;
    }
    if (subtitleClearBtn) subtitleClearBtn.classList.add('hidden');
  }

  function attachSubtitleVttUrl(vttUrl, label = 'Português (WebVTT)') {
    clearNativeSubtitles();
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = label;
    track.srclang = 'pt';
    track.src = vttUrl;
    track.default = true;
    nativeVideo.appendChild(track);
    if (nativeVideo.textTracks && nativeVideo.textTracks[0]) {
      nativeVideo.textTracks[0].mode = 'showing';
    }
    if (subtitleClearBtn) subtitleClearBtn.classList.remove('hidden');
  }

  function saveResumePosition(movieId, timeSec) {
    if (!movieId || !Number.isFinite(timeSec) || timeSec < 5) return;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_resume_times') || '{}');
      map[movieId] = Math.floor(timeSec);
      localStorage.setItem('cine_pompeia_resume_times', JSON.stringify(map));
    } catch (_) {}
  }

  function getResumePosition(movieId) {
    if (!movieId) return 0;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_resume_times') || '{}');
      return Number(map[movieId]) || 0;
    } catch (_) {
      return 0;
    }
  }

  function updatePlayerMedia(media, playback) {
    if (!media) return;
    const signature = JSON.stringify({
      mediaUrl: media.mediaUrl || '',
      streamUrl: media.streamUrl || '',
      recommendedCustomPlayerUrl: media.recommendedCustomPlayerUrl || '',
      driveFileId: media.driveFileId || ''
    });

    if (signature === lastLoadedMediaSignature) {
      if (playback && (!amIHost(roomState) || isLoadSequenceActive)) {
        applyAuthoritativePlaybackToGuest(playback);
      }
      return;
    }
    lastLoadedMediaSignature = signature;

    if (activeMediaAbortController) {
      try {
        activeMediaAbortController.abort();
      } catch (_) {}
    }
    activeMediaAbortController = new AbortController();
    const abortSignal = activeMediaAbortController.signal;

    setNativeError('');
    hideAudioDiagBanner();
    stopCompatSidecarAudio();
    if (typeof resetSeekPreviewCaptureState === 'function') {
      resetSeekPreviewCaptureState();
    }
    if (audioDecodeCheckTimer) {
      clearTimeout(audioDecodeCheckTimer);
      audioDecodeCheckTimer = null;
    }

    const fileId = media.driveFileId || extractDriveFileId(media.rawUrl || media.streamUrl);
    switchPlayerRenderer('native');

    const url = media.mediaUrl || media.streamUrl || (fileId ? `/api/videos/${encodeURIComponent(fileId)}/stream` : '');
    if (!url) return;

    const effectivePlayback = { ...(playback || {}) };
    const isMkvMedia =
      String(media.container || '').toLowerCase() === 'mkv' ||
      /\.mkv($|\?)/i.test(String(media.fileName || media.rawUrl || ''));
    if (
      !isMkvMedia &&
      (!effectivePlayback.currentTime || effectivePlayback.currentTime === 0) &&
      roomState &&
      roomState.participantCount <= 1
    ) {
      const savedPos = getResumePosition(media.id);
      if (savedPos > 5) {
        effectivePlayback.currentTime = savedPos;
      }
    }

    if (media.subtitleUrl) {
      attachSubtitleVttUrl(media.subtitleUrl, media.subtitleLabel || 'Legenda');
    } else {
      clearNativeSubtitles();
    }

    const cachedDiag = fileId ? clientDiagnosticsCache.get(fileId) : null;
    const rawCandidates = [
      media.mediaUrl,
      cachedDiag && cachedDiag.recommendedCustomPlayerUrl,
      media.recommendedCustomPlayerUrl,
      media.streamUrl,
      fileId ? `/api/videos/${encodeURIComponent(fileId)}/stream` : null
    ].filter((u) => typeof u === 'string' && u.trim().length > 0);
    activeMediaFallbackUrls = Array.from(new Set(rawCandidates));
    activeMediaFallbackIndex = 0;
    stalledRecoveryCount = 0;
    lastStallEventMs = 0;

    const preResolvedUrl = activeMediaFallbackUrls[0] || url;
    const preRequiresCompat =
      (cachedDiag && cachedDiag.requiresAudioFallbackOrRemux) ||
      Boolean(media.requiresAudioFallbackOrRemux);

    if (cachedDiag) {
      currentDiagnostics = cachedDiag;
      renderAudioTrackOptions(cachedDiag, fileId);
      renderEmbeddedSubtitleOptions(cachedDiag, fileId);
    } else if (media.duration || media.recommendedCustomPlayerUrl) {
      currentDiagnostics = {
        fileId,
        duration: Number(media.duration) || 0,
        container: media.container || 'mp4',
        videoCodecs: media.videoCodecs || [],
        audioCodecs: media.audioCodecs || [],
        browserAudioSupported: !preRequiresCompat,
        hasSidecarAudio0: Boolean(media.hasSidecarAudio0),
        sidecarAudioHlsUrl: media.sidecarAudioHlsUrl || null,
        sidecarAudioUrl: media.sidecarAudioUrl || null,
        sidecarAudioDurationSec: Number(media.sidecarAudioDurationSec || 0),
        sidecarAudioComplete: media.sidecarAudioComplete !== false,
        isEbmlRemappableDual: Boolean(media.isEbmlRemappableDual),
        requiresSidecarAudio: Boolean(media.requiresSidecarAudio),
        requiresAudioFallbackOrRemux: preRequiresCompat,
        recommendedCustomPlayerUrl: preResolvedUrl
      };
    } else {
      currentDiagnostics = null;
    }

    updateCustomPlayerUi();
    loadUrlIntoCustomPlayer(preResolvedUrl, effectivePlayback, false);
    if (preRequiresCompat && syncModeIndicator) {
      updateSyncStatusUi(measureRealDriftSec());
    }

    if (fileId) {
      probeAndApplyAudioDiagnostics(fileId, effectivePlayback, abortSignal);
      preloadThumbnailMetaForVideo(fileId);
    }
  }

  const nativeSpeedBtn = document.getElementById('nativeSpeedBtn');
  const SPEED_CYCLE_RATES = [1, 1.25, 1.5, 0.75];

  function updateSpeedControlsUi(rateValue) {
    const rate = Number(rateValue) > 0 ? Number(rateValue) : 1;
    const rounded = Math.round(rate * 100) / 100;
    if (nativeSpeedBtn) {
      nativeSpeedBtn.textContent = `${rounded}x`;
      nativeSpeedBtn.classList.toggle('is-active-rate', Math.abs(rounded - 1) > 0.04);
    }
    document.querySelectorAll('.speed-option').forEach((opt) => {
      const optRate = Number(opt.dataset.speed) || 1;
      opt.classList.toggle('active', Math.abs(optRate - rounded) < 0.04);
    });
  }

  function updateFullscreenIconUi() {
    if (!nativeFullscreenBtn) return;
    const isFs = Boolean(document.fullscreenElement);
    const enterIcon = nativeFullscreenBtn.querySelector('.icon-fs-enter');
    const exitIcon = nativeFullscreenBtn.querySelector('.icon-fs-exit');
    if (enterIcon && exitIcon) {
      enterIcon.classList.toggle('hidden', isFs);
      exitIcon.classList.toggle('hidden', !isFs);
    }
    nativeFullscreenBtn.title = isFs ? 'Sair da Tela Cheia (F / Esc)' : 'Tela Cheia (F)';
  }
  document.addEventListener('fullscreenchange', updateFullscreenIconUi);

  function updateCustomPlayerUi() {
    const isPaused = nativeVideo.paused;
    const playIcon = nativePlayPauseBtn ? nativePlayPauseBtn.querySelector('.icon-play') : null;
    const pauseIcon = nativePlayPauseBtn ? nativePlayPauseBtn.querySelector('.icon-pause') : null;
    if (playIcon && pauseIcon) {
      playIcon.classList.toggle('hidden', !isPaused);
      pauseIcon.classList.toggle('hidden', isPaused);
    } else if (nativePlayPauseBtn) {
      nativePlayPauseBtn.textContent = isPaused ? '▶' : '⏸';
    }
    if (nativePlayPauseBtn) {
      nativePlayPauseBtn.setAttribute('aria-label', isPaused ? 'Reproduzir vídeo' : 'Pausar vídeo');
    }
    nativeCenterPlayBtn.classList.toggle('playing', !isPaused);
    updateSpeedControlsUi(nativeVideo.playbackRate || 1);

    const cur = nativeVideo.currentTime || 0;
    const dur = getEffectiveDuration();
    let playedPct = 0;
    let bufferedPct = 0;
    if (dur > 0) {
      playedPct = Math.min(100, Math.max(0, (cur / dur) * 100));
      nativeSeekBar.value = String(playedPct);
      try {
        const buf = nativeVideo.buffered;
        if (buf && buf.length > 0) {
          let bufEnd = 0;
          for (let i = 0; i < buf.length; i++) {
            const s = buf.start(i);
            const e = buf.end(i);
            if (cur >= s - 1 && cur <= e + 1) {
              bufEnd = Math.max(bufEnd, e);
            } else if (e > bufEnd && s <= cur + 15) {
              bufEnd = Math.max(bufEnd, e);
            }
          }
          if (bufEnd === 0) bufEnd = buf.end(buf.length - 1);
          bufferedPct = Math.min(100, Math.max(playedPct, (bufEnd / dur) * 100));
        }
      } catch (_) {}
    }
    if (nativeProgressFill) nativeProgressFill.style.width = `${playedPct.toFixed(2)}%`;
    if (nativeBufferBar) nativeBufferBar.style.width = `${bufferedPct.toFixed(2)}%`;
    nativeTimeLabel.textContent = `${formatSeconds(cur)} / ${formatSeconds(dur)}`;
  }

  function showUnmuteSyncBanner() {
    let banner = document.getElementById('unmuteSyncBanner');
    if (!banner) {
      banner = document.createElement('button');
      banner.id = 'unmuteSyncBanner';
      banner.type = 'button';
      banner.textContent = '🔇 Clique aqui para ativar o som (Sincronizado)';
      banner.style.cssText =
        'position:absolute;top:16px;left:50%;transform:translateX(-50%);z-index:40;background:var(--accent);color:var(--accent-ink);border:1px solid var(--accent-hover);padding:10px 18px;border-radius:999px;font-weight:800;cursor:pointer;box-shadow:var(--shadow-md);';
      banner.addEventListener('click', () => {
        userAudioMuted = false;
        applyAudioMuteAndVolumeUi();
        nativeVideo.play().catch(() => {});
        syncCompatSidecarAudio(false);
        banner.remove();
      });
      screenWrapper.appendChild(banner);
    }
  }

  function updateSyncStatusUi(driftSec) {
    const pbNow = roomState && roomState.playback;
    if (roomUsesReadyBarrier() && (isCorrectionSeeking || (pbNow && (pbNow.hold || isScheduledStart(pbNow))))) {
      const label = pbNow && pbNow.hold ? '⏳ Carregando para todos' : isCorrectionSeeking ? '⏳ Alinhando com a sala' : '⏳ Começando juntos';
      if (syncDelaySecondsBadge) {
        syncDelaySecondsBadge.textContent = '—';
        syncDelaySecondsBadge.classList.remove('warn');
      }
      if (syncModeIndicator) {
        syncModeIndicator.textContent = label;
        syncModeIndicator.classList.add('is-syncing');
        syncModeIndicator.classList.remove('is-synced');
      }
      return;
    }
    const measured = Number.isFinite(driftSec) && hasFreshFilmClock(roomState?.playback) && nativeVideo.readyState >= 2;
    const effectiveDrift = driftSec;
    const absVal = Math.abs(effectiveDrift);
    const isSynced = measured && absVal < SYNC_DRIFT_DEADBAND_SEC && !nativeVideo.seeking && !isGuestBuffering;
    const prefix = absVal < 0.05 ? '' : effectiveDrift > 0 ? '+' : '-';
    const driftText = measured ? `${prefix}${absVal.toFixed(1).replace('.', ',')}s` : '—';
    if (syncDelaySecondsBadge) {
      syncDelaySecondsBadge.textContent = driftText;
      syncDelaySecondsBadge.classList.toggle('warn', measured && !isSynced);
    }

    if (syncModeIndicator) {
      if (isSynced) {
        syncModeIndicator.textContent = '✅ Sincronizado';
        syncModeIndicator.classList.add('is-synced');
        syncModeIndicator.classList.remove('is-syncing');
      } else {
        syncModeIndicator.textContent = measured ? `⏳ Sincronizando... (${driftText})` : 'Aguardando medição';
        syncModeIndicator.classList.add('is-syncing');
        syncModeIndicator.classList.remove('is-synced');
      }
    }
  }

  function updateSyncDelayBadgeUi(driftSec) {
    updateSyncStatusUi(driftSec);
  }

  function syncDebug(...parts) {
    if (window.__CINE_SYNC_DEBUG__) console.log('[sync]', Math.round(performance.now()), ...parts);
  }

  function roomUsesReadyBarrier() {
    return Boolean(roomState && roomState.syncPolicy && roomState.syncPolicy.readyBarrier) && !useServerlessP2P;
  }

  function barrierPrebufferSec(playback = roomState && roomState.playback) {
    const perHold = Number(playback && playback.hold && playback.hold.prebufferSec);
    if (perHold > 0) return perHold;
    const sec = Number(roomState && roomState.syncPolicy && roomState.syncPolicy.prebufferSec);
    return sec > 0 ? sec : 5;
  }

  function isScheduledStart(playback) {
    return Boolean(playback && !playback.hold && playback.status === 'playing' &&
      Number(playback.startAt) > 0 && Number(playback.startAt) > nowServer());
  }

  // Segundos já baixados à frente de t (intervalo contínuo do buffer do <video>).
  function bufferedAheadSec(t = nativeVideo.currentTime || 0) {
    const ranges = nativeVideo.buffered;
    for (let i = 0; ranges && i < ranges.length; i++) {
      if (ranges.start(i) <= t + 0.25 && ranges.end(i) > t) return ranges.end(i) - t;
    }
    return 0;
  }

  function neededBufferSec(t, wanted) {
    const dur = getEffectiveDuration();
    return dur > 0 ? Math.min(wanted, Math.max(0, dur - t - 0.5)) : wanted;
  }

  function isLocallyReadyAt(position) {
    const cur = nativeVideo.currentTime || 0;
    if (nativeVideo.seeking || nativeVideo.readyState < 1 || Math.abs(cur - position) >= 1) return false;
    const need = neededBufferSec(cur, barrierPrebufferSec());
    const ahead = bufferedAheadSec(cur);
    // Depois de um seek pausado o Chrome pode demorar ~1 s para subir o readyState mesmo com o trecho
    // já baixado; com folga de buffer isso não segura a sala.
    return ahead >= need && (nativeVideo.readyState >= 3 || ahead >= need + 2);
  }

  function waitForBufferAhead(sec, token, timeoutMs) {
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const check = () => {
        if (token !== activeLoadSeq) return resolve(false);
        const cur = nativeVideo.currentTime || 0;
        if (!nativeVideo.seeking && nativeVideo.readyState >= 3 && bufferedAheadSec(cur) >= neededBufferSec(cur, sec)) return resolve(true);
        if (Date.now() >= deadline) return resolve(false);
        setTimeout(check, 100);
      };
      check();
    });
  }

  function reportBufferState(extra = {}) {
    sendRoomAction('buffer_state', {
      position: nativeVideo.currentTime || 0,
      bufferedAhead: Number(bufferedAheadSec().toFixed(2)),
      ...extra
    });
  }

  function stopReadinessReporting() {
    if (readinessTimer) clearInterval(readinessTimer);
    readinessTimer = null;
  }

  function startReadinessReporting() {
    const tick = readinessTick;
    tick();
    if (!readinessTimer) readinessTimer = setInterval(tick, 250);
  }

  function readinessTick() {
    const pb = roomState && roomState.playback;
    if (!pb || !pb.hold || !roomUsesReadyBarrier()) {
      stopReadinessReporting();
      return;
    }
    const ready = isLocallyReadyAt(Number(pb.currentTime) || 0);
    const now = Date.now();
    if (!lastReadyReport || lastReadyReport.ready !== ready || now - lastReadyReport.at > 1000) {
      lastReadyReport = { ready, at: now };
      syncDebug('ready', ready, (nativeVideo.currentTime || 0).toFixed(2), bufferedAheadSec().toFixed(2), nativeVideo.readyState);
      reportBufferState({ ready });
    }
  }

  // Responde assim que o trecho termina de carregar, sem esperar o próximo tique.
  ['seeked', 'canplay', 'canplaythrough', 'progress'].forEach((evt) => {
    nativeVideo.addEventListener(evt, () => {
      if (readinessTimer) readinessTick();
    });
  });

  function describeHold(hold) {
    const names = Array.isArray(hold && hold.waiting) ? hold.waiting.filter(Boolean) : [];
    const who = names.length ? ` · aguardando ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` e mais ${names.length - 3}` : ''}` : '';
    return hold && hold.reason === 'stall' ? `⏳ Esperando a conexão de alguém${who}` : `⏳ Carregando para todos começarem juntos${who}`;
  }

  // Pausa na posição combinada e carrega; quando a sala libera, todos começam no mesmo instante.
  function applyHeldOrScheduledStart(playback) {
    if (barrierStartTimer) clearTimeout(barrierStartTimer);
    barrierStartTimer = null;
    syncDebug('apply', playback.hold ? 'hold' : 'start', Number(playback.currentTime).toFixed(2), playback.startInMs);
    if (nativeVideo.readyState < 1 || isLoadSequenceActive) return;
    const rate = Number(playback.playbackRate) > 0 ? Number(playback.playbackRate) : 1;
    const position = Math.max(0, Number(playback.currentTime) || 0);
    isApplyingRemoteSync = true;
    if (Math.abs(nativeVideo.playbackRate - rate) > 0.005) nativeVideo.playbackRate = rate;
    if (!nativeVideo.paused) {
      try { nativeVideo.pause(); } catch (_) {}
    }
    const alreadyGoing = nativeVideo.seeking && Math.abs(lastBarrierSeekTarget - position) < 0.12;
    if (Math.abs((nativeVideo.currentTime || 0) - position) > 0.12 && !alreadyGoing) {
      lastBarrierSeekTarget = position;
      try { nativeVideo.currentTime = position; } catch (_) {}
    }
    setTimeout(() => { isApplyingRemoteSync = false; }, 200);
    hideJoinSessionAutoplayOverlay();
    if (playback.hold) {
      const key = `${playback.hold.deadline}:${position.toFixed(2)}`;
      if (key !== lastHoldKey) {
        lastHoldKey = key;
        lastReadyReport = null;
      }
      setPlayerState('buffering', describeHold(playback.hold));
      startReadinessReporting();
    } else {
      stopReadinessReporting();
      const startIn = Math.max(0, Number(playback.startAt) - nowServer());
      barrierStartTimer = setTimeout(startAtBarrier, startIn);
    }
    updateCustomPlayerUi();
    updateSyncStatusUi(NaN);
  }

  function startAtBarrier() {
    barrierStartTimer = null;
    const pb = roomState && roomState.playback;
    if (!pb || pb.status !== 'playing' || pb.hold) return;
    const expected = computeExpectedMediaTime(pb);
    isApplyingRemoteSync = true;
    if (Math.abs((nativeVideo.currentTime || 0) - expected) > 0.08) {
      try { nativeVideo.currentTime = expected; } catch (_) {}
    }
    alignAfterPlaybackStarts = false;
    syncDebug('play-at-barrier', expected.toFixed(2));
    const p = nativeVideo.play();
    if (p && typeof p.catch === 'function') p.catch(() => attemptSynchronizedVideoPlay());
    setTimeout(() => { isApplyingRemoteSync = false; }, 300);
  }

  // Seek antecipado: vai um pouco à frente do relógio da sala, espera carregar e solta o play
  // exatamente quando a sala alcança essa posição. Evita a perseguição seek → atrasou → seek.
  async function predictiveAlignAndPlay(token, { prebufferSec = 2 } = {}) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const pb = roomState && roomState.playback;
      if (token !== activeLoadSeq || !pb || pb.status !== 'playing' || pb.hold || pb.isBuffering) return false;
      const rate = Number(pb.playbackRate) > 0 ? Number(pb.playbackRate) : 1;
      const lead = Math.min(6, Math.max(0.3, seekLatencyEstimateSec));
      const t0 = performance.now();
      isApplyingRemoteSync = true;
      if (!nativeVideo.paused) {
        try { nativeVideo.pause(); } catch (_) {}
      }
      await seekAndWaitReady(computeExpectedMediaTime(pb) + lead * rate, token, { forceSeek: true });
      if (prebufferSec > 0) await waitForBufferAhead(prebufferSec, token, 4000);
      const took = (performance.now() - t0) / 1000;
      seekLatencyEstimateSec = Math.min(6, Math.max(0.3, seekLatencyEstimateSec * 0.4 + (took + 0.15) * 0.6));
      const pb2 = roomState && roomState.playback;
      if (token !== activeLoadSeq || !pb2 || pb2.status !== 'playing' || pb2.hold) return false;
      const ahead = (nativeVideo.currentTime || 0) - computeExpectedMediaTime(pb2);
      if (ahead >= -0.06) {
        if (ahead > 0.02) await new Promise((r) => setTimeout(r, Math.min(ahead, 8) * 1000 / rate));
        const pb3 = roomState && roomState.playback;
        if (token !== activeLoadSeq || !pb3 || pb3.status !== 'playing' || pb3.hold) return false;
        alignAfterPlaybackStarts = false;
        try { await nativeVideo.play(); } catch (_) { attemptSynchronizedVideoPlay(); }
        setTimeout(() => { isApplyingRemoteSync = false; }, 200);
        return true;
      }
    }
    attemptSynchronizedVideoPlay();
    setTimeout(() => { isApplyingRemoteSync = false; }, 200);
    return false;
  }

  function sendHostPlaybackCommand(action, currentTime) {
    sendRoomAction('playback_command', {
      action,
      currentTime: Math.max(0, Number(currentTime) || 0),
      playbackRate: nativeVideo.playbackRate || 1
    });
  }

  // Seeks do anfitrião (±10s, barra, teclado): aplica na hora e manda UM comando depois de 220 ms,
  // somando cliques seguidos. Os convidados começam a buscar o trecho em paralelo.
  function requestHostSeek(target) {
    if (!iCanControl()) return;
    const dur = getEffectiveDuration();
    const clamped = Math.max(0, dur > 1 ? Math.min(target, dur - 0.5) : target);
    lastHostSeekIntent = { target: clamped, at: Date.now() };
    try { nativeVideo.currentTime = clamped; } catch (_) {}
    if (!roomUsesReadyBarrier()) return;
    if (!hostSeekSendTimer) {
      // Primeiro clique sai na hora; cliques seguidos em 250 ms viram um único comando final.
      sendHostPlaybackCommand('seek', clamped);
      lastHostSeekIntent.sent = clamped;
    } else {
      clearTimeout(hostSeekSendTimer);
    }
    hostSeekSendTimer = setTimeout(() => {
      hostSeekSendTimer = null;
      if (lastHostSeekIntent.sent !== lastHostSeekIntent.target) sendHostPlaybackCommand('seek', lastHostSeekIntent.target);
    }, 250);
  }

  function requestHostSeekBy(deltaSec) {
    const pb = roomState && roomState.playback;
    const base = pb && (pb.hold || isScheduledStart(pb)) && Date.now() - lastHostSeekIntent.at > 400
      ? Number(pb.currentTime) || 0
      : nativeVideo.currentTime || 0;
    requestHostSeek(base + deltaSec);
  }

  async function applyAuthoritativePlaybackToGuest(playback, { forceImmediateSeek = false } = {}) {
    if (roomUsesReadyBarrier() && playback && (playback.hold || isScheduledStart(playback))) {
      applyHeldOrScheduledStart(playback);
      return;
    }
    if (!hasFreshFilmClock(playback)) return;
    if (nativeVideo.readyState < 1 || isLoadSequenceActive) return;
    if (isCorrectionSeeking) return;

    const baseRate = Number(playback.playbackRate) > 0 ? Number(playback.playbackRate) : 1;
    const expected = computeExpectedMediaTime(playback);
    const cur = nativeVideo.currentTime || 0;
    const drift = cur - expected;
    const absDrift = Math.abs(drift);
    updateSyncStatusUi(drift);

    isApplyingRemoteSync = true;
    if (playback.status !== 'playing' || playback.isBuffering) {
      if (Math.abs(nativeVideo.playbackRate - baseRate) > 0.005) {
        nativeVideo.playbackRate = baseRate;
      }
      if (!nativeVideo.paused) {
        try { nativeVideo.pause(); } catch (_) {}
      }
      if (absDrift >= (forceImmediateSeek ? 0.04 : SYNC_DRIFT_DEADBAND_SEC) && !nativeVideo.seeking) {
        try { nativeVideo.currentTime = expected; } catch (_) {}
      }
      hideJoinSessionAutoplayOverlay();
      updateCustomPlayerUi();
      updateSyncStatusUi(measureRealDriftSec(playback));
      setTimeout(() => { isApplyingRemoteSync = false; }, 160);
      return;
    }

    const nudgeThreshold = Math.abs(nativeVideo.playbackRate - baseRate) > 0.005 ? SYNC_FINE_STOP_SEC : SYNC_FINE_START_SEC;
    const needsHardSeek =
      (forceImmediateSeek && absDrift >= 0.04) ||
      absDrift > SYNC_DRIFT_HARD_SEEK_SEC;

    if (needsHardSeek && !isGuestBuffering && !nativeVideo.seeking && !isCorrectionSeeking) {
      if (Math.abs(nativeVideo.playbackRate - baseRate) > 0.005) {
        nativeVideo.playbackRate = baseRate;
      }
      const token = activeLoadSeq;
      isCorrectionSeeking = true;
      try {
        if (roomUsesReadyBarrier()) {
          await predictiveAlignAndPlay(token, { prebufferSec: 1.5 });
          return;
        }
        await seekAndWaitReady(expected, token, { forceSeek: true });
      } finally {
        isCorrectionSeeking = false;
      }
      if (token !== activeLoadSeq || (roomState?.playback && roomState.playback.status !== 'playing')) return;
    } else if (absDrift >= nudgeThreshold && absDrift <= SYNC_DRIFT_HARD_SEEK_SEC) {
      const targetRate = fineCorrectionRate(drift, baseRate);
      if (Math.abs(nativeVideo.playbackRate - targetRate) > 0.004) {
        nativeVideo.playbackRate = targetRate;
      }
    } else {
      if (Math.abs(nativeVideo.playbackRate - baseRate) > 0.005) {
        nativeVideo.playbackRate = baseRate;
      }
    }

    if (nativeVideo.paused && (!joinSessionAutoplayOverlay || joinSessionAutoplayOverlay.classList.contains('hidden'))) {
      attemptSynchronizedVideoPlay();
    }
    updateCustomPlayerUi();
    updateSyncStatusUi(measureRealDriftSec(playback));
    setTimeout(() => {
      isApplyingRemoteSync = false;
    }, 160);
  }

  function toggleNativePlayPause() {
    if (!iCanControl()) {
      alert('Apenas o Anfitrião (👑) pode pausar ou iniciar o filme.');
      return;
    }
    if (roomUsesReadyBarrier()) {
      const pb = roomState && roomState.playback;
      const waitingToStart = pb && pb.status === 'playing' && (pb.hold || isScheduledStart(pb));
      if (waitingToStart || !nativeVideo.paused) {
        sendHostPlaybackCommand('pause', waitingToStart ? Number(pb.currentTime) || 0 : nativeVideo.currentTime);
        isApplyingRemoteSync = true;
        try { nativeVideo.pause(); } catch (_) {}
        setTimeout(() => { isApplyingRemoteSync = false; }, 200);
      } else {
        // Não toca sozinho: pede à sala, que espera todos carregarem e agenda o início comum.
        sendHostPlaybackCommand('play', nativeVideo.currentTime);
        setPlayerState('buffering', '⏳ Carregando para todos começarem juntos');
      }
      return;
    }
    if (nativeVideo.paused) {
      nativeVideo.play().catch(() => {});
    } else {
      nativeVideo.pause();
    }
  }

  nativeCenterPlayBtn.addEventListener('click', toggleNativePlayPause);
  nativePlayPauseBtn.addEventListener('click', toggleNativePlayPause);
  nativeVideo.addEventListener('click', toggleNativePlayPause);

  nativeRewindBtn.addEventListener('click', () => {
    if (!iCanControl()) return;
    requestHostSeekBy(-10);
  });

  nativeForwardBtn.addEventListener('click', () => {
    if (!iCanControl()) return;
    requestHostSeekBy(10);
  });

  nativeSeekBar.addEventListener('input', () => {
    if (!iCanControl()) return;
    const dur = getEffectiveDuration();
    if (dur && Number.isFinite(dur) && dur > 0) {
      requestHostSeek((Number(nativeSeekBar.value) / 100) * dur);
    }
  });

  nativeMuteBtn.addEventListener('click', () => {
    userAudioMuted = !userAudioMuted;
    if (!userAudioMuted && userAudioVolume === 0) userAudioVolume = 1;
    applyAudioMuteAndVolumeUi();
  });

  nativeVolumeBar.addEventListener('input', () => {
    userAudioVolume = Number(nativeVolumeBar.value);
    userAudioMuted = userAudioVolume === 0;
    applyAudioMuteAndVolumeUi();
  });

  nativeSettingsGearBtn.addEventListener('click', () => {
    nativeSourcesDrawer.classList.toggle('hidden');
    showPlayerControlsAndScheduleHide();
  });

  closeSourcesDrawerBtn.addEventListener('click', () => {
    nativeSourcesDrawer.classList.add('hidden');
    showPlayerControlsAndScheduleHide();
  });

  function applyPlaybackSpeedRate(rate) {
    if (!iCanControl()) return;
    const validRate = Number(rate) > 0 ? Number(rate) : 1;
    nativeVideo.playbackRate = validRate;
    updateSpeedControlsUi(validRate);
    sendRoomAction('playback_command', {
      action: 'seek',
      currentTime: nativeVideo.currentTime,
      playbackRate: validRate
    });
  }

  if (nativeSpeedBtn) {
    nativeSpeedBtn.addEventListener('click', () => {
      if (!iCanControl()) return;
      const curRate = Math.round((nativeVideo.playbackRate || 1) * 100) / 100;
      const idx = SPEED_CYCLE_RATES.findIndex((r) => Math.abs(r - curRate) < 0.04);
      const nextRate = SPEED_CYCLE_RATES[(idx + 1) % SPEED_CYCLE_RATES.length];
      applyPlaybackSpeedRate(nextRate);
      showPlayerControlsAndScheduleHide();
    });
  }

  document.querySelectorAll('.speed-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      if (!iCanControl()) return;
      const rate = Number(opt.dataset.speed) || 1;
      nativeSourcesDrawer.classList.add('hidden');
      applyPlaybackSpeedRate(rate);
    });
  });

  nativeCastSyncBtn.addEventListener('click', () => {
    if (!iCanControl()) return;
    sendRoomAction('trigger_clapperboard', { targetTime: nativeVideo.currentTime || 0 });
  });

  function toggleNativeFullscreen() {
    if (!document.fullscreenElement) {
      screenWrapper.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  nativeFullscreenBtn.addEventListener('click', toggleNativeFullscreen);

  const PLAYER_CONTROLS_IDLE_MS = 2800;
  let controlsInactivityTimer = null;
  let isHoveringControlsOrMenu = false;
  let isDraggingSeekOrVolume = false;
  let rafMouseMovePending = false;

  function canAutoHidePlayerControls() {
    if (!nativeVideo || nativeVideo.paused || nativeVideo.ended) return false;
    if (nativeSourcesDrawer && !nativeSourcesDrawer.classList.contains('hidden')) return false;
    if (isHoveringControlsOrMenu || isDraggingSeekOrVolume) return false;
    return true;
  }

  function showPlayerControlsAndScheduleHide() {
    if (screenWrapper) {
      screenWrapper.classList.remove('controls-hidden');
    }
    if (controlsInactivityTimer) {
      clearTimeout(controlsInactivityTimer);
      controlsInactivityTimer = null;
    }
    if (canAutoHidePlayerControls()) {
      controlsInactivityTimer = setTimeout(() => {
        if (canAutoHidePlayerControls() && screenWrapper) {
          screenWrapper.classList.add('controls-hidden');
          hideSeekPreviewTooltip();
        }
      }, PLAYER_CONTROLS_IDLE_MS);
    }
  }

  if (screenWrapper) {
    const onPointerActivity = () => {
      if (rafMouseMovePending) return;
      rafMouseMovePending = true;
      requestAnimationFrame(() => {
        rafMouseMovePending = false;
        showPlayerControlsAndScheduleHide();
      });
    };

    screenWrapper.addEventListener('mousemove', onPointerActivity, { passive: true });
    screenWrapper.addEventListener('pointermove', onPointerActivity, { passive: true });
    screenWrapper.addEventListener('pointerdown', showPlayerControlsAndScheduleHide, { passive: true });
    screenWrapper.addEventListener('touchstart', showPlayerControlsAndScheduleHide, { passive: true });
    screenWrapper.addEventListener('keydown', showPlayerControlsAndScheduleHide);
    screenWrapper.addEventListener('focusin', showPlayerControlsAndScheduleHide);
    screenWrapper.addEventListener('mouseleave', () => {
      if (canAutoHidePlayerControls()) {
        if (controlsInactivityTimer) clearTimeout(controlsInactivityTimer);
        controlsInactivityTimer = setTimeout(() => {
          if (canAutoHidePlayerControls()) {
            screenWrapper.classList.add('controls-hidden');
          }
        }, 800);
      }
    });
  }

  [cineCustomControls, nativeSourcesDrawer, playerBackToCatalogBtn, floatingOpenChatBtn].forEach((el) => {
    if (!el) return;
    el.addEventListener('mouseenter', () => {
      isHoveringControlsOrMenu = true;
      showPlayerControlsAndScheduleHide();
    });
    el.addEventListener('mouseleave', () => {
      isHoveringControlsOrMenu = false;
      showPlayerControlsAndScheduleHide();
    });
  });

  [nativeSeekBar, nativeVolumeBar].forEach((slider) => {
    if (!slider) return;
    slider.addEventListener('pointerdown', () => {
      isDraggingSeekOrVolume = true;
      showPlayerControlsAndScheduleHide();
    });
  });

  window.addEventListener('pointerup', () => {
    if (isDraggingSeekOrVolume) {
      isDraggingSeekOrVolume = false;
      showPlayerControlsAndScheduleHide();
      hideSeekPreviewTooltip();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!cinemaRoomView || cinemaRoomView.classList.contains('hidden')) return;
    showPlayerControlsAndScheduleHide();

    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const openModal = document.querySelector('.modal-backdrop:not(.hidden)');
    if (openModal) return;

    const target = e.target;
    const tag = target && target.tagName ? String(target.tagName).toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (target && target.isContentEditable)) {
      return;
    }

    const key = e.key;
    const lower = String(key || '').toLowerCase();

    if (key === ' ' || lower === 'k') {
      if (key === ' ' && (tag === 'button' || tag === 'a' || tag === 'summary')) return;
      e.preventDefault();
      toggleNativePlayPause();
      return;
    }
    if (key === 'ArrowLeft' || lower === 'j') {
      if (!iCanControl()) return;
      e.preventDefault();
      requestHostSeekBy(-10);
      return;
    }
    if (key === 'ArrowRight' || lower === 'l') {
      if (!iCanControl()) return;
      e.preventDefault();
      requestHostSeekBy(10);
      return;
    }
    if (key === 'ArrowUp') {
      e.preventDefault();
      userAudioMuted = false;
      userAudioVolume = Math.min(1, Math.round(((userAudioVolume || 0) + 0.1) * 100) / 100);
      applyAudioMuteAndVolumeUi();
      return;
    }
    if (key === 'ArrowDown') {
      e.preventDefault();
      userAudioVolume = Math.max(0, Math.round(((userAudioVolume || 0) - 0.1) * 100) / 100);
      userAudioMuted = userAudioVolume === 0;
      applyAudioMuteAndVolumeUi();
      return;
    }
    if (lower === 'm') {
      e.preventDefault();
      userAudioMuted = !userAudioMuted;
      if (!userAudioMuted && userAudioVolume === 0) userAudioVolume = 1;
      applyAudioMuteAndVolumeUi();
      return;
    }
    if (lower === 'f') {
      e.preventDefault();
      toggleNativeFullscreen();
    }
  });

  const SEEK_PREVIEW_CACHE_MAX = 140;
  const SEEK_PREVIEW_CANVAS_MAX_W = 240;
  const SEEK_PREVIEW_CANVAS_MAX_H = 135;
  const SEEK_PREVIEW_DEBOUNCE_MS = 120;
  const SEEK_PREVIEW_LOAD_TIMEOUT_MS = 25000;
  const SEEK_PREVIEW_SEEK_TIMEOUT_MS = 12000;
  const SEEK_PREVIEW_MAX_FAILURES = 5;
  // Nunca deixa a prévia presa em "Carregando cena...": depois deste tempo mostra o quadro mais próximo ou só o tempo.
  const SEEK_PREVIEW_WATCHDOG_MS = 2500;
  const SEEK_PREVIEW_PREWARM_DELAY_MS = 1000;
  const SEEK_PREVIEW_PLAYBACK_SNAPSHOT_INTERVAL_MS = 15000;

  let thumbFetchDebounceTimer = null;
  let seekPreviewPrewarmTimer = null;
  let lastPlaybackSnapshotMs = 0;
  let pendingThumbDebounceKey = '';
  let seekPreviewWatchdogTimer = null;
  let lastPreviewSnappedSec = -1;
  let lastPreviewFileId = '';
  let lastPreviewHoverTimeSec = -1;
  let isSeekPreviewTooltipVisible = false;

  let seekPreviewVideoEl = null;
  let seekPreviewVideoSrc = '';
  let seekPreviewVideoFileId = '';
  let seekPreviewVideoReady = false;
  let seekPreviewVideoLoadingPromise = null;
  let seekPreviewVideoBusy = false;
  let seekPreviewActiveCaptureKey = '';
  let seekPreviewPendingJob = null;
  let seekPreviewCaptureToken = 0;
  let seekPreviewCanvas = null;
  const seekPreviewFailureCountByFile = new Map();
  const seekPreviewUnsupportedFiles = new Set();

  // Prévias densas da barra (estilo Netflix): pacote com um quadro a cada 10 s gerado pelo robô de prévias.
  // É baixado assim que o filme abre; o hover só troca a imagem, sem buscar nada no Drive.
  const TRICKPLAY_MAX_FILES = 3;
  const TRICKPLAY_RETRY_MISSING_MS = 5 * 60 * 1000;
  const trickplayByFile = new Map();

  function getTrickplayStore(fileId) {
    const entry = fileId ? trickplayByFile.get(fileId) : null;
    return entry && entry.store ? entry.store : null;
  }

  function applyTrickplayAspect(store) {
    if (!seekPreviewTooltip || !store || !store.header) return;
    const w = Number(store.header.width) || 0;
    const h = Number(store.header.height) || 0;
    if (w > 0 && h > 0) {
      // Mantém a proporção do filme (2.39:1, 16:9...) sem cortar as laterais da cena.
      const ratio = Math.min(2.4, Math.max(1.33, w / h));
      seekPreviewTooltip.style.setProperty('--seek-preview-ar', String(ratio));
    }
  }

  function refreshVisibleTrickplayPreview(fileId) {
    if (!isSeekPreviewTooltipVisible || lastPreviewFileId !== fileId || lastPreviewHoverTimeSec < 0) return;
    const store = getTrickplayStore(fileId);
    if (!store) return;
    const showingTrickplay = Boolean(seekPreviewImg && !seekPreviewImg.classList.contains('hidden') &&
      String(seekPreviewImg.src || '').startsWith('blob:'));
    const shownIndex = showingTrickplay ? seekPreviewImg.dataset.tileIndex : undefined;
    const hit = store.lookup(lastPreviewHoverTimeSec);
    if (hit && hit.url && String(hit.index) !== shownIndex) {
      showSeekPreviewImage(hit.url, fileId, { tileIndex: hit.index, tileTimestamp: hit.time });
    }
  }

  function ensureTrickplayForFile(fileId) {
    const driveId = extractDriveFileId(fileId) || fileId;
    if (!driveId || !/^[a-zA-Z0-9_-]{10,}$/.test(driveId)) return;
    if (!window.CineTrickplay || typeof window.CineTrickplay.loadTrickplay !== 'function') return;
    const existing = trickplayByFile.get(driveId);
    if (existing) {
      if (existing.status !== 'missing' && existing.status !== 'error') return;
      if (Date.now() - existing.at < TRICKPLAY_RETRY_MISSING_MS) return;
    }
    const entry = { status: 'loading', store: null, at: Date.now() };
    trickplayByFile.set(driveId, entry);
    while (trickplayByFile.size > TRICKPLAY_MAX_FILES) {
      const oldestKey = trickplayByFile.keys().next().value;
      const oldest = trickplayByFile.get(oldestKey);
      if (oldest && oldest.store) oldest.store.dispose();
      trickplayByFile.delete(oldestKey);
    }
    window.CineTrickplay.loadTrickplay(`/api/videos/${encodeURIComponent(driveId)}/trickplay.bin`, {
      onProgress: (store) => {
        if (trickplayByFile.get(driveId) !== entry) return;
        if (!entry.store) {
          entry.store = store;
          applyTrickplayAspect(store);
        }
        entry.status = store.complete() ? 'ready' : 'streaming';
        refreshVisibleTrickplayPreview(driveId);
      }
    }).then((result) => {
      if (!result || !result.store) {
        entry.status = 'missing';
        entry.at = Date.now();
        return null;
      }
      return result.done.then(() => {
        entry.status = 'ready';
        refreshVisibleTrickplayPreview(driveId);
      });
    }).catch(() => {
      // Pacote interrompido: o que já chegou continua valendo; sem nada, volta para a captura antiga.
      entry.status = entry.store && entry.store.size() > 0 ? 'ready' : 'error';
      entry.at = Date.now();
    });
  }

  function tryShowTrickplayPreview(fileId, targetSec) {
    const store = getTrickplayStore(extractDriveFileId(fileId) || fileId);
    if (!store) return false;
    const hit = store.lookup(targetSec);
    if (!hit || !hit.url) return false;
    showSeekPreviewImage(hit.url, fileId, { tileIndex: hit.index, tileTimestamp: hit.time });
    return true;
  }

  let seekPreviewStoryboardPollTimer = null;

  function isDenseStoryboardMeta(meta) {
    if (!meta || meta.available === false || !meta.spriteUrl) return false;
    if (meta.dense === true) return true;
    const tilesCount = Array.isArray(meta.tiles) ? meta.tiles.length : 0;
    const gridCount = (Number(meta.cols) || 0) * (Number(meta.rows) || 0);
    return Math.max(tilesCount, gridCount) >= 24;
  }

  // Renderização GPU 0 ms estilo Netflix/Prime Video via CSS background-position (sem recodificar canvas).
  function showSeekPreviewSpriteTile(fileId, targetSec, meta) {
    if (!seekPreviewSprite || !seekPreviewPlaceholder || !meta || !meta.spriteUrl) return null;
    const img = clientSpriteImageCache.get(fileId);
    if (!img || img === 'loading' || img === 'error' || !img.naturalWidth || !img.naturalHeight) return null;

    const cols = Math.max(1, Number(meta.cols) || 2);
    const rows = Math.max(1, Number(meta.rows) || 2);
    const tiles = Array.isArray(meta.tiles) ? meta.tiles : [];
    const totalGrid = cols * rows;
    const count = Math.min(totalGrid, Math.max(1, Number(meta.count) || (tiles.length > 0 ? tiles.length : totalGrid)));
    const dur = Math.max(1, Number(meta.duration) || getEffectiveDuration() || 1);

    let chosenIdx = 0;
    let tileTime = 0;
    if (tiles.length > 0) {
      let bestTile = tiles[0];
      let bestIdx = typeof bestTile.tileIndex === 'number' ? bestTile.tileIndex : 0;
      let bestDelta = Math.abs((bestTile.t || 0) - targetSec);
      for (let i = 1; i < tiles.length; i += 1) {
        const d = Math.abs((tiles[i].t || 0) - targetSec);
        if (d < bestDelta) {
          bestDelta = d;
          bestTile = tiles[i];
          bestIdx = typeof tiles[i].tileIndex === 'number' ? tiles[i].tileIndex : i;
        }
      }
      chosenIdx = Math.min(totalGrid - 1, Math.max(0, bestIdx));
      tileTime = typeof bestTile.t === 'number' ? bestTile.t : 0;
    } else {
      chosenIdx = Math.min(count - 1, Math.max(0, Math.floor((targetSec / dur) * count)));
      tileTime = Math.round(((chosenIdx + 0.5) / count) * dur);
    }

    const col = chosenIdx % cols;
    const row = Math.floor(chosenIdx / cols);
    const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
    const posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;

    if (seekPreviewSprite.dataset.spriteUrl !== meta.spriteUrl) {
      seekPreviewSprite.style.backgroundImage = `url("${meta.spriteUrl.replace(/"/g, '%22')}")`;
      seekPreviewSprite.dataset.spriteUrl = meta.spriteUrl;
    }
    seekPreviewSprite.style.backgroundSize = `${cols * 100}% ${rows * 100}%`;
    seekPreviewSprite.style.backgroundPosition = `${posX}% ${posY}%`;
    seekPreviewSprite.dataset.previewFileId = String(fileId || '');
    seekPreviewSprite.dataset.tileIndex = String(chosenIdx);
    seekPreviewSprite.dataset.tileTimestamp = String(tileTime);

    clearSeekPreviewWatchdog();
    seekPreviewSprite.classList.remove('hidden');
    if (seekPreviewImg) seekPreviewImg.classList.add('hidden');
    seekPreviewPlaceholder.classList.add('hidden');

    return {
      tileIndex: chosenIdx,
      tileTime,
      deltaSec: Math.abs(tileTime - targetSec),
      dense: isDenseStoryboardMeta(meta)
    };
  }

  function showSeekPreviewImage(srcUrl, fileId, attrs = {}) {
    if (!seekPreviewImg || !seekPreviewPlaceholder || !srcUrl) return;
    if (seekPreviewSprite) seekPreviewSprite.classList.add('hidden');
    seekPreviewImg.dataset.previewFileId = String(fileId || '');
    if (attrs.tileIndex !== undefined) {
      seekPreviewImg.dataset.tileIndex = String(attrs.tileIndex);
    } else {
      delete seekPreviewImg.dataset.tileIndex;
    }
    if (attrs.tileTimestamp !== undefined) {
      seekPreviewImg.dataset.tileTimestamp = String(attrs.tileTimestamp);
    } else {
      delete seekPreviewImg.dataset.tileTimestamp;
    }
    clearSeekPreviewWatchdog();
    seekPreviewImg.src = srcUrl;
    seekPreviewImg.classList.remove('hidden');
    seekPreviewPlaceholder.classList.add('hidden');
  }

  function showSeekPreviewPlaceholder(text = 'Prévia da cena') {
    if (seekPreviewSprite) {
      seekPreviewSprite.classList.add('hidden');
      delete seekPreviewSprite.dataset.previewFileId;
    }
    if (seekPreviewImg) {
      seekPreviewImg.classList.add('hidden');
      seekPreviewImg.removeAttribute('src');
      delete seekPreviewImg.dataset.previewFileId;
      delete seekPreviewImg.dataset.tileIndex;
      delete seekPreviewImg.dataset.tileTimestamp;
    }
    if (seekPreviewPlaceholder) {
      seekPreviewPlaceholder.classList.remove('hidden');
    }
    if (seekPreviewStatusText) {
      seekPreviewStatusText.textContent = text;
    }
  }

  if (seekPreviewImg && !seekPreviewImg.dataset.errorBound) {
    seekPreviewImg.dataset.errorBound = '1';
    seekPreviewImg.addEventListener('error', () => {
      showSeekPreviewPlaceholder('Prévia de tempo');
    });
  }

  function cachePreviewFrame(cacheKey, dataUrl) {
    if (!cacheKey || !dataUrl) return;
    if (clientThumbFrameCache.has(cacheKey)) {
      clientThumbFrameCache.delete(cacheKey);
    }
    clientThumbFrameCache.set(cacheKey, dataUrl);
    while (clientThumbFrameCache.size > SEEK_PREVIEW_CACHE_MAX) {
      const oldestKey = clientThumbFrameCache.keys().next().value;
      const oldestVal = clientThumbFrameCache.get(oldestKey);
      clientThumbFrameCache.delete(oldestKey);
      if (typeof oldestVal === 'string' && oldestVal.startsWith('blob:')) {
        try { URL.revokeObjectURL(oldestVal); } catch (_) {}
      }
    }
  }

  function verifyImageUrl(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(false);
      const probe = new Image();
      probe.onload = () => resolve(Boolean(probe.naturalWidth > 0 && probe.naturalHeight > 0));
      probe.onerror = () => resolve(false);
      probe.src = url;
    });
  }

  function resolvePreviewStreamUrl(fileId) {
    const driveId = extractDriveFileId(fileId);
    const directStream = driveId ? `/api/videos/${encodeURIComponent(driveId)}/stream?chunkMB=4` : '';
    const rawCandidate =
      activeCustomStreamUrl ||
      (nativeVideo && (nativeVideo.currentSrc || nativeVideo.src)) ||
      directStream;
    // HLS, blob: (MSE) ou outra origem não servem para capturar quadro: usa o stream do Drive na mesma origem.
    if (!rawCandidate || /\.m3u8(\?|$)/i.test(rawCandidate) || /^blob:/i.test(rawCandidate)) return directStream;
    try {
      const parsed = new URL(rawCandidate, window.location.origin);
      if (parsed.origin !== window.location.origin) return directStream;
      if (/^\/api\/(videos\/[a-zA-Z0-9_-]+\/stream|gdrive\/stream\/[a-zA-Z0-9_-]+)$/.test(parsed.pathname)) {
        parsed.searchParams.set('chunkMB', '4');
      }
      return `${parsed.pathname}${parsed.search}`;
    } catch (_) {
      return '';
    }
  }

  function drawVideoFrameToDataUrl(videoEl) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
      return null;
    }
    try {
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const scale = Math.min(SEEK_PREVIEW_CANVAS_MAX_W / vw, SEEK_PREVIEW_CANVAS_MAX_H / vh, 1);
      const cw = Math.max(80, Math.round(vw * scale));
      const ch = Math.max(45, Math.round(vh * scale));
      if (!seekPreviewCanvas) {
        seekPreviewCanvas = document.createElement('canvas');
      }
      if (seekPreviewCanvas.width !== cw) seekPreviewCanvas.width = cw;
      if (seekPreviewCanvas.height !== ch) seekPreviewCanvas.height = ch;
      const ctx = seekPreviewCanvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(videoEl, 0, 0, cw, ch);
      const dataUrl = seekPreviewCanvas.toDataURL('image/jpeg', 0.82);
      if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length < 300) {
        return null;
      }
      return dataUrl;
    } catch (err) {
      if (err && err.name === 'SecurityError') {
        return 'SECURITY_ERROR';
      }
      return null;
    }
  }

  function getActivePreviewFileId() {
    return (
      (roomState &&
        roomState.media &&
        (roomState.media.driveFileId ||
          extractDriveFileId(
            roomState.media.rawUrl ||
              roomState.media.streamUrl ||
              roomState.media.mediaUrl ||
              roomState.media.recommendedCustomPlayerUrl
          ))) ||
      extractDriveFileId(activeCustomStreamUrl) ||
      activeCustomStreamUrl ||
      ''
    );
  }

  function findNearestCachedPreviewFrame(fileId, targetSec, maxDeltaSec = 90) {
    if (!fileId) return null;
    const prefix = `${fileId}:`;
    let bestDataUrl = null;
    let bestDelta = Infinity;
    let bestSec = -1;
    for (const [key, val] of clientThumbFrameCache.entries()) {
      if (!key.startsWith(prefix)) continue;
      if (!val || val === 'loading' || val === 'error') continue;
      const sec = Number(key.slice(prefix.length));
      if (!Number.isFinite(sec)) continue;
      const delta = Math.abs(sec - targetSec);
      if (delta <= maxDeltaSec && delta < bestDelta) {
        bestDelta = delta;
        bestDataUrl = val;
        bestSec = sec;
      }
    }
    return bestDataUrl ? { dataUrl: bestDataUrl, tileTime: bestSec, deltaSec: bestDelta } : null;
  }

  function resetSeekPreviewCaptureState() {
    seekPreviewCaptureToken += 1;
    if (thumbFetchDebounceTimer) {
      clearTimeout(thumbFetchDebounceTimer);
      thumbFetchDebounceTimer = null;
    }
    if (seekPreviewPrewarmTimer) {
      clearTimeout(seekPreviewPrewarmTimer);
      seekPreviewPrewarmTimer = null;
    }
    if (seekPreviewStoryboardPollTimer) {
      clearTimeout(seekPreviewStoryboardPollTimer);
      seekPreviewStoryboardPollTimer = null;
    }
    lastPlaybackSnapshotMs = 0;
    pendingThumbDebounceKey = '';
    seekPreviewPendingJob = null;
    seekPreviewActiveCaptureKey = '';
    seekPreviewVideoBusy = false;
    seekPreviewVideoReady = false;
    seekPreviewVideoLoadingPromise = null;
    lastPreviewFileId = '';
    lastPreviewSnappedSec = -1;
    lastPreviewHoverTimeSec = -1;

    if (seekPreviewVideoEl) {
      try {
        seekPreviewVideoEl.pause();
        seekPreviewVideoEl.removeAttribute('src');
        seekPreviewVideoEl.load();
      } catch (_) {}
      seekPreviewVideoEl = null;
    }
    seekPreviewVideoSrc = '';
    seekPreviewVideoFileId = '';
    hideSeekPreviewTooltip();
    showSeekPreviewPlaceholder('Prévia da cena');
  }

  function ensureSeekPreviewVideoLoaded(fileId, streamUrl, token) {
    if (
      seekPreviewVideoEl &&
      seekPreviewVideoReady &&
      !seekPreviewVideoEl.error &&
      seekPreviewVideoFileId === fileId &&
      seekPreviewVideoSrc === streamUrl
    ) {
      return Promise.resolve(seekPreviewVideoEl);
    }
    if (
      seekPreviewVideoLoadingPromise &&
      seekPreviewVideoFileId === fileId &&
      seekPreviewVideoSrc === streamUrl
    ) {
      return seekPreviewVideoLoadingPromise;
    }

    if (seekPreviewVideoEl) {
      try {
        seekPreviewVideoEl.pause();
        seekPreviewVideoEl.removeAttribute('src');
        seekPreviewVideoEl.load();
      } catch (_) {}
    }

    const v = document.createElement('video');
    v.muted = true;
    v.defaultMuted = true;
    v.volume = 0;
    v.playsInline = true;
    v.preload = 'metadata';
    v.setAttribute('playsinline', '');
    v.setAttribute('muted', '');

    seekPreviewVideoEl = v;
    seekPreviewVideoFileId = fileId;
    seekPreviewVideoSrc = streamUrl;
    seekPreviewVideoReady = false;

    const loadPromise = new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        v.removeEventListener('loadedmetadata', onReady);
        v.removeEventListener('loadeddata', onReady);
        v.removeEventListener('error', onError);
      };
      const onReady = () => {
        if (settled) return;
        if (token !== seekPreviewCaptureToken || seekPreviewVideoEl !== v) {
          settled = true;
          cleanup();
          reject(new Error('Preview aborted'));
          return;
        }
        if (v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0) {
          settled = true;
          cleanup();
          seekPreviewVideoReady = true;
          resolve(v);
        }
      };
      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        seekPreviewVideoReady = false;
        if (seekPreviewVideoLoadingPromise === loadPromise) seekPreviewVideoLoadingPromise = null;
        const code = v.error ? v.error.code : 0;
        const err = new Error(`Preview video load error (${code})`);
        err.fatalMedia = code === 3 || code === 4;
        reject(err);
      };
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        seekPreviewVideoReady = false;
        if (seekPreviewVideoLoadingPromise === loadPromise) seekPreviewVideoLoadingPromise = null;
        reject(new Error('Preview video metadata timeout'));
      }, SEEK_PREVIEW_LOAD_TIMEOUT_MS);

      v.addEventListener('loadedmetadata', onReady);
      v.addEventListener('loadeddata', onReady);
      v.addEventListener('error', onError);
      v.src = streamUrl;
      v.load();
    });

    seekPreviewVideoLoadingPromise = loadPromise;
    return loadPromise;
  }

  function waitNextPaintOrTimeout(ms = 45) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      setTimeout(finish, ms);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => finish());
      }
    });
  }

  async function seekAndCapturePreviewFrame(videoEl, targetSec, token) {
    if (!videoEl || token !== seekPreviewCaptureToken) return null;
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : 0;
    if (dur <= 0) return null;

    const minT = Math.min(0.5, dur * 0.05);
    const maxT = Math.max(minT, dur - 0.5);
    const clampedTarget = Math.min(maxT, Math.max(minT, Number(targetSec) || 0));

    if (
      Math.abs((videoEl.currentTime || 0) - clampedTarget) < 0.2 &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0
    ) {
      return drawVideoFrameToDataUrl(videoEl);
    }

    const seekOk = await new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        videoEl.removeEventListener('seeked', onSeeked);
        videoEl.removeEventListener('loadeddata', onData);
        videoEl.removeEventListener('canplay', onData);
        videoEl.removeEventListener('error', onErr);
      };
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ok);
      };
      let seekedFired = false;
      const tryComplete = () => {
        if (token !== seekPreviewCaptureToken) return finish(false);
        if (seekedFired && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          finish(true);
        }
      };
      const onSeeked = () => {
        seekedFired = true;
        tryComplete();
      };
      const onData = () => {
        tryComplete();
      };
      const onErr = () => finish(false);

      timer = setTimeout(() => {
        if (token === seekPreviewCaptureToken && seekedFired && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          finish(true);
        } else {
          finish(false);
        }
      }, SEEK_PREVIEW_SEEK_TIMEOUT_MS);

      videoEl.addEventListener('seeked', onSeeked);
      videoEl.addEventListener('loadeddata', onData);
      videoEl.addEventListener('canplay', onData);
      videoEl.addEventListener('error', onErr);

      try {
        // Com preload="metadata", o MultiBufferDataSource do Chromium aborta cada resposta após 128 KB,
        // causando 10+ requisições Range sequenciais em clusters MKV. Alternar para "auto" durante o seek
        // permite ler o bloco ?chunkMB=2 inteiro em 1 única requisição (~1.5s).
        videoEl.preload = 'auto';
        videoEl.currentTime = clampedTarget;
      } catch (_) {
        finish(false);
      }
    });

    try {
      videoEl.preload = 'metadata';
    } catch (_) {}

    if (!seekOk || token !== seekPreviewCaptureToken) return null;
    await waitNextPaintOrTimeout(45);
    if (token !== seekPreviewCaptureToken) return null;
    return drawVideoFrameToDataUrl(videoEl);
  }

  function canPrewarmSeekPreview() {
    return Boolean(
      !isLoadSequenceActive &&
        nativeVideo &&
        nativeVideo.readyState >= 2 &&
        !nativeVideo.seeking &&
        playerState !== 'loading' &&
        playerState !== 'seeking' &&
        playerState !== 'error'
    );
  }

  function canCaptureHoverPreview() {
    // O vídeo oculto da prévia é independente do player principal: só espera a carga inicial do filme.
    return !isLoadSequenceActive;
  }

  function scheduleSeekPreviewPrewarm() {
    if (seekPreviewVideoReady || seekPreviewVideoLoadingPromise || seekPreviewPrewarmTimer) return;
    if (!canPrewarmSeekPreview()) return;
    const fileId = getActivePreviewFileId();
    if (!fileId || seekPreviewUnsupportedFiles.has(fileId)) return;
    // Se já existe storyboard denso estilo Netflix (ou ainda estamos consultando), não gasta banda abrindo um 2º <video>.
    const existingMeta = clientThumbMetaCache.get(fileId);
    if (isDenseStoryboardMeta(existingMeta)) return;
    const streamUrl = resolvePreviewStreamUrl(fileId);
    if (!streamUrl) return;
    const token = seekPreviewCaptureToken;

    seekPreviewPrewarmTimer = setTimeout(() => {
      seekPreviewPrewarmTimer = null;
      if (token !== seekPreviewCaptureToken) return;
      if (seekPreviewVideoReady || seekPreviewVideoLoadingPromise) return;
      if (!canPrewarmSeekPreview()) return;
      const curFileId = getActivePreviewFileId();
      if (isDenseStoryboardMeta(clientThumbMetaCache.get(curFileId))) return;
      const curUrl = resolvePreviewStreamUrl(curFileId);
      if (!curFileId || !curUrl || seekPreviewUnsupportedFiles.has(curFileId)) return;
      ensureSeekPreviewVideoLoaded(curFileId, curUrl, token).catch(() => {});
    }, SEEK_PREVIEW_PREWARM_DELAY_MS);
  }

  function maybeSnapshotCurrentPlaybackFrame() {
    if (!nativeVideo || nativeVideo.paused || nativeVideo.seeking || nativeVideo.readyState < 2 || !nativeVideo.videoWidth) {
      return;
    }
    const now = Date.now();
    if (now - lastPlaybackSnapshotMs < SEEK_PREVIEW_PLAYBACK_SNAPSHOT_INTERVAL_MS) return;
    const fileId = getActivePreviewFileId();
    const dur = getEffectiveDuration();
    if (!fileId || dur <= 0) return;
    const meta = clientThumbMetaCache.get(fileId);
    const step = (meta && meta.intervalSeconds) || (dur > 1800 ? 10 : 5);
    const snapped = Math.max(0, Math.floor((nativeVideo.currentTime || 0) / step) * step);
    const cacheKey = `${fileId}:${snapped}`;
    const existing = clientThumbFrameCache.get(cacheKey);
    if (existing && existing !== 'loading' && existing !== 'error') {
      lastPlaybackSnapshotMs = now;
      return;
    }
    const frame = drawVideoFrameToDataUrl(nativeVideo);
    if (frame && frame !== 'SECURITY_ERROR') {
      cachePreviewFrame(cacheKey, frame);
      lastPlaybackSnapshotMs = now;
    }
  }

  function retryVisibleSeekPreviewIfNeeded() {
    if (!isSeekPreviewTooltipVisible || !lastPreviewFileId || lastPreviewHoverTimeSec < 0) return;
    if (!canCaptureHoverPreview()) return;
    const dur = getEffectiveDuration();
    if (dur <= 0) return;
    const meta = clientThumbMetaCache.get(lastPreviewFileId);
    const intervalSec = (meta && meta.intervalSeconds) || (dur > 1800 ? 10 : 5);
    requestSceneThumbnailFrame(lastPreviewFileId, lastPreviewHoverTimeSec, intervalSec);
  }

  if (nativeVideo) {
    nativeVideo.addEventListener('loadedmetadata', () => {
      retryVisibleSeekPreviewIfNeeded();
    });
    nativeVideo.addEventListener('loadeddata', () => {
      scheduleSeekPreviewPrewarm();
      retryVisibleSeekPreviewIfNeeded();
    });
    nativeVideo.addEventListener('canplay', () => {
      scheduleSeekPreviewPrewarm();
      retryVisibleSeekPreviewIfNeeded();
    });
    nativeVideo.addEventListener('playing', () => {
      scheduleSeekPreviewPrewarm();
      retryVisibleSeekPreviewIfNeeded();
    });
    nativeVideo.addEventListener('seeked', () => {
      retryVisibleSeekPreviewIfNeeded();
    });
    nativeVideo.addEventListener('timeupdate', maybeSnapshotCurrentPlaybackFrame);
  }

  async function fetchServerThumbnailFallback(fileId, snapped, cacheKey, token) {
    if (!fileId || token !== seekPreviewCaptureToken) return false;
    const meta = clientThumbMetaCache.get(fileId);
    if (meta && meta.available === false) return false;
    if (clientThumbFrameCache.get(cacheKey) === 'loading' || clientThumbFrameCache.get(cacheKey) === 'error') {
      return false;
    }
    clientThumbFrameCache.set(cacheKey, 'loading');
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/thumbnails/frame?t=${snapped}`);
      if (!res.ok) throw new Error('Thumb unavailable');
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.startsWith('image/')) throw new Error('Non-image thumb response');
      const blob = await res.blob();
      if (!blob || blob.size < 100) throw new Error('Empty thumb');
      const objectUrl = URL.createObjectURL(blob);
      const valid = await verifyImageUrl(objectUrl);
      if (!valid) {
        try { URL.revokeObjectURL(objectUrl); } catch (_) {}
        throw new Error('Undecodable thumb image');
      }
      if (token !== seekPreviewCaptureToken) {
        try { URL.revokeObjectURL(objectUrl); } catch (_) {}
        return false;
      }
      cachePreviewFrame(cacheKey, objectUrl);
      if (isSeekPreviewTooltipVisible && lastPreviewFileId === fileId && lastPreviewSnappedSec === snapped) {
        showSeekPreviewImage(objectUrl, fileId, { tileTimestamp: String(snapped) });
      }
      return true;
    } catch (_) {
      clientThumbFrameCache.set(cacheKey, 'error');
      return false;
    }
  }

  async function pumpSeekPreviewCaptureQueue() {
    if (seekPreviewVideoBusy) return;
    seekPreviewVideoBusy = true;

    try {
      while (seekPreviewPendingJob) {
        const job = seekPreviewPendingJob;
        seekPreviewPendingJob = null;

        if (job.token !== seekPreviewCaptureToken) break;
        if (!isSeekPreviewTooltipVisible) break;
        if (!canCaptureHoverPreview()) break;
        if (isDenseStoryboardMeta(clientThumbMetaCache.get(job.fileId))) {
          showSeekPreviewSpriteTile(job.fileId, job.targetSec, clientThumbMetaCache.get(job.fileId));
          continue;
        }

        const existing = clientThumbFrameCache.get(job.cacheKey);
        if (existing && existing !== 'loading' && existing !== 'error') {
          if (isSeekPreviewTooltipVisible && lastPreviewFileId === job.fileId && lastPreviewSnappedSec === job.snapped) {
            showSeekPreviewImage(existing, job.fileId, { tileTimestamp: String(job.snapped) });
          }
          continue;
        }

        seekPreviewActiveCaptureKey = job.cacheKey;
        let captured = null;

        if (job.streamUrl && !seekPreviewUnsupportedFiles.has(job.fileId)) {
          try {
            const v = await ensureSeekPreviewVideoLoaded(job.fileId, job.streamUrl, job.token);
            if (job.token !== seekPreviewCaptureToken) break;
            // Se o usuário já moveu o cursor para outro tempo enquanto os metadados carregavam, pula direto para o alvo atual.
            if (seekPreviewPendingJob) {
              seekPreviewActiveCaptureKey = '';
              continue;
            }
            if (!isSeekPreviewTooltipVisible) break;
            const result = await seekAndCapturePreviewFrame(v, job.snapped, job.token);
            if (result === 'SECURITY_ERROR') {
              seekPreviewUnsupportedFiles.add(job.fileId);
            } else if (result) {
              captured = result;
              seekPreviewFailureCountByFile.set(job.fileId, 0);
            } else {
              const fails = (seekPreviewFailureCountByFile.get(job.fileId) || 0) + 1;
              seekPreviewFailureCountByFile.set(job.fileId, fails);
              if (fails >= SEEK_PREVIEW_MAX_FAILURES) seekPreviewUnsupportedFiles.add(job.fileId);
            }
          } catch (err) {
            if (job.token !== seekPreviewCaptureToken) break;
            if (err && err.fatalMedia) {
              seekPreviewUnsupportedFiles.add(job.fileId);
            } else {
              const fails = (seekPreviewFailureCountByFile.get(job.fileId) || 0) + 1;
              seekPreviewFailureCountByFile.set(job.fileId, fails);
              if (fails >= SEEK_PREVIEW_MAX_FAILURES) seekPreviewUnsupportedFiles.add(job.fileId);
            }
          }
        }

        if (captured && job.token === seekPreviewCaptureToken) {
          cachePreviewFrame(job.cacheKey, captured);
          const stillShowingPlaceholder = Boolean(
            seekPreviewImg &&
              (seekPreviewImg.classList.contains('hidden') || seekPreviewImg.dataset.previewFileId !== job.fileId)
          );
          if (
            isSeekPreviewTooltipVisible &&
            lastPreviewFileId === job.fileId &&
            (lastPreviewSnappedSec === job.snapped || stillShowingPlaceholder)
          ) {
            showSeekPreviewImage(captured, job.fileId, { tileTimestamp: String(job.snapped) });
          }
        } else if (job.token === seekPreviewCaptureToken) {
          const fallbackOk = await fetchServerThumbnailFallback(job.fileId, job.snapped, job.cacheKey, job.token);
          if (!fallbackOk && isSeekPreviewTooltipVisible && lastPreviewFileId === job.fileId) {
            showSeekPreviewFallback(job.fileId, lastPreviewHoverTimeSec);
          }
        }

        seekPreviewActiveCaptureKey = '';
      }
    } finally {
      seekPreviewActiveCaptureKey = '';
      seekPreviewVideoBusy = false;
      if (seekPreviewPendingJob && isSeekPreviewTooltipVisible && canCaptureHoverPreview()) {
        pumpSeekPreviewCaptureQueue();
      }
    }
  }

  function preloadSpriteImageForFile(fileId, spriteUrl) {
    if (!fileId || !spriteUrl) return;
    const cur = clientSpriteImageCache.get(fileId);
    if (cur && cur !== 'error' && (cur === 'loading' || cur.dataset?.spriteUrl === spriteUrl)) return;
    clientSpriteImageCache.set(fileId, 'loading');
    const img = new Image();
    img.dataset.spriteUrl = spriteUrl;
    try {
      const resolved = new URL(spriteUrl, window.location.origin);
      if (resolved.origin !== window.location.origin) {
        img.crossOrigin = 'anonymous';
      }
    } catch (_) {}
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        clientSpriteImageCache.set(fileId, img);
        if (
          isSeekPreviewTooltipVisible &&
          lastPreviewFileId === fileId &&
          lastPreviewHoverTimeSec >= 0
        ) {
          const meta = clientThumbMetaCache.get(fileId);
          if (isDenseStoryboardMeta(meta)) {
            showSeekPreviewSpriteTile(fileId, lastPreviewHoverTimeSec, meta);
          } else if (
            seekPreviewImg &&
            seekPreviewImg.classList.contains('hidden') &&
            (!seekPreviewSprite || seekPreviewSprite.classList.contains('hidden'))
          ) {
            showSeekPreviewSpriteTile(fileId, lastPreviewHoverTimeSec, meta);
          }
        }
      } else {
        clientSpriteImageCache.set(fileId, 'error');
      }
    };
    img.onerror = () => {
      clientSpriteImageCache.set(fileId, 'error');
    };
    img.src = spriteUrl;
  }

  function scheduleStoryboardUpgradePoll(fileId) {
    if (!fileId || seekPreviewStoryboardPollTimer) return;
    const token = seekPreviewCaptureToken;
    seekPreviewStoryboardPollTimer = setTimeout(async () => {
      seekPreviewStoryboardPollTimer = null;
      if (token !== seekPreviewCaptureToken || getActivePreviewFileId() !== fileId) return;
      if (isDenseStoryboardMeta(clientThumbMetaCache.get(fileId))) return;
      await preloadThumbnailMetaForVideo(fileId, { forceRefresh: true });
    }, 75000);
  }

  async function preloadThumbnailMetaForVideo(fileId, { forceRefresh = false } = {}) {
    if (!fileId) return;
    ensureTrickplayForFile(fileId);
    const existing = clientThumbMetaCache.get(fileId);
    if (existing && !forceRefresh) {
      if (existing.available !== false && existing.spriteUrl) {
        preloadSpriteImageForFile(fileId, existing.spriteUrl);
      }
      return;
    }
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/thumbnails/meta`, {
        cache: forceRefresh ? 'no-store' : 'default'
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && contentType.includes('application/json')) {
        const meta = await res.json();
        clientThumbMetaCache.set(fileId, meta);
        if (meta && meta.available !== false && meta.spriteUrl) {
          preloadSpriteImageForFile(fileId, meta.spriteUrl);
        }
        if (isDenseStoryboardMeta(meta)) {
          if (seekPreviewPrewarmTimer) {
            clearTimeout(seekPreviewPrewarmTimer);
            seekPreviewPrewarmTimer = null;
          }
          if (seekPreviewPendingJob && seekPreviewPendingJob.fileId === fileId) {
            seekPreviewPendingJob = null;
          }
        } else if (meta?.previewRobot?.autoTrigger) {
          scheduleStoryboardUpgradePoll(fileId);
        }
      }
    } catch (_) {}
  }

  function clearSeekPreviewWatchdog() {
    if (seekPreviewWatchdogTimer) {
      clearTimeout(seekPreviewWatchdogTimer);
      seekPreviewWatchdogTimer = null;
    }
  }

  // Mostra o melhor substituto disponível: quadro já capturado mais próximo, bloco do sprite ou só o tempo.
  function showSeekPreviewFallback(fileId, targetSec) {
    if (!isSeekPreviewTooltipVisible || !seekPreviewImg || lastPreviewFileId !== fileId) return;
    if (seekPreviewSprite && !seekPreviewSprite.classList.contains('hidden') && seekPreviewSprite.dataset.previewFileId === fileId) return;
    if (!seekPreviewImg.classList.contains('hidden') && seekPreviewImg.dataset.previewFileId === fileId) return;
    const meta = clientThumbMetaCache.get(fileId);
    if (showSeekPreviewSpriteTile(fileId, targetSec, meta)) return;
    const spriteMatch = renderSpriteTileForTimestamp(fileId, targetSec, meta);
    if (spriteMatch && spriteMatch.dataUrl) {
      showSeekPreviewImage(spriteMatch.dataUrl, fileId, { tileIndex: spriteMatch.tileIndex, tileTimestamp: spriteMatch.tileTime });
      return;
    }
    const nearby = findNearestCachedPreviewFrame(fileId, targetSec, Infinity);
    if (nearby && nearby.dataUrl) {
      showSeekPreviewImage(nearby.dataUrl, fileId, { tileTimestamp: nearby.tileTime });
      return;
    }
    showSeekPreviewPlaceholder('Prévia de tempo');
  }

  function armSeekPreviewWatchdog(fileId) {
    clearSeekPreviewWatchdog();
    seekPreviewWatchdogTimer = setTimeout(() => {
      seekPreviewWatchdogTimer = null;
      showSeekPreviewFallback(fileId, lastPreviewHoverTimeSec);
    }, SEEK_PREVIEW_WATCHDOG_MS);
  }

  function hideSeekPreviewTooltip() {
    isSeekPreviewTooltipVisible = false;
    clearSeekPreviewWatchdog();
    seekPreviewPendingJob = null;
    if (seekPreviewTooltip) {
      seekPreviewTooltip.classList.add('hidden');
      seekPreviewTooltip.setAttribute('aria-hidden', 'true');
    }
    if (thumbFetchDebounceTimer) {
      clearTimeout(thumbFetchDebounceTimer);
      thumbFetchDebounceTimer = null;
    }
    pendingThumbDebounceKey = '';
  }

  function renderSpriteTileForTimestamp(fileId, targetSec, meta) {
    const img = clientSpriteImageCache.get(fileId);
    if (!img || img === 'loading' || img === 'error' || !img.naturalWidth) return null;
    const tiles = Array.isArray(meta && meta.tiles) ? meta.tiles : [];
    const cols = Number(meta && meta.cols) || 2;
    const rows = Number(meta && meta.rows) || 2;
    const tileW = Number(meta && meta.width) || Math.floor(img.naturalWidth / cols) || 160;
    const tileH = Number(meta && meta.height) || Math.floor(img.naturalHeight / rows) || 90;

    let tile = null;
    let chosenIdx = 0;
    if (tiles.length > 0) {
      for (let i = 0; i < tiles.length; i++) {
        if (Math.abs((tiles[i].t || 0) - targetSec) < Math.abs(((tile && tile.t) || 0) - targetSec) || !tile) {
          tile = tiles[i];
          chosenIdx = typeof tiles[i].tileIndex === 'number' ? tiles[i].tileIndex : i;
        }
      }
    } else {
      const dur = Math.max(1, Number(meta && meta.duration) || getEffectiveDuration() || 1);
      const total = cols * rows;
      chosenIdx = Math.min(total - 1, Math.max(0, Math.floor((targetSec / dur) * total)));
      const approxT = Math.round(((chosenIdx + 0.5) / total) * dur);
      tile = { tileIndex: chosenIdx, t: approxT, x: (chosenIdx % cols) * tileW, y: Math.floor(chosenIdx / cols) * tileH, w: tileW, h: tileH };
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = tile.w || tileW;
      canvas.height = tile.h || tileH;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, tile.x || 0, tile.y || 0, tile.w || tileW, tile.h || tileH, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length < 300) return null;
      const tileTime = typeof tile.t === 'number' ? tile.t : 0;
      return {
        dataUrl,
        tileIndex: chosenIdx,
        tileTime,
        deltaSec: Math.abs(tileTime - targetSec)
      };
    } catch (_) {
      return null;
    }
  }

  function requestSceneThumbnailFrame(fileId, targetSec, intervalSec) {
    if (!fileId || !seekPreviewImg || !seekPreviewPlaceholder) return;
    if (!clientThumbMetaCache.has(fileId)) {
      preloadThumbnailMetaForVideo(fileId);
    }
    const meta = clientThumbMetaCache.get(fileId);
    if (meta && meta.available !== false && meta.spriteUrl) {
      preloadSpriteImageForFile(fileId, meta.spriteUrl);
    }

    const step = intervalSec || (getEffectiveDuration() > 1800 ? 10 : 5);
    const snapped = Math.max(0, Math.floor(targetSec / step) * step);
    const cacheKey = `${fileId}:${snapped}`;

    lastPreviewFileId = fileId;
    lastPreviewSnappedSec = snapped;
    lastPreviewHoverTimeSec = targetSec;

    // Tier P: prévias densas do robô (0 ms). Enquanto o pacote ainda chega, mostra o quadro mais próximo
    // e a troca para o exato acontece sozinha quando ele baixar (refreshVisibleTrickplayPreview).
    const trickEntry = trickplayByFile.get(extractDriveFileId(fileId) || fileId);
    if (tryShowTrickplayPreview(fileId, targetSec)) {
      return;
    }
    if (!trickEntry) ensureTrickplayForFile(fileId);

    // Storyboard leve do robô de previews (até 144 cenas, 0 ms via CSS): reserva enquanto o trickplay denso não chega
    if (isDenseStoryboardMeta(meta)) {
      const shown = showSeekPreviewSpriteTile(fileId, targetSec, meta);
      if (shown) return;
      // Storyboard ainda terminando de baixar (~200 ms): aguarda onload sem abrir 2º vídeo pesado
      if (clientSpriteImageCache.get(fileId) === 'loading') {
        if (
          (!seekPreviewSprite || seekPreviewSprite.dataset.previewFileId !== fileId) &&
          seekPreviewImg.dataset.previewFileId !== fileId
        ) {
          showSeekPreviewPlaceholder('Carregando cena...');
          armSeekPreviewWatchdog(fileId);
        }
        return;
      }
    }

    // Tier 0: quadro exato já em cache (0 ms)
    const cached = clientThumbFrameCache.get(cacheKey);
    if (cached && cached !== 'loading' && cached !== 'error') {
      showSeekPreviewImage(cached, fileId, { tileTimestamp: String(snapped) });
      return;
    }

    // Tier 1: se o tempo sob o cursor está próximo do quadro atual do player, captura direta em 0 ms
    if (
      nativeVideo &&
      nativeVideo.readyState >= 2 &&
      nativeVideo.videoWidth > 0 &&
      Math.abs((nativeVideo.currentTime || 0) - targetSec) <= 2
    ) {
      const liveFrame = drawVideoFrameToDataUrl(nativeVideo);
      if (liveFrame && liveFrame !== 'SECURITY_ERROR') {
        cachePreviewFrame(cacheKey, liveFrame);
        showSeekPreviewImage(liveFrame, fileId, { tileTimestamp: String(snapped) });
        return;
      }
    }

    // Tier 2: sprite estático antigo (4 quadros) ou quadro vizinho em cache enquanto decodifica o quadro exato
    const gpuSprite = showSeekPreviewSpriteTile(fileId, targetSec, meta);
    if (gpuSprite) {
      if (gpuSprite.deltaSec <= step) return;
    } else {
      const nearbyCached = findNearestCachedPreviewFrame(fileId, targetSec, 900);
      if (nearbyCached && nearbyCached.dataUrl) {
        showSeekPreviewImage(nearbyCached.dataUrl, fileId, {
          tileTimestamp: nearbyCached.tileTime
        });
      } else if (seekPreviewImg.dataset.previewFileId !== fileId) {
        showSeekPreviewPlaceholder('Carregando cena...');
        armSeekPreviewWatchdog(fileId);
      }
    }

    if (!canCaptureHoverPreview()) {
      return;
    }

    // Não reinicia o debounce se mousemove + pointermove dispararem juntos no mesmo bloco de tempo
    if (pendingThumbDebounceKey === cacheKey || seekPreviewActiveCaptureKey === cacheKey) {
      return;
    }

    if (thumbFetchDebounceTimer) {
      clearTimeout(thumbFetchDebounceTimer);
      thumbFetchDebounceTimer = null;
    }
    pendingThumbDebounceKey = cacheKey;
    const captureToken = seekPreviewCaptureToken;
    const streamUrl = resolvePreviewStreamUrl(fileId);

    thumbFetchDebounceTimer = setTimeout(() => {
      thumbFetchDebounceTimer = null;
      pendingThumbDebounceKey = '';
      if (captureToken !== seekPreviewCaptureToken || !isSeekPreviewTooltipVisible) return;
      if (lastPreviewFileId !== fileId || lastPreviewSnappedSec !== snapped) return;
      if (!canCaptureHoverPreview()) return;

      seekPreviewPendingJob = {
        fileId,
        cacheKey,
        streamUrl,
        snapped,
        targetSec,
        token: captureToken
      };
      pumpSeekPreviewCaptureQueue();
    }, SEEK_PREVIEW_DEBOUNCE_MS);
  }

  function updateSeekPreviewFromEvent(clientX) {
    if (!cineSeekWrapper || !nativeSeekBar || !seekPreviewTooltip || !seekPreviewTime) return;
    const rect = nativeSeekBar.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;

    const rawX = clientX - rect.left;
    const ratio = Math.min(1, Math.max(0, rawX / rect.width));
    const dur = getEffectiveDuration();
    const targetSec = dur > 0 ? ratio * dur : 0;

    const halfTooltip = Math.max(60, (seekPreviewTooltip.offsetWidth || 176) / 2);
    const minX = Math.min(halfTooltip, rect.width / 2);
    const maxX = Math.max(rect.width - halfTooltip, rect.width / 2);
    const clampedX = Math.min(maxX, Math.max(minX, rawX));

    seekPreviewTooltip.style.left = `${clampedX}px`;
    seekPreviewTime.textContent = formatSeconds(targetSec);
    isSeekPreviewTooltipVisible = true;
    seekPreviewTooltip.classList.remove('hidden');
    seekPreviewTooltip.setAttribute('aria-hidden', 'false');

    const fileId = getActivePreviewFileId();

    if (fileId && dur > 0) {
      const meta = clientThumbMetaCache.get(fileId);
      const intervalSec = meta && meta.intervalSeconds ? meta.intervalSeconds : dur > 1800 ? 10 : 5;
      requestSceneThumbnailFrame(fileId, targetSec, intervalSec);
    } else {
      showSeekPreviewPlaceholder('Prévia da cena');
    }
  }

  if (cineSeekWrapper && nativeSeekBar) {
    const onSeekHover = (e) => {
      const clientX = e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX;
      if (typeof clientX === 'number') {
        updateSeekPreviewFromEvent(clientX);
      }
    };
    cineSeekWrapper.addEventListener('mousemove', onSeekHover, { passive: true });
    cineSeekWrapper.addEventListener('pointermove', onSeekHover, { passive: true });
    cineSeekWrapper.addEventListener('touchmove', onSeekHover, { passive: true });
    cineSeekWrapper.addEventListener('mouseleave', () => {
      if (!isDraggingSeekOrVolume) {
        hideSeekPreviewTooltip();
      }
    });
  }

  if (subtitleFileInput) {
    subtitleFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      let text = await file.text();
      if (/\.srt$/i.test(file.name) && !text.trim().startsWith('WEBVTT')) {
        text =
          'WEBVTT\n\n' +
          text
            .replace(/\r+/g, '')
            .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      }
      const blob = new Blob([text], { type: 'text/vtt' });
      const blobUrl = URL.createObjectURL(blob);
      activeSubtitleUrl = blobUrl;
      attachSubtitleVttUrl(blobUrl, file.name);
      nativeSourcesDrawer.classList.add('hidden');
      subtitleFileInput.value = '';
    });
  }

  if (subtitleClearBtn) {
    subtitleClearBtn.addEventListener('click', () => {
      clearNativeSubtitles();
      nativeSourcesDrawer.classList.add('hidden');
    });
  }

  nativeVideo.addEventListener('loadstart', () => {
    setPlayerState('loading', '⏳ Conectando ao vídeo...');
  });
  function recordStallOrWaitingEvent() {
    const now = Date.now();
    if (now - lastStallEventMs > 15000) {
      stalledRecoveryCount = 1;
    } else {
      stalledRecoveryCount += 1;
    }
    lastStallEventMs = now;
    if (stalledRecoveryCount >= 3) {
      showPlaybackRecoveryBanner('A reprodução está travando ou demorando para carregar.');
    }
  }

  function clearStallReport() {
    if (stallReportTimer) clearTimeout(stallReportTimer);
    stallReportTimer = null;
  }

  nativeVideo.addEventListener('waiting', () => {
    if (compatSidecarAudioActive) compatSidecarAudio.pause();
    isGuestBuffering = true;
    isHostBuffering = true;
    // Travou no meio do filme: se continuar travado por 1,5 s, a sala espera esta pessoa (com limite).
    if (roomUsesReadyBarrier() && !stallReportTimer && !nativeVideo.paused && !nativeVideo.seeking &&
      !isLoadSequenceActive && !isCorrectionSeeking && roomState?.playback?.status === 'playing' && !roomState.playback.hold) {
      stallReportTimer = setTimeout(() => {
        stallReportTimer = null;
        const pb = roomState && roomState.playback;
        if (nativeVideo.paused || nativeVideo.readyState >= 3 || !pb || pb.hold || pb.status !== 'playing') return;
        reportBufferState({ ready: false, stalled: true });
      }, 1500);
    }
    if (!nativeVideo.paused && nativeVideo.readyState < 3) {
      setPlayerState('buffering', '⏳ Buffering...');
      recordStallOrWaitingEvent();
    }
  });
  nativeVideo.addEventListener('stalled', () => {
    if (nativeVideo.paused || nativeVideo.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return;
    isGuestBuffering = true;
    isHostBuffering = true;
    if (compatSidecarAudioActive) compatSidecarAudio.pause();
    setPlayerState('buffering', '⏳ Sincronizando buffer...');
    recordStallOrWaitingEvent();
  });
  nativeVideo.addEventListener('loadedmetadata', () => {
    updateCustomPlayerUi();
    if (nativeVideo.paused && !isLoadSequenceActive) {
      setPlayerState('paused');
    }
  });
  nativeVideo.addEventListener('loadeddata', () => {
    updateCustomPlayerUi();
    if (!isLoadSequenceActive) {
      setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
    }
  });
  nativeVideo.addEventListener('progress', updateCustomPlayerUi);
  nativeVideo.addEventListener('durationchange', updateCustomPlayerUi);
  nativeVideo.addEventListener('canplay', () => {
    clearStallReport();
    const wasBuffering = isGuestBuffering;
    isGuestBuffering = false;
    isHostBuffering = false;
    updateCustomPlayerUi();
    if (!isLoadSequenceActive) {
      setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
      if (wasBuffering && !isCorrectionSeeking && roomState && roomState.playback && !amIHost(roomState)) {
        applyAuthoritativePlaybackToGuest(roomState.playback, { forceImmediateSeek: true });
      }
    }
  });
  nativeVideo.addEventListener('canplaythrough', () => {
    isGuestBuffering = false;
    isHostBuffering = false;
    updateCustomPlayerUi();
    if (!isLoadSequenceActive) {
      setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
    }
  });
  nativeVideo.addEventListener('seeking', () => {
    setPlayerState('seeking', '⏳ Buscando cena...');
    syncCompatSidecarAudio(true);
  });
  nativeVideo.addEventListener('playing', () => {
    if (alignAfterPlaybackStarts) {
      alignAfterPlaybackStarts = false;
      const playback = roomState?.playback;
      if (!amIHost(roomState) && playback?.status === 'playing' && hasFreshFilmClock(playback)) {
        const target = computeExpectedMediaTime(playback);
        if (Math.abs(nativeVideo.currentTime - target) > 0.04) nativeVideo.currentTime = target;
      }
    }
    clearStallReport();
    isGuestBuffering = false;
    isHostBuffering = false;
    stalledRecoveryCount = 0;
    if (!waitingForUserAutoplayGesture && !nativeVideo.muted) {
      hideJoinSessionAutoplayOverlay();
    }
    setPlayerState('playing');
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);

    if (audioDecodeCheckTimer) clearTimeout(audioDecodeCheckTimer);
    audioDecodeCheckTimer = setTimeout(() => {
      if (compatSidecarAudioActive || nativeVideo.paused || nativeVideo.muted || nativeVideo.currentTime < 1.2) return;
      if (currentDiagnostics && currentDiagnostics.browserAudioSupported && !currentDiagnostics.requiresAudioFallbackOrRemux) {
        return;
      }
      if (
        activeCustomStreamUrl &&
        (activeCustomStreamUrl.includes('/hls/') ||
          activeCustomStreamUrl.includes('/remux.mp4') ||
          activeCustomStreamUrl.includes('/compat.mp4') ||
          activeCustomStreamUrl.includes('compat=1'))
      ) {
        return;
      }
      const hasWebkitCounter = typeof nativeVideo.webkitAudioDecodedByteCount === 'number';
      const decodedAudioBytes = hasWebkitCounter ? nativeVideo.webkitAudioDecodedByteCount : -1;
      const mozNoAudio = typeof nativeVideo.mozHasAudio === 'boolean' && !nativeVideo.mozHasAudio;

      if ((hasWebkitCounter && decodedAudioBytes === 0) || mozNoAudio) {
        const fileId =
          roomState &&
          roomState.media &&
          (roomState.media.driveFileId || extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl));
        if (fileId) {
          attachCompatSidecarAudio(fileId, activeAudioTrackIndex, currentDiagnostics);
        }
      }
    }, 1800);
  });
  nativeVideo.addEventListener('volumechange', () => {
    if (!compatSidecarAudioActive) {
      userAudioMuted = nativeVideo.muted;
      userAudioVolume = nativeVideo.volume;
    }
    applyAudioMuteAndVolumeUi();
  });
  nativeVideo.addEventListener('ratechange', () => {
    syncCompatSidecarAudio(false);
  });
  nativeVideo.addEventListener('error', () => {
    const err = nativeVideo.error;
    const code = err ? err.code : 0;
    
    if (activeMediaFallbackIndex + 1 < activeMediaFallbackUrls.length) {
      activeMediaFallbackIndex += 1;
      const nextFallbackUrl = activeMediaFallbackUrls[activeMediaFallbackIndex];
      if (nextFallbackUrl && nextFallbackUrl !== activeCustomStreamUrl) {
        loadUrlIntoCustomPlayer(
          nextFallbackUrl,
          roomState ? roomState.playback : { status: 'paused', currentTime: 0, playbackRate: 1 },
          true
        );
        return;
      }
    }
    const fileId =
      roomState &&
      roomState.media &&
      (roomState.media.driveFileId || extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl));
    
    if (
      (code === 3 || code === 4) &&
      fileId &&
      (!activeCustomStreamUrl ||
        (!activeCustomStreamUrl.includes('/hls/') &&
          !activeCustomStreamUrl.includes('/remux.mp4') &&
          !activeCustomStreamUrl.includes('compat=1')))
    ) {
      activateCompatibleCustomAudio(fileId, activeAudioTrackIndex, true);
      return;
    }
    const messages = {
      1: 'Reprodução cancelada pelo usuário.',
      2: 'Erro de rede ao transmitir o vídeo do servidor.',
      3: 'Erro ao decodificar o vídeo neste navegador.',
      4: 'Formato ou origem de vídeo não suportada / arquivo inacessível.'
    };
    const errorMsg = messages[code] || 'Não foi possível reproduzir este vídeo no Player Personalizado.';
    setPlayerState('error', errorMsg);
    showPlaybackRecoveryBanner(errorMsg);
  });

  nativeVideo.addEventListener('timeupdate', () => {
    if (
      !nativeVideo.paused &&
      (playerState === 'loading' || playerState === 'buffering' || playerState === 'seeking' || playerState === 'processing')
    ) {
      setPlayerState('playing');
    }
    syncCompatSidecarAudio(false);
    updateCustomPlayerUi();
    if (roomState && roomState.media && roomState.media.id && !nativeVideo.paused) {
      if (Math.floor(nativeVideo.currentTime) % 5 === 0) {
        saveResumePosition(roomState.media.id, nativeVideo.currentTime);
      }
    }
  });
  nativeVideo.addEventListener('play', () => {
    updateCustomPlayerUi();
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);
    if (isApplyingRemoteSync || !iCanControl()) return;
    sendRoomAction('playback_command', {
      action: 'play',
      currentTime: nativeVideo.currentTime,
      playbackRate: nativeVideo.playbackRate
    });
  });

  nativeVideo.addEventListener('pause', () => {
    if (!nativeVideo.ended) {
      setPlayerState('paused');
    }
    updateCustomPlayerUi();
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);
    if (isApplyingRemoteSync || !iCanControl()) return;
    sendRoomAction('playback_command', {
      action: 'pause',
      currentTime: nativeVideo.currentTime,
      playbackRate: nativeVideo.playbackRate
    });
  });

  nativeVideo.addEventListener('ended', () => {
    setPlayerState('ended');
    updateCustomPlayerUi();
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);
  });

  nativeVideo.addEventListener('seeked', () => {
    setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
    updateCustomPlayerUi();
    syncCompatSidecarAudio(true);
    schedulePostSeekAudioVerification(nativeVideo.currentTime || 0, 0);
    if (isApplyingRemoteSync || !iCanControl()) return;
    if (roomUsesReadyBarrier()) {
      const cur = nativeVideo.currentTime || 0;
      if (isCorrectionSeeking || Math.abs(cur - lastBarrierSeekTarget) < 0.3 ||
        (Date.now() - lastHostSeekIntent.at < 15000 && Math.abs(cur - lastHostSeekIntent.target) < 0.5)) return;
      const pb = roomState && roomState.playback;
      if (pb && pb.hold && Math.abs(cur - (Number(pb.currentTime) || 0)) < 0.5) return;
    }
    sendRoomAction('playback_command', {
      action: 'seek',
      currentTime: nativeVideo.currentTime,
      playbackRate: nativeVideo.playbackRate
    });
  });

  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('room')) {
    roomIdInput.value = urlParams.get('room').toUpperCase();
  }

  const initialSavedIdentity = getSavedUserIdentity();
  if (initialSavedIdentity.name) userNameInput.value = initialSavedIdentity.name;
  if (initialSavedIdentity.avatar) {
    selectedAvatar = initialSavedIdentity.avatar;
    avatarPicker.querySelectorAll('.avatar-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.avatar === selectedAvatar);
    });
  }

  async function loadActiveRooms() {
    try {
      const res = await fetch('/api/rooms');
      if (!res.ok) return;
      const rooms = await res.json();
      if (Array.isArray(rooms) && rooms.length > 0) {
        activeRoomsSection.classList.remove('hidden');
        activeRoomsList.innerHTML = rooms
          .map(
            (r) => `
          <div class="active-room-item" data-room="${escapeHtml(r.id)}">
            <div>
              <strong>${r.hasPassword ? '🔒 ' : '🎟️ '}${escapeHtml(r.id)}</strong>
              <span style="color: var(--text-muted); margin-left: 6px;">• ${escapeHtml(r.currentMovie)}</span>
            </div>
            <span class="seat-count-badge">${Number(r.participantCount) || 0}/${Number(r.maxSeats) || 20} poltronas</span>
          </div>
        `
          )
          .join('');

        activeRoomsList.querySelectorAll('.active-room-item').forEach((el) => {
          el.addEventListener('click', () => {
            roomIdInput.value = el.dataset.room;
            userNameInput.focus();
          });
        });
      }
    } catch (_) {}
  }

  // Login/cadastro (account.js): o nome e o personagem da conta valem para a sala de filmes.
  window.addEventListener('cp:account', (ev) => {
    const user = ev && ev.detail && ev.detail.user;
    if (!user) return;
    userNameInput.value = user.displayName;
    selectedAvatar = user.avatar || selectedAvatar;
  });

  avatarPicker.querySelectorAll('.avatar-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      avatarPicker.querySelectorAll('.avatar-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedAvatar = btn.dataset.avatar;
    });
  });

  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    lobbyError.classList.add('hidden');
    isSessionReplaced = false;

    const userName = userNameInput.value.trim();
    const roomId = (roomIdInput.value.trim() || 'SALA-POMPEIA').toUpperCase();
    const password = roomPasswordInput.value;

    if (!userName) return;
    saveConfirmedUserIdentity(userName, selectedAvatar);

    if (socket && socket.io && socket.io.opts) {
      socket.io.opts.reconnection = true;
    }

    performJoinRoomRequest(
      { roomId, password, userName, avatar: selectedAvatar },
      {
        navigateToCinema: true,
        onError: (errMsg) => {
          lobbyError.textContent = errMsg;
          lobbyError.classList.remove('hidden');
        }
      }
    );
  });

  function renderAuditoriumSeats(state) {
    if (!seatRowsContainer || !state) return;
    const seats = Array.isArray(state.seats) ? state.seats : [];
    const { maxSeats, rows } = resolveSeatLayoutRows(state);
    if (seatingAuditoriumTitle) {
      seatingAuditoriumTitle.textContent = `🛋️ Plateia da Sala (${maxSeats} Poltronas)`;
    }

    const createSeatHtml = (seatData, index, label) => {
      const isOccupied = Boolean(seatData);
      const isMine = isOccupied && isMySeatOccupant(seatData);
      const isHost = isOccupied && isHostSeatOccupant(seatData, state);
      const isDisconnected = isOccupied && (seatData.connected === false || seatData.disconnected === true);
      const pubAttr = isOccupied && seatData.publicId ? ` data-public-id="${escapeHtml(seatData.publicId)}"` : '';

      const classes = [];
      if (isMine) classes.push('mine');
      else if (isOccupied) classes.push('occupied');
      if (isDisconnected) classes.push('disconnected');
      const extraClassStr = classes.length > 0 ? ` ${classes.join(' ')}` : '';

      const statusNote = isDisconnected ? ' (Reconectando)' : '';
      const ariaText = isOccupied
        ? `Poltrona ${label}: ocupada por ${escapeHtml(seatData.name)}${isHost ? ' (Anfitrião)' : ''}${statusNote}`
        : `Sentar na Poltrona ${label}`;
      const titleText = isOccupied
        ? `Poltrona ${label}: ${escapeHtml(seatData.name)}${isHost ? ' (Anfitrião)' : ''}${statusNote}`
        : `Sentar na Poltrona ${label}`;

      return `
        <button type="button" class="cinema-seat${extraClassStr}" data-seat-index="${index}" data-seat-label="${escapeHtml(label)}"${pubAttr} aria-label="${ariaText}" title="${titleText}">
          <span class="seat-number-tag">${escapeHtml(label)}</span>
          ${isHost ? '<span class="seat-crown-tag" title="Anfitrião da Sala">👑</span>' : ''}
          ${
            isOccupied
              ? `
                <div class="seat-avatar">${escapeHtml(seatData.avatar || '🍿')}</div>
                <div class="seat-user-name">${escapeHtml(seatData.name)}</div>
                ${isDisconnected ? '<div class="seat-status-tag">⏳ Reconectando</div>' : ''}
              `
              : `
                <div class="seat-avatar" style="opacity:0.25;">💺</div>
                <div class="seat-empty-label">Livre</div>
              `
          }
        </button>
      `;
    };

    seatRowsContainer.innerHTML = rows
      .map(
        (row) => `
        <div class="seat-row-container">
          <span class="row-label">FILEIRA ${escapeHtml(row.label)}</span>
          <div class="seat-row" style="--row-cols: ${row.items.length};">
            ${row.items.map((item) => createSeatHtml(seats[item.index] || null, item.index, item.label)).join('')}
          </div>
          <span class="row-label">${escapeHtml(row.name)}</span>
        </div>
      `
      )
      .join('');

    seatRowsContainer.querySelectorAll('.cinema-seat').forEach((seatEl) => {
      seatEl.addEventListener('click', () => {
        const idx = Number(seatEl.dataset.seatIndex);
        const occupant = roomState && Array.isArray(roomState.seats) ? roomState.seats[idx] : null;

        if (!occupant) {
          saveSeatForRoom(roomState ? roomState.id : '', idx);
          sendRoomAction('select_seat', { seatIndex: idx });
        } else if (!isMySeatOccupant(occupant) && amIHost(roomState)) {
          if (confirm(`Deseja passar a coroa de Anfitrião (👑) para ${occupant.name}?`)) {
            sendRoomAction('transfer_host', {
              targetPublicId: occupant.publicId || undefined,
              targetSocketId: occupant.socketId || undefined
            });
          }
        }
      });
    });
  }

  function iCanControl() {
    if (!roomState) return true;
    return amIHost(roomState) || (useServerlessP2P && Boolean(roomState.freeControl));
  }

  function updateRoomMovieMetadataUi(media) {
    if (!media) return;
    const titleStr = media.title || 'Em Cartaz';
    if (navMovieShort) navMovieShort.textContent = titleStr;
    if (roomNowPlayingBanner) roomNowPlayingBanner.textContent = `🎬 Em exibição: ${titleStr}`;
    const fallbackRoomPoster = '/assets/poster-placeholder.svg';
    if (currentMoviePoster) {
      currentMoviePoster.onerror = () => {
        currentMoviePoster.onerror = null;
        currentMoviePoster.src = fallbackRoomPoster;
      };
      currentMoviePoster.src = media.poster || media.posterLocal || fallbackRoomPoster;
    }
    if (currentMovieIds) currentMovieIds.textContent = `🎬 ${media.category || 'EM EXIBIÇÃO'}`;
    if (currentMovieHeading) currentMovieHeading.textContent = titleStr;
    if (currentMovieOverview) currentMovieOverview.textContent = media.overview || '';
  }

  function applyRoomState(state, opts = {}) {
    if (!state) return;
    if (state.seatLayout || state.hostPublicId) {
      serverContractV2 = true;
    }
    if (state.playback && typeof state.playback.stateVersion === 'number') {
      if (!opts.fromJoinAck && state.playback.stateVersion < lastAppliedPlaybackVersion) {
        state = { ...state, playback: roomState ? roomState.playback : state.playback };
      } else {
        lastAppliedPlaybackVersion = state.playback.stateVersion;
      }
    }

    const rawSeatsArr = Array.isArray(state.seats) ? state.seats : [];
    const { seats: dedupedSeats, connectedCount } = dedupeRoomSeats(rawSeatsArr);
    const normalizedState = {
      ...state,
      seats: dedupedSeats,
      participantCount: connectedCount,
      playback: state.playback ? normalizePlaybackSnapshot(state.playback) : state.playback
    };
    roomState = normalizedState;

    const maxSeats = Number(normalizedState.maxSeats) || dedupedSeats.length || 20;
    const count = connectedCount;

    const mySeatObj = dedupedSeats.find((s) => isMySeatOccupant(s));
    if (mySeatObj && Number.isInteger(mySeatObj.seatIndex) && normalizedState.id) {
      saveSeatForRoom(normalizedState.id, mySeatObj.seatIndex);
    }

    if (roomNameDisplay) roomNameDisplay.textContent = normalizedState.id;
    if (seatCountBadge) seatCountBadge.textContent = `${count}/${maxSeats} poltronas`;
    if (onlineFriendsCount) onlineFriendsCount.textContent = `${count} na sala`;

    if (normalizedState.media) {
      updateRoomMovieMetadataUi(normalizedState.media);
    }

    if (normalizedState.lightsOff) {
      lightsOverlay.classList.remove('hidden');
      toggleLightsBtn.textContent = '💡 Acender Luzes';
    } else {
      lightsOverlay.classList.add('hidden');
      toggleLightsBtn.textContent = '💡 Luzes';
    }

    toggleControlModeBtn.textContent = normalizedState.freeControl ? '🎮 Controle Livre' : '👑 Só Anfitrião';

    renderAuditoriumSeats(normalizedState);
    if (normalizedState.media) {
      updatePlayerMedia(normalizedState.media, normalizedState.playback);
    }
    updateSyncStatusUi(measureRealDriftSec(normalizedState.playback));

    if (chatMessages && chatMessages.children.length === 0 && Array.isArray(normalizedState.chatHistory) && normalizedState.chatHistory.length > 0) {
      const frag = document.createDocumentFragment();
      normalizedState.chatHistory
        .filter((msg) => msg && msg.type !== 'system')
        .slice(-150)
        .forEach((msg) => {
          const node = createChatMessageNode(msg);
          if (node) frag.appendChild(node);
        });
      chatMessages.appendChild(frag);
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }
  }

  function formatSeconds(sec) {
    const total = Math.max(0, Math.floor(sec || 0));
    const hrs = Math.floor(total / 3600);
    const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const secs = String(total % 60).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mins}:${secs}` : `${mins}:${secs}`;
  }

  if (sessionClockInterval) clearInterval(sessionClockInterval);
  sessionClockInterval = setInterval(() => {
    const current = nativeVideo.currentTime || 0;
    syncTimerDisplay.textContent = `⏱️ Tempo do Filme: ${formatSeconds(current)}`;
    if (roomState && roomState.playback) {
      updateSyncStatusUi(measureRealDriftSec(roomState.playback));
    }
  }, 500);

  if (syncCheckInterval) clearInterval(syncCheckInterval);
  syncCheckInterval = setInterval(() => {
    if (!roomState || !roomState.playback || amIHost(roomState)) return;
    if (isSessionReplaced || isLoadSequenceActive || isGuestBuffering || isCorrectionSeeking || nativeVideo.seeking) return;
    if (nativeVideo.readyState < 1) return;
    if (!hasFreshFilmClock(roomState.playback)) return;
    applyAuthoritativePlaybackToGuest(roomState.playback);
  }, SYNC_CHECK_INTERVAL_MS);

  if (hostHeartbeatInterval) clearInterval(hostHeartbeatInterval);
  hostHeartbeatInterval = setInterval(() => {
    if (!roomState || !amIHost(roomState) || isSessionReplaced) return;
    const hasLoadedVideo = Boolean(
      nativeVideo && (nativeVideo.currentSrc || nativeVideo.src) && nativeVideo.readyState >= 1
    );
    if (!hasLoadedVideo) return;
    const payload = {
      currentTime: nativeVideo.currentTime || 0,
      status: nativeVideo.seeking ? 'seeking' : nativeVideo.paused ? 'paused' : 'playing',
      playbackRate: nativeVideo.playbackRate || 1,
      sampledAt: nowServer(),
      isBuffering: Boolean(isHostBuffering || (!nativeVideo.paused && nativeVideo.readyState < 3))
    };
    if (!useServerlessP2P && socket && socket.connected) {
      socket.emit('host_time_heartbeat', payload);
    } else if (roomWs && roomWs.readyState === WebSocket.OPEN) {
      try {
        roomWs.send(JSON.stringify({ event: 'host_time_heartbeat', type: 'host_time_heartbeat', payload }));
      } catch (_) {}
    } else if (isP2PHost) {
      broadcastFromP2PHost('playback_heartbeat', {
        ...payload,
        serverTimestamp: Date.now(),
        stateVersion: Number(roomState.playback && roomState.playback.stateVersion) || 1
      });
    }
  }, HOST_HEARTBEAT_INTERVAL_MS);

  if (presenceHeartbeatInterval) clearInterval(presenceHeartbeatInterval);
  presenceHeartbeatInterval = setInterval(() => {
    if (!roomState || !roomState.id || isSessionReplaced || hasCleanedUpUnload) return;
    const seatsArr = Array.isArray(roomState.seats) ? roomState.seats : [];
    const mySeat = seatsArr.find((s) => isMySeatOccupant(s));
    const payload = {
      roomId: roomState.id,
      clientId: getOrCreateClientId(),
      seatIndex: mySeat && Number.isInteger(mySeat.seatIndex) ? mySeat.seatIndex : getSavedSeatForRoom(roomState.id),
      ts: Date.now()
    };
    if (!useServerlessP2P && socket && socket.connected) {
      socket.emit('presence_heartbeat', payload);
    } else if (roomWs && roomWs.readyState === WebSocket.OPEN) {
      try {
        roomWs.send(JSON.stringify({ event: 'presence_heartbeat', type: 'presence_heartbeat', payload }));
      } catch (_) {}
    } else if (!isP2PHost && guestConnToHost && guestConnToHost.open) {
      try {
        guestConnToHost.send({ event: 'presence_heartbeat', senderId: mySocketId, clientId: payload.clientId, payload });
      } catch (_) {}
    }
  }, PRESENCE_HEARTBEAT_INTERVAL_MS);

  let socketEventsRegistered = false;
  function registerSocketHandlersOnce() {
    if (!socket || socketEventsRegistered) return;
    socketEventsRegistered = true;

    socket.on('connect', () => {
      socketConnectFailedCount = 0;
      useServerlessP2P = false;
      calibrateServerClock();
      if (activeRoomCredentials && !isSessionReplaced) {
        const joinT0 = Date.now();
        socket.emit(
          'join_room',
          {
            roomId: activeRoomCredentials.roomId,
            resumeToken: getFilmResumeToken(activeRoomCredentials.roomId),
            roomName: activeRoomCredentials.roomId,
            password: activeRoomCredentials.password || '',
            inviteCode: activeRoomCredentials.password || '',
            userName: activeRoomCredentials.userName,
            avatar: activeRoomCredentials.avatar,
            preferredSeat: getSavedSeatForRoom(activeRoomCredentials.roomId),
            clientId: getOrCreateClientId()
          },
          (ack) => {
            if (ack && ack.success) {
              const shouldNav = Boolean(
                activeRoomCredentials.pendingCinemaNavigation ||
                  (!roomState && new URLSearchParams(window.location.search).get('room'))
              );
              handleJoinRoomAck(ack, activeRoomCredentials, joinT0, shouldNav);
            }
          }
        );
      }
    });

    socket.on('disconnect', reason => {
      if (reason === 'io server disconnect' && activeRoomCredentials && !isSessionReplaced) socket.connect();
    });
    socket.on('connect_error', () => {
      socketConnectFailedCount += 1;
      if (!rtConfig.isLocal && socketConnectFailedCount >= 2) {
        try {
          if (socket.io && socket.io.opts) socket.io.opts.reconnection = false;
          socket.disconnect();
        } catch (_) {}
        useServerlessP2P = true;
      }
    });

    socket.on('room_state', (state) => handleIncomingRoomEvent('room_state', state));
    socket.on('room_notice', (notice) => handleIncomingRoomEvent('room_notice', notice));
    socket.on('session_replaced', (info) => handleIncomingRoomEvent('session_replaced', info));
    socket.on('media_changed', (data) => handleIncomingRoomEvent('media_changed', data));
    socket.on('playback_sync', (data) => handleIncomingRoomEvent('playback_sync', data));
    socket.on('playback_heartbeat', (data) => handleIncomingRoomEvent('playback_heartbeat', data));
    socket.on('clapperboard_countdown', (data) => handleIncomingRoomEvent('clapperboard_countdown', data));
    socket.on('chat_message', (msg) => handleIncomingRoomEvent('chat_message', msg));
    socket.on('seat_reaction', (data) => handleIncomingRoomEvent('seat_reaction', data));
    socket.on('catalog_synced', (data) => handleIncomingRoomEvent('catalog_synced', data));
  }
  registerSocketHandlersOnce();

  function playBeep(freq = 660, duration = 0.14) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.value = 0.12;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (_) {}
  }

  function runClapperboardVisual({ targetTime, actorName }) {
    switchMainView('cinema', { pushUrl: false });
    clapperOverlay.classList.remove('hidden');
    clapperSub.textContent = `${actorName} acionou a Claquete! Iniciando juntos em...`;
    let count = 3;
    clapperCount.textContent = '3';
    playBeep(520, 0.15);

    const timer = setInterval(() => {
      count -= 1;
      if (count > 0) {
        clapperCount.textContent = String(count);
        playBeep(520, 0.15);
      } else if (count === 0) {
        clapperCount.textContent = '🎬 PLAY!';
        playBeep(880, 0.35);
        if (roomState) {
          roomState.playback = normalizePlaybackSnapshot({
            status: 'playing',
            currentTime: targetTime || 0,
            playbackRate: 1,
            serverTimestamp: nowServer(),
            receivedAtLocalMs: Date.now()
          });
          applyAuthoritativePlaybackToGuest(roomState.playback, { forceImmediateSeek: true });
        }
      } else {
        clearInterval(timer);
        clapperOverlay.classList.add('hidden');
      }
    }, 1000);
  }

  copyInviteBtn.addEventListener('click', () => {
    const host = (window.location.hostname || '').toLowerCase();
    const publicOrigin =
      host.endsWith('.vercel.app') && host !== 'cine-pomp.vercel.app' && host !== 'pompeia2gether.vercel.app'
        ? host.startsWith('pompeia2gether-')
          ? 'https://pompeia2gether.vercel.app'
          : 'https://cine-pomp.vercel.app'
        : window.location.origin;
    const inviteUrl = `${publicOrigin}/filmes?room=${encodeURIComponent(
      roomState ? roomState.id : roomIdInput.value
    )}`;
    navigator.clipboard.writeText(inviteUrl).then(() => {
      const prev = copyInviteBtn.textContent;
      copyInviteBtn.textContent = '✅ Link Copiado!';
      setTimeout(() => {
        copyInviteBtn.textContent = prev;
      }, 2000);
    });
  });

  toggleLightsBtn.addEventListener('click', () => {
    if (roomState && amIHost(roomState)) {
      sendRoomAction('toggle_room_setting', { setting: 'lights' });
    } else {
      lightsOverlay.classList.toggle('hidden');
    }
  });

  toggleControlModeBtn.addEventListener('click', () => {
    if (!roomState || !amIHost(roomState)) {
      alert('Apenas o Anfitrião (👑) pode alterar o modo de controle da sala.');
      return;
    }
    sendRoomAction('toggle_room_setting', { setting: 'freeControl' });
  });

  clapperSyncBtn.addEventListener('click', () => {
    if (!iCanControl()) {
      alert('Peça ao Anfitrião (👑) para disparar a Claquete de Sincronia.');
      return;
    }
    sendRoomAction('trigger_clapperboard', { targetTime: nativeVideo.currentTime || 0 });
  });

  async function triggerManualHostSync() {
    if (!roomState) return;
    if (amIHost(roomState)) {
      updateSyncStatusUi(measureRealDriftSec());
      return;
    }
    const requestedRoomId = roomState.id;
    if (resyncMeBtn) resyncMeBtn.textContent = '⏳ Sincronizando…';
    if (syncModeIndicator) syncModeIndicator.textContent = '⏳ Sincronizando…';
    setNativeError('');

    const applyRequestedSync = async (mediaObj, pbObj) => {
      if (roomState?.id !== requestedRoomId || !hasFreshFilmClock(pbObj)) {
        if (resyncMeBtn) resyncMeBtn.textContent = '🔄 Sincronizar com o Anfitrião';
        updateSyncStatusUi(measureRealDriftSec());
        return;
      }
      if (mediaObj) {
        roomState.media = mediaObj;
        updateRoomMovieMetadataUi(mediaObj);
      }
      if (pbObj) {
        if (typeof pbObj.stateVersion === 'number') {
          lastAppliedPlaybackVersion = Math.max(lastAppliedPlaybackVersion, pbObj.stateVersion);
        }
        roomState.playback = normalizePlaybackSnapshot({
          ...pbObj,
          serverTimestamp: typeof pbObj.serverTimestamp === 'number' ? pbObj.serverTimestamp : (typeof pbObj.timestamp === 'number' ? pbObj.timestamp : nowServer()),
          receivedAtLocalMs: Date.now()
        });
      }
      const activePb = roomState.playback;
      if (!activePb) return;

      if (mediaObj && JSON.stringify({
        mediaUrl: mediaObj.mediaUrl || '',
        streamUrl: mediaObj.streamUrl || '',
        recommendedCustomPlayerUrl: mediaObj.recommendedCustomPlayerUrl || '',
        driveFileId: mediaObj.driveFileId || ''
      }) !== lastLoadedMediaSignature) {
        updatePlayerMedia(mediaObj, activePb);
      } else if (nativeVideo.readyState >= 1) {
        const token = activeLoadSeq;
        const baseRate = Number(activePb.playbackRate) > 0 ? Number(activePb.playbackRate) : 1;
        nativeVideo.playbackRate = baseRate;
        isCorrectionSeeking = true;
        try {
          const exp1 = computeExpectedMediaTime(activePb);
          await seekAndWaitReady(exp1, token, { forceSeek: true });
          if (roomState.playback?.status === 'playing' && !roomState.playback.isBuffering && hasFreshFilmClock(roomState.playback)) {
            const expAfterSeek = computeExpectedMediaTime(roomState.playback || activePb);
            if (Math.abs((nativeVideo.currentTime || 0) - expAfterSeek) >= SYNC_DRIFT_DEADBAND_SEC) {
              await seekAndWaitReady(expAfterSeek, token, { forceSeek: true });
            }
            attemptSynchronizedVideoPlay();
          } else {
            try { nativeVideo.pause(); } catch (_) {}
          }
        } finally {
          isCorrectionSeeking = false;
        }
      } else if (roomState.media) {
        lastLoadedMediaSignature = '';
        updatePlayerMedia(roomState.media, activePb);
      }

      const finalDiff = measureRealDriftSec(roomState.playback || activePb);
      updateSyncStatusUi(finalDiff);
      if (resyncMeBtn) {
        resyncMeBtn.textContent = Math.abs(finalDiff) < SYNC_DRIFT_DEADBAND_SEC && !nativeVideo.seeking && !isGuestBuffering ? '✅ Sincronizado' : '🔄 Sincronizar com o Anfitrião';
      }
      setTimeout(() => {
        if (resyncMeBtn && resyncMeBtn.textContent === '✅ Sincronizado') {
          resyncMeBtn.textContent = '🔄 Sincronizar com o Anfitrião';
        }
      }, 2400);
    };

    const reqSentAt = Date.now();
    const sent = emitRealtimeWithAck(
      'request_sync',
      { roomId: roomState.id },
      (ack) => {
        if (ack && typeof ack.serverNow === 'number') noteClockSample(reqSentAt, ack.serverNow);
        const pb = (ack && ack.playback) || (ack && ack.room && ack.room.playback) || roomState.playback;
        const md = (ack && ack.media) || (ack && ack.room && ack.room.media) || roomState.media;
        applyRequestedSync(md, pb);
      },
      2000
    );
    if (!sent) {
      await applyRequestedSync(roomState.media, roomState.playback);
    }
  }

  if (resyncMeBtn) {
    resyncMeBtn.addEventListener('click', triggerManualHostSync);
  }
  if (nativeErrorSyncHostBtn) {
    nativeErrorSyncHostBtn.addEventListener('click', triggerManualHostSync);
  }

  const MAX_CHAT_DOM_MESSAGES = 150;

  function createChatMessageNode(msg) {
    if (!msg || msg.type === 'system') return null;
    const isMineMsg = Boolean((myPublicId && msg.publicId === myPublicId) || (mySocketId && msg.socketId === mySocketId));
    const div = document.createElement('div');
    div.className = isMineMsg ? 'chat-msg is-mine' : 'chat-msg';

    const header = document.createElement('div');
    header.className = 'chat-msg-header';

    const left = document.createElement('div');
    left.className = 'chat-msg-author-group';
    const author = document.createElement('span');
    author.className = 'chat-author';
    author.textContent = `${msg.avatar || '🍿'} ${msg.userName || 'Participante'}`;
    left.appendChild(author);

    if (msg.seatLabel) {
      const seatPill = document.createElement('span');
      seatPill.className = 'chat-seat-pill';
      seatPill.textContent = `Poltrona ${msg.seatLabel}`;
      left.appendChild(seatPill);
    }

    const timeSpan = document.createElement('span');
    timeSpan.className = 'chat-time';
    timeSpan.textContent = String(msg.timestamp || '');

    header.appendChild(left);
    header.appendChild(timeSpan);

    const body = document.createElement('div');
    body.className = 'chat-msg-body';
    body.textContent = String(msg.text || '');

    div.appendChild(header);
    div.appendChild(body);
    return div;
  }

  function appendChatMessage(msg) {
    if (!chatMessages || !msg || msg.type === 'system') return;
    const div = createChatMessageNode(msg);
    if (!div) return;
    const isNearBottom =
      chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 140;
    chatMessages.appendChild(div);
    while (chatMessages.children.length > MAX_CHAT_DOM_MESSAGES) {
      chatMessages.removeChild(chatMessages.firstElementChild);
    }
    const isMineMsg = (myPublicId && msg.publicId === myPublicId) || (mySocketId && msg.socketId === mySocketId);
    if (isNearBottom || isMineMsg) {
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    if (isChatCollapsed) {
      unreadChatCount += 1;
      if (chatUnreadBadge) {
        chatUnreadBadge.textContent = String(unreadChatCount);
        chatUnreadBadge.classList.remove('hidden');
      }
    }
  }

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    sendRoomAction('send_chat', { text });
    chatInput.value = '';
  });

  let lastReactionSentAt = 0;
  const recentReactionTimestamps = [];
  const MAX_SIMULTANEOUS_REACTIONS = 30;
  const reactionElementPool = [];

  function acquireReactionPoolItem() {
    if (!screenReactionsLayer) return null;
    for (let i = 0; i < reactionElementPool.length; i++) {
      if (!reactionElementPool[i].busy) {
        reactionElementPool[i].busy = true;
        reactionElementPool[i].startedAt = Date.now();
        return reactionElementPool[i];
      }
    }
    if (reactionElementPool.length < MAX_SIMULTANEOUS_REACTIONS) {
      const el = document.createElement('div');
      el.className = 'floating-reaction';
      const emojiNode = document.createElement('span');
      emojiNode.className = 'reaction-emoji';
      const authorNode = document.createElement('span');
      authorNode.className = 'reaction-author';
      el.appendChild(emojiNode);
      el.appendChild(authorNode);
      screenReactionsLayer.appendChild(el);
      const slot = { el, emojiNode, authorNode, busy: true, startedAt: Date.now(), anim: null, timer: null };
      reactionElementPool.push(slot);
      return slot;
    }
    let oldest = reactionElementPool[0];
    for (let i = 1; i < reactionElementPool.length; i++) {
      if (reactionElementPool[i].startedAt < oldest.startedAt) {
        oldest = reactionElementPool[i];
      }
    }
    if (oldest.anim) {
      try { oldest.anim.cancel(); } catch (_) {}
      oldest.anim = null;
    }
    if (oldest.timer) {
      clearTimeout(oldest.timer);
      oldest.timer = null;
    }
    oldest.busy = true;
    oldest.startedAt = Date.now();
    return oldest;
  }

  function resolveReactionOriginCoords() {
    const rect = screenReactionsLayer.getBoundingClientRect();
    const w = rect.width || 640;
    const h = rect.height || 360;
    const x = w * (0.12 + Math.random() * 0.76);
    const y = Math.max(60, h - 84);
    return { x, y, w, h };
  }
  function spawnFloatingReaction(data) {
    if (!data || !screenReactionsLayer) return;
    const slot = acquireReactionPoolItem();
    if (!slot) return;

    slot.emojiNode.textContent = String(data.emoji || '🍿');
    slot.authorNode.textContent = String(data.userName || 'Participante');

    const { x, y, h } = resolveReactionOriginCoords();
    const swayX = Math.random() * 44 - 22;
    const riseY = Math.max(140, Math.min(h * 0.72, y - 24));
    const reducedMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const durationMs = reducedMotion ? 900 : 2300;

    if (typeof slot.el.animate === 'function' && !reducedMotion) {
      slot.anim = slot.el.animate(
        [
          { transform: `translate3d(${x - 24}px, ${y}px, 0) scale(0.75)`, opacity: 0.92 },
          { transform: `translate3d(${x - 24 + swayX * 0.45}px, ${y - riseY * 0.25}px, 0) scale(1.14)`, opacity: 1, offset: 0.18 },
          { transform: `translate3d(${x - 24 + swayX}px, ${y - riseY}px, 0) scale(0.96)`, opacity: 0 }
        ],
        { duration: durationMs, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
      );
    } else {
      slot.el.style.transform = `translate3d(${x - 24}px, ${y - 90}px, 0) scale(1)`;
      slot.el.style.opacity = '1';
    }

    slot.timer = setTimeout(() => {
      if (slot.anim) {
        try { slot.anim.cancel(); } catch (_) {}
        slot.anim = null;
      }
      slot.el.style.opacity = '0';
      slot.el.style.transform = 'translate3d(-9999px, -9999px, 0) scale(0.8)';
      slot.busy = false;
      slot.timer = null;
    }, durationMs + 40);
  }

  document.querySelectorAll('.reaction-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const now = Date.now();
      while (recentReactionTimestamps.length > 0 && now - recentReactionTimestamps[0] > 1000) {
        recentReactionTimestamps.shift();
      }
      if (recentReactionTimestamps.length >= 5) return;
      if (now - lastReactionSentAt < 320 && recentReactionTimestamps.length >= 6) return;
      lastReactionSentAt = now;
      recentReactionTimestamps.push(now);

      if (!roomState) {
        ensureDefaultCinemaSession();
        if (!roomState) return;
      }

      btn.classList.remove('is-reacting');
      void btn.offsetWidth;
      btn.classList.add('is-reacting');
      setTimeout(() => btn.classList.remove('is-reacting'), 260);

      try {
        sendRoomAction('send_reaction', { emoji: btn.dataset.emoji || '🍿' });
      } catch (_) {}
    });
  });

  function isCinemaRoomActive() {
    return Boolean(cinemaRoomView && !cinemaRoomView.classList.contains('hidden'));
  }

  function isEditableTextTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
    return Boolean(target.isContentEditable);
  }

  document.addEventListener('contextmenu', (e) => {
    if (!isCinemaRoomActive()) return;
    if (isEditableTextTarget(e.target)) return;
    e.preventDefault();
  });

  document.addEventListener('keydown', (e) => {
    if (!isCinemaRoomActive()) return;
    const key = String(e.key || '').toUpperCase();
    const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
    if (key === 'F12') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (ctrlOrMeta && e.shiftKey && (key === 'I' || key === 'J' || key === 'C')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (ctrlOrMeta && !e.shiftKey && key === 'U') {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  // Unload cleanup is handled by cleanupRoomConnectionsOnUnload (beforeunload + pagehide)

  // Hover num card durante a animacao de entrada cancelava a animacao (animation:none) e, ao sair,
  // ela reiniciava (fade/carrossel). Marca o card como engajado na 1a entrada para nunca repetir.
  document.addEventListener('pointerover', (ev) => {
    const card = ev.target && ev.target.closest ? ev.target.closest('.stream-card') : null;
    if (card && !card.classList.contains('card-engaged')) card.classList.add('card-engaged');
  }, { passive: true });
  let catalogRowRevealObserver = null;

  function markCatalogRowRevealed(rowEl, isIntroFirstRow = false) {
    if (!rowEl || rowEl.classList.contains('row-revealed')) return;
    rowEl.classList.remove('row-reveal-pending');
    rowEl.classList.add('row-revealed');
    const clearDelay = isIntroFirstRow ? 1180 : 760;
    setTimeout(() => {
      if (rowEl.isConnected) {
        rowEl.classList.add('row-reveal-done');
      }
    }, clearDelay);
  }

  function observeCatalogRowEntrances(container) {
    if (!container) return;
    const motion = getCineMotion();
    if (motion && motion.revealRows(container)) return;
    const rows = Array.from(container.querySelectorAll('.catalog-row'));
    if (rows.length === 0) return;

    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduceMotion || typeof IntersectionObserver !== 'function') {
      rows.forEach((row) => {
        row.classList.remove('row-reveal-pending');
        row.classList.add('row-revealed', 'row-reveal-done');
      });
      return;
    }

    if (catalogRowRevealObserver) {
      try { catalogRowRevealObserver.disconnect(); } catch (_) {}
    }

    const introActive = document.documentElement.dataset.intro === 'active';
    const vh = window.innerHeight || 900;

    catalogRowRevealObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const row = entry.target;
          obs.unobserve(row);
          markCatalogRowRevealed(row, false);
        }
      },
      { rootMargin: '0px 0px -4% 0px', threshold: 0.04 }
    );

    rows.forEach((row, idx) => {
      const rect = row.getBoundingClientRect();
      const alreadyInView = idx === 0 || (rect.top < vh * 0.96 && rect.bottom > 0);
      if (alreadyInView) {
        markCatalogRowRevealed(row, introActive && idx === 0);
      } else {
        row.classList.add('row-reveal-pending');
        catalogRowRevealObserver.observe(row);
      }
    });
  }

  function triggerPortalIntroOnce() {
    try {
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduceMotion) return;
      if (sessionStorage.getItem('cp_portal_intro_v9') === '1') return;
      sessionStorage.setItem('cp_portal_intro_v9', '1');
      document.documentElement.dataset.portalIntro = 'active';
      setTimeout(() => {
        delete document.documentElement.dataset.portalIntro;
      }, 900);
    } catch (_) {}
  }

  function triggerCatalogIntroOnce() {
    try {
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduceMotion) return;
      if (sessionStorage.getItem('cp_catalog_intro_v9') === '1') return;
      sessionStorage.setItem('cp_catalog_intro_v9', '1');
      document.documentElement.dataset.intro = 'active';
      setTimeout(() => {
        delete document.documentElement.dataset.intro;
      }, 1150);
    } catch (_) {}
  }

  if (document.body.classList.contains('portal-active')) {
    triggerPortalIntroOnce();
  } else if (streamingHomeView && !streamingHomeView.classList.contains('hidden')) {
    triggerCatalogIntroOnce();
  }

  (function initTopbarScrollGlass() {
    const topbar = document.querySelector('.cinema-topbar');
    if (!topbar) return;
    let scrolled = false;
    const syncScrollState = () => {
      const next = window.scrollY > 12;
      if (next === scrolled) return;
      scrolled = next;
      topbar.classList.toggle('is-scrolled', scrolled);
    };
    window.addEventListener('scroll', syncScrollState, { passive: true });
    syncScrollState();
  })();

  if (!syncViewFromCurrentUrl()) {
    document.addEventListener('DOMContentLoaded', () => {
      syncViewFromCurrentUrl();
    });
  }
})();
