// ============================================================================
// CINE POMPEIA — "ASSISTIR OUTROS CONTEÚDOS" (MÓDULO FRONT-END INDEPENDENTE)
// • Adaptador oficial YouTube IFrame Player API (load, play, pause, seek, getCurrentTime, getDuration, getPlaybackState, destroy)
// • Sincronização autoritativa com deduplicação, offset de relógio, anti-loop e correção controlada de drift
// • Transporte duplo: Socket.IO (/watch-together) no Localhost + WebSocket/HTTP adaptativo na Cloudflare/Vercel
// • Rota SPA integrada (/assistir-junto e /assistir-junto/:roomId) sem recarregar a página
// ============================================================================

(() => {
  'use strict';

  const WT_STORAGE_KEY = 'cine_pompeia_wt_session_v1';
  const DRIFT_TOLERANCE_SEC = 1.25;
  const DRIFT_CHECK_INTERVAL_MS = 2000;
  const HEARTBEAT_INTERVAL_MS = 12000;
  const POLL_FALLBACK_INTERVAL_MS = 1500;
  const REMOTE_GUARD_WINDOW_MS = 950;
  const API_REQUEST_TIMEOUT_MS = 12000;

  /**
   * Cliente HTTP robusto para os endpoints REST de /api/watch-together/*.
   * Nunca presume que toda resposta contém JSON válido: valida status HTTP,
   * 204 No Content, corpo vazio, Content-Type, HTML inesperado, timeout e erros de rede.
   */
  async function safeApiJsonRequest(url, options = {}) {
    const timeoutMs = Number(options.timeoutMs) || API_REQUEST_TIMEOUT_MS;
    const method = (options.method || 'GET').toUpperCase();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(options.headers || {})
        },
        body: options.body,
        cache: options.cache || 'no-store',
        signal: controller ? controller.signal : undefined
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      const isTimeout = err && err.name === 'AbortError';
      console.warn('[WT_API] Falha de rede/timeout:', { method, url, isTimeout });
      return {
        ok: false,
        status: 0,
        code: isTimeout ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
        error: isTimeout
          ? 'O servidor demorou demais para responder. Verifique sua conexão e tente novamente.'
          : 'Não foi possível conectar ao servidor de salas. Verifique sua internet ou tente novamente.'
      };
    } finally {
      if (timer) clearTimeout(timer);
    }

    const status = res.status;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (status === 204 || status === 205) {
      return { ok: true, status, noContent: true, data: null };
    }

    let rawText = '';
    try {
      rawText = await res.text();
    } catch (_) {
      console.warn('[WT_API] Falha ao ler corpo HTTP:', { method, url, status });
      return {
        ok: false,
        status,
        code: 'BODY_READ_ERROR',
        error: `Não foi possível ler a resposta do servidor (HTTP ${status}).`
      };
    }

    const trimmed = rawText.trim();
    const looksLikeHtml = contentType.includes('text/html') || /^<!doctype html|^<html/i.test(trimmed);
    const isJsonContentType = contentType.includes('application/json') || contentType.includes('+json');

    let parsed = null;
    let jsonParseFailed = false;
    if (trimmed.length > 0 && !looksLikeHtml) {
      try {
        parsed = JSON.parse(trimmed);
      } catch (_) {
        jsonParseFailed = true;
      }
    }

    if (res.ok) {
      if (!trimmed) {
        console.warn('[WT_API] Resposta 2xx vazia inesperada:', { method, url, status });
        return {
          ok: false,
          status,
          code: 'EMPTY_RESPONSE',
          error: 'O servidor respondeu sem conteúdo ao processar a solicitação.'
        };
      }
      if (looksLikeHtml || jsonParseFailed || !parsed || typeof parsed !== 'object') {
        console.warn('[WT_API] Resposta 2xx não-JSON inesperada:', {
          method,
          url,
          status,
          contentType,
          looksLikeHtml
        });
        return {
          ok: false,
          status,
          code: looksLikeHtml ? 'UNEXPECTED_HTML_RESPONSE' : 'INVALID_JSON_RESPONSE',
          error: 'O servidor retornou um formato inesperado em vez de JSON. Verifique se a API está atualizada.'
        };
      }
      return { ok: parsed.ok !== false, status, data: parsed };
    }

    // Tratamento estruturado de erros HTTP 4xx / 5xx (incluindo respostas vazias ou HTML do proxy/CDN)
    const serverMsg = parsed && typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error.trim() : '';
    const serverCode = parsed && typeof parsed.code === 'string' ? parsed.code : '';
    console.warn('[WT_API] Erro HTTP:', {
      method,
      url,
      status,
      contentType: contentType || 'none',
      bodyLen: rawText.length,
      isJsonContentType,
      code: serverCode || 'HTTP_ERROR'
    });

    let friendlyError = serverMsg;
    if (!friendlyError) {
      if (status === 404 && url.includes('/api/watch-together/rooms') && !trimmed) {
        friendlyError =
          'O serviço de salas compartilhadas ainda não está ativo no back-end publicado (HTTP 404 sem corpo). Atualize o deploy da Cloudflare para sincronizar com esta versão.';
      } else if (status === 404) {
        friendlyError = 'Sala ou endpoint não encontrado no servidor (HTTP 404).';
      } else if (status === 400 || status === 422) {
        friendlyError = 'Dados inválidos ou vídeo não disponível para incorporação.';
      } else if (status === 401 || status === 403) {
        friendlyError = 'Sem permissão para executar esta ação na sala (HTTP ' + status + ').';
      } else if (status === 405) {
        friendlyError = 'Método HTTP não suportado pelo endpoint da sala (HTTP 405).';
      } else if (status === 409) {
        friendlyError = 'A sala atingiu o limite máximo de participantes.';
      } else if (status === 410) {
        friendlyError = 'Esta sala foi encerrada pelo anfitrião.';
      } else if (status === 429) {
        friendlyError = 'Muitas solicitações em sequência. Aguarde alguns segundos e tente novamente.';
      } else if (status >= 500) {
        friendlyError = `O servidor encontrou um erro temporário (HTTP ${status}). Tente novamente em instantes.`;
      } else {
        friendlyError = `Não foi possível concluir a solicitação (HTTP ${status}).`;
      }
    }

    return {
      ok: false,
      status,
      code: serverCode || `HTTP_${status}`,
      error: friendlyError,
      data: parsed
    };
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function genEventId(prefix = 'ev') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function detectProviderQuick(raw) {
    const str = String(raw || '').trim();
    if (!str) return { status: 'empty', label: 'YouTube' };
    if (/^(javascript|data|vbscript|file):/i.test(str)) {
      return { status: 'invalid', label: 'URL bloqueada' };
    }
    const candidate = /^https?:\/\//i.test(str) ? str : `https://${str}`;
    try {
      const u = new URL(candidate);
      const h = u.hostname.toLowerCase();
      if (
        h === 'youtube.com' ||
        h === 'www.youtube.com' ||
        h === 'm.youtube.com' ||
        h === 'music.youtube.com' ||
        h === 'youtu.be' ||
        h === 'www.youtu.be' ||
        h === 'youtube-nocookie.com' ||
        h === 'www.youtube-nocookie.com'
      ) {
        if (u.pathname.startsWith('/shorts/')) return { status: 'youtube', label: 'YouTube Shorts' };
        if (u.pathname.startsWith('/live/')) return { status: 'youtube', label: 'YouTube Live' };
        return { status: 'youtube', label: 'YouTube' };
      }
      return { status: 'invalid', label: 'Não suportado' };
    } catch (_) {
      return { status: 'invalid', label: 'Link inválido' };
    }
  }

  function getSavedUserProfile() {
    let name = '';
    let avatar = '🎬';
    try {
      name = localStorage.getItem('cine_pompeia_name') || '';
      const activeAvatarBtn = document.querySelector('#avatarPicker .avatar-btn.active');
      if (activeAvatarBtn && activeAvatarBtn.dataset.avatar) {
        avatar = activeAvatarBtn.dataset.avatar;
      }
    } catch (_) {}
    return { name: name.trim(), avatar };
  }

  function saveWtSession(roomId, participantId, participantToken, name) {
    try {
      sessionStorage.setItem(
        WT_STORAGE_KEY,
        JSON.stringify({ roomId, participantId, participantToken, name, savedAt: Date.now() })
      );
    } catch (_) {}
  }

  function loadWtSession(roomId) {
    try {
      const raw = sessionStorage.getItem(WT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.roomId === roomId && parsed.participantId && parsed.participantToken) {
        return parsed;
      }
    } catch (_) {}
    return null;
  }

  function clearWtSession() {
    try {
      sessionStorage.removeItem(WT_STORAGE_KEY);
    } catch (_) {}
  }

  function getRouteWatchTogetherInfo(pathname = window.location.pathname) {
    const cleanPath = String(pathname || '/').replace(/\/+$/, '') || '/';
    if (cleanPath === '/assistir-junto') {
      return { isWatchTogetherRoute: true, roomId: '' };
    }
    const m = cleanPath.match(/^\/assistir-junto\/([A-Za-z0-9-]+)$/);
    if (m) {
      return { isWatchTogetherRoute: true, roomId: m[1].toUpperCase() };
    }
    const qp = new URLSearchParams(window.location.search).get('wt');
    if (qp) {
      return { isWatchTogetherRoute: true, roomId: qp.toUpperCase() };
    }
    return { isWatchTogetherRoute: false, roomId: '' };
  }

  // ============================================================================
  // CARREGADOR OFICIAL DA YOUTUBE IFRAME PLAYER API (LAZY-LOAD)
  // ============================================================================
  let ytApiPromise = null;
  function loadYouTubeIframeApi() {
    if (window.YT && window.YT.Player) {
      return Promise.resolve(window.YT);
    }
    if (ytApiPromise) return ytApiPromise;

    ytApiPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ytApiPromise = null;
        reject(new Error('Tempo esgotado ao carregar a API oficial do YouTube.'));
      }, 15000);

      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        clearTimeout(timeout);
        if (typeof prevReady === 'function') {
          try {
            prevReady();
          } catch (_) {}
        }
        resolve(window.YT);
      };

      const existingScript = document.querySelector('script[src*="youtube.com/iframe_api"]');
      if (!existingScript) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.async = true;
        tag.onerror = () => {
          clearTimeout(timeout);
          ytApiPromise = null;
          reject(new Error('Falha ao carregar https://www.youtube.com/iframe_api.'));
        };
        document.head.appendChild(tag);
      }
    });
    return ytApiPromise;
  }

  // ============================================================================
  // SISTEMA DE ADAPTADORES POR PROVEDOR
  // Interface: load(), play(), pause(), seek(), getCurrentTime(), getDuration(), getPlaybackState(), destroy()
  // ============================================================================
  class YouTubePlayerAdapter {
    constructor(mountEl, callbacks = {}) {
      this.provider = 'youtube';
      this.mountEl = mountEl;
      this.callbacks = callbacks;
      this.player = null;
      this.ready = false;
      this.currentVideoId = '';
      this.lastState = 'unstarted';
      this.pendingActions = [];
      this.destroyed = false;
    }

    async load(media, options = {}) {
      if (!media || !media.videoId) return;
      const videoId = media.videoId;
      const startSeconds = Math.max(0, Math.floor(Number(options.startSeconds) || 0));

      if (this.player && this.ready) {
        if (this.currentVideoId === videoId) {
          if (startSeconds > 0) this.seek(startSeconds);
          return;
        }
        this.currentVideoId = videoId;
        if (options.autoplay) {
          this.player.loadVideoById({ videoId, startSeconds });
        } else {
          this.player.cueVideoById({ videoId, startSeconds });
        }
        return;
      }

      const YT = await loadYouTubeIframeApi();
      if (this.destroyed) return;

      this.currentVideoId = videoId;
      this.mountEl.innerHTML = '';
      const hostNode = document.createElement('div');
      hostNode.id = `wtYtIframe_${Date.now()}`;
      this.mountEl.appendChild(hostNode);

      const playerVars = {
        enablejsapi: 1,
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        fs: 1,
        start: startSeconds
      };
      if (window.location.origin && /^https?:\/\//.test(window.location.origin)) {
        playerVars.origin = window.location.origin;
      }

      await new Promise((resolve) => {
        this.player = new YT.Player(hostNode.id, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars,
          events: {
            onReady: () => {
              if (this.destroyed) return;
              this.ready = true;
              const pending = this.pendingActions.splice(0);
              for (const fn of pending) {
                try {
                  fn();
                } catch (_) {}
              }
              if (this.callbacks.onReady) this.callbacks.onReady();
              resolve();
            },
            onStateChange: (ev) => {
              if (this.destroyed) return;
              const code = ev && typeof ev.data === 'number' ? ev.data : -1;
              const map = {
                [-1]: 'unstarted',
                0: 'ended',
                1: 'playing',
                2: 'paused',
                3: 'buffering',
                5: 'cued'
              };
              this.lastState = map[code] || 'unstarted';
              if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.lastState, code);
            },
            onError: (ev) => {
              if (this.destroyed) return;
              const errCode = ev && ev.data ? Number(ev.data) : 0;
              const errMessages = {
                2: 'Parâmetro de vídeo inválido informado ao YouTube.',
                5: 'Erro de reprodução HTML5 no player oficial do YouTube.',
                100: 'Este vídeo foi removido ou definido como privado no YouTube.',
                101: 'O criador não permite a incorporação deste vídeo fora do YouTube.',
                150: 'O criador restringiu a incorporação deste vídeo em sites externos.'
              };
              if (this.callbacks.onError) {
                this.callbacks.onError(errCode, errMessages[errCode] || 'Não foi possível reproduzir este vídeo do YouTube.');
              }
            }
          }
        });
      });
    }

    _runWhenReady(fn) {
      if (this.destroyed) return;
      if (this.ready && this.player) {
        try {
          fn();
        } catch (_) {}
      } else {
        this.pendingActions.push(fn);
      }
    }

    play() {
      this._runWhenReady(() => this.player.playVideo());
    }

    pause() {
      this._runWhenReady(() => this.player.pauseVideo());
    }

    seek(seconds) {
      const target = Math.max(0, Number(seconds) || 0);
      this._runWhenReady(() => this.player.seekTo(target, true));
    }

    getCurrentTime() {
      if (!this.ready || !this.player || typeof this.player.getCurrentTime !== 'function') return 0;
      const t = Number(this.player.getCurrentTime());
      return Number.isFinite(t) && t >= 0 ? t : 0;
    }

    getDuration() {
      if (!this.ready || !this.player || typeof this.player.getDuration !== 'function') return 0;
      const d = Number(this.player.getDuration());
      return Number.isFinite(d) && d > 0 ? d : 0;
    }

    getPlaybackState() {
      return this.lastState;
    }

    mute() {
      this._runWhenReady(() => this.player.mute());
    }

    unmute() {
      this._runWhenReady(() => this.player.unMute());
    }

    isMuted() {
      if (!this.ready || !this.player || typeof this.player.isMuted !== 'function') return false;
      try {
        return Boolean(this.player.isMuted());
      } catch (_) {
        return false;
      }
    }

    isPlayingAdHeuristic() {
      // A YouTube IFrame API não expõe flag oficial de anúncio; quando um anúncio está rodando,
      // getVideoData().video_id costuma diferir temporariamente do currentVideoId.
      if (!this.ready || !this.player || typeof this.player.getVideoData !== 'function') return false;
      try {
        const data = this.player.getVideoData();
        return Boolean(data && data.video_id && this.currentVideoId && data.video_id !== this.currentVideoId);
      } catch (_) {
        return false;
      }
    }

    destroy() {
      this.destroyed = true;
      this.ready = false;
      this.pendingActions = [];
      if (this.player) {
        try {
          this.player.destroy();
        } catch (_) {}
        this.player = null;
      }
      if (this.mountEl) this.mountEl.innerHTML = '';
    }
  }

  function createProviderAdapter(provider, mountEl, callbacks) {
    if (provider === 'youtube') {
      return new YouTubePlayerAdapter(mountEl, callbacks);
    }
    throw new Error(`Provedor não suportado: ${provider}`);
  }

  // ============================================================================
  // INICIALIZAÇÃO DA UI E CONTROLADOR DA SALA SINCRONIZADA
  // ============================================================================
  function initWatchTogether() {
    const viewEl = document.getElementById('watchTogetherView');
    if (!viewEl) return;

    const entryStage = document.getElementById('wtEntryStage');
    const roomStage = document.getElementById('wtRoomStage');
    const guestPrompt = document.getElementById('wtGuestPrompt');
    const guestJoinForm = document.getElementById('wtGuestJoinForm');
    const guestNameInput = document.getElementById('wtGuestNameInput');
    const guestRoomLabel = document.getElementById('wtGuestRoomLabel');

    const urlForm = document.getElementById('wtUrlForm');
    const urlInput = document.getElementById('wtUrlInput');
    const providerPill = document.getElementById('wtProviderPill');
    const submitBtn = document.getElementById('wtSubmitBtn');
    const entryError = document.getElementById('wtEntryError');
    const toggleJoinExistingBtn = document.getElementById('wtToggleJoinExistingBtn');
    const joinExistingForm = document.getElementById('wtJoinExistingForm');
    const joinRoomCodeInput = document.getElementById('wtJoinRoomCodeInput');

    const videoTitleEl = document.getElementById('wtVideoTitle');
    const videoAuthorEl = document.getElementById('wtVideoAuthor');
    const providerTagEl = document.getElementById('wtProviderTag');
    const syncStatusPill = document.getElementById('wtSyncStatusPill');
    const syncStatusText = document.getElementById('wtSyncStatusText');
    const toggleSocialBtn = document.getElementById('wtToggleSocialBtn');
    const closeSocialBtn = document.getElementById('wtCloseSocialBtn');

    const ambientBackdrop = document.getElementById('wtAmbientBackdrop');
    const playerMount = document.getElementById('wtPlayerMount');
    const unmuteSyncBtn = document.getElementById('wtUnmuteSyncBtn');
    const playerErrorOverlay = document.getElementById('wtPlayerErrorOverlay');
    const playerErrorTitle = document.getElementById('wtPlayerErrorTitle');
    const playerErrorDesc = document.getElementById('wtPlayerErrorDesc');
    const playerErrorActionBtn = document.getElementById('wtPlayerErrorActionBtn');

    const seekBar = document.getElementById('wtSeekBar');
    const timeLabel = document.getElementById('wtTimeLabel');
    const playPauseBtn = document.getElementById('wtPlayPauseBtn');
    const rewindBtn = document.getElementById('wtRewindBtn');
    const forwardBtn = document.getElementById('wtForwardBtn');
    const resyncBtn = document.getElementById('wtResyncBtn');
    const controlModeBtn = document.getElementById('wtControlModeBtn');
    const changeVideoToggleBtn = document.getElementById('wtChangeVideoToggleBtn');
    const changeVideoBar = document.getElementById('wtChangeVideoBar');
    const changeVideoInput = document.getElementById('wtChangeVideoInput');
    const changeVideoError = document.getElementById('wtChangeVideoError');
    const leaveRoomBtn = document.getElementById('wtLeaveRoomBtn');
    const closeRoomBtn = document.getElementById('wtCloseRoomBtn');

    const roomCodeChip = document.getElementById('wtRoomCodeChip');
    const shareUrlInput = document.getElementById('wtShareUrlInput');
    const copyInviteBtn = document.getElementById('wtCopyInviteBtn');
    const copyInviteTopBtn = document.getElementById('wtCopyInviteTopBtn');
    const participantsCountEl = document.getElementById('wtParticipantsCount');
    const participantsListEl = document.getElementById('wtParticipantsList');
    const chatFeedEl = document.getElementById('wtChatFeed');
    const chatForm = document.getElementById('wtChatForm');
    const chatInput = document.getElementById('wtChatInput');

    // Estado interno da sessão Watch Together
    let activeRoomId = '';
    let myParticipantId = '';
    let myParticipantToken = '';
    let roomState = null;
    let adapter = null;
    let wtSocket = null;
    let wtWebSocket = null;
    let pollTimer = null;
    let heartbeatTimer = null;
    let driftTimer = null;
    let uiTickTimer = null;
    let reconnectTimer = null;
    let serverClockOffsetMs = 0;
    let lastAppliedVersion = 0;
    let remoteSyncGuardUntil = 0;
    let isSeekingSlider = false;
    let pendingInviteRoomId = '';
    let autoplayCheckTimer = null;
    let lastRenderedMsgCount = 0;

    function updateDebugSnapshot() {
      window.__cineWatchTogetherState = {
        activeRoomId,
        participantId: myParticipantId,
        isHost: Boolean(roomState && roomState.hostId === myParticipantId),
        controlMode: roomState ? roomState.controlMode : null,
        version: roomState ? roomState.version : 0,
        closed: roomState ? Boolean(roomState.closed) : false,
        participantCount: roomState ? roomState.participantCount : 0,
        videoId: roomState && roomState.media ? roomState.media.videoId : null,
        playbackStatus: roomState && roomState.playback ? roomState.playback.status : null,
        expectedPositionSec: roomState ? computeServerExpectedSec(roomState.playback) : 0,
        playerTimeSec: adapter ? Number(adapter.getCurrentTime().toFixed(2)) : 0,
        playerState: adapter ? adapter.getPlaybackState() : 'none',
        serverClockOffsetMs: Math.round(serverClockOffsetMs),
        transport: wtSocket && wtSocket.connected ? 'socketio' : wtWebSocket && wtWebSocket.readyState === 1 ? 'websocket' : 'http_poll'
      };
    }

    function setSyncBadge(mode, text) {
      if (!syncStatusPill || !syncStatusText) return;
      syncStatusPill.classList.remove('reconnecting', 'error');
      if (mode === 'reconnecting') syncStatusPill.classList.add('reconnecting');
      if (mode === 'error') syncStatusPill.classList.add('error');
      syncStatusText.textContent = text;
    }

    function showEntryError(msg) {
      if (!entryError) return;
      if (!msg) {
        entryError.classList.add('hidden');
        entryError.textContent = '';
        return;
      }
      entryError.textContent = msg;
      entryError.classList.remove('hidden');
    }

    function showPlayerError(title, desc) {
      if (!playerErrorOverlay) return;
      if (!title) {
        playerErrorOverlay.classList.add('hidden');
        return;
      }
      if (playerErrorTitle) playerErrorTitle.textContent = title;
      if (playerErrorDesc) playerErrorDesc.textContent = desc || '';
      playerErrorOverlay.classList.remove('hidden');
    }

    function iCanControl() {
      if (!roomState || roomState.closed) return false;
      if (roomState.controlMode === 'everyone') return true;
      return roomState.hostId === myParticipantId;
    }

    function iAmHost() {
      return Boolean(roomState && roomState.hostId === myParticipantId);
    }

    function computeServerExpectedSec(playback) {
      if (!playback) return 0;
      const base = Number(playback.basePositionSec) || 0;
      if (playback.status !== 'playing') return Math.max(0, base);
      const estimatedServerNow = Date.now() + serverClockOffsetMs;
      const refTs = Number(playback.serverTimestampMs) || estimatedServerNow;
      const rate = Number(playback.playbackRate) || 1;
      const elapsed = Math.max(0, (estimatedServerNow - refTs) / 1000);
      const expected = base + elapsed * rate;
      const dur = Number(playback.durationSec) || (adapter ? adapter.getDuration() : 0);
      return dur > 0 ? Math.min(dur, Math.max(0, expected)) : Math.max(0, expected);
    }

    function setRemoteGuard(ms = REMOTE_GUARD_WINDOW_MS) {
      remoteSyncGuardUntil = Date.now() + ms;
    }

    function isUnderRemoteGuard() {
      return Date.now() < remoteSyncGuardUntil;
    }

    function updateUrlPath(roomId) {
      const targetPath = roomId ? `/assistir-junto/${encodeURIComponent(roomId)}` : '/assistir-junto';
      if (window.location.pathname !== targetPath) {
        try {
          window.history.pushState({ view: 'watch-together', roomId: roomId || '' }, '', targetPath);
        } catch (_) {}
      }
    }

    function getShareInviteUrl(roomId) {
      return `${window.location.origin}/assistir-junto/${encodeURIComponent(roomId)}`;
    }

    function stopAllTransportsAndTimers() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (driftTimer) {
        clearInterval(driftTimer);
        driftTimer = null;
      }
      if (uiTickTimer) {
        clearInterval(uiTickTimer);
        uiTickTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (autoplayCheckTimer) {
        clearTimeout(autoplayCheckTimer);
        autoplayCheckTimer = null;
      }
      if (wtSocket) {
        try {
          wtSocket.disconnect();
        } catch (_) {}
        wtSocket = null;
      }
      if (wtWebSocket) {
        try {
          wtWebSocket.close();
        } catch (_) {}
        wtWebSocket = null;
      }
    }

    function destroyAdapter() {
      if (adapter) {
        adapter.destroy();
        adapter = null;
      }
    }

    function renderStageVisibility(stage) {
      // stage: 'entry' | 'guest' | 'room'
      if (entryStage) {
        entryStage.classList.remove('wt-collapsing');
        entryStage.classList.toggle('hidden', stage !== 'entry');
      }
      if (guestPrompt) guestPrompt.classList.toggle('hidden', stage !== 'guest');
      if (roomStage) roomStage.classList.toggle('hidden', stage !== 'room');
    }

    function renderRoomMetadataAndSocial(state) {
      if (!state) return;
      if (videoTitleEl) videoTitleEl.textContent = (state.media && state.media.title) || 'Vídeo em reprodução';
      if (videoAuthorEl) {
        const author = (state.media && state.media.author) || 'YouTube';
        videoAuthorEl.textContent = `${author} • Anfitrião: ${state.hostName || 'Anfitrião'}`;
      }
      if (providerTagEl) {
        providerTagEl.textContent = `${(state.media && state.media.providerLabel) || 'YouTube'} Oficial`;
      }
      if (ambientBackdrop && state.media && state.media.thumbnailUrl) {
        ambientBackdrop.style.backgroundImage = `url('${state.media.thumbnailUrl}')`;
      }
      if (roomCodeChip) roomCodeChip.textContent = state.roomId;
      const inviteUrl = getShareInviteUrl(state.roomId);
      if (shareUrlInput) shareUrlInput.value = inviteUrl;

      const canCtrl = iCanControl();
      const isHost = iAmHost();
      if (playPauseBtn) {
        playPauseBtn.textContent = state.playback && state.playback.status === 'playing' ? '⏸ Pausar' : '▶ Reproduzir';
        playPauseBtn.disabled = !canCtrl;
      }
      if (rewindBtn) rewindBtn.disabled = !canCtrl;
      if (forwardBtn) forwardBtn.disabled = !canCtrl;
      if (seekBar) seekBar.disabled = !canCtrl;
      if (changeVideoToggleBtn) changeVideoToggleBtn.classList.toggle('hidden', !canCtrl);
      if (controlModeBtn) {
        controlModeBtn.classList.toggle('hidden', !isHost);
        controlModeBtn.textContent = state.controlMode === 'everyone' ? '🔓 Todos controlam' : '👑 Só anfitrião';
      }
      if (closeRoomBtn) closeRoomBtn.classList.toggle('hidden', !isHost);

      if (participantsCountEl) {
        participantsCountEl.textContent = `${state.participantCount || 0}/${state.maxParticipants || 12}`;
      }

      if (participantsListEl && Array.isArray(state.participants)) {
        participantsListEl.innerHTML = state.participants
          .map((p) => {
            const isMe = p.participantId === myParticipantId;
            const hostTag = p.isHost ? '<span class="wt-host-badge">👑 Anfitrião</span>' : '';
            const dotClass = p.connectionState === 'reconnecting' ? 'wt-conn-dot reconnecting' : 'wt-conn-dot';
            return `
              <div class="wt-participant-item">
                <div class="wt-participant-left">
                  <span>${escapeHtml(p.avatar || '🍿')}</span>
                  <span class="wt-participant-name">${escapeHtml(p.name)}${isMe ? ' (você)' : ''}</span>
                  ${hostTag}
                </div>
                <span class="${dotClass}" title="${p.connectionState === 'reconnecting' ? 'Reconectando' : 'Conectado'}"></span>
              </div>
            `;
          })
          .join('');
      }

      if (chatFeedEl && Array.isArray(state.messages)) {
        const shouldScroll =
          state.messages.length !== lastRenderedMsgCount ||
          chatFeedEl.scrollHeight - chatFeedEl.scrollTop - chatFeedEl.clientHeight < 60;
        lastRenderedMsgCount = state.messages.length;
        chatFeedEl.innerHTML = state.messages
          .map((m) => {
            if (m.type === 'system') {
              return `<div class="wt-msg system">${escapeHtml(m.text)}</div>`;
            }
            const t = m.ts
              ? new Date(m.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
              : '';
            return `
              <div class="wt-msg">
                <div class="wt-msg-head">
                  <span class="wt-msg-author">${escapeHtml(m.avatar || '🍿')} ${escapeHtml(m.author)}${m.isHost ? ' 👑' : ''}</span>
                  <span class="wt-msg-time">${escapeHtml(t)}</span>
                </div>
                <div>${escapeHtml(m.text)}</div>
              </div>
            `;
          })
          .join('');
        if (shouldScroll) {
          chatFeedEl.scrollTop = chatFeedEl.scrollHeight;
        }
      }

      if (state.closed) {
        setSyncBadge('error', 'Sessão encerrada');
        showPlayerError(
          'Sessão encerrada pelo anfitrião',
          'Esta sala compartilhada foi finalizada. Você pode iniciar uma nova sessão com outro link.'
        );
        if (adapter) adapter.pause();
      }
      updateDebugSnapshot();
    }

    async function applyAuthoritativeRoomState(state, { forceApply = false } = {}) {
      if (!state || !state.roomId) return;
      if (state.serverNowMs) {
        const sampleOffset = Number(state.serverNowMs) - Date.now();
        serverClockOffsetMs =
          serverClockOffsetMs === 0 ? sampleOffset : serverClockOffsetMs * 0.7 + sampleOffset * 0.3;
      }

      const prevMediaId = roomState && roomState.media ? roomState.media.videoId : '';
      const isNewer = forceApply || state.version >= lastAppliedVersion;
      if (!isNewer) return;

      const mediaChanged = !adapter || (state.media && state.media.videoId !== prevMediaId);
      const playbackChanged =
        forceApply ||
        !roomState ||
        state.version !== lastAppliedVersion ||
        (roomState.playback &&
          state.playback &&
          (roomState.playback.status !== state.playback.status ||
            roomState.playback.serverTimestampMs !== state.playback.serverTimestampMs));

      lastAppliedVersion = Math.max(lastAppliedVersion, state.version || 0);
      roomState = state;
      renderRoomMetadataAndSocial(state);

      if (state.closed) return;

      const expectedSec = computeServerExpectedSec(state.playback);

      if (mediaChanged && state.media) {
        showPlayerError(null);
        if (unmuteSyncBtn) unmuteSyncBtn.classList.add('hidden');
        destroyAdapter();
        setRemoteGuard(2200);
        try {
          adapter = createProviderAdapter(state.media.provider, playerMount, {
            onReady: () => {
              const target = computeServerExpectedSec(roomState && roomState.playback);
              setRemoteGuard(1600);
              if (target > 1) adapter.seek(target);
              if (roomState && roomState.playback && roomState.playback.status === 'playing') {
                attemptSynchronizedPlay();
              }
              updateDebugSnapshot();
            },
            onStateChange: (nextState) => {
              handleLocalPlayerStateChange(nextState);
              updateDebugSnapshot();
            },
            onError: (_code, message) => {
              showPlayerError('Conteúdo indisponível para incorporação', message);
              setSyncBadge('error', 'Erro no vídeo');
            }
          });
          await adapter.load(state.media, {
            startSeconds: expectedSec,
            autoplay: state.playback && state.playback.status === 'playing'
          });
        } catch (err) {
          showPlayerError('Erro ao carregar player oficial', err.message || 'Falha ao inicializar reprodução.');
        }
        return;
      }

      if (playbackChanged && adapter && adapter.ready) {
        applyPlaybackSnapshotToAdapter(state.playback, forceApply);
      }
    }

    function attemptSynchronizedPlay() {
      if (!adapter || !adapter.ready) return;
      setRemoteGuard(1400);
      adapter.play();

      // Detecta restrição de autoplay do navegador (se após 1.1s não iniciou, tenta play mutado + banner visível)
      if (autoplayCheckTimer) clearTimeout(autoplayCheckTimer);
      autoplayCheckTimer = setTimeout(() => {
        if (!adapter || !adapter.ready || !roomState || roomState.playback.status !== 'playing') return;
        const st = adapter.getPlaybackState();
        if (st !== 'playing' && st !== 'buffering') {
          setRemoteGuard(1200);
          adapter.mute();
          adapter.play();
          if (unmuteSyncBtn) unmuteSyncBtn.classList.remove('hidden');
        }
      }, 1150);
    }

    function applyPlaybackSnapshotToAdapter(playback, forceSeek = false) {
      if (!adapter || !adapter.ready || !playback) return;
      if (adapter.isPlayingAdHeuristic()) return; // Nunca interfere durante anúncio do YouTube

      const expectedSec = computeServerExpectedSec(playback);
      const currentSec = adapter.getCurrentTime();
      const drift = Math.abs(currentSec - expectedSec);

      setRemoteGuard(REMOTE_GUARD_WINDOW_MS);

      if (forceSeek || drift >= DRIFT_TOLERANCE_SEC) {
        adapter.seek(expectedSec);
      }

      const playerState = adapter.getPlaybackState();
      if (playback.status === 'playing' && playerState !== 'playing') {
        attemptSynchronizedPlay();
      } else if (playback.status === 'paused' && playerState !== 'paused' && playerState !== 'cued') {
        adapter.pause();
      }
    }

    function handleLocalPlayerStateChange(nextState) {
      if (!roomState || roomState.closed) return;
      if (nextState === 'playing' && unmuteSyncBtn && adapter && !adapter.isMuted()) {
        unmuteSyncBtn.classList.add('hidden');
      }
      // Proteção anti-loop: nunca reenvia comando disparado por sincronização remota
      if (isUnderRemoteGuard()) return;
      if (!iCanControl()) {
        // Convidado sem permissão que pausou/deu play localmente em sala "só anfitrião":
        // não sobrescreve o servidor; permite resincronizar no botão ou no loop de drift
        return;
      }

      const currentSec = adapter ? adapter.getCurrentTime() : 0;
      const durSec = adapter ? adapter.getDuration() : 0;

      if (nextState === 'playing' && roomState.playback.status !== 'playing') {
        sendRoomCommand('play', { currentTime: currentSec, durationSec: durSec });
      } else if (nextState === 'paused' && roomState.playback.status === 'playing') {
        sendRoomCommand('pause', { currentTime: currentSec, durationSec: durSec });
      }
    }

    async function sendRoomCommand(action, extra = {}) {
      if (!activeRoomId || !myParticipantId || !myParticipantToken) return { ok: false };
      const payload = {
        action,
        participantId: myParticipantId,
        participantToken: myParticipantToken,
        eventId: genEventId(action),
        ...extra
      };

      // Aplica otimisticamente no player local para resposta imediata (exceto change_video)
      if (adapter && adapter.ready && action !== 'change_video' && action !== 'heartbeat') {
        setRemoteGuard(REMOTE_GUARD_WINDOW_MS);
        if (action === 'play') {
          if (typeof extra.currentTime === 'number') adapter.seek(extra.currentTime);
          adapter.play();
        } else if (action === 'pause') {
          adapter.pause();
        } else if (action === 'seek' && typeof extra.currentTime === 'number') {
          adapter.seek(extra.currentTime);
        }
      }

      // 1. Prioriza Socket.IO (Localhost)
      if (wtSocket && wtSocket.connected) {
        return new Promise((resolve) => {
          wtSocket.emit('wt_command', payload, (res) => {
            if (res && res.state) applyAuthoritativeRoomState(res.state);
            resolve(res || { ok: true });
          });
        });
      }

      // 2. Prioriza WebSocket nativo (Cloudflare Worker)
      if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN && action !== 'change_video') {
        try {
          wtWebSocket.send(JSON.stringify({ type: 'wt_command', ...payload }));
          return { ok: true };
        } catch (_) {}
      }

      // 3. Fallback HTTP REST autoritativo (funciona sempre via Vercel Rewrite -> Cloudflare Worker)
      const apiRes = await safeApiJsonRequest(
        `/api/watch-together/rooms/${encodeURIComponent(activeRoomId)}/command`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      );
      if (apiRes.ok && apiRes.data && apiRes.data.state) {
        applyAuthoritativeRoomState(apiRes.data.state);
        return apiRes.data;
      }
      return { ok: false, error: apiRes.error || 'Falha ao enviar comando à sala.' };
    }

    async function sendChat(text) {
      const clean = String(text || '').trim();
      if (!clean || !activeRoomId || !myParticipantId || !myParticipantToken) return;
      const payload = {
        participantId: myParticipantId,
        participantToken: myParticipantToken,
        text: clean,
        eventId: genEventId('chat')
      };

      if (wtSocket && wtSocket.connected) {
        wtSocket.emit('wt_chat', payload);
        return;
      }
      if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN) {
        try {
          wtWebSocket.send(JSON.stringify({ type: 'wt_chat', ...payload }));
          return;
        } catch (_) {}
      }
      const apiRes = await safeApiJsonRequest(`/api/watch-together/rooms/${encodeURIComponent(activeRoomId)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (apiRes.ok && apiRes.data && apiRes.data.state) {
        applyAuthoritativeRoomState(apiRes.data.state);
      }
    }

    function startSyncLoops() {
      if (driftTimer) clearInterval(driftTimer);
      driftTimer = setInterval(() => {
        if (!roomState || roomState.closed || !adapter || !adapter.ready) return;
        if (roomState.playback.status !== 'playing') return;
        if (isUnderRemoteGuard() || isSeekingSlider) return;
        if (adapter.isPlayingAdHeuristic()) return;

        const pState = adapter.getPlaybackState();
        if (pState === 'buffering') return;

        const expected = computeServerExpectedSec(roomState.playback);
        const actual = adapter.getCurrentTime();
        const drift = Math.abs(actual - expected);
        // Correção controlada: nunca envia seeks por desvios insignificantes (< 1.25s)
        if (drift >= DRIFT_TOLERANCE_SEC) {
          setRemoteGuard(1200);
          adapter.seek(expected);
          if (pState !== 'playing') adapter.play();
        }
        updateDebugSnapshot();
      }, DRIFT_CHECK_INTERVAL_MS);

      if (uiTickTimer) clearInterval(uiTickTimer);
      uiTickTimer = setInterval(() => {
        if (!roomState || !seekBar || !timeLabel) return;
        const dur = (adapter && adapter.getDuration()) || (roomState.media && roomState.media.durationSec) || 0;
        const cur = adapter && adapter.ready ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
        if (!isSeekingSlider && dur > 0) {
          seekBar.value = String(Math.min(100, Math.max(0, (cur / dur) * 100)));
        }
        timeLabel.textContent = `${formatSec(cur)} / ${formatSec(dur)}`;
        updateDebugSnapshot();
      }, 500);

      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (!activeRoomId || !myParticipantId || (roomState && roomState.closed)) return;
        const dur = adapter ? adapter.getDuration() : 0;
        sendRoomCommand('heartbeat', { durationSec: dur });
      }, HEARTBEAT_INTERVAL_MS);
    }

    function startHttpPollingFallback() {
      if (pollTimer) return;
      pollTimer = setInterval(async () => {
        if (!activeRoomId) return;
        if (wtSocket && wtSocket.connected) return;
        if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN) return;
        const reqSentAt = Date.now();
        const apiRes = await safeApiJsonRequest(
          `/api/watch-together/rooms/${encodeURIComponent(activeRoomId)}?sinceVersion=${lastAppliedVersion}`,
          { cache: 'no-store', timeoutMs: 6000 }
        );
        if (!apiRes.ok) {
          if (apiRes.status === 404) {
            setSyncBadge('error', 'Sala expirada');
          } else {
            setSyncBadge('reconnecting', 'Reconectando...');
          }
          return;
        }
        const data = apiRes.data || {};
        const rtt = Date.now() - reqSentAt;
        if (data.serverNowMs) {
          const sample = Number(data.serverNowMs) + rtt / 2 - Date.now();
          serverClockOffsetMs = serverClockOffsetMs === 0 ? sample : serverClockOffsetMs * 0.7 + sample * 0.3;
        }
        setSyncBadge('connected', 'Sincronizado (HTTP)');
        if (data.state) {
          applyAuthoritativeRoomState(data.state);
        }
      }, POLL_FALLBACK_INTERVAL_MS);
    }

    function connectRealtimeTransport(roomId, name, avatar) {
      const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

      // Transporte 1: Socket.IO dedicado (/watch-together) no Localhost
      if (isLocal && typeof window.io === 'function') {
        setSyncBadge('reconnecting', 'Conectando...');
        wtSocket = window.io('/watch-together', {
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 800,
          reconnectionDelayMax: 4000
        });

        const joinOverSocket = () => {
          const sentAt = Date.now();
          wtSocket.emit('wt_ping', { clientSentMs: sentAt }, (pong) => {
            if (pong && pong.serverNowMs) {
              const rtt = Date.now() - sentAt;
              serverClockOffsetMs = Number(pong.serverNowMs) + rtt / 2 - Date.now();
            }
          });
          wtSocket.emit(
            'wt_join',
            {
              roomId,
              name,
              avatar,
              participantId: myParticipantId,
              participantToken: myParticipantToken
            },
            (res) => {
              if (res && res.ok) {
                myParticipantId = res.participantId;
                myParticipantToken = res.participantToken;
                saveWtSession(roomId, myParticipantId, myParticipantToken, name);
                setSyncBadge('connected', 'Sincronizado');
                applyAuthoritativeRoomState(res.state, { forceApply: true });
              } else if (res && res.error) {
                setSyncBadge('error', res.error);
              }
            }
          );
        };

        wtSocket.on('connect', joinOverSocket);
        wtSocket.on('wt_state', (state) => {
          setSyncBadge('connected', 'Sincronizado');
          applyAuthoritativeRoomState(state);
        });
        wtSocket.on('disconnect', () => {
          setSyncBadge('reconnecting', 'Reconectando...');
        });
        wtSocket.on('connect_error', () => {
          setSyncBadge('reconnecting', 'Reconectando...');
          startHttpPollingFallback();
        });
        return;
      }

      // Transporte 2: WebSocket nativo Cloudflare Worker + fallback HTTP adaptativo
      const envBackend = (window.__CINE_ENV__ && window.__CINE_ENV__.backendOrigin) || window.location.origin;
      const wsBase = envBackend.replace(/^http/i, 'ws').replace(/\/+$/, '');
      const wsUrl = `${wsBase}/api/watch-together/rooms/${encodeURIComponent(roomId)}/ws`;

      const openWs = () => {
        if (!activeRoomId || activeRoomId !== roomId) return;
        try {
          const ws = new WebSocket(wsUrl);
          wtWebSocket = ws;

          ws.addEventListener('open', () => {
            setSyncBadge('connected', 'Sincronizado');
            ws.send(JSON.stringify({ type: 'wt_ping', clientSentMs: Date.now() }));
            ws.send(
              JSON.stringify({
                type: 'wt_join',
                roomId,
                name,
                avatar,
                participantId: myParticipantId,
                participantToken: myParticipantToken
              })
            );
          });

          ws.addEventListener('message', (ev) => {
            let msg = null;
            try {
              msg = JSON.parse(ev.data);
            } catch (_) {
              return;
            }
            if (!msg) return;
            if (msg.type === 'wt_pong' && msg.serverNowMs) {
              const rtt = Math.max(0, Date.now() - (msg.clientSentMs || Date.now()));
              serverClockOffsetMs = Number(msg.serverNowMs) + rtt / 2 - Date.now();
            } else if (msg.type === 'wt_joined' && msg.ok) {
              myParticipantId = msg.participantId;
              myParticipantToken = msg.participantToken;
              saveWtSession(roomId, myParticipantId, myParticipantToken, name);
              applyAuthoritativeRoomState(msg.state, { forceApply: true });
            } else if (msg.type === 'wt_state' && msg.state) {
              applyAuthoritativeRoomState(msg.state);
            }
          });

          ws.addEventListener('close', () => {
            if (activeRoomId !== roomId) return;
            setSyncBadge('reconnecting', 'Reconectando...');
            startHttpPollingFallback();
            reconnectTimer = setTimeout(openWs, 3500);
          });

          ws.addEventListener('error', () => {
            startHttpPollingFallback();
          });
        } catch (_) {
          startHttpPollingFallback();
        }
      };

      openWs();
      startHttpPollingFallback();
    }

    async function enterRoomSession(roomId, { name, avatar, initialState = null, participantId = '', participantToken = '' } = {}) {
      stopAllTransportsAndTimers();
      activeRoomId = roomId;
      myParticipantId = participantId || '';
      myParticipantToken = participantToken || '';
      lastAppliedVersion = 0;
      roomState = null;

      const saved = loadWtSession(roomId);
      if (!myParticipantId && saved) {
        myParticipantId = saved.participantId;
        myParticipantToken = saved.participantToken;
      }

      const profile = getSavedUserProfile();
      const displayName = (name || (saved && saved.name) || profile.name || 'Convidado').trim();
      const displayAvatar = avatar || profile.avatar || '🎬';

      // Se ainda não temos credenciais da sala, fazemos o join REST primeiro para obter estado imediato
      if (!initialState || !myParticipantId) {
        const apiRes = await safeApiJsonRequest(`/api/watch-together/rooms/${encodeURIComponent(roomId)}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: displayName,
            avatar: displayAvatar,
            participantId: myParticipantId,
            participantToken: myParticipantToken
          })
        });
        if (!apiRes.ok || !apiRes.data || !apiRes.data.ok) {
          activeRoomId = '';
          renderStageVisibility('entry');
          showEntryError(apiRes.error || 'Não foi possível entrar nesta sala.');
          updateUrlPath('');
          return false;
        }
        myParticipantId = apiRes.data.participantId;
        myParticipantToken = apiRes.data.participantToken;
        initialState = apiRes.data.state;
      }

      saveWtSession(roomId, myParticipantId, myParticipantToken, displayName);
      updateUrlPath(roomId);
      renderStageVisibility('room');
      showEntryError('');
      setSyncBadge('connected', 'Sincronizado');

      await applyAuthoritativeRoomState(initialState, { forceApply: true });
      connectRealtimeTransport(roomId, displayName, displayAvatar);
      startSyncLoops();
      return true;
    }

    async function leaveCurrentRoom({ notifyServer = true } = {}) {
      const leavingId = activeRoomId;
      const pid = myParticipantId;
      const tok = myParticipantToken;

      stopAllTransportsAndTimers();
      destroyAdapter();
      activeRoomId = '';
      myParticipantId = '';
      myParticipantToken = '';
      roomState = null;
      lastAppliedVersion = 0;
      lastRenderedMsgCount = 0;
      clearWtSession();
      showPlayerError(null);
      if (changeVideoBar) changeVideoBar.classList.add('hidden');

      if (notifyServer && leavingId && pid && tok) {
        fetch(`/api/watch-together/rooms/${encodeURIComponent(leavingId)}/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ participantId: pid, participantToken: tok })
        }).catch(() => {});
      }
      updateDebugSnapshot();
    }

    // =========================================================================
    // EVENTOS DE INTERFACE
    // =========================================================================
    if (urlInput) {
      urlInput.addEventListener('input', () => {
        showEntryError('');
        const detected = detectProviderQuick(urlInput.value);
        if (providerPill) {
          providerPill.textContent = detected.label;
          providerPill.classList.remove('detected-youtube', 'detected-invalid');
          if (detected.status === 'youtube') providerPill.classList.add('detected-youtube');
          if (detected.status === 'invalid') providerPill.classList.add('detected-invalid');
        }
      });
    }

    if (urlForm) {
      urlForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        showEntryError('');
        const rawUrl = (urlInput && urlInput.value || '').trim();
        if (!rawUrl) {
          showEntryError('Cole o link de um vídeo do YouTube para criar a sessão.');
          return;
        }

        const profile = getSavedUserProfile();
        const hostName = profile.name || 'Anfitrião';

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Validando vídeo...';
        }
        try {
          const apiRes = await safeApiJsonRequest('/api/watch-together/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: rawUrl,
              hostName,
              hostAvatar: profile.avatar || '🎬'
            })
          });
          if (!apiRes.ok || !apiRes.data || !apiRes.data.ok) {
            showEntryError(apiRes.error || 'Link inválido ou vídeo não incorporável.');
            return;
          }
          const data = apiRes.data;

          // Transição suave do formulário inicial para a sala
          if (entryStage) entryStage.classList.add('wt-collapsing');
          await new Promise((r) => setTimeout(r, 180));
          urlInput.value = '';
          await enterRoomSession(data.roomId, {
            name: hostName,
            avatar: profile.avatar || '🎬',
            initialState: data.state,
            participantId: data.participantId,
            participantToken: data.participantToken
          });
        } catch (err) {
          showEntryError(`Não foi possível criar a sessão agora: ${err.message}`);
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = '▶ Criar sala e assistir';
          }
        }
      });
    }

    if (toggleJoinExistingBtn && joinExistingForm) {
      toggleJoinExistingBtn.addEventListener('click', () => {
        joinExistingForm.classList.toggle('hidden');
        if (!joinExistingForm.classList.contains('hidden') && joinRoomCodeInput) {
          joinRoomCodeInput.focus();
        }
      });
    }

    if (joinExistingForm) {
      joinExistingForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        showEntryError('');
        const rawCode = (joinRoomCodeInput && joinRoomCodeInput.value || '').trim().toUpperCase();
        if (!rawCode) return;
        const normalized = rawCode.startsWith('WT-') ? rawCode : `WT-${rawCode}`;
        const profile = getSavedUserProfile();
        await enterRoomSession(normalized, { name: profile.name || 'Convidado', avatar: profile.avatar });
      });
    }

    if (guestJoinForm) {
      guestJoinForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const chosenName = ((guestNameInput && guestNameInput.value) || '').trim();
        if (!chosenName || !pendingInviteRoomId) return;
        try {
          localStorage.setItem('cine_pompeia_name', chosenName);
        } catch (_) {}
        const roomToJoin = pendingInviteRoomId;
        pendingInviteRoomId = '';
        await enterRoomSession(roomToJoin, { name: chosenName, avatar: '🍿' });
      });
    }

    if (playPauseBtn) {
      playPauseBtn.addEventListener('click', () => {
        if (!iCanControl() || !roomState) return;
        const cur = adapter ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
        const dur = adapter ? adapter.getDuration() : 0;
        const nextAction = roomState.playback.status === 'playing' ? 'pause' : 'play';
        sendRoomCommand(nextAction, { currentTime: cur, durationSec: dur });
      });
    }

    if (rewindBtn) {
      rewindBtn.addEventListener('click', () => {
        if (!iCanControl() || !roomState) return;
        const cur = adapter ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
        sendRoomCommand('seek', { currentTime: Math.max(0, cur - 10), durationSec: adapter ? adapter.getDuration() : 0 });
      });
    }

    if (forwardBtn) {
      forwardBtn.addEventListener('click', () => {
        if (!iCanControl() || !roomState) return;
        const cur = adapter ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
        const dur = adapter ? adapter.getDuration() : 0;
        const next = dur > 0 ? Math.min(dur, cur + 10) : cur + 10;
        sendRoomCommand('seek', { currentTime: next, durationSec: dur });
      });
    }

    if (seekBar) {
      seekBar.addEventListener('pointerdown', () => {
        isSeekingSlider = true;
      });
      seekBar.addEventListener('change', () => {
        isSeekingSlider = false;
        if (!iCanControl() || !roomState) return;
        const dur = (adapter && adapter.getDuration()) || (roomState.media && roomState.media.durationSec) || 0;
        if (dur <= 0) return;
        const target = (Number(seekBar.value) / 100) * dur;
        sendRoomCommand('seek', { currentTime: target, durationSec: dur });
      });
      seekBar.addEventListener('input', () => {
        const dur = (adapter && adapter.getDuration()) || (roomState && roomState.media && roomState.media.durationSec) || 0;
        if (dur > 0 && timeLabel) {
          const previewSec = (Number(seekBar.value) / 100) * dur;
          timeLabel.textContent = `${formatSec(previewSec)} / ${formatSec(dur)}`;
        }
      });
    }

    if (resyncBtn) {
      resyncBtn.addEventListener('click', async () => {
        if (!activeRoomId) return;
        setSyncBadge('reconnecting', 'Sincronizando...');
        const apiRes = await safeApiJsonRequest(`/api/watch-together/rooms/${encodeURIComponent(activeRoomId)}`, {
          cache: 'no-store'
        });
        if (apiRes.ok && apiRes.data && apiRes.data.state) {
          await applyAuthoritativeRoomState(apiRes.data.state, { forceApply: true });
          setSyncBadge('connected', 'Sincronizado');
        } else {
          setSyncBadge('reconnecting', apiRes.status === 404 ? 'Sala expirada' : 'Reconectando...');
        }
      });
    }

    if (unmuteSyncBtn) {
      unmuteSyncBtn.addEventListener('click', () => {
        if (adapter) {
          adapter.unmute();
          adapter.play();
        }
        unmuteSyncBtn.classList.add('hidden');
      });
    }

    if (controlModeBtn) {
      controlModeBtn.addEventListener('click', () => {
        if (!iAmHost() || !roomState) return;
        const nextMode = roomState.controlMode === 'everyone' ? 'host_only' : 'everyone';
        sendRoomCommand('set_control_mode', { controlMode: nextMode });
      });
    }

    if (changeVideoToggleBtn && changeVideoBar) {
      changeVideoToggleBtn.addEventListener('click', () => {
        changeVideoBar.classList.toggle('hidden');
        if (changeVideoError) changeVideoError.classList.add('hidden');
        if (!changeVideoBar.classList.contains('hidden') && changeVideoInput) {
          changeVideoInput.focus();
        }
      });
    }

    if (changeVideoBar) {
      changeVideoBar.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!iCanControl()) return;
        const nextUrl = (changeVideoInput && changeVideoInput.value || '').trim();
        if (!nextUrl) return;
        if (changeVideoError) changeVideoError.classList.add('hidden');
        const res = await sendRoomCommand('change_video', { url: nextUrl });
        if (!res || !res.ok) {
          if (changeVideoError) {
            changeVideoError.textContent = (res && res.error) || 'Não foi possível trocar para este vídeo.';
            changeVideoError.classList.remove('hidden');
          }
          return;
        }
        changeVideoInput.value = '';
        changeVideoBar.classList.add('hidden');
      });
    }

    const copyInviteHandler = async (btnEl) => {
      if (!activeRoomId) return;
      const link = getShareInviteUrl(activeRoomId);
      try {
        await navigator.clipboard.writeText(link);
      } catch (_) {
        if (shareUrlInput) {
          shareUrlInput.select();
          document.execCommand('copy');
        }
      }
      if (btnEl) {
        const prev = btnEl.textContent;
        btnEl.textContent = '✓ Copiado!';
        setTimeout(() => {
          btnEl.textContent = prev;
        }, 1800);
      }
    };

    if (copyInviteBtn) copyInviteBtn.addEventListener('click', () => copyInviteHandler(copyInviteBtn));
    if (copyInviteTopBtn) copyInviteTopBtn.addEventListener('click', () => copyInviteHandler(copyInviteTopBtn));

    const toggleSocialPanel = () => {
      if (!roomStage) return;
      const collapsed = roomStage.classList.toggle('social-collapsed');
      if (toggleSocialBtn) {
        toggleSocialBtn.setAttribute('aria-expanded', String(!collapsed));
        toggleSocialBtn.textContent = collapsed ? '👥 Mostrar Painel' : '👥 Ocultar Painel';
      }
    };
    if (toggleSocialBtn) toggleSocialBtn.addEventListener('click', toggleSocialPanel);
    if (closeSocialBtn) closeSocialBtn.addEventListener('click', toggleSocialPanel);

    if (leaveRoomBtn) {
      leaveRoomBtn.addEventListener('click', async () => {
        await leaveCurrentRoom({ notifyServer: true });
        renderStageVisibility('entry');
        updateUrlPath('');
      });
    }

    if (closeRoomBtn) {
      closeRoomBtn.addEventListener('click', async () => {
        if (!iAmHost()) return;
        await sendRoomCommand('close_room', {});
      });
    }

    if (playerErrorActionBtn) {
      playerErrorActionBtn.addEventListener('click', async () => {
        await leaveCurrentRoom({ notifyServer: true });
        renderStageVisibility('entry');
        updateUrlPath('');
      });
    }

    if (chatForm) {
      chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = (chatInput && chatInput.value || '').trim();
        if (!text) return;
        sendChat(text);
        chatInput.value = '';
      });
    }

    // API pública de integração com o roteador principal em public/app.js
    const api = {
      isWatchTogetherPath: getRouteWatchTogetherInfo,
      async enterView({ roomId = '', pushUrl = true } = {}) {
        viewEl.classList.remove('hidden');
        const routeInfo = getRouteWatchTogetherInfo();
        const targetRoomId = roomId || routeInfo.roomId || activeRoomId;

        if (targetRoomId) {
          if (activeRoomId === targetRoomId && roomState) {
            renderStageVisibility('room');
            if (pushUrl) updateUrlPath(targetRoomId);
            return;
          }
          const profile = getSavedUserProfile();
          const saved = loadWtSession(targetRoomId);
          if (profile.name || (saved && saved.name)) {
            await enterRoomSession(targetRoomId, {
              name: (saved && saved.name) || profile.name,
              avatar: profile.avatar
            });
          } else {
            pendingInviteRoomId = targetRoomId;
            if (guestRoomLabel) guestRoomLabel.textContent = targetRoomId;
            renderStageVisibility('guest');
            if (guestNameInput) guestNameInput.focus();
          }
          return;
        }

        renderStageVisibility('entry');
        if (pushUrl) updateUrlPath('');
        if (urlInput) {
          setTimeout(() => urlInput.focus(), 80);
        }
      },
      leaveView() {
        // Pausa reprodução externa ao navegar de volta para Catálogo ou Sala de Filmes (evita áudio duplo)
        if (adapter && adapter.ready) {
          try {
            setRemoteGuard(1000);
            adapter.pause();
          } catch (_) {}
        }
        viewEl.classList.add('hidden');
      },
      getActiveRoomId() {
        return activeRoomId;
      }
    };

    window.CineWatchTogether = api;
    updateDebugSnapshot();
  }

  // Inicializa imediatamente se o DOM da seção já estiver presente (script no fim do body)
  if (document.getElementById('watchTogetherView')) {
    initWatchTogether();
  } else {
    document.addEventListener('DOMContentLoaded', initWatchTogether);
  }
})();
