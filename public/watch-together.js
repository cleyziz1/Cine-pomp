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
  const WT_CLASSIC_PLAYER_KEY = 'cine_pompeia_wt_classic_player';
  const SYNC_DEADBAND_SEC = 0.25;
  const SYNC_RELEASE_BAND_SEC = 0.1;
  const SYNC_FINE_START_SEC = 0.06;
  const SYNC_FINE_STOP_SEC = 0.02;
  const SYNC_HARD_SEEK_SEC = 2.0;
  const SYNC_OK_THRESHOLD_MS = 300;
  const SYNC_WARN_THRESHOLD_MS = 800;
  const SYNC_RED_PERSIST_MS = 3000;
  const HARD_SEEK_COOLDOWN_MS = 5000;
  const PLAY_PAUSE_DEBOUNCE_MS = 300;
  const FS_HUD_AUTOHIDE_MS = 3000;
  const DRIFT_TOLERANCE_SEC = SYNC_DEADBAND_SEC;
  const DRIFT_CHECK_INTERVAL_MS = 400;
  const HOST_SYNC_HEARTBEAT_MS = 1000;
  const CLOCK_RECALIBRATION_INTERVAL_MS = 20000;
  const READY_BARRIER_TIMEOUT_MS = 500;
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
    if (!str) return { status: 'empty', label: 'Multiplataforma' };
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
        const listParam = (u.searchParams.get('list') || '').trim();
        if (listParam === 'WL' || listParam === 'LL') {
          if (!u.searchParams.get('v')) return { status: 'invalid', label: 'Playlist Privada' };
        } else if (/^[A-Za-z0-9_-]{10,64}$/.test(listParam)) {
          return { status: 'youtube', label: 'Playlist YouTube (Sync)' };
        }
        if (u.pathname.startsWith('/shorts/')) return { status: 'youtube', label: 'YouTube Shorts' };
        if (u.pathname.startsWith('/live/')) return { status: 'youtube', label: 'YouTube Live' };
        return { status: 'youtube', label: 'YouTube (Sync)' };
      }
      if (/^(www\.|m\.|go\.|player\.|clips\.)?twitch\.tv$/.test(h)) {
        if (h === 'clips.twitch.tv' || /\/clip\//.test(u.pathname)) return { status: 'youtube', label: 'Clipe Twitch' };
        if (/^\/videos\//.test(u.pathname)) return { status: 'youtube', label: 'Vídeo Twitch' };
        return { status: 'youtube', label: '🔴 Twitch Ao Vivo' };
      }
      if (/^(www\.|m\.|player\.)?kick\.com$/.test(h)) {
        return { status: 'youtube', label: '🔴 Kick Ao Vivo' };
      }
      if (h === 'vimeo.com' || h === 'www.vimeo.com' || h === 'player.vimeo.com') {
        return { status: 'youtube', label: 'Vimeo (Sync)' };
      }
      if (h === 'dailymotion.com' || h === 'www.dailymotion.com' || h === 'dai.ly' || h === 'geo.dailymotion.com') {
        return { status: 'youtube', label: 'Dailymotion (Embed)' };
      }
      if (u.protocol === 'https:' && /\.(mp4|webm|m3u8)$/i.test(u.pathname)) {
        return { status: 'youtube', label: /\.m3u8$/i.test(u.pathname) ? 'HLS Nativo (Sync)' : 'MP4/WebM (Sync)' };
      }
      if (/(netflix|crunchyroll|primevideo|disneyplus|hbomax|max|globoplay|starplus|paramountplus)\./i.test(h)) {
        return { status: 'invalid', label: 'DRM / Sem Embed' };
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
      // Conta logada (account.js) define o personagem; sem conta, vale o avatar escolhido no lobby.
      const accountAvatar = localStorage.getItem('cp_account_token') ? localStorage.getItem('cp_user_avatar') : '';
      const activeAvatarBtn = document.querySelector('#avatarPicker .avatar-btn.active');
      if (accountAvatar) {
        avatar = accountAvatar;
      } else if (activeAvatarBtn && activeAvatarBtn.dataset.avatar) {
        avatar = activeAvatarBtn.dataset.avatar;
      }
    } catch (_) {}
    return { name: name.trim(), avatar };
  }

  function getOrCreateClientSessionId() {
    const key = 'cine_pompeia_wt_client_session_id';
    try {
      let existing = localStorage.getItem(key);
      if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
      existing = `cs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(key, existing);
      return existing;
    } catch (_) {
      return `cs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }
  }

  function saveWtSession(roomId, participantId, participantToken, name, inviteCode = '') {
    const payload = JSON.stringify({ roomId, participantId, participantToken, name, inviteCode, savedAt: Date.now() });
    try {
      sessionStorage.setItem(WT_STORAGE_KEY, payload);
    } catch (_) {}
    try {
      if (roomId) localStorage.setItem(`${WT_STORAGE_KEY}:${roomId}`, payload);
    } catch (_) {}
  }

  function loadWtSession(roomId) {
    const tryParse = (raw) => {
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.roomId === roomId && parsed.participantId && parsed.participantToken) {
        return parsed;
      }
      return null;
    };
    try {
      const fromSession = tryParse(sessionStorage.getItem(WT_STORAGE_KEY));
      if (fromSession) return fromSession;
    } catch (_) {}
    try {
      if (roomId) {
        const fromLocal = tryParse(localStorage.getItem(`${WT_STORAGE_KEY}:${roomId}`));
        if (fromLocal) return fromLocal;
      }
    } catch (_) {}
    return null;
  }

  function clearWtSession(roomId) {
    try {
      sessionStorage.removeItem(WT_STORAGE_KEY);
    } catch (_) {}
    try {
      if (roomId) localStorage.removeItem(`${WT_STORAGE_KEY}:${roomId}`);
    } catch (_) {}
  }

  function getRouteWatchTogetherInfo(pathname = window.location.pathname) {
    const cleanPath = String(pathname || '/').replace(/\/+$/, '') || '/';
    if (cleanPath === '/assistir-junto') {
      return { isWatchTogetherRoute: true, roomId: '' };
    }
    if (cleanPath === '/lives') {
      return { isWatchTogetherRoute: true, roomId: '', mode: 'lives' };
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

  // Convites rotativos: cada link copiado leva um código novo (?convite=XXXX) validado pelo servidor.
  function normalizeInviteCodeClient(raw) {
    const clean = String(raw || '').trim().toUpperCase();
    return /^[A-Z0-9]{6,16}$/.test(clean) ? clean : '';
  }

  function readInviteCodeFromLocation() {
    try {
      return normalizeInviteCodeClient(new URLSearchParams(window.location.search).get('convite'));
    } catch (_) {
      return '';
    }
  }

  // Aceita "WT-7K9P2M", o link inteiro do convite ou "WT-7K9P2M?convite=AB12CD34"
  function parseRoomInviteInput(raw) {
    const text = String(raw || '').trim();
    if (!text) return { roomId: '', inviteCode: '' };
    let roomId = '';
    let inviteCode = '';
    const roomMatch = text.match(/WT-[A-Za-z0-9]{4,12}/i) || text.match(/^[A-Za-z0-9]{4,12}$/);
    if (roomMatch) roomId = roomMatch[0].toUpperCase().replace(/^(?!WT-)/, 'WT-');
    const inviteMatch = text.match(/[?&]convite=([A-Za-z0-9]{6,16})/i);
    if (inviteMatch) inviteCode = normalizeInviteCodeClient(inviteMatch[1]);
    return { roomId, inviteCode };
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
  const YT_QUALITY_KEY = 'wt_yt_quality_v1';
  // Automático = pelo menos 1080p (o YouTube ainda desce sozinho se a internet não aguentar).
  const YT_AUTO_TARGET_HEIGHT = 1080;
  const YT_CLASSIC_AUTO_MAX_SCALE = 1.5;
  const YT_QUALITY_HEIGHTS = {
    highres: 4320,
    hd2160: 2160,
    hd1440: 1440,
    hd1080: 1080,
    hd720: 720,
    large: 480,
    medium: 360,
    small: 240,
    tiny: 144
  };
  function ytQualityLabel(height) {
    if (height >= 4320) return '8K';
    if (height >= 2160) return '2160p 4K';
    if (height >= 1080) return `${height}p HD`;
    if (height >= 720) return '720p HD';
    return `${height}p`;
  }

  const YOUTUBE_DEFAULT_VOLUME = 50;

  class YouTubePlayerAdapter {
    constructor(mountEl, callbacks = {}) {
      this.provider = 'youtube';
      this.mountEl = mountEl;
      this.callbacks = callbacks;
      this.player = null;
      this.ready = false;
      this.isPlaylistMode = false;
      this.currentPlaylistId = '';
      this.currentPlaylistIndex = 0;
      this.currentVideoId = '';
      this.lastState = 'unstarted';
      this.customPlayerMode = false;
      this.pendingActions = [];
      this.destroyed = false;
    }

    async load(media, options = {}) {
      if (!media || (!media.videoId && !media.playlistId)) return;
      const nextCustomMode = Boolean(options.customPlayerMode);
      const isPlaylist = Boolean(
        media.mediaKind === 'PLAYLIST' || media.contentType === 'playlist' || (media.playlistId && String(media.playlistId).trim())
      );
      const playlistId = isPlaylist ? String(media.playlistId || '').trim() : '';
      const playlistIndex = isPlaylist
        ? Math.max(0, Math.floor(Number(options.playlistIndex !== undefined ? options.playlistIndex : media.playlistIndex) || 0))
        : 0;
      const videoId = String(media.videoId || '').trim();
      const hasValid11CharVideoId = /^[A-Za-z0-9_-]{11}$/.test(videoId);
      // Live do YouTube: sem seek sincronizado (cada um fica no ponto ao vivo) e com controles nativos
      const isLive = !isPlaylist && media.contentType === 'live';
      this.capabilities = isLive ? { sync: false, syncLevel: 'live', live: true } : null;
      const startSeconds = isLive ? 0 : Math.max(0, Math.floor(Number(options.startSeconds) || 0));

      // Se já temos um player pronto, só reutilizamos se o modo (VIDEO vs PLAYLIST), modo de controles e a playlistId forem idênticos.
      // Ao trocar PLAYLIST <-> VIDEO, modo de controles ou entre playlists diferentes, recriamos a instância para limpar a fila interna do YouTube.
      if (this.player && this.ready) {
        if (
          this.customPlayerMode === nextCustomMode &&
          this.isPlaylistMode === isPlaylist &&
          (!isPlaylist || this.currentPlaylistId === playlistId)
        ) {
          if (!isPlaylist) {
            if (this.currentVideoId === videoId) {
              if (startSeconds > 0 || options.forceSeek) this.seek(startSeconds);
              return;
            }
            this.currentVideoId = videoId;
            if (options.autoplay) {
              this.player.loadVideoById({ videoId, startSeconds });
            } else {
              this.player.cueVideoById({ videoId, startSeconds });
            }
            return;
          } else {
            // Mesma playlist: verifica mudança de item na sequência
            const liveIdx = this.getPlaylistIndex();
            if (liveIdx !== playlistIndex) {
              this.currentPlaylistIndex = playlistIndex;
              this.playVideoAt(playlistIndex);
              if (!options.autoplay) {
                this.pause();
              }
            }
            if (startSeconds > 0) this.seek(startSeconds);
            return;
          }
        }
        // Modo ou playlist mudou: destrói instância anterior antes de montar a nova
        try {
          this.player.destroy();
        } catch (_) {}
        this.player = null;
        this.ready = false;
      }

      const YT = await loadYouTubeIframeApi();
      if (this.destroyed) return;

      this.customPlayerMode = nextCustomMode;
      this.isPlaylistMode = isPlaylist;
      this.currentPlaylistId = playlistId;
      this.currentPlaylistIndex = playlistIndex;
      this.currentVideoId = hasValid11CharVideoId ? videoId : '';
      this.mountEl.innerHTML = '';
      // O YouTube escolhe a qualidade pelo TAMANHO do iframe (setPlaybackQuality não faz
      // mais nada). O iframe é montado numa "caixa de qualidade" do tamanho da resolução
      // desejada e reduzido com transform para caber na sala: o vídeo sai em HD mesmo
      // numa janela pequena, e a qualidade escolhida no menu ⚙ vale nos dois players.
      const scaleBox = document.createElement('div');
      scaleBox.className = 'wt-yt-scale-box';
      this.scaleBox = scaleBox;
      const hostNode = document.createElement('div');
      hostNode.id = `wtYtIframe_${Date.now()}`;
      scaleBox.appendChild(hostNode);
      this.mountEl.appendChild(scaleBox);
      this._watchMountSize();
      this.applyRenderScale();

      const playerVars = {
        enablejsapi: 1,
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        controls: nextCustomMode ? 0 : 1,
        // A tela cheia é sempre a do player da sala (botão "Tela cheia"). A tela
        // cheia interna do YouTube colocava o iframe sozinho em tela cheia e, ao
        // repetir sair/entrar, alguns navegadores ficavam num estado "meio tela
        // cheia" (vídeo esticado na aba com a barra do navegador visível).
        fs: 0,
        start: startSeconds
      };
      if (nextCustomMode) {
        playerVars.disablekb = 1;
        playerVars.iv_load_policy = 3;
      }
      if (isPlaylist && playlistId) {
        playerVars.listType = 'playlist';
        playerVars.list = playlistId;
        playerVars.index = playlistIndex;
      }
      if (window.location.origin && /^https?:\/\//.test(window.location.origin)) {
        playerVars.origin = window.location.origin;
      }

      const ytConfig = {
        width: '100%',
        height: '100%',
        playerVars,
        events: {
          onReady: () => {
            if (this.destroyed) return;
            this.ready = true;
            // Antes de qualquer play (inclusive playlist), substitui o áudio herdado do iframe.
            this.setVolume(options.volume ?? YOUTUBE_DEFAULT_VOLUME);
            if (options.muted) this.mute();
            else this.unmute();
            try {
              const iframe = typeof this.player.getIframe === 'function' ? this.player.getIframe() : null;
              if (iframe) {
                // Sem permissão de tela cheia no iframe: só o player da sala entra
                // em tela cheia (tecla "f"/duplo clique do YouTube não prendem mais o iframe).
                iframe.setAttribute('allow', 'autoplay; picture-in-picture; encrypted-media');
                iframe.removeAttribute('allowfullscreen');
                iframe.allowFullscreen = false;
              }
            } catch (_) {}
            if (this.isPlaylistMode && this.player) {
              try {
                if (typeof this.player.setLoop === 'function') {
                  this.player.setLoop(false);
                }
              } catch (_) {}
              const loadedList = this.getPlaylist();
              if ((!loadedList || loadedList.length === 0) && this.currentPlaylistId) {
                this.loadPlaylist({
                  playlistId: this.currentPlaylistId,
                  index: this.currentPlaylistIndex,
                  startSeconds,
                  autoplay: Boolean(options.autoplay)
                });
              }
            }
            const pending = this.pendingActions.splice(0);
            for (const fn of pending) {
              try {
                fn();
              } catch (_) {}
            }
            if (this.callbacks.onReady) this.callbacks.onReady();
            resolvePromise();
          },
          onAutoplayBlocked: () => {
            if (!this.destroyed) this.callbacks.onAutoplayBlocked?.();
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

            if (this.isPlaylistMode) {
              try {
                if (this.player && typeof this.player.setLoop === 'function') {
                  this.player.setLoop(false);
                }
              } catch (_) {}
              const liveIdx = this.getPlaylistIndex();
              const vData = this.getVideoData();
              if (vData.videoId) {
                this.currentVideoId = vData.videoId;
              }
              if (liveIdx >= 0 && liveIdx !== this.currentPlaylistIndex) {
                const prevIdx = this.currentPlaylistIndex;
                this.currentPlaylistIndex = liveIdx;
                if (this.callbacks.onPlaylistTrackChange) {
                  this.callbacks.onPlaylistTrackChange({
                    previousIndex: prevIdx,
                    playlistIndex: liveIdx,
                    videoId: vData.videoId || '',
                    title: vData.title || '',
                    playlistVideoIds: this.getPlaylist(),
                    playerState: this.lastState
                  });
                }
              }
            }

            if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.lastState, code);
            if (code === 1 && this.callbacks.onQualitiesChange) this.callbacks.onQualitiesChange();
          },
          onPlaybackQualityChange: () => {
            if (this.destroyed) return;
            if (this.callbacks.onQualitiesChange) this.callbacks.onQualitiesChange();
          },
          onError: (ev) => {
            if (this.destroyed) return;
            const errCode = ev && ev.data ? Number(ev.data) : 0;
            const errMessages = {
              2: 'Parâmetro de vídeo ou playlist inválido informado ao YouTube.',
              5: 'Erro de reprodução HTML5 no player oficial do YouTube.',
              100: 'Este vídeo ou playlist foi removido ou definido como privado no YouTube.',
              101: 'O criador não permite a incorporação deste conteúdo fora do YouTube.',
              150: 'O criador restringiu a incorporação deste conteúdo em sites externos.'
            };
            if (this.callbacks.onError) {
              this.callbacks.onError(
                errCode,
                errMessages[errCode] || 'Não foi possível reproduzir este conteúdo do YouTube.'
              );
            }
          }
        }
      };

      if (!isPlaylist && hasValid11CharVideoId) {
        ytConfig.videoId = videoId;
      }

      let resolvePromise;
      await new Promise((resolve) => {
        resolvePromise = resolve;
        this.player = new YT.Player(hostNode.id, ytConfig);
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

    loadVideoById(videoId, startSeconds = 0) {
      this._runWhenReady(() => {
        this.currentVideoId = videoId;
        this.player.loadVideoById({ videoId, startSeconds: Math.max(0, Number(startSeconds) || 0) });
      });
    }

    cueVideoById(videoId, startSeconds = 0) {
      this._runWhenReady(() => {
        this.currentVideoId = videoId;
        this.player.cueVideoById({ videoId, startSeconds: Math.max(0, Number(startSeconds) || 0) });
      });
    }

    loadPlaylist({ playlistId, index = 0, startSeconds = 0, autoplay = true } = {}) {
      const cleanList = String(playlistId || this.currentPlaylistId || '').trim();
      if (!cleanList) return;
      const cleanIdx = Math.max(0, Math.floor(Number(index) || 0));
      const cleanStart = Math.max(0, Math.floor(Number(startSeconds) || 0));
      this._runWhenReady(() => {
        this.isPlaylistMode = true;
        this.currentPlaylistId = cleanList;
        this.currentPlaylistIndex = cleanIdx;
        if (autoplay && typeof this.player.loadPlaylist === 'function') {
          this.player.loadPlaylist({
            list: cleanList,
            listType: 'playlist',
            index: cleanIdx,
            startSeconds: cleanStart
          });
        } else if (typeof this.player.cuePlaylist === 'function') {
          this.player.cuePlaylist({
            list: cleanList,
            listType: 'playlist',
            index: cleanIdx,
            startSeconds: cleanStart
          });
        }
        if (typeof this.player.setLoop === 'function') {
          this.player.setLoop(false);
        }
      });
    }

    cuePlaylist({ playlistId, index = 0, startSeconds = 0 } = {}) {
      this.loadPlaylist({ playlistId, index, startSeconds, autoplay: false });
    }

    getPlaylist() {
      if (!this.ready || !this.player || typeof this.player.getPlaylist !== 'function') return [];
      try {
        const list = this.player.getPlaylist();
        return Array.isArray(list) ? list : [];
      } catch (_) {
        return [];
      }
    }

    getPlaylistIndex() {
      if (!this.ready || !this.player || typeof this.player.getPlaylistIndex !== 'function') return -1;
      try {
        const idx = Number(this.player.getPlaylistIndex());
        return Number.isFinite(idx) && idx >= 0 ? idx : -1;
      } catch (_) {
        return -1;
      }
    }

    getVideoData() {
      if (!this.ready || !this.player || typeof this.player.getVideoData !== 'function') {
        return { videoId: '', title: '', author: '' };
      }
      try {
        const d = this.player.getVideoData() || {};
        return {
          videoId: String(d.video_id || ''),
          title: String(d.title || ''),
          author: String(d.author || '')
        };
      } catch (_) {
        return { videoId: '', title: '', author: '' };
      }
    }

    nextVideo() {
      this._runWhenReady(() => {
        if (typeof this.player.nextVideo === 'function') {
          this.player.nextVideo();
        }
      });
    }

    previousVideo() {
      this._runWhenReady(() => {
        if (typeof this.player.previousVideo === 'function') {
          this.player.previousVideo();
        }
      });
    }

    playVideoAt(index) {
      const targetIdx = Math.max(0, Math.floor(Number(index) || 0));
      this._runWhenReady(() => {
        this.currentPlaylistIndex = targetIdx;
        if (typeof this.player.playVideoAt === 'function') {
          this.player.playVideoAt(targetIdx);
        }
      });
    }

    getPlayerState() {
      if (!this.ready || !this.player || typeof this.player.getPlayerState !== 'function') return -1;
      try {
        return Number(this.player.getPlayerState());
      } catch (_) {
        return -1;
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

    getAvailablePlaybackRates() {
      if (!this.ready || !this.player || typeof this.player.getAvailablePlaybackRates !== 'function') {
        return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      }
      try {
        const rates = this.player.getAvailablePlaybackRates();
        return Array.isArray(rates) && rates.length > 0 ? rates : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      } catch (_) {
        return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      }
    }

    getPlaybackRate() {
      if (!this.ready || !this.player || typeof this.player.getPlaybackRate !== 'function') return 1;
      try {
        const r = Number(this.player.getPlaybackRate());
        return Number.isFinite(r) && r > 0 ? r : 1;
      } catch (_) {
        return 1;
      }
    }

    setPlaybackRate(rate) {
      const target = Number(rate);
      if (!Number.isFinite(target) || target <= 0) return;
      this._runWhenReady(() => {
        if (typeof this.player.setPlaybackRate === 'function') {
          this.player.setPlaybackRate(target);
        }
      });
    }

    mute() {
      this._runWhenReady(() => this.player.mute());
    }

    unmute() {
      this._runWhenReady(() => this.player.unMute());
    }

    getVolume() {
      if (!this.ready || !this.player || typeof this.player.getVolume !== 'function') return null;
      try {
        const v = Number(this.player.getVolume());
        return Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
      } catch (_) {
        return null;
      }
    }

    setVolume(vol) {
      const clamped = Math.max(0, Math.min(100, Number(vol)));
      if (!Number.isFinite(clamped)) return;
      this._runWhenReady(() => {
        if (typeof this.player.setVolume === 'function') this.player.setVolume(clamped);
      });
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
      if (!this.ready || !this.player || typeof this.player.getVideoData !== 'function') return false;
      try {
        const data = this.player.getVideoData();
        if (!data || !data.video_id) return false;
        if (this.isPlaylistMode) {
          const list = this.getPlaylist();
          if (list.length === 0 || list.includes(data.video_id)) {
            this.currentVideoId = data.video_id;
            return false;
          }
        }
        return Boolean(this.currentVideoId && data.video_id !== this.currentVideoId);
      } catch (_) {
        return false;
      }
    }

    // ---- Qualidade (tamanho de renderização do iframe) ----
    _watchMountSize() {
      if (this.resizeObserver || !this.mountEl) return;
      const onResize = () => this.applyRenderScale();
      if (typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(onResize);
        this.resizeObserver.observe(this.mountEl);
      } else {
        this._onWinResize = onResize;
        window.addEventListener('resize', onResize);
      }
    }

    readSavedQuality() {
      try {
        const n = Number(localStorage.getItem(YT_QUALITY_KEY));
        return Number.isFinite(n) && n > 0 ? n : 0;
      } catch (_) {
        return 0;
      }
    }

    applyRenderScale() {
      const box = this.scaleBox;
      if (!box || !this.mountEl) return;
      const w = this.mountEl.clientWidth;
      const h = this.mountEl.clientHeight;
      if (!w || !h) return;
      const chosen = this.readSavedQuality();
      const videoH = Math.min(h, (w * 9) / 16); // altura real do vídeo dentro da sala
      let k = (chosen > 0 ? chosen : YT_AUTO_TARGET_HEIGHT) / videoH;
      if (!(chosen > 0)) {
        k = Math.max(1, k);
        // Player clássico: os controles nativos do YouTube encolhem junto com o iframe,
        // então no automático o aumento é limitado para não deixá-los minúsculos.
        if (!this.customPlayerMode) k = Math.min(k, YT_CLASSIC_AUTO_MAX_SCALE);
      }
      k = Math.min(4, Math.max(0.25, k));
      if (Math.abs(k - 1) < 0.02) k = 1;
      if (this.renderScale === k && box.dataset.w === String(w) && box.dataset.h === String(h)) return;
      this.renderScale = k;
      box.dataset.w = String(w);
      box.dataset.h = String(h);
      box.style.width = `${Math.round(w * k)}px`;
      box.style.height = `${Math.round(h * k)}px`;
      box.style.transform = k === 1 ? 'none' : `scale(${1 / k})`;
    }

    getQualityLevels() {
      if (!this.ready || !this.player || typeof this.player.getAvailableQualityLevels !== 'function') return [];
      let raw = [];
      try {
        raw = this.player.getAvailableQualityLevels() || [];
      } catch (_) {
        raw = [];
      }
      const list = [];
      raw.forEach((code) => {
        const height = YT_QUALITY_HEIGHTS[code];
        if (height && !list.some((l) => l.height === height)) list.push({ index: height, height, label: ytQualityLabel(height) });
      });
      list.sort((a, b) => b.height - a.height);
      if (!list.length) return [];
      return [{ index: -1, height: 0, label: 'Automática (HD)' }, ...list];
    }

    getQualityIndex() {
      const saved = this.readSavedQuality();
      return saved > 0 ? saved : -1;
    }

    getActiveQualityLabel() {
      if (!this.ready || !this.player || typeof this.player.getPlaybackQuality !== 'function') return '';
      try {
        const height = YT_QUALITY_HEIGHTS[this.player.getPlaybackQuality()];
        return height ? ytQualityLabel(height) : '';
      } catch (_) {
        return '';
      }
    }

    // index = altura (1080, 720…) ou -1 para automática. Preferência local de cada pessoa.
    setQuality(index) {
      const height = Number(index) > 0 ? Number(index) : 0;
      try {
        localStorage.setItem(YT_QUALITY_KEY, String(height));
      } catch (_) {}
      this.renderScale = null;
      this.applyRenderScale();
      if (this.callbacks.onQualitiesChange) this.callbacks.onQualitiesChange();
    }

    destroy() {
      this.destroyed = true;
      this.ready = false;
      this.pendingActions = [];
      if (this.resizeObserver) {
        try {
          this.resizeObserver.disconnect();
        } catch (_) {}
        this.resizeObserver = null;
      }
      if (this._onWinResize) {
        window.removeEventListener('resize', this._onWinResize);
        this._onWinResize = null;
      }
      this.scaleBox = null;
      if (this.player) {
        try {
          this.player.destroy();
        } catch (_) {}
        this.player = null;
      }
      if (this.mountEl) this.mountEl.innerHTML = '';
    }
  }

  class VimeoPlayerAdapter {
    constructor(mountEl, callbacks = {}) {
      this.provider = 'vimeo';
      this.capabilities = {
        embed: true,
        play: true,
        pause: true,
        seek: true,
        duration: true,
        currentTime: true,
        events: true,
        sync: true,
        syncLevel: 'full'
      };
      this.mountEl = mountEl;
      this.callbacks = callbacks;
      this.iframe = null;
      this.ready = false;
      this.lastState = 'paused';
      this.currentSec = 0;
      this.durationSec = 0;
      this.muted = false;
      this.destroyed = false;
      this.playerId = `wt_vimeo_${Date.now()}`;
      this._onMessage = this._handleMessage.bind(this);
    }

    _post(method, value) {
      if (!this.iframe || !this.iframe.contentWindow) return;
      const msg = value !== undefined ? { method, value } : { method };
      try {
        this.iframe.contentWindow.postMessage(JSON.stringify(msg), 'https://player.vimeo.com');
      } catch (_) {}
    }

    _handleMessage(ev) {
      if (this.destroyed || ev.origin !== 'https://player.vimeo.com') return;
      let data = null;
      try {
        data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
      } catch (_) {
        return;
      }
      if (!data || (data.player_id && data.player_id !== this.playerId)) return;

      if (data.event === 'ready') {
        this.ready = true;
        this._post('addEventListener', 'play');
        this._post('addEventListener', 'pause');
        this._post('addEventListener', 'finish');
        this._post('addEventListener', 'playProgress');
        this._post('addEventListener', 'seek');
        this._post('addEventListener', 'error');
        this._post('getDuration');
        if (this.callbacks.onReady) this.callbacks.onReady();
      } else if (data.event === 'play') {
        this.lastState = 'playing';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange('playing', 1);
      } else if (data.event === 'pause') {
        this.lastState = 'paused';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange('paused', 2);
      } else if (data.event === 'finish') {
        this.lastState = 'ended';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange('ended', 0);
      } else if (data.event === 'playProgress' || data.event === 'seek') {
        if (data.data) {
          if (Number.isFinite(Number(data.data.seconds))) this.currentSec = Number(data.data.seconds);
          if (Number.isFinite(Number(data.data.duration))) this.durationSec = Number(data.data.duration);
        }
      } else if (data.method === 'getDuration' && Number.isFinite(Number(data.value))) {
        this.durationSec = Number(data.value);
      } else if (data.event === 'error' && this.callbacks.onError) {
        this.callbacks.onError(403, 'Não foi possível reproduzir este vídeo incorporado do Vimeo.');
      }
    }

    async load(media) {
      this.mountEl.innerHTML = '';
      window.addEventListener('message', this._onMessage);
      const iframe = document.createElement('iframe');
      iframe.src = `https://player.vimeo.com/video/${encodeURIComponent(media.videoId)}?api=1&player_id=${encodeURIComponent(this.playerId)}&dnt=1`;
      iframe.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
      iframe.allowFullscreen = true;
      iframe.title = media.title || 'Player Vimeo Oficial';
      this.iframe = iframe;
      this.mountEl.appendChild(iframe);
      if (Number(media.durationSec) > 0) this.durationSec = Number(media.durationSec);
    }

    play() {
      this._post('play');
    }
    pause() {
      this._post('pause');
    }
    seek(seconds) {
      const target = Math.max(0, Number(seconds) || 0);
      this.currentSec = target;
      this._post('seekTo', target);
    }
    getCurrentTime() {
      return this.currentSec;
    }
    getDuration() {
      return this.durationSec;
    }
    getPlaybackState() {
      return this.lastState;
    }
    mute() {
      this.muted = true;
      this._post('setVolume', 0);
    }
    unmute() {
      this.muted = false;
      this._post('setVolume', 1);
    }
    isMuted() {
      return this.muted;
    }
    isPlayingAdHeuristic() {
      return false;
    }
    destroy() {
      this.destroyed = true;
      this.ready = false;
      window.removeEventListener('message', this._onMessage);
      if (this.mountEl) this.mountEl.innerHTML = '';
      this.iframe = null;
    }
  }

  class DailymotionEmbedAdapter {
    constructor(mountEl, callbacks = {}) {
      this.provider = 'dailymotion';
      this.capabilities = {
        embed: true,
        play: false,
        pause: false,
        seek: false,
        duration: false,
        currentTime: false,
        events: false,
        sync: false,
        syncLevel: 'embed_only',
        limitationNote:
          'Dailymotion suporta reprodução incorporada oficial e troca de episódio na sala, mas não disponibiliza controle externo de Play/Pause/Seek sincronizado.'
      };
      this.mountEl = mountEl;
      this.callbacks = callbacks;
      this.ready = false;
      this.destroyed = false;
    }

    async load(media, options = {}) {
      this.mountEl.innerHTML = '';
      const startSec = Math.max(0, Math.floor(Number(options.startSeconds) || 0));
      const iframe = document.createElement('iframe');
      iframe.src = `https://www.dailymotion.com/embed/video/${encodeURIComponent(media.videoId)}?start=${startSec}`;
      iframe.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
      iframe.allowFullscreen = true;
      iframe.title = media.title || 'Player Dailymotion Oficial';
      iframe.onload = () => {
        if (this.destroyed) return;
        this.ready = true;
        if (this.callbacks.onReady) this.callbacks.onReady();
      };
      this.mountEl.appendChild(iframe);
    }

    play() {}
    pause() {}
    seek() {}
    getCurrentTime() {
      return 0;
    }
    getDuration() {
      return 0;
    }
    getPlaybackState() {
      return 'paused';
    }
    mute() {}
    unmute() {}
    isMuted() {
      return false;
    }
    isPlayingAdHeuristic() {
      return false;
    }
    destroy() {
      this.destroyed = true;
      this.ready = false;
      if (this.mountEl) this.mountEl.innerHTML = '';
    }
  }

  class DirectMediaPlayerAdapter {
    constructor(mountEl, callbacks = {}) {
      this.provider = 'direct_media';
      this.capabilities = {
        embed: true,
        play: true,
        pause: true,
        seek: true,
        duration: true,
        currentTime: true,
        events: true,
        sync: true,
        syncLevel: 'full'
      };
      this.mountEl = mountEl;
      this.callbacks = callbacks;
      this.video = null;
      this.hls = null;
      this.ready = false;
      this.lastState = 'paused';
      this.destroyed = false;
    }

    async load(media, options = {}) {
      this.mountEl.innerHTML = '';
      const video = document.createElement('video');
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.style.cssText = 'width:100%;height:100%;background:#000;display:block;';
      this.video = video;
      this.mountEl.appendChild(video);

      const notifyReady = () => {
        if (this.destroyed || this.ready) return;
        this.ready = true;
        const start = Math.max(0, Number(options.startSeconds) || 0);
        if (start > 0 && Number.isFinite(video.duration)) {
          try {
            video.currentTime = Math.min(video.duration, start);
          } catch (_) {}
        }
        if (this.callbacks.onReady) this.callbacks.onReady();
      };

      video.addEventListener('loadedmetadata', notifyReady);
      video.addEventListener('playing', () => {
        this.lastState = 'playing';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange('playing', 1);
      });
      video.addEventListener('pause', () => {
        this.lastState = video.ended ? 'ended' : 'paused';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange(this.lastState, video.ended ? 0 : 2);
      });
      video.addEventListener('waiting', () => {
        this.lastState = 'buffering';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange('buffering', 3);
      });
      video.addEventListener('ended', () => {
        this.lastState = 'ended';
        if (this.callbacks.onStateChange) this.callbacks.onStateChange('ended', 0);
      });
      video.addEventListener('error', () => {
        if (this.callbacks.onError) {
          this.callbacks.onError(
            5,
            'Não foi possível carregar este arquivo de vídeo direto (verifique CORS, formato ou acesso público autorizado).'
          );
        }
      });

      const streamUrl = media.streamUrl || media.canonicalUrl;
      const isHls = media.contentType === 'hls' || /\.m3u8(\?|$)/i.test(streamUrl);
      if (isHls && window.Hls && window.Hls.isSupported()) {
        this.hls = new window.Hls({ enableWorker: true, maxBufferLength: 45 });
        this.hls.loadSource(streamUrl);
        this.hls.attachMedia(video);
        this.hls.on(window.Hls.Events.MANIFEST_PARSED, notifyReady);
        this.hls.on(window.Hls.Events.ERROR, (_ev, data) => {
          if (data && data.fatal && this.callbacks.onError) {
            this.callbacks.onError(5, 'Falha fatal ao reproduzir o stream HLS (.m3u8) informado.');
          }
        });
      } else {
        video.src = streamUrl;
        video.load();
      }
    }

    play() {
      if (this.video) this.video.play().catch(() => {});
    }
    pause() {
      if (this.video) this.video.pause();
    }
    seek(seconds) {
      if (this.video) {
        try {
          this.video.currentTime = Math.max(0, Number(seconds) || 0);
        } catch (_) {}
      }
    }
    getCurrentTime() {
      return this.video && Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    }
    getDuration() {
      return this.video && Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : 0;
    }
    getPlaybackState() {
      return this.lastState;
    }
    getAvailablePlaybackRates() {
      return [0.95, 1, 1.05];
    }
    getPlaybackRate() {
      return this.video && Number.isFinite(this.video.playbackRate) && this.video.playbackRate > 0 ? this.video.playbackRate : 1;
    }
    setPlaybackRate(rate) {
      if (this.video && Number.isFinite(Number(rate)) && Number(rate) > 0) {
        try {
          this.video.playbackRate = Number(rate);
        } catch (_) {}
      }
    }
    mute() {
      if (this.video) this.video.muted = true;
    }
    unmute() {
      if (this.video) this.video.muted = false;
    }
    isMuted() {
      return Boolean(this.video && this.video.muted);
    }
    isPlayingAdHeuristic() {
      return false;
    }
    destroy() {
      this.destroyed = true;
      this.ready = false;
      if (this.hls) {
        try {
          this.hls.destroy();
        } catch (_) {}
        this.hls = null;
      }
      if (this.video) {
        try {
          this.video.pause();
          this.video.removeAttribute('src');
          this.video.load();
        } catch (_) {}
        this.video = null;
      }
      if (this.mountEl) this.mountEl.innerHTML = '';
    }
  }

  // Lives da Twitch / Kick: player oficial incorporado. Numa live todos já estão no ponto ao vivo,
  // então não há Play/Pause/Seek sincronizado (mesmo modelo "embed_only" do Dailymotion).
  function buildLiveEmbedSrc(media) {
    const id = encodeURIComponent(String(media.videoId || ''));
    if (media.provider === 'kick') {
      return `https://player.kick.com/${id}?autoplay=true`;
    }
    const parent = encodeURIComponent(window.location.hostname || 'localhost');
    if (media.contentType === 'clip') {
      return `https://clips.twitch.tv/embed?clip=${id}&parent=${parent}&autoplay=true`;
    }
    if (media.contentType === 'vod') {
      return `https://player.twitch.tv/?video=v${id}&parent=${parent}&autoplay=true`;
    }
    return `https://player.twitch.tv/?channel=${id}&parent=${parent}&autoplay=true`;
  }

  class LiveEmbedAdapter {
    constructor(provider, mountEl, callbacks = {}) {
      this.provider = provider;
      this.capabilities = {
        embed: true,
        play: false,
        pause: false,
        seek: false,
        duration: false,
        currentTime: false,
        events: false,
        sync: false,
        syncLevel: 'live',
        live: true
      };
      this.mountEl = mountEl;
      this.callbacks = callbacks;
      this.ready = false;
      this.destroyed = false;
    }

    async load(media) {
      this.media = media;
      this.mountEl.innerHTML = '';
      const iframe = document.createElement('iframe');
      iframe.src = buildLiveEmbedSrc(media);
      // Tela cheia só pelo botão da sala (#wtPlayerShell), como no YouTube: evita a "tela cheia pela metade"
      // storage-access: deixa o player da Twitch/Kick pedir os cookies da própria conta do espectador
      // (Turbo / sub sem anúncios) em navegadores que isolam cookies de sites incorporados.
      iframe.allow = LIVE_IFRAME_ALLOW;
      iframe.allowFullscreen = false;
      iframe.setAttribute('scrolling', 'no');
      iframe.title = media.title || (this.provider === 'kick' ? 'Player oficial do Kick' : 'Player oficial da Twitch');
      iframe.onload = () => {
        if (this.destroyed) return;
        this.ready = true;
        if (this.callbacks.onReady) this.callbacks.onReady();
      };
      this.mountEl.appendChild(iframe);
    }

    play() {}
    pause() {}
    seek() {}
    getCurrentTime() {
      return 0;
    }
    getDuration() {
      return 0;
    }
    getPlaybackState() {
      return 'playing';
    }
    mute() {}
    unmute() {}
    isMuted() {
      return false;
    }
    isPlayingAdHeuristic() {
      return false;
    }
    // Sincronia de live: recarrega o player oficial para entrar no ponto ao vivo neste exato instante.
    // Como todos recarregam no mesmo horário do servidor, a sala inteira fica no mesmo ponto da transmissão.
    resyncLive() {
      if (this.destroyed || this.suspendedSrc || !this.media) return false;
      const iframe = this.mountEl && this.mountEl.querySelector('iframe');
      if (!iframe) return false;
      iframe.src = 'about:blank';
      iframe.src = buildLiveEmbedSrc(this.media);
      return true;
    }
    // Lives não têm pause pela API do embed: a única forma de calar o som é descarregar o iframe.
    suspend() {
      const iframe = this.mountEl && this.mountEl.querySelector('iframe');
      if (!iframe || this.suspendedSrc) return;
      this.suspendedSrc = iframe.src;
      iframe.src = 'about:blank';
    }
    resume() {
      const iframe = this.mountEl && this.mountEl.querySelector('iframe');
      if (!iframe || !this.suspendedSrc) return;
      iframe.src = this.suspendedSrc;
      this.suspendedSrc = '';
    }
    destroy() {
      this.destroyed = true;
      this.ready = false;
      this.suspendedSrc = '';
      if (this.mountEl) this.mountEl.innerHTML = '';
    }
  }


  // Carrega um script externo uma única vez (player JS da Twitch)
  const externalScriptPromises = new Map();
  function loadExternalScriptOnce(src, isReady, timeoutMs = 9000) {
    if (isReady()) return Promise.resolve();
    if (externalScriptPromises.has(src)) return externalScriptPromises.get(src);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      script.onload = () => {
        clearTimeout(timer);
        if (isReady()) resolve();
        else reject(new Error('script sem API'));
      };
      script.onerror = () => {
        clearTimeout(timer);
        reject(new Error('falha ao carregar script'));
      };
      document.head.appendChild(script);
    }).catch((err) => {
      externalScriptPromises.delete(src);
      throw err;
    });
    externalScriptPromises.set(src, promise);
    return promise;
  }

  const LIVE_IFRAME_ALLOW = 'autoplay; picture-in-picture; encrypted-media; storage-access';

  // Lives da Twitch pelo player JS oficial (Twitch.Player): permite "voltar ao ponto ao vivo" sem recarregar
  // o iframe (pause + play numa live entra de novo no ao vivo) e ler o andamento do vídeo para perceber
  // quando a pessoa ficou para trás (ex.: depois de um anúncio). Se o script da Twitch falhar, usa o iframe simples.
  class TwitchLiveAdapter extends LiveEmbedAdapter {
    constructor(mountEl, callbacks = {}) {
      super('twitch', mountEl, callbacks);
      this.capabilities = { ...this.capabilities, liveEdge: true };
      this.player = null;
      this.playerState = 'loading';
    }

    async load(media) {
      this.media = media;
      if (media.contentType === 'clip' || media.contentType === 'vod') return super.load(media);
      try {
        await loadExternalScriptOnce('https://player.twitch.tv/js/embed/v1.js', () => Boolean(window.Twitch && window.Twitch.Player));
      } catch (_) {
        this.capabilities = { ...this.capabilities, liveEdge: false };
        return super.load(media);
      }
      if (this.destroyed) return;
      this.mountEl.innerHTML = '';
      const holder = document.createElement('div');
      holder.className = 'wt-twitch-js-holder';
      holder.style.cssText = 'width:100%;height:100%;';
      this.mountEl.appendChild(holder);
      const TwitchPlayer = window.Twitch.Player;
      this.player = new TwitchPlayer(holder, {
        channel: String(media.videoId || ''),
        parent: [window.location.hostname || 'localhost'],
        width: '100%',
        height: '100%',
        autoplay: true,
        muted: false
      });
      // Mesmo iframe do modo simples: sem tela cheia própria (só pela sala) e com storage-access para Turbo/sub
      const iframe = holder.querySelector('iframe');
      if (iframe) {
        iframe.setAttribute('allow', LIVE_IFRAME_ALLOW);
        iframe.allowFullscreen = false;
        iframe.removeAttribute('allowfullscreen');
        iframe.title = media.title || 'Player oficial da Twitch';
        const src = iframe.src;
        iframe.src = src; // aplica as permissões acima já no primeiro carregamento
      }
      const E = TwitchPlayer;
      const on = (ev, fn) => {
        if (ev) {
          try {
            this.player.addEventListener(ev, fn);
          } catch (_) {}
        }
      };
      on(E.READY, () => {
        if (this.destroyed || this.ready) return;
        this.ready = true;
        if (this.callbacks.onReady) this.callbacks.onReady();
      });
      on(E.PLAYING, () => {
        this.playerState = 'playing';
      });
      on(E.PLAY, () => {
        this.playerState = 'playing';
      });
      on(E.PAUSE, () => {
        this.playerState = 'paused';
      });
      on(E.OFFLINE, () => {
        this.playerState = 'offline';
      });
      on(E.ONLINE, () => {
        if (this.playerState === 'offline') this.playerState = 'loading';
      });
    }

    getCurrentTime() {
      if (!this.player) return 0;
      try {
        const t = Number(this.player.getCurrentTime());
        return Number.isFinite(t) && t > 0 ? t : 0;
      } catch (_) {
        return 0;
      }
    }

    getPlaybackState() {
      if (!this.player) return 'playing';
      try {
        const st = this.player.getPlayerState && this.player.getPlayerState();
        const playback = st && st.playback;
        if (playback === 'Playing') return 'playing';
        if (playback === 'Buffering') return 'buffering';
        if (playback === 'Idle' || playback === 'Ready') return this.playerState === 'offline' ? 'offline' : 'paused';
      } catch (_) {}
      return this.playerState;
    }

    // Volta ao ponto ao vivo sem recarregar a página do player: numa live, pause + play entra no ao vivo de novo
    jumpToLive() {
      if (!this.player || this.destroyed || this.suspendedSrc || this.suspended) return this.resyncLive();
      try {
        this.player.pause();
        setTimeout(() => {
          if (this.player && !this.destroyed && !this.suspended) {
            try {
              this.player.play();
            } catch (_) {}
          }
        }, 160);
        return true;
      } catch (_) {
        return this.resyncLive();
      }
    }

    // Recarrega o player inteiro (usado pelo "Recarregar meu player" do painel Minha Twitch: pega o login atualizado)
    resyncLive() {
      if (!this.player) return super.resyncLive();
      if (this.destroyed || this.suspended) return false;
      const iframe = this.mountEl && this.mountEl.querySelector('iframe');
      if (!iframe) return false;
      const src = iframe.src;
      iframe.src = 'about:blank';
      iframe.src = src;
      return true;
    }

    suspend() {
      if (!this.player) return super.suspend();
      this.suspended = true;
      try {
        this.player.pause();
      } catch (_) {}
    }

    resume() {
      if (!this.player) return super.resume();
      if (!this.suspended) return;
      this.suspended = false;
      try {
        this.player.play();
      } catch (_) {}
    }

    mute() {
      if (this.player) {
        try {
          this.player.setMuted(true);
        } catch (_) {}
      }
    }

    unmute() {
      if (this.player) {
        try {
          this.player.setMuted(false);
        } catch (_) {}
      }
    }

    isMuted() {
      if (!this.player) return false;
      try {
        return Boolean(this.player.getMuted());
      } catch (_) {
        return false;
      }
    }

    destroy() {
      this.player = null;
      super.destroy();
    }
  }

  // Lives do Kick no player próprio (hls.js): todas as qualidades do stream (o player incorporado do Kick
  // fica preso em baixa resolução) e relógio absoluto do vídeo (EXT-X-PROGRAM-DATE-TIME), que permite
  // deixar todo mundo no MESMO segundo da live. Se algo falhar, volta para o player oficial do Kick.
  const KICK_QUALITY_KEY = 'wt_kick_quality_v1';

  function kickLevelLabel(level) {
    const h = Number(level && level.height) || 0;
    const fps = Number(level && (level.frameRate || (level.attrs && level.attrs['FRAME-RATE']))) || 0;
    if (!h) return 'Qualidade';
    return `${h}p${fps >= 50 ? '60' : ''}`;
  }

  class KickHlsAdapter extends LiveEmbedAdapter {
    constructor(mountEl, callbacks = {}) {
      super('kick', mountEl, callbacks);
      this.mode = 'hls';
      this.capabilities = { ...this.capabilities, liveClock: true, qualities: true };
      this.video = null;
      this.hls = null;
      this.lastState = 'buffering';
      this.proxyVariants = false;
      this.masterUrl = '';
    }

    async load(media) {
      this.media = media;
      this.mountEl.innerHTML = '';
      try {
        await this.startHls(media);
      } catch (err) {
        console.warn('[WT_KICK] player próprio indisponível, usando o player oficial do Kick:', err && err.message);
        this.useEmbedFallback(media);
      }
    }

    useEmbedFallback(media) {
      if (this.destroyed || this.mode === 'embed') return;
      this.teardownHls();
      this.mode = 'embed';
      this.capabilities = { ...this.capabilities, liveClock: false, qualities: false };
      this.ready = false;
      if (this.callbacks.onModeChange) this.callbacks.onModeChange('embed');
      super.load(media);
    }

    async fetchMasterUrl(slug) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
      try {
        const kickRes = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}/playback-url`, {
          credentials: 'omit',
          cache: 'no-store',
          signal: controller ? controller.signal : undefined
        });
        if (!kickRes.ok) throw new Error(`Kick respondeu ${kickRes.status}`);
        const json = await kickRes.json().catch(() => null);
        const url = json && typeof json.data === 'string' ? json.data : '';
        if (!/^https:\/\/[a-z0-9.-]+\.live-video\.net\//i.test(url)) throw new Error('live offline ou sem stream');
        return url;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async startHls(media) {
      const slug = String(media.videoId || '').trim();
      if (!slug) throw new Error('canal inválido');
      const masterUrl = await this.fetchMasterUrl(slug);
      if (this.destroyed) return;
      this.masterUrl = masterUrl;
      const video = document.createElement('video');
      video.playsInline = true;
      video.controls = true;
      video.autoplay = true;
      video.setAttribute('controlsList', 'nofullscreen nodownload noremoteplayback');
      video.disablePictureInPicture = false;
      video.style.cssText = 'width:100%;height:100%;background:#000;display:block;';
      this.video = video;
      this.mountEl.innerHTML = '';
      this.mountEl.appendChild(video);
      video.addEventListener('playing', () => {
        this.lastState = 'playing';
      });
      video.addEventListener('pause', () => {
        this.lastState = 'paused';
      });
      video.addEventListener('waiting', () => {
        this.lastState = 'buffering';
      });

      const Hls = window.Hls;
      if (Hls && Hls.isSupported()) {
        await this.attachHls(video, masterUrl);
        return;
      }
      // Safari/iOS: HLS nativo lê a playlist sem CORS (sem seletor de qualidade, mas com relógio da live)
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        this.capabilities = { ...this.capabilities, qualities: false };
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('timeout')), 15000);
          video.addEventListener('loadedmetadata', () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
          video.addEventListener('error', () => {
            clearTimeout(timer);
            reject(new Error('erro no HLS nativo'));
          }, { once: true });
          video.src = masterUrl;
        });
        this.markReady();
        return;
      }
      throw new Error('navegador sem suporte a HLS');
    }

    attachHls(video, masterUrl) {
      const Hls = window.Hls;
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };
        const timer = setTimeout(() => finish(new Error('o stream demorou para responder')), 15000);
        const proxyBase = '/api/lives/kick/playlist';
        const self = this;
        const BaseLoader = Hls.DefaultConfig.loader;
        // Playlist principal sempre pelo servidor (CORS só libera domínios do Kick). As de qualidade vão direto;
        // se o navegador não conseguir lê-las, passam também pelo servidor.
        class KickPlaylistLoader extends BaseLoader {
          load(context, config, callbacks) {
            const url = String(context.url || '');
            if (url === masterUrl) {
              context.url = `${proxyBase}?kind=master&src=${encodeURIComponent(url)}`;
            } else if (self.proxyVariants && /\.playlist\.live-video\.net\//i.test(url)) {
              context.url = `${proxyBase}?kind=variant&src=${encodeURIComponent(url)}`;
            }
            super.load(context, config, callbacks);
          }
        }
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          liveSyncDuration: 4,
          liveMaxLatencyDuration: 40,
          maxLiveSyncPlaybackRate: 1,
          backBufferLength: 30,
          maxBufferLength: 20,
          pLoader: KickPlaylistLoader
        });
        this.hls = hls;
        let levelErrors = 0;
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          const saved = this.readSavedQuality();
          if (saved !== null) this.applyQuality(saved, false);
          const p = video.play();
          if (p && p.catch) {
            p.catch(() => {
              video.muted = true;
              video.play().catch(() => {});
              if (this.callbacks.onAutoplayMuted) this.callbacks.onAutoplayMuted();
            });
          }
        });
        hls.on(Hls.Events.LEVEL_LOADED, () => {
          if (this.ready) return;
          this.markReady();
          finish();
        });
        hls.on(Hls.Events.LEVELS_UPDATED, () => this.notifyQualities());
        hls.on(Hls.Events.LEVEL_SWITCHED, () => this.notifyQualities());
        hls.on(Hls.Events.ERROR, (_ev, data) => {
          if (!data) return;
          const levelLoadFail =
            data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            (data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR || data.details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT);
          if (levelLoadFail && !this.proxyVariants) {
            levelErrors += 1;
            if (levelErrors >= 2 || data.fatal) {
              this.proxyVariants = true;
              hls.startLoad(-1);
            }
            return;
          }
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            try {
              hls.recoverMediaError();
              return;
            } catch (_) {}
          }
          if (!this.ready) {
            finish(new Error(`erro fatal do stream (${data.details || data.type})`));
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            // Queda momentânea de rede: tenta continuar; se a live caiu de vez, volta ao player oficial
            this.networkRetries = (this.networkRetries || 0) + 1;
            if (this.networkRetries <= 4) {
              setTimeout(() => {
                if (this.hls === hls) hls.startLoad(-1);
              }, 1500 * this.networkRetries);
              return;
            }
          }
          this.useEmbedFallback(this.media);
        });
        hls.loadSource(masterUrl);
        hls.attachMedia(video);
      });
    }

    markReady() {
      if (this.destroyed || this.ready) return;
      this.ready = true;
      this.notifyQualities();
      if (this.callbacks.onReady) this.callbacks.onReady();
    }

    notifyQualities() {
      if (this.callbacks.onQualitiesChange) this.callbacks.onQualitiesChange();
    }

    teardownHls() {
      if (this.hls) {
        try {
          this.hls.destroy();
        } catch (_) {}
        this.hls = null;
      }
      if (this.video) {
        try {
          this.video.pause();
          this.video.removeAttribute('src');
          this.video.load();
        } catch (_) {}
        this.video = null;
      }
    }

    // ---- Relógio da live (segundos Unix do quadro exibido) ----
    getCurrentTime() {
      if (this.mode !== 'hls' || !this.video) return 0;
      if (this.hls) {
        const d = this.hls.playingDate;
        return d && Number.isFinite(d.getTime()) ? d.getTime() / 1000 : 0;
      }
      if (typeof this.video.getStartDate === 'function') {
        const start = this.video.getStartDate();
        const ms = start && start.getTime();
        if (Number.isFinite(ms) && ms > 0) return ms / 1000 + this.video.currentTime;
      }
      return 0;
    }

    // Ponto mais novo disponível da live, no mesmo relógio
    getDuration() {
      if (this.mode !== 'hls' || !this.video) return 0;
      const cur = this.getCurrentTime();
      if (!cur) return 0;
      const seekable = this.video.seekable;
      if (!seekable || !seekable.length) return cur;
      const end = seekable.end(seekable.length - 1);
      return cur + Math.max(0, end - this.video.currentTime);
    }

    seek(targetSec) {
      if (this.mode !== 'hls' || !this.video) return;
      const cur = this.getCurrentTime();
      if (!cur || !Number.isFinite(Number(targetSec))) return;
      let next = this.video.currentTime + (Number(targetSec) - cur);
      const seekable = this.video.seekable;
      if (seekable && seekable.length) {
        const start = seekable.start(0) + 0.3;
        const end = seekable.end(seekable.length - 1) - 0.25;
        next = Math.min(end, Math.max(start, next));
      }
      try {
        this.video.currentTime = next;
      } catch (_) {}
    }

    play() {
      if (this.mode === 'hls' && this.video) this.video.play().catch(() => {});
    }

    pause() {
      if (this.mode === 'hls' && this.video) this.video.pause();
    }

    getPlaybackState() {
      if (this.mode !== 'hls') return 'playing';
      if (!this.video) return 'buffering';
      if (this.video.paused) return 'paused';
      return this.lastState === 'buffering' ? 'buffering' : 'playing';
    }

    getPlaybackRate() {
      return this.video && this.video.playbackRate > 0 ? this.video.playbackRate : 1;
    }

    setPlaybackRate(rate) {
      if (this.video && Number(rate) > 0) {
        try {
          this.video.playbackRate = Number(rate);
        } catch (_) {}
      }
    }

    // ---- Qualidade ----
    getQualityLevels() {
      if (this.mode !== 'hls' || !this.hls || !Array.isArray(this.hls.levels)) return [];
      const list = this.hls.levels.map((level, index) => ({
        index,
        label: kickLevelLabel(level),
        height: Number(level.height) || 0,
        bitrate: Number(level.bitrate) || 0
      }));
      list.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
      return [{ index: -1, label: 'Automática', height: 0, bitrate: 0 }, ...list];
    }

    getQualityIndex() {
      if (!this.hls) return -1;
      return this.hls.autoLevelEnabled ? -1 : this.hls.currentLevel;
    }

    getActiveQualityLabel() {
      if (!this.hls || !Array.isArray(this.hls.levels)) return '';
      const level = this.hls.levels[this.hls.currentLevel];
      return level ? kickLevelLabel(level) : '';
    }

    readSavedQuality() {
      try {
        const raw = localStorage.getItem(KICK_QUALITY_KEY);
        if (raw === null) return null;
        const height = Number(raw);
        return Number.isFinite(height) ? height : null;
      } catch (_) {
        return null;
      }
    }

    // height <= 0 → automática; senão a qualidade mais próxima dessa altura
    applyQuality(height, persist = true) {
      if (!this.hls || !Array.isArray(this.hls.levels) || !this.hls.levels.length) return;
      if (!(height > 0)) {
        this.hls.currentLevel = -1;
      } else {
        let best = -1;
        let bestDiff = Infinity;
        this.hls.levels.forEach((level, index) => {
          const diff = Math.abs((Number(level.height) || 0) - height);
          if (diff < bestDiff || (diff === bestDiff && best >= 0 && level.bitrate > this.hls.levels[best].bitrate)) {
            best = index;
            bestDiff = diff;
          }
        });
        if (best >= 0) this.hls.currentLevel = best;
      }
      if (persist) {
        try {
          localStorage.setItem(KICK_QUALITY_KEY, String(height > 0 ? height : 0));
        } catch (_) {}
      }
      this.notifyQualities();
    }

    setQuality(index) {
      if (!this.hls) return;
      if (index < 0) return this.applyQuality(0);
      const level = this.hls.levels[index];
      if (level) this.applyQuality(Number(level.height) || 0);
    }

    // ---- Som ----
    mute() {
      if (this.mode !== 'hls') return;
      if (this.video) this.video.muted = true;
    }
    unmute() {
      if (this.mode !== 'hls') return;
      if (this.video) this.video.muted = false;
    }
    isMuted() {
      return Boolean(this.mode === 'hls' && this.video && this.video.muted);
    }
    setVolume(value) {
      if (this.mode === 'hls' && this.video) this.video.volume = Math.min(1, Math.max(0, Number(value) / 100 || 0));
    }
    getVolume() {
      return this.mode === 'hls' && this.video ? Math.round(this.video.volume * 100) : 100;
    }

    resyncLive() {
      if (this.mode !== 'hls') return super.resyncLive();
      return this.jumpToLive();
    }

    jumpToLive() {
      if (this.mode !== 'hls' || !this.video) return super.resyncLive();
      const edge = this.getDuration();
      if (edge > 0) this.seek(edge - 4);
      this.play();
      return true;
    }

    suspend() {
      if (this.mode !== 'hls') return super.suspend();
      this.suspended = true;
      if (this.video) this.video.pause();
      if (this.hls) this.hls.stopLoad();
    }

    resume() {
      if (this.mode !== 'hls') return super.resume();
      if (!this.suspended) return;
      this.suspended = false;
      if (this.hls) this.hls.startLoad(-1);
      this.jumpToLive();
    }

    destroy() {
      this.teardownHls();
      super.destroy();
    }
  }

  function createProviderAdapter(provider, mountEl, callbacks) {
    if (provider === 'twitch') {
      return new TwitchLiveAdapter(mountEl, callbacks);
    }
    if (provider === 'kick') {
      return new KickHlsAdapter(mountEl, callbacks);
    }
    if (provider === 'youtube') {
      return new YouTubePlayerAdapter(mountEl, callbacks);
    }
    if (provider === 'vimeo') {
      return new VimeoPlayerAdapter(mountEl, callbacks);
    }
    if (provider === 'dailymotion') {
      return new DailymotionEmbedAdapter(mountEl, callbacks);
    }
    if (provider === 'direct_media') {
      return new DirectMediaPlayerAdapter(mountEl, callbacks);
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

    let entryMode = 'default';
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

    const playerShell = document.getElementById('wtPlayerShell');
    const ambientBackdrop = document.getElementById('wtAmbientBackdrop');
    const playerMount = document.getElementById('wtPlayerMount');
    const eventToastsEl = document.getElementById('wtEventToasts');
    const playerLoadingOverlay = document.getElementById('wtPlayerLoadingOverlay');
    const playerLoadingText = document.getElementById('wtPlayerLoadingText');
    const playerRecoveryActions = document.getElementById('wtPlayerRecoveryActions');
    const playerRecoverPlayBtn = document.getElementById('wtPlayerRecoverPlayBtn');
    const playerReloadBtn = document.getElementById('wtPlayerReloadBtn');
    const unmuteSyncBtn = document.getElementById('wtUnmuteSyncBtn');
    const fullscreenBtn = document.getElementById('wtFullscreenBtn');
    const fsExitBtn = document.getElementById('wtFsExitBtn');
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
    const liveSyncBtn = document.getElementById('wtLiveSyncBtn');
    const liveAutoBtn = document.getElementById('wtLiveAutoBtn');
    const liveSyncNotice = document.getElementById('wtLiveSyncNotice');
    const twitchAccountBtn = document.getElementById('wtTwitchAccountBtn');
    const twitchAccountPanel = document.getElementById('wtTwitchAccountPanel');
    const twitchAccountCloseBtn = document.getElementById('wtTwitchAccountCloseBtn');
    const twitchLoginLink = document.getElementById('wtTwitchLoginLink');
    const twitchReloadBtn = document.getElementById('wtTwitchReloadBtn');
    const twitchBrowserTip = document.getElementById('wtTwitchBrowserTip');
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
    const limitationBanner = document.getElementById('wtLimitationBanner');

    const playlistPanel = document.getElementById('wtPlaylistPanel');
    const playlistHeading = document.getElementById('wtPlaylistHeading');
    const playlistCounter = document.getElementById('wtPlaylistCounter');
    const playlistCurrentTitle = document.getElementById('wtPlaylistCurrentTitle');
    const playlistNextTitle = document.getElementById('wtPlaylistNextTitle');
    const playlistPrevBtn = document.getElementById('wtPlaylistPrevBtn');
    const playlistNextBtn = document.getElementById('wtPlaylistNextBtn');
    const playlistQueueList = document.getElementById('wtPlaylistQueueList');
    const playlistQueueHint = document.getElementById('wtPlaylistQueueHint');

    // Preferência local do player e volume.
    const customPlayerSwitchWrap = document.getElementById('wtCustomPlayerSwitchWrap');
    const customPlayerToggle = document.getElementById('wtCustomPlayerToggle');
    const customClickStage = document.getElementById('wtCustomClickStage');
    const customCenterFeedback = document.getElementById('wtCustomCenterFeedback');
    const controlsDock = document.getElementById('wtControlsDock');
    const fsMiniProgressFill = document.getElementById('wtFsMiniProgressFill');
    const moreMenuWrap = document.getElementById('wtMoreMenuWrap');
    const moreMenuBtn = document.getElementById('wtMoreMenuBtn');
    const moreMenuPopover = document.getElementById('wtMoreMenuPopover');
    const closeRoomConfirmRow = document.getElementById('wtCloseRoomConfirmRow');
    const closeRoomConfirmBtn = document.getElementById('wtCloseRoomConfirmBtn');
    const closeRoomCancelBtn = document.getElementById('wtCloseRoomCancelBtn');
    const playerVolume = document.getElementById('wtPlayerVolume');
    const customMuteBtn = document.getElementById('wtCustomMuteBtn');
    const customVolumeSlider = document.getElementById('wtCustomVolumeSlider');
    let customClickTimer = null;
    let customFeedbackTimer = null;
    let fsHudHideTimer = null;
    let isPointerOverFsControls = false;
    let isVolumeDragging = false;
    function resolveInitialClassicPlayerMode() {
      try {
        const qp = new URLSearchParams(window.location.search).get('player');
        if (qp === 'classic' || qp === 'youtube') return true;
        if (qp === 'cine' || qp === 'beta') return false;
      } catch (_) {}
      try {
        return localStorage.getItem(WT_CLASSIC_PLAYER_KEY) === '1';
      } catch (_) {}
      return false;
    }

    let classicPlayerMode = resolveInitialClassicPlayerMode();
    let navCommandInFlight = false;

    if (customPlayerToggle) {
      customPlayerToggle.checked = classicPlayerMode;
      customPlayerToggle.setAttribute('aria-checked', String(classicPlayerMode));
    }

    // Cache de títulos obtidos via YouTube oEmbed oficial (nunca inventa títulos!)
    const oembedTitleCache = new Map();
    const oembedAuthorCache = new Map();
    const oembedInFlight = new Set();

    // Estado interno da sessão Watch Together + Máquina de Estados Explícita (Streaming 5.0)
    // sessionState: 'INITIALIZING' | 'READY' | 'PLAYING' | 'PAUSED' | 'BUFFERING' | 'ENDED' | 'CLOSED'
    let activeRoomId = '';
    let myParticipantId = '';
    let myParticipantToken = '';
    let roomState = null;
    let sessionState = 'INITIALIZING';
    let roomClosedPermanently = false;
    let adapter = null;
    let wtSocket = null;
    let wtWebSocket = null;
    let pageIsUnloading = false;
    // Fechou a aba/site: fecha a conexão na hora para a sala tirar a pessoa da lista em ~2 s.
    window.addEventListener('pagehide', (event) => {
      if (event.persisted) return; // foi para o cache de voltar/avançar, pode voltar
      pageIsUnloading = true;
      try {
        if (wtWebSocket && wtWebSocket.readyState <= 1) wtWebSocket.close(1000, 'page_closed');
      } catch (_) {}
      try {
        if (wtSocket && wtSocket.connected) wtSocket.disconnect();
      } catch (_) {}
    });
    let pollTimer = null;
    let heartbeatTimer = null;
    let hostSyncTimer = null;
    let clockRecalTimer = null;
    let readyBarrierTimer = null;
    let driftTimer = null;
    let uiTickTimer = null;
    let reconnectTimer = null;
    let serverClockOffsetMs = 0;
    let hasCalibratedWtClock = false;
    let lastRealDriftMs = null;
    let driftSamplesWindow = [];
    let highDriftSinceMs = 0;
    let lastHardSeekAt = 0;
    let lastPlayPauseCmdAt = 0;
    let lastBufferingEndedAt = 0;
    let isNudgingPlaybackRate = false;
    let wsClockSamples = [];
    let lastEstimatedSyncDelayMs = null;
    let lastSyncBadgeMode = 'reconnecting';
    let lastSyncBadgeBaseText = 'Conectando...';
    let lastAppliedVersion = 0;
    let remoteSyncGuardUntil = 0;
    let lastYouTubeProgress = null;
    let nativeSeekPendingUntil = 0;
    let enforcePausedUntil = 0;
    let pendingLocalPauseUntil = 0;
    let pauseReinforceTimers = [];
    let isSeekingSlider = false;
    let pendingInviteRoomId = '';
    let myInviteCode = ''; // código com que entrei (ou o primeiro da sala, se sou o anfitrião)
    let shareInviteCode = ''; // código do link exibido/copiado agora (muda a cada cópia)
    let rejoinInFlight = false;
    let autoplayCheckTimer = null;
    let lastRenderedMsgCount = 0;
    let mediaLoadSeq = 0;
    let playerUiState = 'idle';
    let recoveryAttempts = 0;
    let playerRecoveryTimer = null;
    let savedPlayerVolume = null;
    let savedPlayerMuted = false;
    let initializedSystemMessages = false;
    const seenSystemMsgIds = new Set();
    const activeToasts = new Map();
    const clientSessionId = getOrCreateClientSessionId();
    if (!Array.isArray(window.__wtSystemEventLog)) window.__wtSystemEventLog = [];

    function pushTechnicalEventLog(text) {
      window.__wtSystemEventLog.push({ ts: Date.now(), text: String(text || '') });
      if (window.__wtSystemEventLog.length > 50) {
        window.__wtSystemEventLog.splice(0, window.__wtSystemEventLog.length - 50);
      }
    }

    function showOperationalToast(rawText, { durationMs = 4000 } = {}) {
      const text = String(rawText || '').trim();
      if (!text) return;
      pushTechnicalEventLog(text);
      if (!eventToastsEl) return;

      const key = text.toLowerCase();
      if (activeToasts.has(key)) {
        const existing = activeToasts.get(key);
        existing.count += 1;
        let badge = existing.el.querySelector('.wt-event-toast-count');
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'wt-event-toast-count';
          existing.el.appendChild(badge);
        }
        badge.textContent = `×${existing.count}`;
        clearTimeout(existing.timer);
        existing.timer = setTimeout(() => dismissToast(key), durationMs);
        return;
      }

      // Limite de 3 notificações simultâneas
      if (activeToasts.size >= 3) {
        const oldestKey = activeToasts.keys().next().value;
        if (oldestKey) dismissToast(oldestKey, true);
      }

      const toastEl = document.createElement('div');
      toastEl.className = 'wt-event-toast';
      const label = document.createElement('span');
      label.textContent = text;
      toastEl.appendChild(label);
      eventToastsEl.appendChild(toastEl);

      requestAnimationFrame(() => toastEl.classList.add('visible'));
      const timer = setTimeout(() => dismissToast(key), durationMs);
      activeToasts.set(key, { el: toastEl, count: 1, timer });
    }

    function dismissToast(key, immediate = false) {
      const entry = activeToasts.get(key);
      if (!entry) return;
      clearTimeout(entry.timer);
      activeToasts.delete(key);
      if (immediate) {
        entry.el.remove();
        return;
      }
      entry.el.classList.remove('visible');
      entry.el.classList.add('leaving');
      setTimeout(() => {
        try {
          entry.el.remove();
        } catch (_) {}
      }, 340);
    }

    function clearPlayerRecoveryTimeout() {
      if (playerRecoveryTimer) {
        clearTimeout(playerRecoveryTimer);
        playerRecoveryTimer = null;
      }
    }

    function showPlayerLoading(visible, message = 'Carregando vídeo...', showRecovery = false) {
      if (!playerLoadingOverlay) return;
      if (!visible) {
        clearPlayerRecoveryTimeout();
        playerLoadingOverlay.classList.add('hidden');
        if (playerRecoveryActions) playerRecoveryActions.classList.add('hidden');
        return;
      }
      if (playerLoadingText) playerLoadingText.textContent = message;
      playerLoadingOverlay.classList.remove('hidden');
      if (playerRecoveryActions) {
        playerRecoveryActions.classList.toggle('hidden', !showRecovery);
      }
    }

    function setPlayerUiState(nextUiState) {
      playerUiState = nextUiState;
      if (playerShell) playerShell.dataset.playerUiState = nextUiState;
    }

    function armPlayerRecoveryTimeout(loadId) {
      clearPlayerRecoveryTimeout();
      const delayMs = recoveryAttempts === 0 ? 3500 : 4500;
      playerRecoveryTimer = setTimeout(async () => {
        if (loadId !== mediaLoadSeq || roomClosedPermanently || !roomState || !roomState.media) return;
        const st = adapter && adapter.ready ? adapter.getPlaybackState() : 'unstarted';
        if (st === 'playing' || st === 'paused' || st === 'cued') {
          recoveryAttempts = 0;
          setPlayerUiState(st === 'cued' ? 'ready' : st);
          showPlayerLoading(false);
          return;
        }
        // Até 2 tentativas automáticas com limite (sem loop infinito e sem recarregar a página!)
        if (recoveryAttempts < 2) {
          recoveryAttempts += 1;
          setPlayerUiState('recovering');
          showPlayerLoading(true, `Recuperando reprodução (tentativa ${recoveryAttempts}/2)...`, false);
          try {
            const shouldPlay = Boolean(roomState.playback && roomState.playback.status === 'playing');
            const expected = computeServerExpectedSec(roomState.playback);
            if (recoveryAttempts === 1 && adapter && adapter.ready) {
              await adapter.load(roomState.media, {
                startSeconds: expected,
                autoplay: shouldPlay,
                customPlayerMode: isCustomPlayerActiveForCurrentMedia(roomState)
              });
              if (shouldPlay) attemptSynchronizedPlay();
            } else {
              destroyAdapter();
              await applyAuthoritativeRoomState(roomState, { forceApply: true });
            }
          } catch (_) {}
          if (loadId === mediaLoadSeq) {
            armPlayerRecoveryTimeout(loadId);
          }
          return;
        }
        setPlayerUiState('error');
        showPlayerLoading(
          true,
          'O player não respondeu automaticamente (possível bloqueio de autoplay ou lentidão de rede). Clique para iniciar ou recarregar o player.',
          true
        );
      }, delayMs);
    }

    function clearPauseReinforceTimers() {
      while (pauseReinforceTimers.length > 0) {
        clearTimeout(pauseReinforceTimers.pop());
      }
    }

    function schedulePauseEnforcement(durationMs = 2400) {
      // Lives não têm Play/Pause compartilhado: nunca força pausa no player ao vivo
      if (adapter && adapter.capabilities && adapter.capabilities.live) return;
      if (autoplayCheckTimer) {
        clearTimeout(autoplayCheckTimer);
        autoplayCheckTimer = null;
      }
      clearPauseReinforceTimers();
      enforcePausedUntil = Math.max(enforcePausedUntil, Date.now() + durationMs);
      setRemoteGuard(Math.max(1400, durationMs));
      if (adapter && adapter.ready) {
        adapter.pause();
        // YouTube IFrame API pode iniciar play assincronamente 150-600ms após seekTo();
        // reforçamos a pausa sem disparar eventos ao servidor caso o estado autoritativo continue PAUSED.
        for (const delay of [220, 650, 1250]) {
          pauseReinforceTimers.push(
            setTimeout(() => {
              if (!adapter || !adapter.ready) return;
              if (!roomState || roomState.closed || roomState.playback.status === 'paused') {
                if (adapter.getPlaybackState() === 'playing') {
                  setRemoteGuard(900);
                  adapter.pause();
                }
              }
            }, delay)
          );
        }
      }
    }

    // Diagnóstico da live (laboratório de sincronia): relógio do player, ponto ao vivo, velocidade e qualidade
    window.__cineWatchTogetherLive = () => ({
      provider: adapter ? adapter.provider : null,
      mode: adapter && adapter.mode ? adapter.mode : null,
      liveClock: hasLiveClock(),
      clockLeader: liveClockLeader,
      clockSec: adapter && adapter.ready ? adapter.getCurrentTime() : 0,
      edgeSec: adapter && adapter.ready ? adapter.getDuration() : 0,
      rate: adapter && typeof adapter.getPlaybackRate === 'function' ? adapter.getPlaybackRate() : 1,
      quality: adapter && typeof adapter.getActiveQualityLabel === 'function' ? adapter.getActiveQualityLabel() : '',
      serverNowMs: estimatedServerNowMs(),
      section: roomState ? roomSection(roomState) : null
    });

    function updateDebugSnapshot() {
      window.__cineWatchTogetherState = {
        activeRoomId,
        participantId: myParticipantId,
        isHost: Boolean(roomState && roomState.hostId === myParticipantId),
        controlMode: roomState ? roomState.controlMode : null,
        sessionState,
        version: roomState ? roomState.version : 0,
        closed: Boolean(roomClosedPermanently || (roomState && roomState.closed)),
        participantCount: roomState ? roomState.participantCount : 0,
        provider: roomState && roomState.media ? roomState.media.provider : null,
        mediaKind: roomState && roomState.media ? roomState.media.mediaKind || 'VIDEO' : 'VIDEO',
        playlistId: roomState && roomState.media ? roomState.media.playlistId || '' : '',
        playlistIndex: roomState && roomState.media ? Number(roomState.media.playlistIndex) || 0 : 0,
        playlistTotalItems: roomState && roomState.media ? Number(roomState.media.playlistTotalItems) || 0 : 0,
        videoId: roomState && roomState.media ? roomState.media.videoId : null,
        playbackStatus: roomState && roomState.playback ? roomState.playback.status : null,
        expectedPositionSec: roomState ? computeServerExpectedSec(roomState.playback) : 0,
        playerTimeSec: adapter ? Number(adapter.getCurrentTime().toFixed(2)) : 0,
        playerState: adapter ? adapter.getPlaybackState() : 'none',
        serverClockOffsetMs: Math.round(serverClockOffsetMs),
        estimatedSyncDelayMs: lastEstimatedSyncDelayMs,
        realDriftMs: lastRealDriftMs,
        isSyncedWithin300ms: lastRealDriftMs !== null ? lastRealDriftMs <= SYNC_OK_THRESHOLD_MS : null,
        playbackRate: adapter && typeof adapter.getPlaybackRate === 'function' ? adapter.getPlaybackRate() : 1,
        customPlayerActive: Boolean(isCustomPlayerActiveForCurrentMedia()),
        hasPrev: Boolean(playlistPrevBtn && !playlistPrevBtn.disabled),
        hasNext: Boolean(playlistNextBtn && !playlistNextBtn.disabled),
        transport: wtSocket && wtSocket.connected ? 'socketio' : wtWebSocket && wtWebSocket.readyState === 1 ? 'websocket' : 'http_poll'
      };
    }

    function isPlaylistMedia(state) {
      const media = state && state.media;
      return Boolean(media && (media.mediaKind === 'PLAYLIST' || media.contentType === 'playlist' || media.playlistId));
    }

    function isCustomPlayerActiveForCurrentMedia(state = roomState) {
      return Boolean(
        !classicPlayerMode &&
        state &&
        !state.closed &&
        state.media &&
        state.media.provider === 'youtube' &&
        state.media.contentType !== 'live'
      );
    }

    function getNavigationAvailability(state, canCtrl, syncSupported) {
      if (!state || state.closed || !syncSupported) {
        return { hasPrev: false, hasNext: false };
      }
      const media = state.media;
      const queueLen = Array.isArray(state.queue) ? state.queue.length : 0;
      if (isPlaylistMedia(state)) {
        if (!canCtrl) return { hasPrev: false, hasNext: false };
        const curIdx = Math.max(0, Math.floor(Number(media.playlistIndex) || 0));
        const items = Array.isArray(media.playlistItems) ? media.playlistItems : [];
        const total = Math.max(items.length, Math.max(0, Math.floor(Number(media.playlistTotalItems) || 0)));
        return {
          hasPrev: curIdx > 0,
          hasNext: (total > 0 ? curIdx < total - 1 : false) || queueLen > 0
        };
      }
      // Na fila compartilhada do YouTube, next/prev é exclusivo do anfitrião (docs/player-eventos.md)
      if (!iAmHost()) {
        return { hasPrev: false, hasNext: false };
      }
      return {
        hasPrev: media?.provider === 'youtube' && (state.hasPrev || computeServerExpectedSec(state.playback) > 5),
        hasNext: Boolean(state.hasNext)
      };
    }

    function syncCustomVolumeUi() {
      if (!customMuteBtn || !customVolumeSlider) return;
      let vol = savedPlayerVolume !== null ? savedPlayerVolume : YOUTUBE_DEFAULT_VOLUME;
      let muted = savedPlayerMuted;
      if (adapter && adapter.ready) {
        if (typeof adapter.getVolume === 'function') {
          const liveVol = adapter.getVolume();
          if (liveVol !== null) vol = liveVol;
        }
        if (typeof adapter.isMuted === 'function') {
          muted = Boolean(adapter.isMuted());
        }
      }
      customVolumeSlider.value = String(muted ? 0 : Math.round(vol));
      customMuteBtn.textContent = muted || vol === 0 ? '🔇' : vol < 50 ? '🔉' : '🔊';
      customMuteBtn.setAttribute('aria-label', muted ? 'Ativar som' : 'Silenciar');
    }

    function updateCustomPlayerUiState(state = roomState) {
      const isYoutube = Boolean(state && state.media && state.media.provider === 'youtube');
      const active = isCustomPlayerActiveForCurrentMedia(state);
      if (customPlayerSwitchWrap) {
        customPlayerSwitchWrap.classList.toggle('hidden', Boolean(state && state.media && !isYoutube));
      }
      if (customPlayerToggle) {
        customPlayerToggle.checked = classicPlayerMode;
        customPlayerToggle.setAttribute('aria-checked', String(classicPlayerMode));
      }
      if (playerShell) {
        playerShell.classList.toggle('wt-custom-player-active', active);
        playerShell.classList.toggle('wt-classic-yt', isYoutube && !active);
      }
      if (customClickStage) {
        customClickStage.classList.toggle('hidden', !active);
      }
      playerVolume?.classList.toggle('hidden', !active);
      syncCustomVolumeUi();
    }

    function setSyncBadge(mode, text) {
      if (!syncStatusPill || !syncStatusText) return;
      lastSyncBadgeMode = mode;
      lastSyncBadgeBaseText = text;
      syncStatusPill.classList.remove('reconnecting', 'error');
      if (mode === 'reconnecting') syncStatusPill.classList.add('reconnecting');
      if (mode === 'error') syncStatusPill.classList.add('error');
      if (mode === 'connected' && Number.isFinite(lastRealDriftMs)) {
        const ms = Math.max(0, Math.round(lastRealDriftMs));
        if (ms > SYNC_WARN_THRESHOLD_MS) {
          if (!highDriftSinceMs) highDriftSinceMs = Date.now();
          if (Date.now() - highDriftSinceMs > SYNC_RED_PERSIST_MS) {
            syncStatusPill.classList.add('error');
            syncStatusText.textContent = `Dessincronizado • ~${ms} ms`;
            return;
          }
          syncStatusPill.classList.add('reconnecting');
          syncStatusText.textContent = `Ajustando • ~${ms} ms`;
          return;
        }
        highDriftSinceMs = 0;
        if (ms >= SYNC_OK_THRESHOLD_MS) {
          syncStatusPill.classList.add('reconnecting');
          syncStatusText.textContent = `Ajustando • ~${ms} ms`;
          return;
        }
        syncStatusText.textContent = `${text} • ~${ms} ms`;
        return;
      }
      const delaySuffix =
        mode === 'connected' && Number.isFinite(lastEstimatedSyncDelayMs)
          ? ` • ~${Math.max(0, Math.round(lastEstimatedSyncDelayMs))} ms`
          : '';
      syncStatusText.textContent = `${text}${delaySuffix}`;
    }

    function measureRealDriftSec() {
      if (!roomState || roomState.closed || !adapter || !adapter.ready) return NaN;
      if (adapter.capabilities && adapter.capabilities.sync === false) return NaN;
      const expected = computeServerExpectedSec(roomState.playback);
      const actual = adapter.getCurrentTime();
      if (!Number.isFinite(expected) || !Number.isFinite(actual)) return NaN;
      return actual - expected;
    }

    function updateRealSyncIndicator() {
      if (isSeekingSlider) return;
      if (adapter && adapter.ready && adapter.getPlaybackState() === 'buffering') return;
      const driftSec = measureRealDriftSec();
      if (!Number.isFinite(driftSec)) {
        lastRealDriftMs = null;
        return;
      }
      const rawMs = Math.round(Math.abs(driftSec) * 1000);
      driftSamplesWindow.push(rawMs);
      if (driftSamplesWindow.length > 5) driftSamplesWindow.shift();
      const sorted = driftSamplesWindow.slice().sort((a, b) => a - b);
      lastRealDriftMs = sorted[Math.floor(sorted.length / 2)];
      if (lastSyncBadgeMode === 'connected') {
        setSyncBadge('connected', lastSyncBadgeBaseText);
      }
    }

    function getFullscreenElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || null;
    }

    function isFullscreenActive() {
      return Boolean(getFullscreenElement());
    }

    function scheduleFsHudAutoHide() {
      if (fsHudHideTimer) {
        clearTimeout(fsHudHideTimer);
        fsHudHideTimer = null;
      }
      if (!playerShell || !isFullscreenActive()) {
        if (playerShell) playerShell.classList.remove('wt-fs-hud-hidden');
        return;
      }
      if (playerShell.classList.contains('wt-classic-yt')) {
        // Player clássico: os controles do YouTube ficam visíveis, nada se esconde.
        playerShell.classList.remove('wt-fs-hud-hidden');
        return;
      }
      const isLiveRoom = Boolean(viewEl && viewEl.classList.contains('wt-live-room'));
      const isPlaying = isLiveRoom || Boolean(roomState && roomState.playback && roomState.playback.status === 'playing');
      const menuOpen = Boolean(moreMenuPopover && !moreMenuPopover.classList.contains('hidden'));
      if (!isPlaying || isPointerOverFsControls || isSeekingSlider || isVolumeDragging || menuOpen) {
        playerShell.classList.remove('wt-fs-hud-hidden');
        return;
      }
      fsHudHideTimer = setTimeout(() => {
        if (!playerShell || !isFullscreenActive()) return;
        const stillLive = Boolean(viewEl && viewEl.classList.contains('wt-live-room'));
        const stillPlaying = stillLive || Boolean(roomState && roomState.playback && roomState.playback.status === 'playing');
        const stillMenuOpen = Boolean(moreMenuPopover && !moreMenuPopover.classList.contains('hidden'));
        if (stillPlaying && !isPointerOverFsControls && !isSeekingSlider && !isVolumeDragging && !stillMenuOpen) {
          playerShell.classList.add('wt-fs-hud-hidden');
        }
      }, FS_HUD_AUTOHIDE_MS);
    }

    function showFsHud() {
      if (!playerShell) return;
      playerShell.classList.remove('wt-fs-hud-hidden');
      scheduleFsHudAutoHide();
    }

    function resetPlaybackRateToBase() {
      const baseRate = Number(roomState && roomState.playback && roomState.playback.playbackRate) || 1;
      if (adapter && adapter.ready && typeof adapter.setPlaybackRate === 'function') {
        const curRate = typeof adapter.getPlaybackRate === 'function' ? adapter.getPlaybackRate() : 1;
        if (Math.abs(curRate - baseRate) > 0.005) {
          adapter.setPlaybackRate(baseRate);
        }
      }
      isNudgingPlaybackRate = false;
    }

    // Players com velocidade livre (vídeo direto, Vimeo) corrigem a partir de 60 ms. O YouTube só tem
    // degraus de 0,25x, então nele a faixa larga continua valendo para não acelerar de forma audível.
    function supportsFineRateCorrection() {
      const available =
        adapter && typeof adapter.getAvailablePlaybackRates === 'function' ? adapter.getAvailablePlaybackRates() : [];
      return available.includes(1.05) && available.includes(0.95);
    }

    function pickSmoothCorrectionRate(driftSec, baseRate = 1) {
      // driftSec = actual - expected (negativo = atrasado -> acelerar; positivo = adiantado -> desacelerar)
      const wantFaster = driftSec < 0;
      const available =
        adapter && typeof adapter.getAvailablePlaybackRates === 'function'
          ? adapter.getAvailablePlaybackRates()
          : [0.95, 1, 1.05];
      if (available.includes(1.05) && available.includes(0.95)) {
        // Proporcional: 2% para desvios pequenos, até 5% para os maiores (tom preservado, imperceptível).
        const strength = Math.min(0.05, Math.max(0.02, Math.abs(driftSec) * 0.08 + 0.015));
        return Number((baseRate * (wantFaster ? 1 + strength : 1 - strength)).toFixed(3));
      }
      const candidates = available
        .filter((r) => (wantFaster ? r > baseRate + 0.01 : r < baseRate - 0.01))
        .sort((a, b) => Math.abs(a - baseRate) - Math.abs(b - baseRate));
      return candidates.length > 0 ? candidates[0] : baseRate;
    }

    function scheduleReadyBarrierAlign() {
      if (readyBarrierTimer) {
        clearTimeout(readyBarrierTimer);
        readyBarrierTimer = null;
      }
      const startedAt = Date.now();
      const pollReady = () => {
        if (!roomState || roomState.closed || roomClosedPermanently || !adapter || !adapter.ready) return;
        if (roomState.playback.status !== 'playing') return;
        const pState = adapter.getPlaybackState();
        const elapsed = Date.now() - startedAt;
        if (pState === 'playing' || elapsed >= READY_BARRIER_TIMEOUT_MS) {
          const expected = computeServerExpectedSec(roomState.playback);
          const actual = adapter.getCurrentTime();
          if (Math.abs(actual - expected) > SYNC_DEADBAND_SEC) {
            setRemoteGuard(900);
            adapter.seek(expected);
          }
          if (pState !== 'playing') adapter.play();
          updateRealSyncIndicator();
          return;
        }
        readyBarrierTimer = setTimeout(pollReady, 90);
      };
      readyBarrierTimer = setTimeout(pollReady, 90);
    }

    function runClockCalibrationBurst(probes = 5) {
      if (wtSocket && wtSocket.connected) {
        const samples = [];
        let done = 0;
        const sendOne = () => {
          if (!wtSocket || !wtSocket.connected) return;
          const t0 = Date.now();
          wtSocket.emit('wt_ping', { clientSentMs: t0 }, (pong) => {
            const t1 = Date.now();
            if (pong && pong.serverNowMs) {
              const rtt = Math.max(0, t1 - t0);
              samples.push({ rtt, offset: Number(pong.serverNowMs) - (t0 + rtt / 2) });
              samples.sort((a, b) => a.rtt - b.rtt);
              serverClockOffsetMs = samples[0].offset;
              hasCalibratedWtClock = true;
              recordSyncDelaySample(samples[0].rtt / 2);
            }
            done += 1;
            if (done < probes) setTimeout(sendOne, 90);
          });
        };
        sendOne();
        return;
      }
      if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN) {
        // Mantém as medições recentes entre rodadas: vale sempre a de menor ida e volta.
        for (let i = 0; i < probes; i++) {
          setTimeout(() => {
            if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN) {
              try {
                wtWebSocket.send(JSON.stringify({ type: 'wt_ping', clientSentMs: Date.now() }));
              } catch (_) {}
            }
          }, i * 110);
        }
      }
    }

    function recordSyncDelaySample(delayMs) {
      if (!Number.isFinite(delayMs) || delayMs < 0) return;
      const clamped = Math.min(9999, Math.round(delayMs));
      lastEstimatedSyncDelayMs =
        lastEstimatedSyncDelayMs === null
          ? clamped
          : Math.round(lastEstimatedSyncDelayMs * 0.65 + clamped * 0.35);
      if (lastSyncBadgeMode === 'connected') {
        setSyncBadge('connected', lastSyncBadgeBaseText);
      }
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
      lastYouTubeProgress = null;
    }

    function isUnderRemoteGuard() {
      return Date.now() < remoteSyncGuardUntil;
    }

    function updateUrlPath(roomId) {
      const basePath = roomId
        ? `/assistir-junto/${encodeURIComponent(roomId)}`
        : entryMode === 'lives'
          ? '/lives'
          : '/assistir-junto';
      // Mantém um convite válido na barra de endereço: quem copiar o endereço também consegue entrar
      const targetPath = roomId && myInviteCode ? `${basePath}?convite=${encodeURIComponent(myInviteCode)}` : basePath;
      if (window.location.pathname + window.location.search !== targetPath) {
        try {
          window.history.pushState({ view: 'watch-together', roomId: roomId || '' }, '', targetPath);
        } catch (_) {}
      }
    }

    function resolvePublicShareOrigin() {
      const host = (window.location.hostname || '').toLowerCase();
      if (host.endsWith('.vercel.app') && host !== 'cine-pomp.vercel.app' && host !== 'pompeia2gether.vercel.app') {
        if (host.startsWith('pompeia2gether-')) return 'https://pompeia2gether.vercel.app';
        return (window.__CINE_ENV__ && window.__CINE_ENV__.publicProductionOrigin) || 'https://cine-pomp.vercel.app';
      }
      return window.location.origin;
    }

    function getShareInviteUrl(roomId) {
      const code = shareInviteCode || myInviteCode;
      const base = `${resolvePublicShareOrigin()}/assistir-junto/${encodeURIComponent(roomId)}`;
      return code ? `${base}?convite=${encodeURIComponent(code)}` : base;
    }

    // Pede ao servidor um código novo: cada "Copiar" gera um link diferente
    async function issueFreshInviteLink(roomId) {
      if (!roomId || !myParticipantId || !myParticipantToken) return getShareInviteUrl(roomId);
      const apiRes = await safeApiJsonRequest(`/api/watch-together/rooms/${encodeURIComponent(roomId)}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'invite_issue',
          participantId: myParticipantId,
          participantToken: myParticipantToken,
          eventId: genEventId('invite')
        }),
        timeoutMs: 5000
      });
      const code = apiRes.ok && apiRes.data ? normalizeInviteCodeClient(apiRes.data.inviteCode) : '';
      if (code && activeRoomId === roomId) shareInviteCode = code;
      return getShareInviteUrl(roomId);
    }

    // Fui tirado da lista (ex.: internet caiu por mais de 30 s) mas a aba continua aberta: entra de novo
    async function rejoinAfterRemoval() {
      if (rejoinInFlight || !activeRoomId || roomClosedPermanently) return;
      rejoinInFlight = true;
      const roomId = activeRoomId;
      try {
        const saved = loadWtSession(roomId);
        const profile = getSavedUserProfile();
        const apiRes = await safeApiJsonRequest(`/api/watch-together/rooms/${encodeURIComponent(roomId)}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: (saved && saved.name) || profile.name || 'Convidado',
            avatar: profile.avatar || '🍿',
            clientSessionId,
            inviteCode: myInviteCode
          })
        });
        if (activeRoomId !== roomId) return;
        if (apiRes.ok && apiRes.data && apiRes.data.ok) {
          myParticipantId = apiRes.data.participantId;
          myParticipantToken = apiRes.data.participantToken;
          saveWtSession(roomId, myParticipantId, myParticipantToken, (saved && saved.name) || profile.name, myInviteCode);
          if (apiRes.data.state) applyAuthoritativeRoomState(apiRes.data.state, { forceApply: true });
          // Reabre o WebSocket para vinculá-lo à nova participação
          if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN) {
            try {
              wtWebSocket.close();
            } catch (_) {}
          }
        } else if (apiRes.status === 410) {
          finalizeClosedRoomUi();
        }
      } finally {
        setTimeout(() => {
          rejoinInFlight = false;
        }, 4000);
      }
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
      if (hostSyncTimer) {
        clearInterval(hostSyncTimer);
        hostSyncTimer = null;
      }
      stopLiveSyncTimers();
      if (clockRecalTimer) {
        clearInterval(clockRecalTimer);
        clockRecalTimer = null;
      }
      if (readyBarrierTimer) {
        clearTimeout(readyBarrierTimer);
        readyBarrierTimer = null;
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
      clearPauseReinforceTimers();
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

    // Sala de live (aba Lives) x sala de vídeos (Assistir outros conteúdos): nunca se misturam
    function roomIsLive(state) {
      if (!state) return false;
      if (state.roomKind === 'live' || state.roomKind === 'video') return state.roomKind === 'live';
      const caps = state.media && state.media.capabilities;
      return Boolean((caps && caps.live) || (state.media && state.media.contentType === 'live'));
    }

    function roomSection(state) {
      return roomIsLive(state) ? 'lives' : 'default';
    }

    let changeBarLiveMode = null;
    function applyChangeBarMode(isLiveRoom) {
      if (changeBarLiveMode === isLiveRoom) return;
      changeBarLiveMode = isLiveRoom;
      if (changeVideoInput) {
        const ph = isLiveRoom ? changeVideoInput.dataset.livePlaceholder : changeVideoInput.dataset.videoPlaceholder;
        if (ph) changeVideoInput.setAttribute('placeholder', ph);
        changeVideoInput.setAttribute('aria-label', isLiveRoom ? 'Link da live' : 'Link de vídeo ou playlist');
      }
      if (changeVideoToggleBtn) {
        const spans = changeVideoToggleBtn.querySelectorAll('span');
        if (spans[0]) spans[0].textContent = isLiveRoom ? '📡' : '➕';
        if (spans[1]) spans[1].textContent = isLiveRoom ? 'Trocar de live' : 'Adicionar / Trocar';
        changeVideoToggleBtn.title = isLiveRoom ? 'Colocar outra live para todos agora' : 'Adicionar vídeo à fila ou trocar agora';
      }
      if (changeVideoError) changeVideoError.classList.add('hidden');
    }

    function destroyAdapter() {
      if (adapter) {
        adapter.destroy();
        adapter = null;
      }
      renderLiveQualityControls();
    }

    // ---- Qualidade da live (player próprio do Kick) ----
    const liveQualityWrap = document.getElementById('wtLiveQualityWrap');
    const liveQualityBtn = document.getElementById('wtLiveQualityBtn');
    const liveQualityMenu = document.getElementById('wtLiveQualityMenu');

    function setLiveQualityMenuOpen(open) {
      if (!liveQualityMenu) return;
      liveQualityMenu.classList.toggle('hidden', !open);
      if (liveQualityBtn) liveQualityBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    // ---- Qualidade do YouTube (vale no player próprio e no clássico) ----
    const ytQualityWrap = document.getElementById('wtYtQualityWrap');
    const ytQualityBtn = document.getElementById('wtYtQualityBtn');
    const ytQualityMenu = document.getElementById('wtYtQualityMenu');

    function setYtQualityMenuOpen(open) {
      if (!ytQualityMenu) return;
      ytQualityMenu.classList.toggle('hidden', !open);
      if (ytQualityBtn) ytQualityBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function renderYtQualityControls() {
      if (!ytQualityWrap) return;
      const levels =
        adapter && adapter.ready && adapter.provider === 'youtube' && typeof adapter.getQualityLevels === 'function'
          ? adapter.getQualityLevels()
          : [];
      const show = levels.length > 2;
      ytQualityWrap.classList.toggle('hidden', !show);
      if (!show) {
        setYtQualityMenuOpen(false);
        return;
      }
      const current = adapter.getQualityIndex();
      const active = adapter.getActiveQualityLabel();
      const chosen = levels.find((l) => l.index === current);
      let label = current < 0 || !chosen ? `Auto${active ? ` (${active})` : ''}` : chosen.label;
      // Mostra o que o YouTube está tocando de verdade quando é diferente do escolhido
      if (chosen && current > 0 && active && parseInt(active, 10) !== current) label += ` · tocando ${active}`;
      const lbl = ytQualityBtn && ytQualityBtn.querySelector('.wt-btn-label');
      if (lbl) lbl.textContent = ` ${label}`;
      if (!ytQualityMenu) return;
      ytQualityMenu.innerHTML = '';
      levels.forEach((level) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'wt-menu-item';
        item.setAttribute('role', 'menuitemradio');
        const selected = level.index === current || (level.index === -1 && current < 0);
        item.setAttribute('aria-checked', selected ? 'true' : 'false');
        item.textContent = `${selected ? '✓ ' : ''}${level.label}`;
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          if (adapter && adapter.provider === 'youtube') adapter.setQuality(level.index);
          setYtQualityMenuOpen(false);
          renderYtQualityControls();
        });
        ytQualityMenu.appendChild(item);
      });
    }

    if (ytQualityBtn) {
      ytQualityBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = ytQualityMenu ? ytQualityMenu.classList.contains('hidden') : false;
        renderYtQualityControls();
        setYtQualityMenuOpen(willOpen);
      });
      document.addEventListener('click', (e) => {
        if (ytQualityWrap && !ytQualityWrap.contains(e.target)) setYtQualityMenuOpen(false);
      });
    }

    // O YouTube guarda no navegador a última qualidade escolhida na engrenagem dele
    // (ou a preferência "Economia de dados" da conta). Essa escolha vence o tamanho do
    // player e nenhuma API do site consegue trocá-la. Se o vídeo continuar baixo depois
    // de tocar um tempo, avisa a pessoa como destravar (uma vez por página).
    let ytLowQualitySince = 0;
    let ytLowQualityWarned = false;
    function checkYtQualityStuck() {
      if (!ytQualityMenu || ytQualityMenu.classList.contains('hidden')) renderYtQualityControls();
      if (ytLowQualityWarned || !adapter || !adapter.ready || adapter.provider !== 'youtube') {
        ytLowQualitySince = 0;
        return;
      }
      if (adapter.capabilities && adapter.capabilities.live) return;
      const playing = adapter.getPlaybackState() === 'playing';
      const activeH = parseInt(adapter.getActiveQualityLabel(), 10) || 0;
      const chosenH = adapter.getQualityIndex();
      const expectedH = chosenH > 0 ? chosenH : 720;
      if (!playing || !activeH || activeH >= Math.min(expectedH, 720)) {
        ytLowQualitySince = 0;
        return;
      }
      if (!ytLowQualitySince) ytLowQualitySince = Date.now();
      if (Date.now() - ytLowQualitySince < 20000) return;
      ytLowQualityWarned = true;
      const how = adapter.customPlayerMode
        ? 'ligue o "Player clássico", clique na engrenagem do YouTube no canto do vídeo → Qualidade → 1080p (ou Automática) e depois volte ao player normal'
        : 'clique na engrenagem do YouTube no canto do vídeo → Qualidade → 1080p (ou Automática)';
      showOperationalToast(
        `O YouTube está mandando só ${activeH}p para você. Costuma ser uma qualidade baixa salva no YouTube deste navegador: ${how}. Só precisa fazer uma vez.`,
        { durationMs: 20000 }
      );
    }
    setInterval(checkYtQualityStuck, 5000);

    function renderLiveQualityControls() {
      renderYtQualityControls();
      if (!liveQualityWrap) return;
      const levels =
        adapter && adapter.ready && adapter.capabilities && adapter.capabilities.qualities && typeof adapter.getQualityLevels === 'function'
          ? adapter.getQualityLevels()
          : [];
      const show = levels.length > 2; // "Automática" + pelo menos duas qualidades
      liveQualityWrap.classList.toggle('hidden', !show);
      if (!show) {
        setLiveQualityMenuOpen(false);
        return;
      }
      const current = adapter.getQualityIndex();
      const active = typeof adapter.getActiveQualityLabel === 'function' ? adapter.getActiveQualityLabel() : '';
      const chosen = levels.find((l) => l.index === current);
      const label = current < 0 || !chosen ? `Auto${active ? ` (${active})` : ''}` : chosen.label;
      const lbl = liveQualityBtn && liveQualityBtn.querySelector('.wt-btn-label');
      if (lbl) lbl.textContent = ` Qualidade: ${label}`;
      if (!liveQualityMenu) return;
      liveQualityMenu.innerHTML = '';
      levels.forEach((level) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'wt-menu-item';
        item.setAttribute('role', 'menuitemradio');
        const selected = level.index === current || (level.index === -1 && current < 0);
        item.setAttribute('aria-checked', selected ? 'true' : 'false');
        item.textContent = `${selected ? '✓ ' : ''}${level.label}`;
        item.addEventListener('click', () => {
          if (adapter && typeof adapter.setQuality === 'function') adapter.setQuality(level.index);
          setLiveQualityMenuOpen(false);
          renderLiveQualityControls();
        });
        liveQualityMenu.appendChild(item);
      });
    }

    if (liveQualityBtn) {
      liveQualityBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = liveQualityMenu ? liveQualityMenu.classList.contains('hidden') : false;
        renderLiveQualityControls();
        setLiveQualityMenuOpen(willOpen);
      });
      document.addEventListener('click', (e) => {
        if (liveQualityWrap && !liveQualityWrap.contains(e.target)) setLiveQualityMenuOpen(false);
      });
    }

    function renderStageVisibility(stage) {
      // stage: 'entry' | 'guest' | 'room'
      if (entryStage) {
        entryStage.classList.remove('wt-collapsing');
        entryStage.classList.toggle('hidden', stage !== 'entry');
      }
      if (guestPrompt) guestPrompt.classList.toggle('hidden', stage !== 'guest');
      if (roomStage) roomStage.classList.toggle('hidden', stage !== 'room');
      // O botão "Voltar ao portal" acompanha a largura da coluna visível
      viewEl.setAttribute('data-wt-stage', stage);
    }

    let queueRenderKey = '';
    function renderSharedQueue(state, canCtrl) {
      const list = document.getElementById('wtQueueList');
      if (!list) return;
      const queue = state.queue || [];
      const key = JSON.stringify([
        state.roomId,
        state.queueVersion,
        state.currentQueueItemId,
        state.media?.videoId,
        state.media?.title,
        state.media?.author,
        state.media?.durationSec,
        state.sessionState,
        state.closed,
        canCtrl
      ]);
      if (key === queueRenderKey) return;
      queueRenderKey = key;
      const count = document.getElementById('wtQueueCountBadge');
      if (count) count.textContent = String(queue.length);
      for (const [id, disabled] of [
        ['wtQueueQuickInput', Boolean(state.closed)],
        ['wtQueueQuickAddBtn', Boolean(state.closed)],
        ['wtPlayNowBtn', !canCtrl]
      ]) {
        const control = document.getElementById(id);
        if (control) control.disabled = disabled;
      }
      const summary = document.getElementById('wtQueueNowNextSummary');
      const participantsById = new Map(
        Array.isArray(state.participants)
          ? state.participants.map((p) => [p.participantId, p.name])
          : []
      );
      const isGenericTitle = (t) => !t || t === 'Vídeo do YouTube' || t === 'YouTube';
      const titleFor = (media) => {
        if (!media) return '—';
        if (!isGenericTitle(media.title)) return media.title;
        if (media.videoId && oembedTitleCache.has(media.videoId)) return oembedTitleCache.get(media.videoId);
        return media.videoId || 'Vídeo do YouTube';
      };
      const thumbFor = (media) => {
        if (!media) return '';
        if (typeof media.thumbnailUrl === 'string' && /^https:\/\//.test(media.thumbnailUrl)) return media.thumbnailUrl;
        if (/^[A-Za-z0-9_-]{11}$/.test(media.videoId || '')) {
          return `https://i.ytimg.com/vi/${media.videoId}/hqdefault.jpg`;
        }
        return '';
      };
      const authorFor = (media) => {
        if (!media) return '';
        const a = String(media.author || '').trim();
        if (a && a !== 'Externo' && a !== 'YouTube') return a;
        if (media.videoId && oembedAuthorCache.has(media.videoId)) return oembedAuthorCache.get(media.videoId);
        return a && a !== 'Externo' ? a : String(media.providerLabel || '').trim();
      };
      const addedByLabel = (addedBy) => {
        if (!addedBy) return '';
        if (typeof addedBy === 'object' && addedBy.name) return `por ${String(addedBy.name).trim()}`;
        const raw = String(addedBy).trim();
        if (!raw) return '';
        if (participantsById.has(raw)) return `por ${participantsById.get(raw)}`;
        if (raw === state.hostId && state.hostName) return `por ${state.hostName}`;
        if (/^p_[A-Za-z0-9]+$/.test(raw)) return '';
        return `por ${raw}`;
      };
      // Enriquece títulos/canais genéricos de itens da fila via YouTube oEmbed oficial sem bloquear a UI
      for (const item of queue) {
        const vid = item?.media?.videoId;
        if (vid && /^[A-Za-z0-9_-]{11}$/.test(vid) && isGenericTitle(item.media.title) && !oembedTitleCache.has(vid)) {
          fetchOfficialYoutubeTitle(vid).then((resolvedTitle) => {
            if (resolvedTitle && roomState) {
              queueRenderKey = '';
              renderSharedQueue(roomState, iCanControl() && !roomState.closed);
            }
          });
        }
      }
      if (summary) {
        summary.replaceChildren();
        for (const line of [`Tocando: ${titleFor(state.media)}`, `Próximo: ${titleFor(queue[0]?.media)}`]) {
          const row = document.createElement('div');
          row.textContent = line;
          summary.append(row);
        }
      }
      list.replaceChildren();

      // Card de destaque do vídeo em reprodução atual
      if (state.media && (state.media.videoId || state.media.playlistId)) {
        const activeRow = document.createElement('div');
        activeRow.className = 'wt-queue-item active';
        activeRow.setAttribute('role', 'listitem');
        activeRow.dataset.queueCurrent = 'true';

        const activeThumbFrame = document.createElement('div');
        activeThumbFrame.className = 'wt-queue-thumb-wrap';
        const activeThumbUrl = thumbFor(state.media);
        if (activeThumbUrl) {
          const activeThumb = document.createElement('img');
          activeThumb.className = 'wt-queue-thumb';
          activeThumb.alt = '';
          activeThumb.loading = 'lazy';
          activeThumb.addEventListener('load', () => activeThumb.classList.add('loaded'), { once: true });
          activeThumb.addEventListener('error', () => activeThumb.classList.add('loaded'), { once: true });
          activeThumb.src = activeThumbUrl;
          if (activeThumb.complete) activeThumb.classList.add('loaded');
          activeThumbFrame.append(activeThumb);
        }
        const activeBadge = document.createElement('span');
        activeBadge.className = 'wt-queue-order';
        activeBadge.textContent = '▶';
        activeThumbFrame.append(activeBadge);
        const activeDurSec = Number(state.media.durationSec || state.playback?.durationSec) || 0;
        if (activeDurSec > 0) {
          const durEl = document.createElement('span');
          durEl.className = 'wt-queue-dur';
          durEl.textContent = formatSec(activeDurSec);
          activeThumbFrame.append(durEl);
        }

        const activeMeta = document.createElement('div');
        activeMeta.className = 'wt-queue-meta';
        const activeTitle = document.createElement('div');
        activeTitle.className = 'wt-queue-item-title';
        activeTitle.textContent = titleFor(state.media);
        activeTitle.title = activeTitle.textContent;
        const activeSub = document.createElement('div');
        activeSub.className = 'wt-queue-item-sub';
        activeSub.textContent = authorFor(state.media) || 'YouTube';
        activeSub.title = activeSub.textContent;
        const activeStatus = document.createElement('span');
        activeStatus.className = 'wt-queue-status-pill';
        activeStatus.textContent = state.sessionState === 'ENDED' ? 'Concluído' : 'Tocando agora';
        activeMeta.append(activeTitle, activeSub, activeStatus);

        const activeSpacer = document.createElement('div');
        activeSpacer.className = 'wt-queue-actions';
        activeRow.append(activeThumbFrame, activeMeta, activeSpacer);
        list.append(activeRow);
      }

      if (!queue.length) {
        const emptyHint = document.createElement('div');
        emptyHint.className = 'wt-playlist-queue-hint';
        emptyHint.textContent = 'Nenhum próximo vídeo na fila.';
        list.append(emptyHint);
        return;
      }

      for (const [index, item] of queue.entries()) {
        const isUnavailable = Boolean(item.unavailable || item.status === 'unavailable');
        const row = document.createElement('div');
        row.className = `wt-queue-item${isUnavailable ? ' unavailable' : ''}`;
        row.setAttribute('role', 'listitem');

        const thumbnailFrame = document.createElement('div');
        thumbnailFrame.className = 'wt-queue-thumb-wrap';
        const thumbUrl = thumbFor(item.media);
        if (thumbUrl) {
          const thumb = document.createElement('img');
          thumb.className = 'wt-queue-thumb';
          thumb.alt = '';
          thumb.loading = 'lazy';
          thumb.addEventListener('load', () => thumb.classList.add('loaded'), { once: true });
          thumb.addEventListener('error', () => thumb.classList.add('loaded'), { once: true });
          thumb.src = thumbUrl;
          if (thumb.complete) thumb.classList.add('loaded');
          thumbnailFrame.append(thumb);
        }
        const order = document.createElement('span');
        order.className = 'wt-queue-order';
        order.textContent = `#${index + 1}`;
        thumbnailFrame.append(order);
        const itemDurSec = Number(item.media?.durationSec) || 0;
        if (itemDurSec > 0) {
          const durEl = document.createElement('span');
          durEl.className = 'wt-queue-dur';
          durEl.textContent = formatSec(itemDurSec);
          thumbnailFrame.append(durEl);
        }

        const meta = document.createElement('div');
        meta.className = 'wt-queue-meta';
        const title = document.createElement('div');
        title.className = 'wt-queue-item-title';
        title.textContent = titleFor(item.media);
        title.title = title.textContent;
        const subParts = [authorFor(item.media), addedByLabel(item.addedBy)].filter(Boolean);
        const sub = document.createElement('div');
        sub.className = 'wt-queue-item-sub';
        sub.textContent = subParts.join(' • ') || 'YouTube';
        sub.title = sub.textContent;
        const statusPill = document.createElement('span');
        statusPill.className = 'wt-queue-status-pill';
        statusPill.textContent = isUnavailable ? 'Indisponível' : 'Na fila';
        if (isUnavailable && item.unavailableReason) {
          statusPill.title = String(item.unavailableReason);
        }
        meta.append(title, sub, statusPill);

        const actions = document.createElement('div');
        actions.className = 'wt-queue-actions';
        if (canCtrl) {
          for (const [label, action, toIndex] of [
            ['Subir', 'queue_reorder', index - 1], ['Descer', 'queue_reorder', index + 1], ['Remover', 'queue_remove']
          ]) {
            const button = document.createElement('button');
            button.className = 'wt-queue-mini-btn';
            button.type = 'button';
            button.textContent = label;
            button.disabled = toIndex === -1 || toIndex === queue.length;
            button.addEventListener('click', async () => {
              const result = await sendRoomCommand(action, { queueItemId: item.id, queueVersion: state.queueVersion, toIndex });
              showQueueStatus(result?.ok ? 'Fila atualizada.' : result?.error || 'Não foi possível atualizar a fila.', !result?.ok);
            });
            actions.append(button);
          }
        }
        row.append(thumbnailFrame, meta, actions);
        list.append(row);
      }
    }

    function showQueueStatus(message, error = false) {
      const status = document.getElementById('wtQueueQuickStatus');
      if (status) {
        status.textContent = message;
        status.classList.toggle('hidden', !message);
        status.classList.toggle('error', error);
      }
    }

    function renderRoomMetadataAndSocial(state) {
      if (!state) return;
      if (videoTitleEl) videoTitleEl.textContent = (state.media && state.media.title) || 'Vídeo em reprodução';
      if (videoAuthorEl) {
        const author = (state.media && state.media.author) || 'YouTube';
        videoAuthorEl.textContent = `${author} • Anfitrião: ${state.hostName || 'Anfitrião'}`;
      }
      if (providerTagEl) {
        providerTagEl.textContent = isCustomPlayerActiveForCurrentMedia(state)
          ? 'Player Cine Pompeia'
          : `${(state.media && state.media.providerLabel) || 'YouTube'} Oficial`;
      }
      if (ambientBackdrop && state.media && state.media.thumbnailUrl) {
        ambientBackdrop.style.backgroundImage = `url('${state.media.thumbnailUrl}')`;
      }
      if (roomCodeChip) roomCodeChip.textContent = state.roomId;
      const inviteUrl = getShareInviteUrl(state.roomId);
      if (shareUrlInput) shareUrlInput.value = inviteUrl;

      const mediaCaps = (state.media && state.media.capabilities) || (adapter && adapter.capabilities) || null;
      const syncSupported = !mediaCaps || mediaCaps.sync !== false;

      // Sala de live: esconde a linha do tempo/transporte e destaca a aba "Lives" no topo
      // (links de convite sempre usam /assistir-junto/ID)
      const isLiveRoom = roomIsLive(state);
      viewEl.classList.toggle('wt-live-room', isLiveRoom);
      applyChangeBarMode(isLiveRoom);
      // Entrou pelo convite de uma sala da outra aba: a tela passa a ser dessa aba
      if (entryMode !== (isLiveRoom ? 'lives' : 'default')) setEntryMode(isLiveRoom ? 'lives' : 'default');
      const isTwitchRoom = Boolean(state.media && state.media.provider === 'twitch');
      viewEl.classList.toggle('wt-twitch-room', isTwitchRoom);
      if (!isTwitchRoom) {
        setTwitchAccountPanelOpen(false);
      } else {
        syncTwitchPanelLink(state.media);
        maybeHintTwitchBenefits();
      }
      if (!viewEl.classList.contains('hidden')) {
        const navLives = document.getElementById('navLivesBtn');
        const navWt = document.getElementById('navWatchTogetherBtn');
        if (navLives) navLives.classList.toggle('active', isLiveRoom);
        if (navWt) navWt.classList.toggle('active', !isLiveRoom);
        // Só a seção atual aparece no topo (sala de live → Lives; vídeo → Outros conteúdos)
        document.body.classList.toggle('wt-section-lives', isLiveRoom);
      }

      if (limitationBanner) {
        if (mediaCaps && mediaCaps.limitationNote) {
          limitationBanner.textContent = `ℹ️ ${mediaCaps.limitationNote}`;
          limitationBanner.classList.remove('hidden');
        } else {
          limitationBanner.classList.add('hidden');
          limitationBanner.textContent = '';
        }
      }

      const canCtrl = iCanControl() && !state.closed;
      const isHost = iAmHost() && !state.closed;
      const isPlaying = Boolean(state.playback && state.playback.status === 'playing');
      const navAvail = getNavigationAvailability(state, canCtrl, syncSupported);

      if (playPauseBtn) {
        playPauseBtn.textContent = isPlaying ? '⏸ Pausar' : '▶ Reproduzir';
        playPauseBtn.disabled = !canCtrl || !syncSupported;
      }
      if (rewindBtn) rewindBtn.disabled = !canCtrl || !syncSupported;
      if (forwardBtn) forwardBtn.disabled = !canCtrl || !syncSupported;
      if (seekBar) seekBar.disabled = !canCtrl || !syncSupported;
      if (resyncBtn) resyncBtn.disabled = Boolean(state.closed) || !syncSupported;
      if (playlistPrevBtn) {
        playlistPrevBtn.classList.remove('hidden');
        playlistPrevBtn.disabled = !navAvail.hasPrev;
      }
      if (playlistNextBtn) {
        playlistNextBtn.classList.remove('hidden');
        playlistNextBtn.disabled = !navAvail.hasNext;
      }
      updateCustomPlayerUiState(state);

      if (changeVideoToggleBtn) changeVideoToggleBtn.classList.toggle('hidden', Boolean(state.closed));
      renderSharedQueue(state, canCtrl);
      if (controlModeBtn) {
        controlModeBtn.classList.toggle('hidden', !isHost);
        const ico = controlModeBtn.querySelector('.wt-btn-ico');
        const lbl = controlModeBtn.querySelector('.wt-btn-label');
        const isEveryone = state.controlMode === 'everyone';
        if (ico && lbl) {
          ico.textContent = isEveryone ? '🔓' : '👑';
          lbl.textContent = isEveryone ? ' Todos controlam' : ' Só anfitrião';
        } else {
          controlModeBtn.textContent = isEveryone ? '🔓 Todos controlam' : '👑 Só anfitrião';
        }
      }
      if (closeRoomBtn) closeRoomBtn.classList.toggle('hidden', !isHost);
      scheduleFsHudAutoHide();

      renderPlaylistUi(state, canCtrl, syncSupported);

      const rawParticipants = Array.isArray(state.participants) ? state.participants : [];
      const uniqueParticipantsMap = new Map();
      for (const p of rawParticipants) {
        if (!p || !p.participantId) continue;
        const prev = uniqueParticipantsMap.get(p.participantId);
        if (!prev || (prev.connectionState === 'reconnecting' && p.connectionState === 'connected')) {
          uniqueParticipantsMap.set(p.participantId, p);
        }
      }
      const uniqueParticipants = Array.from(uniqueParticipantsMap.values());

      if (participantsCountEl) {
        participantsCountEl.textContent = `${uniqueParticipants.length}/${state.maxParticipants || 20}`;
      }

      if (participantsListEl) {
        participantsListEl.innerHTML = uniqueParticipants
          .map((p) => {
            const isMe = p.participantId === myParticipantId;
            const hostTag = p.isHost ? '<span class="wt-host-badge">👑 Anfitrião</span>' : '';
            const dotClass = p.connectionState === 'reconnecting' ? 'wt-conn-dot reconnecting' : 'wt-conn-dot';
            return `
              <div class="wt-participant-item" data-participant-id="${escapeHtml(p.participantId)}">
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
        const userMessages = [];
        for (const m of state.messages) {
          if (!m) continue;
          if (m.type === 'system') {
            const msgKey = m.id || `${m.ts || 0}:${m.text || ''}`;
            if (!seenSystemMsgIds.has(msgKey)) {
              seenSystemMsgIds.add(msgKey);
              if (initializedSystemMessages && m.text) {
                showOperationalToast(m.text);
              }
            }
          } else {
            userMessages.push(m);
          }
        }
        initializedSystemMessages = true;

        const shouldScroll =
          userMessages.length !== lastRenderedMsgCount ||
          chatFeedEl.scrollHeight - chatFeedEl.scrollTop - chatFeedEl.clientHeight < 60;
        lastRenderedMsgCount = userMessages.length;
        if (userMessages.length === 0) {
          chatFeedEl.innerHTML = '<div class="wt-chat-empty-hint">Envie uma mensagem para conversar com a sala.</div>';
        } else {
          chatFeedEl.innerHTML = userMessages
            .map((m) => {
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
        }
        if (shouldScroll) {
          chatFeedEl.scrollTop = chatFeedEl.scrollHeight;
        }
      }

      if (state.closed) {
        finalizeClosedRoomUi();
      }
      updateDebugSnapshot();
    }

    async function fetchOfficialYoutubeTitle(videoId) {
      if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return '';
      if (oembedTitleCache.has(videoId)) return oembedTitleCache.get(videoId) || '';
      if (oembedInFlight.has(videoId)) return '';
      oembedInFlight.add(videoId);
      try {
        const canonical = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
        const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`;
        const apiRes = await safeApiJsonRequest(url, { method: 'GET', timeoutMs: 5000 });
        if (apiRes.ok && apiRes.data) {
          const title = String(apiRes.data.title || '').trim().slice(0, 180);
          const author = String(apiRes.data.author_name || '').trim().slice(0, 120);
          if (author) oembedAuthorCache.set(videoId, author);
          if (title) {
            oembedTitleCache.set(videoId, title);
            return title;
          }
        }
      } catch (_) {
      } finally {
        oembedInFlight.delete(videoId);
      }
      return '';
    }

    async function syncPlaylistMetadataFromAdapter() {
      if (!adapter || !adapter.ready || !roomState || roomState.closed || roomClosedPermanently) return;
      if (!roomState.media || roomState.media.mediaKind !== 'PLAYLIST') return;
      if (typeof adapter.getPlaylist !== 'function') return;

      const videoIds = adapter.getPlaylist();
      const vData = typeof adapter.getVideoData === 'function' ? adapter.getVideoData() : { videoId: '', title: '' };
      if (vData.videoId && vData.title) {
        oembedTitleCache.set(vData.videoId, vData.title);
      }

      const curIdx = Number(roomState.media.playlistIndex) || 0;
      // Busca títulos oficiais via oEmbed para o vídeo atual e os próximos 4 da fila sem inventar metadados
      if (Array.isArray(videoIds) && videoIds.length > 0) {
        const toEnrich = [];
        for (let i = Math.max(0, curIdx - 1); i < Math.min(videoIds.length, curIdx + 5); i++) {
          const vid = videoIds[i];
          if (vid && !oembedTitleCache.has(vid)) {
            toEnrich.push(fetchOfficialYoutubeTitle(vid));
          }
        }
        if (toEnrich.length > 0) {
          await Promise.allSettled(toEnrich);
        }
      }

      if (!roomState || roomState.closed || !roomState.media || roomState.media.mediaKind !== 'PLAYLIST') return;

      const items = Array.isArray(videoIds)
        ? videoIds.slice(0, 200).map((vid, idx) => ({
            index: idx,
            videoId: vid,
            title: oembedTitleCache.get(vid) || ''
          }))
        : [];

      const activeVid = (vData && vData.videoId) || (videoIds && videoIds[curIdx]) || roomState.media.videoId;
      const activeTitle =
        (vData && vData.title) ||
        (activeVid && oembedTitleCache.get(activeVid)) ||
        roomState.media.title ||
        '';

      // Atualiza UI local imediatamente e se este cliente controla a sala, sincroniza no servidor
      if (items.length > 0) {
        roomState.media.playlistTotalItems = items.length;
        roomState.media.playlistItems = items;
      }
      if (activeVid && /^[A-Za-z0-9_-]{11}$/.test(activeVid)) {
        roomState.media.videoId = activeVid;
      }
      if (activeTitle) {
        roomState.media.title = activeTitle;
      }
      renderRoomMetadataAndSocial(roomState);

      if (iCanControl() && (items.length > 0 || activeTitle)) {
        await sendRoomCommand('playlist_metadata', {
          playlistItems: items,
          playlistTotalItems: items.length,
          videoId: activeVid,
          title: activeTitle,
          durationSec: adapter.getDuration()
        });
      }
    }

    async function selectPlaylistItem(targetIndex, reason = 'manual_select') {
      if (!iCanControl() || !roomState || roomState.closed || !roomState.media) return;
      if (roomState.media.mediaKind !== 'PLAYLIST') return;

      const items = Array.isArray(roomState.media.playlistItems) ? roomState.media.playlistItems : [];
      const total = Number(roomState.media.playlistTotalItems) || items.length || 0;
      const idx = Math.max(0, Math.floor(Number(targetIndex) || 0));
      if (total > 0 && idx >= total) return;

      const targetItem = items[idx] || null;
      const targetVid = (targetItem && targetItem.videoId) || '';
      let targetTitle = (targetItem && targetItem.title) || (targetVid && oembedTitleCache.get(targetVid)) || '';

      if (adapter && adapter.ready && typeof adapter.playVideoAt === 'function') {
        setRemoteGuard(1800);
        adapter.playVideoAt(idx);
      }

      if (targetVid && !targetTitle) {
        targetTitle = await fetchOfficialYoutubeTitle(targetVid);
      }

      await sendRoomCommand('playlist_item_change', {
        playlistIndex: idx,
        videoId: targetVid,
        title: targetTitle,
        reason,
        explicitUserAction: true
      });
    }

    function renderPlaylistUi(state, canCtrl, syncSupported) {
      const media = state && state.media;
      const isPlaylist = isPlaylistMedia(state);

      if (playlistPanel) playlistPanel.classList.toggle('hidden', !isPlaylist);

      if (!isPlaylist || !media) return;

      const curIdx = Math.max(0, Math.floor(Number(media.playlistIndex) || 0));
      const items = Array.isArray(media.playlistItems) ? media.playlistItems : [];
      const total = Math.max(items.length, Math.max(0, Math.floor(Number(media.playlistTotalItems) || 0)));

      if (playlistHeading) {
        playlistHeading.textContent = media.playlistTitle
          ? `Playlist: ${media.playlistTitle}`
          : `Playlist do YouTube (${media.playlistId})`;
      }

      if (playlistCounter) {
        if (state.sessionState === 'ENDED' || (state.playback && state.playback.ended)) {
          playlistCounter.textContent = total > 0 ? `Concluída: ${total} de ${total}` : 'Playlist concluída';
        } else if (total > 0) {
          playlistCounter.textContent = `Reproduzindo: ${Math.min(curIdx + 1, total)} de ${total}`;
        } else {
          playlistCounter.textContent = `Reproduzindo: Item ${curIdx + 1}`;
        }
      }

      const curItem = items[curIdx] || null;
      const curVid = (curItem && curItem.videoId) || media.videoId || '';
      const curTitle =
        (curItem && curItem.title) ||
        (curVid && oembedTitleCache.get(curVid)) ||
        media.title ||
        `Item ${curIdx + 1}`;

      if (playlistCurrentTitle) {
        playlistCurrentTitle.textContent = `${curIdx + 1}. ${curTitle}`;
      }

      if (playlistNextTitle) {
        if (total > 0 && curIdx + 1 >= total) {
          playlistNextTitle.textContent = 'Último item da playlist • Encerra ao terminar';
        } else {
          const nextItem = items[curIdx + 1] || null;
          const nextVid = (nextItem && nextItem.videoId) || '';
          const nextTitle =
            (nextItem && nextItem.title) ||
            (nextVid && oembedTitleCache.get(nextVid)) ||
            (nextVid ? `Item ${curIdx + 2} (${nextVid})` : `Item ${curIdx + 2}`);
          playlistNextTitle.textContent = `Próximo: ${nextTitle}`;
        }
      }

      if (playlistPrevBtn) {
        playlistPrevBtn.disabled = !canCtrl || !syncSupported || curIdx <= 0;
      }
      if (playlistNextBtn) {
        const hasQueueFallback = Array.isArray(state.queue) && state.queue.length > 0;
        playlistNextBtn.disabled = !canCtrl || !syncSupported || (!hasQueueFallback && total > 0 && curIdx >= total - 1);
      }
      if (playlistQueueHint) {
        playlistQueueHint.textContent =
          total > 0
            ? `${total} vídeos na sequência • Avanço automático até o último item`
            : 'Sincronizando itens da playlist oficial do YouTube...';
      }

      if (playlistQueueList) {
        if (items.length === 0) {
          playlistQueueList.innerHTML = `<span class="wt-playlist-queue-hint">Aguardando lista oficial de vídeos do player...</span>`;
        } else {
          playlistQueueList.innerHTML = items
            .map((it, idx) => {
              const activeClass = idx === curIdx ? ' active' : '';
              const title = it.title || oembedTitleCache.get(it.videoId) || `Vídeo ${idx + 1} (${it.videoId})`;
              const disabledAttr = canCtrl ? '' : ' disabled';
              return `
                <button
                  type="button"
                  class="wt-playlist-item-chip${activeClass}"
                  data-playlist-index="${idx}"
                  title="${escapeHtml(`${idx + 1}. ${title}`)}"
                  role="listitem"
                  ${disabledAttr}
                >
                  <span class="wt-playlist-item-num">#${idx + 1}</span>
                  <span class="wt-playlist-item-label">${escapeHtml(title)}</span>
                </button>
              `;
            })
            .join('');
        }
      }
    }

    function finalizeClosedRoomUi() {
      roomClosedPermanently = true;
      sessionState = 'CLOSED';
      stopAllTransportsAndTimers();
      clearWtSession();
      if (adapter && adapter.ready) {
        try {
          adapter.pause();
        } catch (_) {}
      }
      // Descarrega o player: em lives (Twitch/Kick/YouTube ao vivo) pause() não existe e o áudio
      // continuava tocando atrás da tela "Sessão encerrada".
      destroyAdapter();
      setSyncBadge('error', 'Sessão encerrada');
      if (closeRoomBtn) closeRoomBtn.classList.add('hidden');
      if (playPauseBtn) playPauseBtn.disabled = true;
      if (rewindBtn) rewindBtn.disabled = true;
      if (forwardBtn) forwardBtn.disabled = true;
      if (seekBar) seekBar.disabled = true;
      showPlayerError(
        'Sessão encerrada pelo anfitrião',
        'Esta sala compartilhada foi finalizada e o convite foi invalidado. Clique abaixo para voltar e iniciar outra sessão.'
      );
      updateDebugSnapshot();
    }

    async function applyAuthoritativeRoomState(state, { forceApply = false } = {}) {
      if (!state || !state.roomId) return;
      if (roomClosedPermanently && !state.closed) return;

      // O horário que vem junto do estado não desconta o tempo de viagem da mensagem. Só serve enquanto
      // ainda não houve medição por ping; depois disso ele puxaria o relógio para trás de quem tem internet lenta.
      if (state.serverNowMs && !hasCalibratedWtClock) {
        const sampleOffset = Number(state.serverNowMs) - Date.now();
        serverClockOffsetMs =
          serverClockOffsetMs === 0 ? sampleOffset : serverClockOffsetMs * 0.7 + sampleOffset * 0.3;
      }

      // Garantia estrita de ordenação: nunca re-aplica versão igual ou obsoleta (evita sobrescrever PAUSED!)
      const isStrictlyNewer = (state.version || 0) > lastAppliedVersion;
      if (!forceApply && !isStrictlyNewer && !state.closed) {
        return;
      }

      // Proteção contra pacote 'playing' em voo chegando logo após o anfitrião clicar em Pausar
      if (
        !state.closed &&
        Date.now() < pendingLocalPauseUntil &&
        state.playback &&
        state.playback.status === 'playing' &&
        !isStrictlyNewer
      ) {
        return;
      }

      const switchedQueueItem = Boolean(roomState && state.currentQueueItemId &&
        roomState.currentQueueItemId !== state.currentQueueItemId);
      const prevMediaId = roomState && roomState.media ? roomState.media.videoId : '';
      const prevProvider = roomState && roomState.media ? roomState.media.provider : '';
      const prevMediaKind = roomState && roomState.media ? roomState.media.mediaKind || 'VIDEO' : 'VIDEO';
      const prevPlaylistId = roomState && roomState.media ? roomState.media.playlistId || '' : '';
      const prevPlaylistIndex = roomState && roomState.media ? Number(roomState.media.playlistIndex) || 0 : 0;

      const nextMediaKind = state.media ? state.media.mediaKind || 'VIDEO' : 'VIDEO';
      const nextPlaylistId = state.media ? state.media.playlistId || '' : '';
      const nextPlaylistIndex = state.media ? Number(state.media.playlistIndex) || 0 : 0;

      const isSamePlaylist =
        Boolean(adapter && adapter.ready) &&
        prevMediaKind === 'PLAYLIST' &&
        nextMediaKind === 'PLAYLIST' &&
        Boolean(nextPlaylistId && prevPlaylistId === nextPlaylistId);

      const nextCanonicalVideoId = state.media && state.media.videoId ? String(state.media.videoId).trim() : '';
      const hasCanonical11CharVideo = /^[A-Za-z0-9_-]{11}$/.test(nextCanonicalVideoId);
      const adapterVideoMismatch = Boolean(
        adapter &&
        adapter.ready &&
        hasCanonical11CharVideo &&
        adapter.currentVideoId &&
        adapter.currentVideoId !== nextCanonicalVideoId
      );

      const mediaChanged =
        !adapter ||
        switchedQueueItem ||
        adapterVideoMismatch ||
        prevProvider !== (state.media && state.media.provider) ||
        prevMediaKind !== nextMediaKind ||
        (nextMediaKind === 'PLAYLIST'
          ? prevPlaylistId !== nextPlaylistId || (hasCanonical11CharVideo && nextCanonicalVideoId !== prevMediaId)
          : state.media && state.media.videoId !== prevMediaId);

      const playlistTrackChanged =
        isSamePlaylist &&
        (nextPlaylistIndex !== prevPlaylistIndex ||
          (typeof adapter.getPlaylistIndex === 'function' &&
            adapter.getPlaylistIndex() >= 0 &&
            adapter.getPlaylistIndex() !== nextPlaylistIndex));

      const playbackChanged =
        forceApply ||
        !roomState ||
        (state.lastPlaybackVersion !== undefined && state.lastPlaybackVersion !== roomState?.lastPlaybackVersion) ||
        playlistTrackChanged ||
        (roomState.playback &&
          state.playback &&
          (roomState.playback.status !== state.playback.status ||
            roomState.playback.serverTimestampMs !== state.playback.serverTimestampMs));

      if (playbackChanged) nativeSeekPendingUntil = 0;
      lastAppliedVersion = Math.max(lastAppliedVersion, state.version || 0);
      roomState = state;

      if (state.closed) {
        sessionState = 'CLOSED';
        stopLiveSyncTimers();
        renderRoomMetadataAndSocial(state);
        renderLiveSyncControls(state);
        return;
      }

      if (state.sessionState === 'ENDED' || (state.playback && state.playback.ended)) {
        sessionState = 'ENDED';
        pendingLocalPauseUntil = 0;
      } else if (state.playback && state.playback.status === 'paused') {
        sessionState = 'PAUSED';
        pendingLocalPauseUntil = 0;
      } else if (state.playback && state.playback.status === 'playing') {
        sessionState = 'PLAYING';
      } else {
        sessionState = state.sessionState || 'READY';
      }

      renderRoomMetadataAndSocial(state);
      if (mediaChanged) stopLiveSyncTimers();
      handleLiveSyncState(state);

      const expectedSec = computeServerExpectedSec(state.playback);

      if (mediaChanged && state.media) {
        const loadId = ++mediaLoadSeq;
        recoveryAttempts = 0;
        setPlayerUiState('loading');
        showPlayerError(null);
        if (unmuteSyncBtn) unmuteSyncBtn.classList.add('hidden');
        setRemoteGuard(2200);
        showPlayerLoading(true, 'Carregando vídeo...');
        armPlayerRecoveryTimeout(loadId);

        // Preserva volume e preferência de mudo antes de trocar ou remontar o player
        if (adapter && adapter.ready) {
          if (typeof adapter.getVolume === 'function') {
            const vol = adapter.getVolume();
            if (vol !== null) savedPlayerVolume = vol;
          }
          if (typeof adapter.isMuted === 'function') {
            savedPlayerMuted = Boolean(adapter.isMuted());
          }
        }

        if (state.media.provider === 'youtube' && prevProvider !== 'youtube') {
          savedPlayerVolume = YOUTUBE_DEFAULT_VOLUME;
          savedPlayerMuted = false;
        }

        // Reutiliza o iframe YouTube pronto na troca de vídeo/fila (preserva Fullscreen e evita tela preta!)
        const desiredCustomMode = isCustomPlayerActiveForCurrentMedia(state);
        if (
          adapter &&
          adapter.ready &&
          prevProvider === 'youtube' &&
          state.media.provider === 'youtube' &&
          prevMediaKind === 'VIDEO' &&
          nextMediaKind === 'VIDEO' &&
          Boolean(adapter.customPlayerMode) === desiredCustomMode
        ) {
          try {
            const shouldPlay = Boolean(state.playback && state.playback.status === 'playing');
            sessionState = shouldPlay ? 'PLAYING' : 'PAUSED';
            if (!shouldPlay) {
              enforcePausedUntil = Date.now() + 2600;
            }
            await adapter.load(state.media, {
              startSeconds: expectedSec,
              autoplay: shouldPlay,
              customPlayerMode: desiredCustomMode,
              forceSeek: Boolean(switchedQueueItem || state.lastPlaybackAction === 'prev')
            });
            if (loadId !== mediaLoadSeq) return;
            if (shouldPlay) {
              attemptSynchronizedPlay();
            } else {
              schedulePauseEnforcement(2600);
              showPlayerLoading(false);
            }
            updateDebugSnapshot();
            return;
          } catch (_) {
            // Se falhar o fast-path, recria o adaptador completo abaixo
          }
        }

        if (loadId !== mediaLoadSeq) return;
        destroyAdapter();
        sessionState = 'INITIALIZING';
        try {
          adapter = createProviderAdapter(state.media.provider, playerMount, {
            onQualitiesChange: () => renderLiveQualityControls(),
            onModeChange: () => renderLiveQualityControls(),
            onAutoplayBlocked: () => {
              if (roomClosedPermanently || roomState?.closed) return;
              if (adapter?.capabilities?.live || roomState?.playback?.status === 'playing') {
                unmuteSyncBtn?.classList.remove('hidden');
              }
            },
            onAutoplayMuted: () => {
              if (unmuteSyncBtn) unmuteSyncBtn.classList.remove('hidden');
            },
            onReady: () => {
              if (loadId !== mediaLoadSeq) return;
              showPlayerLoading(false);
              renderLiveQualityControls();
              if (adapter.provider !== 'youtube' && savedPlayerVolume !== null && typeof adapter.setVolume === 'function') {
                adapter.setVolume(savedPlayerVolume);
              }
              if (adapter.provider !== 'youtube' && savedPlayerMuted && typeof adapter.mute === 'function') {
                adapter.mute();
              }
              syncCustomVolumeUi();
              if (roomClosedPermanently || (roomState && roomState.closed)) {
                if (adapter) adapter.pause();
                return;
              }
              const target = computeServerExpectedSec(roomState && roomState.playback);
              const shouldPlay = Boolean(roomState && roomState.playback && roomState.playback.status === 'playing');
              const isPl = Boolean(roomState && roomState.media && roomState.media.mediaKind === 'PLAYLIST');
              const targetIdx = isPl ? Math.max(0, Math.floor(Number(roomState.media.playlistIndex) || 0)) : 0;

              sessionState = shouldPlay ? 'PLAYING' : 'PAUSED';
              setRemoteGuard(1800);

              if (isPl && targetIdx > 0 && typeof adapter.getPlaylistIndex === 'function') {
                const liveIdx = adapter.getPlaylistIndex();
                if (liveIdx >= 0 && liveIdx !== targetIdx && typeof adapter.playVideoAt === 'function') {
                  adapter.playVideoAt(targetIdx);
                }
              }

              if (adapter.capabilities && adapter.capabilities.live) {
                // Live: entra direto no ponto ao vivo, sem depender de Play/Pause da sala
                sessionState = 'PLAYING';
                startLivePlayback();
                updateDebugSnapshot();
                return;
              }

              if (shouldPlay) {
                if (target > 1) adapter.seek(target);
                attemptSynchronizedPlay();
              } else {
                // Em estado PAUSED, nunca deixa seekTo() do YouTube disparar reprodução automática!
                enforcePausedUntil = Date.now() + 2600;
                if (target > 1) adapter.seek(target);
                schedulePauseEnforcement(2600);
              }

              if (isPl) {
                setTimeout(() => syncPlaylistMetadataFromAdapter(), 400);
                setTimeout(() => syncPlaylistMetadataFromAdapter(), 1500);
              }
              updateDebugSnapshot();
            },
            onPlaylistTrackChange: (trackInfo) => {
              if (!roomState || roomState.closed || roomClosedPermanently) return;
              if (!roomState.media || roomState.media.mediaKind !== 'PLAYLIST') return;

              syncPlaylistMetadataFromAdapter();

              // Se a sala estiver PAUSED, o sistema de sincronização não pode reiniciar a reprodução sozinho
              if (roomState.playback && roomState.playback.status === 'paused' && !isUnderRemoteGuard()) {
                schedulePauseEnforcement(2200);
                return;
              }

              if (isUnderRemoteGuard()) return;

              if (
                iCanControl() &&
                trackInfo &&
                Number.isFinite(trackInfo.playlistIndex) &&
                trackInfo.playlistIndex >= 0 &&
                trackInfo.playlistIndex !== Number(roomState.media.playlistIndex)
              ) {
                sendRoomCommand('playlist_item_change', {
                  playlistIndex: trackInfo.playlistIndex,
                  videoId: trackInfo.videoId || '',
                  title: trackInfo.title || '',
                  durationSec: adapter ? adapter.getDuration() : 0,
                  reason: 'auto_advance'
                });
              }
              updateDebugSnapshot();
            },
            onStateChange: (nextState) => {
              handleLocalPlayerStateChange(nextState);
              updateDebugSnapshot();
            },
            onError: (code, message) => {
              if (roomState?.currentQueueItemId !== state.currentQueueItemId) return;
              if (roomState?.media?.provider === 'youtube' && roomState?.media?.mediaKind !== 'PLAYLIST' &&
                  roomState?.currentQueueItemId && iCanControl() && [2, 100, 101, 150].includes(code)) {
                sendRoomCommand('playback_failed', { errorCode: code }).catch(() => {});
              }
              if (roomState && roomState.media && roomState.media.mediaKind === 'PLAYLIST') {
                const pl = adapter && typeof adapter.getPlaylist === 'function' ? adapter.getPlaylist() : [];
                const total = Number(roomState.media.playlistTotalItems) || pl.length || 0;
                const curIdx = Number(roomState.media.playlistIndex) || 0;

                if (total > 0 && curIdx + 1 < total) {
                  if (limitationBanner) {
                    limitationBanner.textContent = `⚠️ O item #${curIdx + 1} da playlist está indisponível (${message}). Avançando para o item #${curIdx + 2}...`;
                    limitationBanner.classList.remove('hidden');
                  }
                  if (iCanControl()) {
                    const nextVid = pl[curIdx + 1] || '';
                    if (adapter && typeof adapter.playVideoAt === 'function') {
                      setRemoteGuard(1800);
                      adapter.playVideoAt(curIdx + 1);
                    }
                    sendRoomCommand('playlist_item_change', {
                      playlistIndex: curIdx + 1,
                      videoId: nextVid,
                      reason: 'skip_unavailable',
                      unavailableIndex: curIdx,
                      unavailableReason: message,
                      explicitUserAction: true
                    });
                  }
                  return;
                }
              }
              showPlayerError('Conteúdo indisponível para incorporação', message);
              setSyncBadge('error', 'Erro no vídeo');
            }
          });
          await adapter.load(state.media, {
            startSeconds: expectedSec,
            playlistIndex: nextPlaylistIndex,
            volume: savedPlayerVolume,
            muted: savedPlayerMuted,
            autoplay: state.playback && state.playback.status === 'playing',
            customPlayerMode: isCustomPlayerActiveForCurrentMedia(state)
          });
        } catch (err) {
          showPlayerError('Erro ao carregar player oficial', err.message || 'Falha ao inicializar reprodução.');
        }
        return;
      }

      if (playlistTrackChanged && adapter && adapter.ready && typeof adapter.playVideoAt === 'function') {
        setRemoteGuard(1800);
        adapter.playVideoAt(nextPlaylistIndex);
        setTimeout(() => syncPlaylistMetadataFromAdapter(), 450);
      }

      if (playbackChanged && adapter && adapter.ready) {
        applyPlaybackSnapshotToAdapter(state.playback, forceApply || state.lastPlaybackAction === 'seek');
      }
    }

    // ============================================================================
    // SINCRONIA DE LIVES (Twitch / Kick / YouTube ao vivo)
    // "Sincronizar live": o servidor marca um instante (applyAtMs) e todos ajustam o player juntos.
    // Tempo real acompanha o relógio do anfitrião (YouTube/Kick HLS) ou o atraso local
    // da Twitch. Sem relógio, a recarga coletiva fica a cargo do botão manual.
    const LIVE_AUTO_TICK_MS = 2000;
    const LIVE_AUTO_DRIFT_SEC = 1.5;
    const LIVE_AUTO_SEEK_COOLDOWN_MS = 5000;
    const LIVE_HOST_ANCHOR_MS = 3000;
    const LIVE_SYNC_STALE_MS = 5000;
    let liveSyncRoomId = '';
    let lastLiveSyncSeq = null;
    let liveSyncApplyTimer = null;
    let liveAutoTimer = null;
    let liveClockLeader = false;
    let liveClockLock = null;
    let liveDriftDirection = 0;
    let liveNoticeTimer = null;
    let liveLastAutoSeekAt = 0;
    let liveLastHostAnchorAt = 0;

    function isLiveState(state) {
      const media = state && state.media;
      if (!media) return false;
      return Boolean((media.capabilities && media.capabilities.live) || media.contentType === 'live');
    }

    function estimatedServerNowMs() {
      return Date.now() + serverClockOffsetMs;
    }

    function liveAnchorTargetSec(ls) {
      if (!ls || typeof ls.anchorSec !== 'number') return null;
      const nowMs = estimatedServerNowMs();
      const ref = Number(ls.anchorServerMs) || nowMs;
      return ls.anchorSec + Math.max(0, nowMs - ref) / 1000;
    }

    // Player com relógio da live: YouTube ao vivo (segundos da transmissão) ou player próprio do Kick
    // (horário absoluto do quadro exibido). Esses alinham ao segundo pela posição do anfitrião.
    function hasLiveClock(a = adapter) {
      if (!a || !a.capabilities || !a.capabilities.live) return false;
      return a.provider === 'youtube' || Boolean(a.capabilities.liveClock);
    }

    function readMyLiveTime() {
      if (!adapter || !adapter.ready || !hasLiveClock()) return undefined;
      const t = adapter.getCurrentTime();
      return t > 0 ? Number(t.toFixed(3)) : undefined;
    }

    // ============================================================================
    // BENEFÍCIOS DA TWITCH (Turbo / sub): a Twitch não libera OAuth externo no player
    // incorporado; aqui exibimos o link direto para a live na Twitch e dicas por navegador.
    // ============================================================================

    function detectBrowserFamily() {
      const ua = navigator.userAgent || '';
      if (navigator.brave) return 'brave';
      if (/firefox|fxios/i.test(ua)) return 'firefox';
      if (/edg\//i.test(ua)) return 'edge';
      if (/opr\/|opera/i.test(ua)) return 'opera';
      if (/safari/i.test(ua) && !/chrome|chromium|crios|android/i.test(ua)) return 'safari';
      return 'chrome';
    }

    function twitchBrowserTipText(family) {
      switch (family) {
        case 'safari':
          return 'Safari: ele isola os cookies de sites incorporados (Ajustes › Safari › “Impedir rastreamento entre sites”). Se o player incorporado ainda mostrar anúncio mesmo com Turbo, use “Abrir esta live direto na Twitch”.';
        case 'firefox':
          return 'Firefox: 1) clique no escudo (🛡️) à esquerda do endereço de cine-pomp.vercel.app e desative a “Proteção aprimorada contra rastreamento” só para este site (e pause uBlock/ad-blockers aqui); 2) clique em “Recarregar meu player”. Se a própria Twitch ainda limitar o player incorporado, use “Abrir esta live direto na Twitch” para garantir seu Turbo.';
        case 'brave':
          return 'Brave: o Shields bloqueia os cookies da Twitch no player incorporado. Clique no leão ao lado do endereço, desative o Shields só para o Cine Pompeia e clique em “Recarregar meu player” — ou abra a live direto na Twitch.';
        case 'edge':
          return 'Edge: permita cookies de terceiros para [*.]twitch.tv em Configurações › Cookies e pause extensões de ad-block neste site; depois clique em “Recarregar meu player” — ou abra a live direto na Twitch.';
        default:
          return 'Chrome: em Configurações › Privacidade › Cookies de terceiros, adicione [*.]twitch.tv como permitido, pause extensões de ad-block neste site e clique em “Recarregar meu player” — ou abra a live direto na Twitch.';
      }
    }

    function twitchDirectUrl(media) {
      if (!media || media.provider !== 'twitch') return 'https://www.twitch.tv/';
      if (typeof media.canonicalUrl === 'string' && /^https:\/\/(www\.|clips\.)?twitch\.tv\//i.test(media.canonicalUrl)) {
        return media.canonicalUrl;
      }
      const id = encodeURIComponent(String(media.videoId || '').trim());
      if (!id) return 'https://www.twitch.tv/';
      if (media.contentType === 'vod') return `https://www.twitch.tv/videos/${id}`;
      if (media.contentType === 'clip') return `https://clips.twitch.tv/${id}`;
      return `https://www.twitch.tv/${id}`;
    }

    function syncTwitchPanelLink(media) {
      if (!twitchLoginLink) return;
      twitchLoginLink.href = twitchDirectUrl(media);
    }

    function setTwitchAccountPanelOpen(open) {
      if (!twitchAccountPanel) return;
      twitchAccountPanel.classList.toggle('hidden', !open);
      if (twitchAccountBtn) twitchAccountBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        if (roomState && roomState.media) syncTwitchPanelLink(roomState.media);
        if (twitchBrowserTip && !twitchBrowserTip.textContent) {
          twitchBrowserTip.textContent = twitchBrowserTipText(detectBrowserFamily());
        }
        try { twitchAccountPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
      }
    }

    function reloadMyTwitchPlayer() {
      // Recarrega só o player desta pessoa (não mexe na sala). Volta ao ponto ao vivo.
      if (!adapter || adapter.provider !== 'twitch' || typeof adapter.resyncLive !== 'function') return false;
      return adapter.resyncLive();
    }

    function maybeHintTwitchBenefits() {
      let seen = false;
      try { seen = localStorage.getItem('wt_twitch_benefits_hint_v1') === '1'; } catch (_) {}
      if (seen) return;
      try { localStorage.setItem('wt_twitch_benefits_hint_v1', '1'); } catch (_) {}
      setTimeout(() => showLiveSyncNotice('💜 Tem Turbo ou sub? Veja dicas ou abra a live em “Minha Twitch”.', 6000), 2500);
    }

    if (twitchAccountBtn) {
      twitchAccountBtn.addEventListener('click', async () => {
        const willOpen = twitchAccountPanel ? twitchAccountPanel.classList.contains('hidden') : false;
        if (willOpen && isFullscreenActive()) {
          // Sai da tela cheia antes de abrir o painel fora do player, evitando qualquer corte no vídeo.
          await exitAnyFullscreen().catch(() => {});
        }
        setTwitchAccountPanelOpen(willOpen);
      });
    }
    if (twitchAccountCloseBtn) twitchAccountCloseBtn.addEventListener('click', () => setTwitchAccountPanelOpen(false));
    if (twitchReloadBtn) {
      twitchReloadBtn.addEventListener('click', () => {
        setTwitchAccountPanelOpen(false);
        if (reloadMyTwitchPlayer()) showLiveSyncNotice('💜 Player da Twitch recarregado', 3200);
      });
    }

    function showLiveSyncNotice(text, ms = 3500) {
      if (!liveSyncNotice) return;
      liveSyncNotice.textContent = text;
      liveSyncNotice.classList.remove('hidden');
      if (liveNoticeTimer) clearTimeout(liveNoticeTimer);
      liveNoticeTimer = setTimeout(() => {
        liveNoticeTimer = null;
        liveSyncNotice.classList.add('hidden');
      }, ms);
    }

    function stopLiveSyncTimers() {
      if (liveSyncApplyTimer) {
        clearTimeout(liveSyncApplyTimer);
        liveSyncApplyTimer = null;
      }
      if (liveAutoTimer) {
        clearInterval(liveAutoTimer);
        liveAutoTimer = null;
      }
      releaseLiveClock();
      liveLag = null;
      liveLastAutoSeekAt = 0;
      liveLastHostAnchorAt = 0;
      lastLiveSyncSeq = null;
    }

    function renderLiveSyncControls(state) {
      const live = isLiveState(state) && !(state && state.closed);
      const ls = (state && state.liveSync) || {};
      const canCtrl = live && iCanControl();
      if (liveSyncBtn) {
        liveSyncBtn.classList.toggle('hidden', !canCtrl);
        liveSyncBtn.disabled = !canCtrl;
      }
      if (liveAutoBtn) {
        const on = Boolean(ls.auto);
        // Convidados sem controle veem o estado (desabilitado); quem controla pode alternar
        liveAutoBtn.classList.toggle('hidden', !live);
        liveAutoBtn.disabled = !canCtrl;
        liveAutoBtn.classList.toggle('is-on', on);
        liveAutoBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        const lbl = liveAutoBtn.querySelector('.wt-btn-label');
        if (lbl) lbl.textContent = on ? ' Tempo real: ligado' : ' Tempo real: desligado';
        liveAutoBtn.title = canCtrl
          ? on
            ? 'Desligar a sincronia automática da live'
            : 'Manter todos no mesmo ponto da live automaticamente'
          : on
          ? 'O anfitrião mantém todos no mesmo ponto da live'
          : 'Só quem controla a sala pode ligar o tempo real';
      }
    }

    function performLiveSync(ls) {
      if (!adapter || !adapter.ready || roomClosedPermanently) return false;
      if (!adapter.capabilities || !adapter.capabilities.live) return false;
      if (hasLiveClock()) {
        resetLiveCorrection();
        const target = liveAnchorTargetSec(ls);
        const edge = adapter.getDuration();
        const goal = target !== null ? (edge > 0 ? Math.min(target, edge) : target) : edge;
        const cur = adapter.getCurrentTime();
        // Quem já está no ponto (ex.: o próprio anfitrião) não faz seek, evitando rebuffer à toa
        if (goal > 0 && !(cur > 0 && Math.abs(cur - goal) < 0.35)) adapter.seek(goal);
        liveLastAutoSeekAt = Date.now();
        startLivePlayback();
        return true;
      }
      resetLiveLagTracker();
      // Twitch: volta ao ponto ao vivo sem recarregar a página do player (mais rápido e sem novo anúncio)
      if (typeof adapter.jumpToLive === 'function' && adapter.capabilities.liveEdge) return adapter.jumpToLive();
      if (typeof adapter.resyncLive === 'function') return adapter.resyncLive();
      return false;
    }

    function handleLiveSyncState(state) {
      renderLiveSyncControls(state);
      const ls = state && state.liveSync;
      if (!ls || state.closed || viewEl.classList.contains('hidden')) {
        stopLiveSyncTimers();
        return;
      }
      if (liveSyncRoomId !== state.roomId) {
        stopLiveSyncTimers();
        liveSyncRoomId = state.roomId;
        lastLiveSyncSeq = null;
      }
      const seq = Number(ls.seq) || 0;
      if (lastLiveSyncSeq === null || seq < lastLiveSyncSeq) {
        // Primeira leitura ao entrar: quem acabou de carregar já está no ponto ao vivo, não recarrega
        lastLiveSyncSeq = seq;
      } else if (seq > lastLiveSyncSeq) {
        lastLiveSyncSeq = seq;
        const serverNow = estimatedServerNowMs();
        const applyAt = Number(ls.applyAtMs) || serverNow;
        if (isLiveState(state) && serverNow - applyAt < LIVE_SYNC_STALE_MS) {
          if (liveSyncApplyTimer) clearTimeout(liveSyncApplyTimer);
          showLiveSyncNotice(`📡 ${ls.by || 'Anfitrião'} sincronizou a live…`, Math.max(1800, applyAt - serverNow + 1500));
          liveSyncApplyTimer = setTimeout(() => {
            liveSyncApplyTimer = null;
            const current = (roomState && roomState.liveSync) || ls;
            if (performLiveSync(current)) showLiveSyncNotice('📡 Live sincronizada para todos', 2600);
          }, Math.max(0, applyAt - serverNow));
        }
      }
      ensureLiveAutoLoop(state);
    }

    function resetLiveCorrection() {
      liveDriftDirection = 0;
      if (adapter && adapter.provider === 'kick' && hasLiveClock() && adapter.getPlaybackRate() !== 1) {
        adapter.setPlaybackRate(1);
      }
    }

    function releaseLiveClock() {
      resetLiveCorrection();
      liveClockLeader = false;
      if (!liveClockLock) return;
      liveClockLock.controller.abort();
      liveClockLock.release?.();
      liveClockLock = null;
    }

    // Duas abas podem restaurar o mesmo participante. A primeira publica o tempo,
    // as demais seguem a sala e aguardam sua vez se a primeira fechar.
    function claimLiveClock(roomId) {
      if (liveClockLock || liveClockLeader) return;
      if (!navigator.locks) {
        liveClockLeader = true;
        return;
      }
      const lock = { controller: new AbortController() };
      liveClockLock = lock;
      navigator.locks.request('cine-live:' + roomId, { signal: lock.controller.signal }, async () => {
        if (liveClockLock !== lock) return;
        resetLiveCorrection();
        liveClockLeader = true;
        await new Promise(resolve => { lock.release = resolve; });
      }).catch(() => {
        if (liveClockLock === lock) liveClockLeader = true;
      });
    }

    function ensureLiveAutoLoop(state) {
      if (!isLiveState(state) || !state.liveSync?.auto) {
        if (liveAutoTimer) {
          clearInterval(liveAutoTimer);
          liveAutoTimer = null;
          releaseLiveClock();
          liveLag = null;
        }
        return;
      }
      if (iAmHost()) claimLiveClock(state.roomId);
      else if (liveClockLock || liveClockLeader) releaseLiveClock();
      if (!liveAutoTimer) liveAutoTimer = setInterval(liveAutoTick, LIVE_AUTO_TICK_MS);
    }

    // ---- Twitch: perceber que esta pessoa ficou para trás do ao vivo (anúncio, travada) ----
    // O player incorporado da Twitch não informa o atraso, mas informa quanto do vídeo andou. Se o relógio
    // andou X segundos e o vídeo andou bem menos (anúncio no meio, carregamento), a pessoa ficou atrás do
    // ao vivo: volta sozinha para o ponto ao vivo, sem recarregar a página.
    const LIVE_LAG_JUMP_SEC = 2.5;
    const LIVE_LAG_COOLDOWN_MS = 9000;
    let liveLag = null;

    function resetLiveLagTracker() {
      liveLag = { baseWall: 0, baseMedia: 0, lastMedia: 0, cooldownUntil: Date.now() + 5000 };
    }

    function trackTwitchLiveLag(now) {
      if (!adapter || adapter.provider !== 'twitch' || !adapter.capabilities.liveEdge) return;
      if (typeof adapter.jumpToLive !== 'function') return;
      if (!liveLag) resetLiveLagTracker();
      if (now < liveLag.cooldownUntil) {
        liveLag.baseWall = 0;
        return;
      }
      const st = adapter.getPlaybackState();
      const t = adapter.getCurrentTime();
      if (st !== 'playing' && st !== 'buffering' && st !== 'paused') return; // offline/carregando
      if (!(t > 0)) return;
      if (!liveLag.baseWall || t + 1 < liveLag.lastMedia) {
        // Primeiro ponto (ou o player recomeçou a contagem): nova referência
        liveLag.baseWall = now;
        liveLag.baseMedia = t;
        liveLag.lastMedia = t;
        return;
      }
      const moved = t - liveLag.lastMedia;
      liveLag.lastMedia = t;
      const behind = (now - liveLag.baseWall) / 1000 - (t - liveLag.baseMedia);
      if (behind < -1.5) {
        // O player pulou para frente sozinho (alcançou o ao vivo): nova referência
        liveLag.baseWall = now;
        liveLag.baseMedia = t;
        return;
      }
      // Só corrige com o vídeo andando (fim do anúncio): durante o anúncio deixa a Twitch terminar
      if (behind >= LIVE_LAG_JUMP_SEC && st === 'playing' && moved > 0.2) {
        liveLag.cooldownUntil = now + LIVE_LAG_COOLDOWN_MS;
        liveLag.baseWall = 0;
        adapter.jumpToLive();
        showLiveSyncNotice(`📡 Você ficou ${Math.round(behind)} s atrás (anúncio?) — voltando ao ao vivo`, 3200);
      }
    }

    // ---- Kick (player próprio) e YouTube: alinhar ao relógio do anfitrião ----
    const LIVE_CLOCK_RATE_BAND_SEC = 2.5;
    const LIVE_CLOCK_OK_SEC = 0.2;
    const LIVE_CLOCK_DRIFT_SEC = 0.5;

    function correctLiveClockDrift(goal, now) {
      const cur = adapter.getCurrentTime();
      if (!(cur > 0)) return;
      const diff = goal - cur; // > 0: estou atrás
      const abs = Math.abs(diff);
      const direction = Math.sign(diff);
      const confirmed = liveDriftDirection === direction;
      liveDriftDirection = abs >= LIVE_CLOCK_DRIFT_SEC ? direction : 0;
      const canRate = typeof adapter.setPlaybackRate === 'function' && adapter.provider === 'kick';
      if (canRate && abs <= LIVE_CLOCK_RATE_BAND_SEC) {
        // Diferença pequena: acelera/desacelera de leve, sem travar a imagem
        if (abs <= LIVE_CLOCK_OK_SEC) {
          if (adapter.getPlaybackRate() !== 1) adapter.setPlaybackRate(1);
          return;
        }
        if (abs >= LIVE_CLOCK_DRIFT_SEC || adapter.getPlaybackRate() !== 1) {
          adapter.setPlaybackRate(diff > 0 ? 1.08 : 0.92);
        }
        return;
      }
      // Uma única leitura imprecisa não deve interromper a reprodução.
      const threshold = canRate ? LIVE_CLOCK_RATE_BAND_SEC : LIVE_AUTO_DRIFT_SEC;
      if (confirmed && abs > threshold && now - liveLastAutoSeekAt >= LIVE_AUTO_SEEK_COOLDOWN_MS) {
        liveLastAutoSeekAt = now;
        if (canRate) adapter.setPlaybackRate(1);
        adapter.seek(goal);
        if (adapter.getPlaybackState() !== 'playing') startLivePlayback();
      }
    }

    function liveAutoTick() {
      if (!roomState || roomState.closed || roomClosedPermanently || !isLiveState(roomState)) return;
      const ls = roomState.liveSync;
      if (!ls || !ls.auto || !adapter || !adapter.ready) return;
      if (!adapter.capabilities || !adapter.capabilities.live) return;
      if (liveSyncApplyTimer) return; // sincronia em andamento
      const now = Date.now();
      if (hasLiveClock()) {
        if (iAmHost() && liveClockLeader) {
          // Anfitrião é a referência: envia a posição dele; o servidor só repassa se mudou
          if (now - liveLastHostAnchorAt >= LIVE_HOST_ANCHOR_MS && adapter.getPlaybackState() === 'playing') {
            liveLastHostAnchorAt = now;
            const liveTime = readMyLiveTime();
            if (liveTime !== undefined) sendRoomCommand('heartbeat', { liveTime, durationSec: 0 });
          }
          return;
        }
        const target = liveAnchorTargetSec(ls);
        if (target === null) return;
        const st = adapter.getPlaybackState();
        if (st === 'buffering') {
          liveDriftDirection = 0;
          return;
        }
        const edge = adapter.getDuration();
        const goal = edge > 0 ? Math.min(target, edge) : target;
        correctLiveClockDrift(goal, now);
        return;
      }
      if (adapter.provider === 'twitch' && adapter.capabilities.liveEdge) {
        trackTwitchLiveLag(now);
      }
    }

    function startLivePlayback() {
      if (!adapter || !adapter.ready || roomClosedPermanently) return;
      if (!hasLiveClock()) return; // Twitch/Kick oficial já iniciam pelo autoplay do iframe
      clearPauseReinforceTimers();
      enforcePausedUntil = 0;
      adapter.play();
      if (autoplayCheckTimer) clearTimeout(autoplayCheckTimer);
      // O YouTube sinaliza o bloqueio real. Uma demora na rede não deve silenciar o vídeo.
      const player = adapter;
      if (player.provider === 'youtube') return;
      autoplayCheckTimer = setTimeout(() => {
        if (adapter !== player || !adapter.ready || roomClosedPermanently) return;
        const st = adapter.getPlaybackState();
        if (st !== 'playing' && st !== 'buffering') {
          adapter.mute();
          adapter.play();
          if (unmuteSyncBtn) unmuteSyncBtn.classList.remove('hidden');
        }
      }, 1150);
    }

    function attemptSynchronizedPlay() {
      if (!adapter || !adapter.ready || roomClosedPermanently) return;
      if (!roomState || roomState.closed || roomState.playback.status !== 'playing') return;
      clearPauseReinforceTimers();
      enforcePausedUntil = 0;
      setRemoteGuard(1400);
      adapter.play();

      // Detecta restrição de autoplay do navegador (se após 1.15s não iniciou e AINDA estiver em PLAYING, tenta play mutado + banner)
      if (autoplayCheckTimer) clearTimeout(autoplayCheckTimer);
      // O YouTube sinaliza o bloqueio real. Uma demora na rede não deve silenciar o vídeo.
      const player = adapter;
      if (player.provider === 'youtube') return;
      autoplayCheckTimer = setTimeout(() => {
        if (adapter !== player || !adapter.ready || roomClosedPermanently) return;
        if (!roomState || roomState.closed || roomState.playback.status !== 'playing' || sessionState !== 'PLAYING') {
          return;
        }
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
      if (!adapter || !adapter.ready || !playback || roomClosedPermanently) return;
      if (adapter.capabilities && adapter.capabilities.sync === false) return;
      if (adapter.isPlayingAdHeuristic()) return;

      const expectedSec = computeServerExpectedSec(playback);
      const currentSec = adapter.getCurrentTime();
      const drift = Math.abs(currentSec - expectedSec);

      if (playback.status === 'paused') {
        if (adapter.provider === 'youtube') unmuteSyncBtn?.classList.add('hidden');
        sessionState = 'PAUSED';
        resetPlaybackRateToBase();
        // Cancela qualquer tentativa de autoplay pendente ANTES de mexer no player
        if (autoplayCheckTimer) {
          clearTimeout(autoplayCheckTimer);
          autoplayCheckTimer = null;
        }
        enforcePausedUntil = Date.now() + 2600;
        setRemoteGuard(2200);
        // Pausa primeiro; só faz seek se o desvio for relevante e reforça pause após seekTo()
        adapter.pause();
        if ((forceSeek && drift >= 0.15) || drift >= SYNC_DEADBAND_SEC) {
          adapter.seek(expectedSec);
        }
        schedulePauseEnforcement(2600);
        updateRealSyncIndicator();
        return;
      }

      if (playback.status === 'playing') {
        sessionState = 'PLAYING';
        clearPauseReinforceTimers();
        enforcePausedUntil = 0;
        setRemoteGuard(REMOTE_GUARD_WINDOW_MS);
        const signedDrift = currentSec - expectedSec;
        if (forceSeek || drift > SYNC_HARD_SEEK_SEC) {
          resetPlaybackRateToBase();
          adapter.seek(expectedSec);
        } else if (drift > SYNC_DEADBAND_SEC && typeof adapter.setPlaybackRate === 'function') {
          const baseRate = Number(playback.playbackRate) || 1;
          adapter.setPlaybackRate(pickSmoothCorrectionRate(signedDrift, baseRate));
          isNudgingPlaybackRate = true;
        } else {
          resetPlaybackRateToBase();
        }
        const playerState = adapter.getPlaybackState();
        if (playerState !== 'playing') {
          attemptSynchronizedPlay();
          scheduleReadyBarrierAlign();
        } else if (forceSeek) {
          scheduleReadyBarrierAlign();
        }
        updateRealSyncIndicator();
      }
    }

    function observeYouTubeSeek() {
      if (!classicPlayerMode) return false;
      if (!roomState || roomState.closed || !adapter?.ready || roomState.media?.provider !== 'youtube' ||
          !iCanControl() || isUnderRemoteGuard() || isSeekingSlider || adapter.isPlayingAdHeuristic()) {
        lastYouTubeProgress = null;
        return false;
      }
      const playerState = adapter.getPlaybackState();
      const state = playerState === 'buffering' ? lastYouTubeProgress?.state : playerState;
      if (state !== 'playing' && state !== 'paused') return false;
      const position = adapter.getCurrentTime();
      const itemId = roomState.currentQueueItemId;
      const key = `${itemId}:${roomState.media.playlistIndex || 0}`;
      const now = performance.now();
      const previous = lastYouTubeProgress;
      lastYouTubeProgress = { position, at: now, key, state };
      if (!previous || previous.key !== key || previous.state !== state ||
          !Number.isFinite(position) || now - previous.at > 3500) return false;
      const elapsed = (now - previous.at) / 1000;
      const naturalProgress = state === 'playing' ? elapsed * (roomState.playback.playbackRate || 1) : 0;
      const jump = position - previous.position;
      if (jump < -1.25 || jump - naturalProgress > 1.25) {
        nativeSeekPendingUntil = Date.now() + 2000;
        sendRoomCommand('seek', { currentTime: position, durationSec: adapter.getDuration(), nativeSeek: true })
          .catch(() => {});
        return true;
      }
      return false;
    }

    function handleLocalPlayerStateChange(nextState) {
      if (!roomState || roomState.closed || roomClosedPermanently) {
        if (nextState === 'playing' && adapter && adapter.ready) adapter.pause();
        return;
      }
      if (nextState === 'playing' && adapter?.provider === 'youtube') {
        unmuteSyncBtn?.classList.add('hidden');
      }
      if (adapter && adapter.capabilities && adapter.capabilities.sync === false) return;

      if (nextState === 'playing' || nextState === 'paused' || nextState === 'cued') {
        recoveryAttempts = 0;
        setPlayerUiState(nextState === 'cued' ? 'ready' : nextState);
        showPlayerLoading(false);
      } else if (nextState === 'buffering') {
        setPlayerUiState('buffering');
      }

      if (nextState === 'playing' && unmuteSyncBtn && adapter && !adapter.isMuted()) {
        unmuteSyncBtn.classList.add('hidden');
      }

      // GUARDA CRÍTICA ANTI-RETOMADA DE PAUSA:
      // Se o player disparou 'playing' logo após seekTo()/pause() (quirk do YouTube IFrame API)
      // ou enquanto o servidor está em PAUSED durante janela de enforcement, força pausa e JAMAIS envia 'play'!
      if (nextState === 'playing' && Date.now() < enforcePausedUntil && roomState.playback.status === 'paused') {
        setRemoteGuard(1000);
        if (adapter && adapter.ready) adapter.pause();
        return;
      }

      if (nextState === 'buffering') {
        lastBufferingEndedAt = Date.now() + 2500;
        if (sessionState !== 'CLOSED') sessionState = 'BUFFERING';
        return;
      }

      if (nextState === 'playing' && roomState.playback.status === 'playing') sessionState = 'PLAYING';
      if (nextState === 'playing' || nextState === 'cued') {
        if (
          roomState.media &&
          roomState.media.mediaKind === 'PLAYLIST' &&
          (!roomState.media.playlistTotalItems || roomState.media.playlistTotalItems === 0)
        ) {
          syncPlaylistMetadataFromAdapter();
        }
      }

      if (nextState === 'ended') {
        const isPl = Boolean(roomState.media && roomState.media.mediaKind === 'PLAYLIST');
        if (isPl && adapter) {
          const liveIdx = typeof adapter.getPlaylistIndex === 'function' ? adapter.getPlaylistIndex() : -1;
          const pl = typeof adapter.getPlaylist === 'function' ? adapter.getPlaylist() : [];
          const total = Number(roomState.media.playlistTotalItems) || pl.length || 0;
          // Se ainda há próximos itens na playlist, o YouTube avançará automaticamente para o próximo vídeo;
          // só encerramos a sala em ENDED quando o último vídeo da sequência terminar!
          if (total > 0 && liveIdx >= 0 && liveIdx < total - 1) {
            return;
          }
        }
        sessionState = 'ENDED';
        if (iCanControl() && roomState.playback.status === 'playing') {
          sendRoomCommand('ended', {
            playlistEnded: isPl,
            currentTime: adapter ? adapter.getDuration() : 0,
            durationSec: adapter ? adapter.getDuration() : 0
          });
        }
        return;
      }

      // No Player Cine Pompeia (camada própria cobrindo o iframe), eventos internos do YouTube
      // (buffering, stall, seekTo, foco de aba) JAMAIS são retransmitidos como play/pause à sala.
      if (isCustomPlayerActiveForCurrentMedia()) {
        if (nextState === 'playing' && roomState.playback.status === 'paused') {
          setRemoteGuard(1000);
          if (adapter && adapter.ready) adapter.pause();
        }
        return;
      }

      // Modo Player clássico: respeita remoteGuard e janela pós-buffering para impedir pausas em cascata
      if (isUnderRemoteGuard()) return;
      if (nextState === 'paused' && Date.now() < lastBufferingEndedAt) return;

      if (!iCanControl()) {
        // Convidado sem permissão em sala "só anfitrião": se servidor está PAUSED e player tocou, re-pausa
        if (nextState === 'playing' && roomState.playback.status === 'paused') {
          setRemoteGuard(1000);
          if (adapter && adapter.ready) adapter.pause();
        }
        return;
      }

      const currentSec = adapter ? adapter.getCurrentTime() : 0;
      const durSec = adapter ? adapter.getDuration() : 0;

      if (nextState === 'playing' && roomState.playback.status !== 'playing') {
        if (Date.now() < pendingLocalPauseUntil) {
          schedulePauseEnforcement(1600);
          return;
        }
        sendRoomCommand('play', { currentTime: currentSec, durationSec: durSec });
      } else if (nextState === 'paused' && roomState.playback.status === 'playing') {
        sendRoomCommand('pause', { currentTime: currentSec, durationSec: durSec });
      }
    }

    function normalizeClientRoomId(raw) {
      const upper = String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, '');
      if (!upper) return '';
      const prefixed = upper.startsWith('WT-') ? upper : `WT-${upper}`;
      return /^WT-[A-Z0-9]{4,12}$/.test(prefixed) ? prefixed : '';
    }

    function extractRouteRoomId() {
      const m = (window.location.pathname || '').match(/^\/assistir-junto\/([A-Za-z0-9-]+)/);
      return m && m[1] ? normalizeClientRoomId(m[1]) : '';
    }

    async function sendRoomCommand(action, extra = {}) {
      const resolvedRoomId = normalizeClientRoomId(
        activeRoomId || (roomState && roomState.roomId) || extractRouteRoomId()
      );
      if (resolvedRoomId && !activeRoomId) {
        activeRoomId = resolvedRoomId;
      }
      if (!activeRoomId || !myParticipantId || !myParticipantToken) return { ok: false };
      if (roomClosedPermanently && action !== 'close_room') {
        return { ok: false, error: 'Esta sala já foi encerrada.' };
      }

      const recoverySnapshot =
        roomState && !roomState.closed
          ? {
              roomId: activeRoomId,
              hostId: roomState.hostId || myParticipantId,
              hostName: roomState.hostName || 'Anfitrião',
              controlMode: roomState.controlMode || 'host_only',
              maxParticipants: roomState.maxParticipants || 20,
              version: roomState.version || lastAppliedVersion || 1,
              lastPauseVersion: roomState.lastPauseVersion || 1,
              sessionState: roomState.sessionState || sessionState || 'PAUSED',
              media: roomState.media || null,
              playback: roomState.playback || null,
              participants: Array.isArray(roomState.participants) ? roomState.participants : []
            }
          : null;

      const payload = {
        action,
        roomId: activeRoomId,
        participantId: myParticipantId,
        participantToken: myParticipantToken,
        baseVersion: lastAppliedVersion,
        currentQueueItemId: roomState?.currentQueueItemId,
        eventId: genEventId(action),
        recoverySnapshot,
        ...extra
      };

      // Atualiza intenções locais ANTES de enviar para impedir race conditions com poll/WS em voo
      if (action === 'pause') {
        sessionState = 'PAUSED';
        pendingLocalPauseUntil = Date.now() + 3000;
        if (roomState && roomState.playback) {
          roomState.playback.status = 'paused';
          if (typeof extra.currentTime === 'number') {
            roomState.playback.basePositionSec = extra.currentTime;
          }
        }
        schedulePauseEnforcement(2200);
        if (playPauseBtn) playPauseBtn.textContent = '▶ Reproduzir';
      } else if (action === 'play') {
        sessionState = 'PLAYING';
        pendingLocalPauseUntil = 0;
        clearPauseReinforceTimers();
        enforcePausedUntil = 0;
        if (adapter && adapter.ready) {
          setRemoteGuard(REMOTE_GUARD_WINDOW_MS);
          if (typeof extra.currentTime === 'number') adapter.seek(extra.currentTime);
          adapter.play();
        }
      } else if (action === 'seek' && typeof extra.currentTime === 'number') {
        const wasPaused = Boolean(roomState && roomState.playback && roomState.playback.status === 'paused');
        payload.keepStatus = wasPaused ? 'paused' : 'playing';
        if (adapter && adapter.ready) {
          setRemoteGuard(1400);
          if (wasPaused) enforcePausedUntil = Date.now() + 2400;
          if (!extra.nativeSeek) adapter.seek(extra.currentTime);
          if (wasPaused) schedulePauseEnforcement(2400);
        }
      } else if (action === 'close_room') {
        if (autoplayCheckTimer) {
          clearTimeout(autoplayCheckTimer);
          autoplayCheckTimer = null;
        }
        if (adapter && adapter.ready) adapter.pause();
      }

      // 1. Prioriza Socket.IO (Localhost)
      if (wtSocket && wtSocket.connected) {
        const result = await new Promise(resolve => {
          wtSocket.timeout(2500).emit('wt_command', payload, (error, response) => resolve(error ? null : response));
        });
        if (result) {
          if (result.state) applyAuthoritativeRoomState(result.state, { forceApply: action === 'close_room' });
          return result;
        }
      }

      // 2. Para close_room e change_video, sempre usa HTTP REST autoritativo (retorna confirmação imediata + DO faz broadcast WS!)
      if (
        wtWebSocket &&
        wtWebSocket.readyState === WebSocket.OPEN &&
        !(wtSocket && wtSocket.connected) &&
        action !== 'change_video' &&
        !action.startsWith('queue_') &&
        action !== 'next' &&
        action !== 'prev' &&
        action !== 'playback_next' &&
        action !== 'playback_prev' &&
        action !== 'playback_failed' &&
        action !== 'close_room'
      ) {
        try {
          wtWebSocket.send(JSON.stringify({ type: 'wt_command', ...payload }));
          return { ok: true };
        } catch (_) {}
      }

      // 3. HTTP REST autoritativo (funciona via Vercel Rewrite -> Cloudflare Durable Object)
      const apiRes = await safeApiJsonRequest(
        `/api/watch-together/rooms/${encodeURIComponent(activeRoomId)}/command`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      );
      if (apiRes.ok && apiRes.data && apiRes.data.state) {
        applyAuthoritativeRoomState(apiRes.data.state, { forceApply: action === 'close_room' });
        return apiRes.data;
      }
      if (apiRes.data?.state) applyAuthoritativeRoomState(apiRes.data.state);
      if (apiRes.status === 410) {
        finalizeClosedRoomUi();
        return { ok: action === 'close_room', closed: true };
      }
      if (apiRes.status === 403 && apiRes.code === 'FORBIDDEN') rejoinAfterRemoval();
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
        if (!roomState || roomState.closed || roomClosedPermanently || !adapter || !adapter.ready) return;
        if (adapter.capabilities && adapter.capabilities.sync === false) return;
        // GUARDA DE PAUSA: se a sala está PAUSED ou houve pausa local recente, JAMAIS dispara play/seek!
        if (roomState.playback.status !== 'playing' || sessionState !== 'PLAYING') {
          resetPlaybackRateToBase();
          if (adapter.getPlaybackState() === 'playing' && roomState.playback.status === 'paused') {
            setRemoteGuard(900);
            adapter.pause();
          }
          updateRealSyncIndicator();
          return;
        }
        if (Date.now() < pendingLocalPauseUntil || Date.now() < enforcePausedUntil) return;
        if (isUnderRemoteGuard() || isSeekingSlider || Date.now() < nativeSeekPendingUntil || observeYouTubeSeek()) return;
        if (adapter.isPlayingAdHeuristic()) return;

        const pState = adapter.getPlaybackState();
        if (pState === 'buffering') return;

        const expected = computeServerExpectedSec(roomState.playback);
        const actual = adapter.getCurrentTime();
        const signedDrift = actual - expected;
        const absDrift = Math.abs(signedDrift);
        const baseRate = Number(roomState.playback.playbackRate) || 1;
        const fineRate = supportsFineRateCorrection();

        // Correção local suave em 3 faixas: <=0.25s ignora (solta rate em <=0.10s), 0.25s..2.0s ajusta playbackRate, >2.0s seek com cooldown de 5s
        if (absDrift > SYNC_HARD_SEEK_SEC) {
          if (Date.now() - lastHardSeekAt >= HARD_SEEK_COOLDOWN_MS) {
            lastHardSeekAt = Date.now();
            resetPlaybackRateToBase();
            setRemoteGuard(1200);
            adapter.seek(expected);
            if (pState !== 'playing') adapter.play();
          } else if (typeof adapter.setPlaybackRate === 'function') {
            const targetRate = pickSmoothCorrectionRate(signedDrift, baseRate);
            adapter.setPlaybackRate(targetRate);
            isNudgingPlaybackRate = Math.abs(targetRate - baseRate) > 0.005;
          }
        } else if (absDrift > (fineRate ? SYNC_FINE_START_SEC : SYNC_DEADBAND_SEC) ||
          (isNudgingPlaybackRate && absDrift > (fineRate ? SYNC_FINE_STOP_SEC : SYNC_RELEASE_BAND_SEC))) {
          if (typeof adapter.setPlaybackRate === 'function') {
            const targetRate = pickSmoothCorrectionRate(signedDrift, baseRate);
            const curRate = typeof adapter.getPlaybackRate === 'function' ? adapter.getPlaybackRate() : baseRate;
            if (Math.abs(curRate - targetRate) > 0.005) {
              adapter.setPlaybackRate(targetRate);
            }
            isNudgingPlaybackRate = Math.abs(targetRate - baseRate) > 0.005;
          } else if (absDrift >= 1.0) {
            setRemoteGuard(1100);
            adapter.seek(expected);
          }
        } else if (isNudgingPlaybackRate && absDrift <= (fineRate ? SYNC_FINE_STOP_SEC : SYNC_RELEASE_BAND_SEC)) {
          resetPlaybackRateToBase();
        }
        updateRealSyncIndicator();
        updateDebugSnapshot();
      }, DRIFT_CHECK_INTERVAL_MS);

      if (uiTickTimer) clearInterval(uiTickTimer);
      uiTickTimer = setInterval(() => {
        if (Date.now() >= nativeSeekPendingUntil) observeYouTubeSeek();
        if (!roomState || !seekBar || !timeLabel) return;
        const dur = (adapter && adapter.getDuration()) || (roomState.media && roomState.media.durationSec) || 0;
        const cur = adapter && adapter.ready ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
        if (!isSeekingSlider && dur > 0) {
          const pct = String(Math.min(100, Math.max(0, (cur / dur) * 100)));
          seekBar.value = pct;
          if (fsMiniProgressFill) fsMiniProgressFill.style.width = `${pct}%`;
        }
        const formatted = `${formatSec(cur)} / ${formatSec(dur)}`;
        timeLabel.textContent = formatted;
        const mediaCaps = (roomState.media && roomState.media.capabilities) || (adapter && adapter.capabilities) || null;
        const syncSupported = !mediaCaps || mediaCaps.sync !== false;
        const liveNav = getNavigationAvailability(roomState, iCanControl() && !roomState.closed, syncSupported);
        if (playlistPrevBtn) playlistPrevBtn.disabled = !liveNav.hasPrev;
        if (playlistNextBtn) playlistNextBtn.disabled = !liveNav.hasNext;
        syncCustomVolumeUi();
        updateRealSyncIndicator();
        updateDebugSnapshot();
      }, 500);

      if (hostSyncTimer) clearInterval(hostSyncTimer);
      hostSyncTimer = setInterval(() => {
        if (!activeRoomId || !myParticipantId || !roomState || roomState.closed) return;
        if (!iAmHost() || !adapter || !adapter.ready) return;
        if (roomState.playback.status !== 'playing' || isSeekingSlider || isUnderRemoteGuard()) return;
        const pState = adapter.getPlaybackState();
        if (pState !== 'playing') return;
        sendRoomCommand('heartbeat', {
          currentTime: adapter.getCurrentTime(),
          durationSec: adapter.getDuration(),
          playbackRate: Number(roomState.playback.playbackRate) || 1,
          currentQueueItemId: roomState.currentQueueItemId
        });
      }, HOST_SYNC_HEARTBEAT_MS);

      if (clockRecalTimer) clearInterval(clockRecalTimer);
      clockRecalTimer = setInterval(() => {
        if (!activeRoomId || !roomState || roomState.closed) return;
        runClockCalibrationBurst(3);
      }, CLOCK_RECALIBRATION_INTERVAL_MS);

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
        if (!activeRoomId || roomClosedPermanently) return;
        if (wtSocket && wtSocket.connected) return;
        if (wtWebSocket && wtWebSocket.readyState === WebSocket.OPEN) return;
        const reqSentAt = Date.now();
        const apiRes = await safeApiJsonRequest(
          `/api/watch-together/rooms/${encodeURIComponent(activeRoomId)}?sinceVersion=${lastAppliedVersion}`,
          { cache: 'no-store', timeoutMs: 6000 }
        );
        if (!activeRoomId || roomClosedPermanently) return;
        if (!apiRes.ok) {
          if (apiRes.status === 410) {
            finalizeClosedRoomUi();
          } else if (apiRes.status === 404) {
            setSyncBadge('error', 'Sala expirada');
          } else {
            setSyncBadge('reconnecting', 'Reconectando...');
          }
          return;
        }
        const data = apiRes.data || {};
        if (data.closed || (data.state && data.state.closed)) {
          if (data.state) applyAuthoritativeRoomState(data.state, { forceApply: true });
          else finalizeClosedRoomUi();
          return;
        }
        const rtt = Date.now() - reqSentAt;
        recordSyncDelaySample(rtt / 2);
        if (data.serverNowMs && !hasCalibratedWtClock) {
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
      if (wtSocket) {
        try {
          wtSocket.removeAllListeners?.();
          wtSocket.disconnect();
        } catch (_) {}
        wtSocket = null;
      }
      if (wtWebSocket) {
        try {
          wtWebSocket.onopen = null;
          wtWebSocket.onmessage = null;
          wtWebSocket.onclose = null;
          wtWebSocket.onerror = null;
          wtWebSocket.close();
        } catch (_) {}
        wtWebSocket = null;
      }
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
          runClockCalibrationBurst(5);
          wtSocket.emit(
            'wt_join',
            {
              roomId,
              name,
              avatar,
              participantId: myParticipantId,
              participantToken: myParticipantToken,
              clientSessionId,
              inviteCode: myInviteCode
            },
            (res) => {
              if (res && res.ok) {
                myParticipantId = res.participantId;
                myParticipantToken = res.participantToken;
                saveWtSession(roomId, myParticipantId, myParticipantToken, name, myInviteCode);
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
      const currentHost = (window.location.hostname || '').toLowerCase();
      let envBackend = window.location.origin;
      if (!currentHost.endsWith('.workers.dev') && window.__CINE_ENV__ && window.__CINE_ENV__.backendOrigin) {
        envBackend = window.__CINE_ENV__.backendOrigin;
        if (!currentHost.includes('-staging') && envBackend.includes('-staging.')) {
          envBackend = envBackend.replace('-staging.', '.');
        }
      }
      const wsBase = envBackend.replace(/^http/i, 'ws').replace(/\/+$/, '');
      const wsUrl = `${wsBase}/api/watch-together/rooms/${encodeURIComponent(roomId)}/ws`;

      // Quem caiu e continua com o site aberto volta logo: a sala tira da lista quem some por ~2 s.
      let wsRetries = 0;
      const openWs = () => {
        if (!activeRoomId || activeRoomId !== roomId) return;
        try {
          const ws = new WebSocket(wsUrl);
          wtWebSocket = ws;

          ws.addEventListener('open', () => {
            wsRetries = 0;
            setSyncBadge('connected', 'Sincronizado');
            runClockCalibrationBurst(5);
            ws.send(
              JSON.stringify({
                type: 'wt_join',
                roomId,
                name,
                avatar,
                participantId: myParticipantId,
                participantToken: myParticipantToken,
                clientSessionId,
                inviteCode: myInviteCode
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
              const t1 = Date.now();
              const t0 = Number(msg.clientSentMs) || t1;
              const rtt = Math.max(0, t1 - t0);
              const offset = Number(msg.serverNowMs) - (t0 + rtt / 2);
              wsClockSamples.push({ rtt, offset });
              if (wsClockSamples.length > 16) wsClockSamples.shift();
              const best = wsClockSamples.slice().sort((a, b) => a.rtt - b.rtt)[0];
              serverClockOffsetMs = best.offset;
              hasCalibratedWtClock = true;
              recordSyncDelaySample(best.rtt / 2);
            } else if (msg.type === 'wt_joined' && msg.ok) {
              myParticipantId = msg.participantId;
              myParticipantToken = msg.participantToken;
              saveWtSession(roomId, myParticipantId, myParticipantToken, name, myInviteCode);
              applyAuthoritativeRoomState(msg.state, { forceApply: true });
            } else if (msg.type === 'wt_state' && msg.state) {
              applyAuthoritativeRoomState(msg.state);
            }
          });

          ws.addEventListener('close', () => {
            if (activeRoomId !== roomId || roomClosedPermanently) return;
            setSyncBadge('reconnecting', 'Reconectando...');
            if (pageIsUnloading) return;
            startHttpPollingFallback();
            const delay = [300, 1200, 2500][wsRetries] ?? 3500;
            wsRetries += 1;
            reconnectTimer = setTimeout(openWs, delay);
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

    async function enterRoomSession(roomId, { name, avatar, initialState = null, participantId = '', participantToken = '', inviteCode = '' } = {}) {
      const inviteFromUrl = readInviteCodeFromLocation();
      stopAllTransportsAndTimers();
      if (activeRoomId !== roomId) shareInviteCode = '';
      activeRoomId = roomId;
      myParticipantId = participantId || '';
      myParticipantToken = participantToken || '';
      lastAppliedVersion = 0;
      lastEstimatedSyncDelayMs = null;
      roomState = null;
      sessionState = 'INITIALIZING';
      roomClosedPermanently = false;
      enforcePausedUntil = 0;
      pendingLocalPauseUntil = 0;

      const saved = loadWtSession(roomId);
      if (!myParticipantId && saved) {
        myParticipantId = saved.participantId;
        myParticipantToken = saved.participantToken;
      }
      myInviteCode = normalizeInviteCodeClient(inviteCode) || inviteFromUrl || (saved && saved.inviteCode) || '';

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
            participantToken: myParticipantToken,
            clientSessionId,
            inviteCode: myInviteCode
          })
        });
        if (!apiRes.ok || !apiRes.data || !apiRes.data.ok) {
          activeRoomId = '';
          myInviteCode = '';
          renderStageVisibility('entry');
          showEntryError(apiRes.error || 'Não foi possível entrar nesta sala.');
          updateUrlPath('');
          return false;
        }
        myParticipantId = apiRes.data.participantId;
        myParticipantToken = apiRes.data.participantToken;
        initialState = apiRes.data.state;
      }

      saveWtSession(roomId, myParticipantId, myParticipantToken, displayName, myInviteCode);
      updateUrlPath(roomId);
      renderStageVisibility('room');
      showEntryError('');
      setSyncBadge('connected', 'Sincronizado');

      await applyAuthoritativeRoomState(initialState, { forceApply: true });
      connectRealtimeTransport(roomId, displayName, displayAvatar);
      startSyncLoops();
      return true;
    }

    async function leaveCurrentRoom({ notifyServer = true, keepSession = false } = {}) {
      const leavingId = activeRoomId;
      const pid = myParticipantId;
      const tok = myParticipantToken;

      stopAllTransportsAndTimers();
      destroyAdapter();
      activeRoomId = '';
      myParticipantId = '';
      myParticipantToken = '';
      myInviteCode = '';
      shareInviteCode = '';
      roomState = null;
      lastAppliedVersion = 0;
      lastRenderedMsgCount = 0;
      initializedSystemMessages = false;
      seenSystemMsgIds.clear();
      clearPlayerRecoveryTimeout();
      showPlayerLoading(false);
      if (!keepSession) clearWtSession(leavingId);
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
        const rawUrl = normalizeLiveUrlForEntry((urlInput && urlInput.value || '').trim());
        if (!rawUrl) {
          showEntryError(
            entryMode === 'lives'
              ? 'Cole o link de uma live da Twitch, do Kick ou do YouTube para criar a sala.'
              : 'Cole o link de um vídeo do YouTube para criar a sessão.'
          );
          return;
        }

        const profile = getSavedUserProfile();
        const hostName = profile.name || 'Anfitrião';

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = entryMode === 'lives' ? 'Abrindo a live...' : 'Validando vídeo...';
        }
        try {
          const apiRes = await safeApiJsonRequest('/api/watch-together/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: rawUrl,
              hostName,
              hostAvatar: profile.avatar || '🎬',
              // Aba Lives só cria sala de live; Assistir outros conteúdos só cria sala de vídeos
              roomKind: entryMode === 'lives' ? 'live' : 'video'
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
            participantToken: data.participantToken,
            inviteCode: data.inviteCode
          });
        } catch (err) {
          showEntryError(`Não foi possível criar a sessão agora: ${err.message}`);
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = entryMode === 'lives' ? '🔴 Criar sala da live' : '▶ Criar sala e assistir';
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
        const parsedInvite = parseRoomInviteInput(joinRoomCodeInput && joinRoomCodeInput.value);
        if (!parsedInvite.roomId) return;
        const profile = getSavedUserProfile();
        await enterRoomSession(parsedInvite.roomId, {
          name: profile.name || 'Convidado',
          avatar: profile.avatar,
          inviteCode: parsedInvite.inviteCode
        });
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
        await enterRoomSession(roomToJoin, { name: chosenName, avatar: getSavedUserProfile().avatar || '🍿' });
      });
    }

    function togglePlayPause() {
      if (!iCanControl() || !roomState || roomState.closed) return;
      const now = Date.now();
      if (now - lastPlayPauseCmdAt < PLAY_PAUSE_DEBOUNCE_MS) return;
      lastPlayPauseCmdAt = now;
      const cur = adapter ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
      const dur = adapter ? adapter.getDuration() : 0;
      const nextAction = roomState.playback.status === 'playing' ? 'pause' : 'play';
      showFsHud();
      sendRoomCommand(nextAction, { currentTime: cur, durationSec: dur });
    }

    function seekRelative(deltaSec) {
      if (!iCanControl() || !roomState || roomState.closed) return;
      const cur = adapter ? adapter.getCurrentTime() : computeServerExpectedSec(roomState.playback);
      const dur = adapter ? adapter.getDuration() : 0;
      const rawNext = Math.max(0, cur + deltaSec);
      const target = dur > 0 ? Math.min(dur, rawNext) : rawNext;
      sendRoomCommand('seek', { currentTime: target, durationSec: dur });
    }

    async function handlePreviousTrack() {
      if (navCommandInFlight || !roomState || roomState.closed || !roomState.media) return;
      if (isPlaylistMedia(roomState)) {
        if (!iCanControl()) return;
        const curIdx = Math.max(0, Math.floor(Number(roomState.media.playlistIndex) || 0));
        if (curIdx > 0) {
          navCommandInFlight = true;
          try {
            await selectPlaylistItem(curIdx - 1, 'manual_prev');
          } finally {
            navCommandInFlight = false;
          }
        }
        return;
      }
      if (!iAmHost()) return;
      navCommandInFlight = true;
      const originItemId = roomState.currentQueueItemId;
      const originVersion = roomState.version;
      try {
        await sendRoomCommand('prev', {
          currentQueueItemId: originItemId,
          baseVersion: originVersion
        });
      } finally {
        navCommandInFlight = false;
      }
    }

    async function handleNextTrack() {
      if (navCommandInFlight || !roomState || roomState.closed || !roomState.media) return;
      if (isPlaylistMedia(roomState)) {
        if (!iCanControl()) return;
        const curIdx = Math.max(0, Math.floor(Number(roomState.media.playlistIndex) || 0));
        const items = Array.isArray(roomState.media.playlistItems) ? roomState.media.playlistItems : [];
        const total = Math.max(items.length, Math.max(0, Math.floor(Number(roomState.media.playlistTotalItems) || 0)));
        if (total === 0 || curIdx + 1 < total) {
          navCommandInFlight = true;
          try {
            await selectPlaylistItem(curIdx + 1, 'manual_next');
          } finally {
            navCommandInFlight = false;
          }
          return;
        }
      }
      if (!iAmHost()) return;
      const hasQueueNext = Boolean(
        roomState.canGoNext ||
        roomState.hasNext ||
        (Array.isArray(roomState.queue) && roomState.queue.length > 0)
      );
      if (hasQueueNext) {
        navCommandInFlight = true;
        const originItemId = roomState.currentQueueItemId;
        const originVersion = roomState.version;
        try {
          await sendRoomCommand('next', {
            currentQueueItemId: originItemId,
            baseVersion: originVersion
          });
        } finally {
          navCommandInFlight = false;
        }
      }
    }

    async function exitAnyFullscreen() {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      else if (document.mozCancelFullScreen) document.mozCancelFullScreen();
    }

    async function toggleFullscreen() {
      if (!playerShell) return;
      try {
        const fsEl = getFullscreenElement();
        if (fsEl === playerShell) {
          await exitAnyFullscreen();
        } else {
          // Outro elemento (ex.: iframe do YouTube) preso em tela cheia: sai dele
          // primeiro e coloca o player inteiro da sala em tela cheia de verdade.
          if (fsEl) await exitAnyFullscreen();
          setTwitchAccountPanelOpen(false);
          if (playerShell.requestFullscreen) await playerShell.requestFullscreen();
          else if (playerShell.webkitRequestFullscreen) playerShell.webkitRequestFullscreen();
          else if (playerShell.mozRequestFullScreen) playerShell.mozRequestFullScreen();
          else showOperationalToast('Tela cheia não suportada neste navegador.');
        }
      } catch (_) {
        showOperationalToast('Tela cheia bloqueada pelo navegador.');
      }
    }

    if (playPauseBtn) {
      playPauseBtn.addEventListener('click', () => togglePlayPause());
    }

    if (playlistPrevBtn) {
      playlistPrevBtn.addEventListener('click', (event) => {
        if (event.detail <= 1) handlePreviousTrack();
      });
    }

    if (playlistNextBtn) {
      playlistNextBtn.addEventListener('click', (event) => {
        if (event.detail <= 1) handleNextTrack();
      });
    }

    if (playlistQueueList) {
      playlistQueueList.addEventListener('click', (e) => {
        if (!iCanControl() || !roomState || !roomState.media || roomState.media.mediaKind !== 'PLAYLIST') return;
        const chip = e.target.closest('[data-playlist-index]');
        if (!chip) return;
        const idx = Number(chip.getAttribute('data-playlist-index'));
        if (Number.isFinite(idx) && idx >= 0 && idx !== Number(roomState.media.playlistIndex)) {
          selectPlaylistItem(idx, 'manual_select');
        }
      });
    }

    if (rewindBtn) {
      rewindBtn.addEventListener('click', () => seekRelative(-10));
    }

    if (forwardBtn) {
      forwardBtn.addEventListener('click', () => seekRelative(10));
    }

    if (playerRecoverPlayBtn) {
      playerRecoverPlayBtn.addEventListener('click', () => {
        showPlayerLoading(false);
        if (adapter && adapter.ready) {
          if (typeof adapter.unmute === 'function' && !savedPlayerMuted) adapter.unmute();
          if (roomState && roomState.playback) {
            const target = computeServerExpectedSec(roomState.playback);
            if (target > 1) adapter.seek(target);
            if (roomState.playback.status === 'playing') adapter.play();
          }
        }
      });
    }

    if (playerReloadBtn) {
      playerReloadBtn.addEventListener('click', async () => {
        if (!roomState || !roomState.media) return;
        showPlayerLoading(true, 'Recarregando player...');
        destroyAdapter();
        await applyAuthoritativeRoomState(roomState, { forceApply: true });
      });
    }

    if (fullscreenBtn && playerShell) {
      const updateFsLabel = () => {
        const fsEl = getFullscreenElement();
        const isFs = Boolean(fsEl);
        playerShell.classList.toggle('wt-is-fullscreen', fsEl === playerShell);
        if (isFs) setTwitchAccountPanelOpen(false);
        const ico = fullscreenBtn.querySelector('.wt-btn-ico');
        const lbl = fullscreenBtn.querySelector('.wt-btn-label');
        if (ico && lbl) {
          ico.textContent = isFs ? '🗗' : '⛶';
          lbl.textContent = isFs ? ' Sair da tela cheia' : ' Tela cheia';
        } else {
          fullscreenBtn.textContent = isFs ? '🗗 Sair da tela cheia' : '⛶ Tela cheia';
        }
      };
      document.addEventListener('fullscreenchange', updateFsLabel);
      document.addEventListener('webkitfullscreenchange', updateFsLabel);
      document.addEventListener('mozfullscreenchange', updateFsLabel);
      document.addEventListener('fullscreenerror', () => {
        showOperationalToast('Não foi possível ativar tela cheia neste navegador.');
      });
      if (fsExitBtn) {
        fsExitBtn.addEventListener('click', async () => {
          try {
            await exitAnyFullscreen();
          } catch (_) {}
        });
      }
      fullscreenBtn.addEventListener('click', () => {
        toggleFullscreen();
      });
    }

    function bindSeekSlider(sliderEl) {
      if (!sliderEl) return;
      sliderEl.addEventListener('pointerdown', () => {
        isSeekingSlider = true;
      });
      sliderEl.addEventListener('change', () => {
        isSeekingSlider = false;
        if (!iCanControl() || !roomState) return;
        const dur = (adapter && adapter.getDuration()) || (roomState.media && roomState.media.durationSec) || 0;
        if (dur <= 0) return;
        const pct = Number(sliderEl.value);
        if (seekBar && sliderEl !== seekBar) seekBar.value = String(pct);
        const target = (pct / 100) * dur;
        sendRoomCommand('seek', { currentTime: target, durationSec: dur });
      });
      sliderEl.addEventListener('input', () => {
        const dur = (adapter && adapter.getDuration()) || (roomState && roomState.media && roomState.media.durationSec) || 0;
        if (dur > 0) {
          const pct = Number(sliderEl.value);
          if (seekBar && sliderEl !== seekBar) seekBar.value = String(pct);
          const previewSec = (pct / 100) * dur;
          const formatted = `${formatSec(previewSec)} / ${formatSec(dur)}`;
          if (timeLabel) timeLabel.textContent = formatted;
        }
      });
    }

    bindSeekSlider(seekBar);

    if (customMuteBtn) {
      customMuteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!adapter || !adapter.ready) return;
        const currentlyMuted = typeof adapter.isMuted === 'function' ? adapter.isMuted() : savedPlayerMuted;
        if (currentlyMuted) {
          savedPlayerMuted = false;
          if (typeof adapter.unmute === 'function') adapter.unmute();
          const restoreVol = savedPlayerVolume !== null && savedPlayerVolume > 0 ? savedPlayerVolume : YOUTUBE_DEFAULT_VOLUME;
          if (typeof adapter.setVolume === 'function') adapter.setVolume(restoreVol);
        } else {
          if (typeof adapter.getVolume === 'function') {
            const liveVol = adapter.getVolume();
            if (liveVol !== null && liveVol > 0) savedPlayerVolume = liveVol;
          }
          savedPlayerMuted = true;
          if (typeof adapter.mute === 'function') adapter.mute();
        }
        syncCustomVolumeUi();
      });
    }
    if (customVolumeSlider) {
      customVolumeSlider.addEventListener('input', (e) => {
        e.stopPropagation();
        const val = Math.max(0, Math.min(100, Number(customVolumeSlider.value) || 0));
        savedPlayerVolume = val;
        savedPlayerMuted = val === 0;
        if (adapter && adapter.ready) {
          if (val === 0) {
            if (typeof adapter.mute === 'function') adapter.mute();
          } else {
            if (typeof adapter.unmute === 'function') adapter.unmute();
            if (typeof adapter.setVolume === 'function') adapter.setVolume(val);
          }
        }
        syncCustomVolumeUi();
      });
    }
    if (customClickStage) {
      const flashCenter = (icon) => {
        if (!customCenterFeedback) return;
        customCenterFeedback.textContent = icon;
        customCenterFeedback.classList.remove('pulse');
        void customCenterFeedback.offsetWidth;
        customCenterFeedback.classList.add('pulse');
        if (customFeedbackTimer) clearTimeout(customFeedbackTimer);
        customFeedbackTimer = setTimeout(() => customCenterFeedback.classList.remove('pulse'), 420);
      };
      customClickStage.addEventListener('click', (e) => {
        if (isFullscreenActive() && e.pointerType === 'touch') {
          if (playerShell && playerShell.classList.contains('wt-fs-hud-hidden')) {
            showFsHud();
          } else if (playerShell) {
            playerShell.classList.add('wt-fs-hud-hidden');
          }
          return;
        }
        showFsHud();
        if (customClickTimer) {
          clearTimeout(customClickTimer);
          customClickTimer = null;
          return;
        }
        customClickTimer = setTimeout(() => {
          customClickTimer = null;
          const willPlay = !(roomState && roomState.playback && roomState.playback.status === 'playing');
          flashCenter(willPlay ? '▶' : '⏸');
          togglePlayPause();
        }, 220);
      });
      customClickStage.addEventListener('dblclick', (e) => {
        e.preventDefault();
        if (customClickTimer) {
          clearTimeout(customClickTimer);
          customClickTimer = null;
        }
        toggleFullscreen();
      });
    }
    if (customPlayerToggle) {
      customPlayerToggle.addEventListener('change', async () => {
        classicPlayerMode = Boolean(customPlayerToggle.checked);
        customPlayerToggle.setAttribute('aria-checked', String(classicPlayerMode));
        try {
          localStorage.setItem(WT_CLASSIC_PLAYER_KEY, classicPlayerMode ? '1' : '0');
        } catch (_) {}
        updateCustomPlayerUiState(roomState);
        if (roomState && !roomState.closed && roomState.media && roomState.media.provider === 'youtube') {
          if (adapter && adapter.ready) {
            if (typeof adapter.getVolume === 'function') {
              const v = adapter.getVolume();
              if (v !== null) savedPlayerVolume = v;
            }
            if (typeof adapter.isMuted === 'function') {
              savedPlayerMuted = Boolean(adapter.isMuted());
            }
          }
          destroyAdapter();
          await applyAuthoritativeRoomState(roomState, { forceApply: true });
          showOperationalToast(
            classicPlayerMode
              ? 'Player clássico do YouTube ativado'
              : 'Player Cine Pompeia ativado'
          );
        }
        updateDebugSnapshot();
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
          if (adapter.provider !== 'youtube' || !savedPlayerMuted) adapter.unmute();
          adapter.play();
        }
        unmuteSyncBtn.classList.add('hidden');
      });
    }

    if (liveSyncBtn) {
      liveSyncBtn.addEventListener('click', async () => {
        if (!roomState || !isLiveState(roomState) || !iCanControl()) return;
        liveSyncBtn.disabled = true;
        const res = await sendRoomCommand('live_sync', { liveTime: readMyLiveTime() });
        if (res && res.ok === false && res.error) showLiveSyncNotice(`⚠️ ${res.error}`, 3500);
        setTimeout(() => renderLiveSyncControls(roomState), 1500);
      });
    }

    if (liveAutoBtn) {
      liveAutoBtn.addEventListener('click', async () => {
        if (!roomState || !isLiveState(roomState) || !iCanControl()) return;
        const nextAuto = !(roomState.liveSync && roomState.liveSync.auto);
        const res = await sendRoomCommand('live_sync_mode', { auto: nextAuto, liveTime: readMyLiveTime() });
        if (res && res.ok === false && res.error) showLiveSyncNotice(`⚠️ ${res.error}`, 3500);
      });
    }

    if (controlModeBtn) {
      controlModeBtn.addEventListener('click', () => {
        if (!iAmHost() || !roomState) return;
        const nextMode = roomState.controlMode === 'everyone' ? 'host_only' : 'everyone';
        sendRoomCommand('set_control_mode', { controlMode: nextMode });
      });
    }

    const closeMoreMenu = () => {
      if (moreMenuPopover) moreMenuPopover.classList.add('hidden');
      if (moreMenuBtn) moreMenuBtn.setAttribute('aria-expanded', 'false');
      if (closeRoomConfirmRow) closeRoomConfirmRow.classList.add('hidden');
      scheduleFsHudAutoHide();
    };

    if (moreMenuBtn && moreMenuPopover) {
      moreMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = moreMenuPopover.classList.contains('hidden');
        moreMenuPopover.classList.toggle('hidden', !willOpen);
        moreMenuBtn.setAttribute('aria-expanded', String(willOpen));
        if (closeRoomConfirmRow) closeRoomConfirmRow.classList.add('hidden');
        showFsHud();
      });
      document.addEventListener('click', (e) => {
        if (moreMenuWrap && !moreMenuWrap.contains(e.target)) {
          closeMoreMenu();
        }
      });
    }

    if (playerShell) {
      playerShell.addEventListener('pointermove', (e) => {
        if (isFullscreenActive() && e.pointerType !== 'touch') showFsHud();
      });
      document.addEventListener('keydown', () => {
        if (isFullscreenActive()) showFsHud();
      });
      document.addEventListener('fullscreenchange', () => showFsHud());
      document.addEventListener('webkitfullscreenchange', () => showFsHud());
      document.addEventListener('mozfullscreenchange', () => showFsHud());
    }

    for (const hoverEl of [controlsDock, fsExitBtn]) {
      if (!hoverEl) continue;
      hoverEl.addEventListener('pointerenter', () => {
        isPointerOverFsControls = true;
        showFsHud();
      });
      hoverEl.addEventListener('pointerleave', () => {
        isPointerOverFsControls = false;
        scheduleFsHudAutoHide();
      });
    }

    if (customVolumeSlider) {
      customVolumeSlider.addEventListener('pointerdown', () => {
        isVolumeDragging = true;
        showFsHud();
      });
      const endVolDrag = () => {
        if (!isVolumeDragging) return;
        isVolumeDragging = false;
        scheduleFsHudAutoHide();
      };
      customVolumeSlider.addEventListener('pointerup', endVolDrag);
      customVolumeSlider.addEventListener('change', endVolDrag);
    }

    if (changeVideoToggleBtn && changeVideoBar) {
      changeVideoToggleBtn.addEventListener('click', () => {
        closeMoreMenu();
        changeVideoBar.classList.toggle('hidden');
        if (changeVideoError) changeVideoError.classList.add('hidden');
        if (!changeVideoBar.classList.contains('hidden') && changeVideoInput) {
          changeVideoInput.focus();
        }
      });
    }

    async function submitQueueLink(event) {
      event.preventDefault();
      const form = event.currentTarget;
      if (roomIsLive(roomState)) {
        // Sala de live não tem fila: Enter troca a live na hora
        if (form === changeVideoBar) playNowFromChangeBar();
        return;
      }
      const input = form.querySelector('input');
      const url = input.value.trim();
      if (!url || form.dataset.pending === 'true') return;
      form.dataset.pending = 'true';
      try {
        const result = await sendRoomCommand('queue_add', { url });
        if (result?.ok) {
          input.value = '';
          if (form === changeVideoBar) form.classList.add('hidden');
          showQueueStatus('Link adicionado à fila.');
        } else {
          const message = result?.error || 'Não foi possível adicionar este link.';
          showQueueStatus(message, true);
          if (form === changeVideoBar && changeVideoError) {
            changeVideoError.textContent = message;
            changeVideoError.classList.remove('hidden');
          }
        }
      } finally {
        form.dataset.pending = 'false';
      }
    }

    changeVideoBar?.addEventListener('submit', submitQueueLink);
    document.getElementById('wtQueueQuickAddForm')?.addEventListener('submit', submitQueueLink);
    async function playNowFromChangeBar() {
      if (!iCanControl()) {
        if (changeVideoError) {
          changeVideoError.textContent = 'Só quem controla a sala pode trocar o que está passando.';
          changeVideoError.classList.remove('hidden');
        }
        return;
      }
      let url = changeVideoInput?.value.trim();
      if (!url) return;
      if (roomIsLive(roomState)) url = normalizeLiveUrlForEntry(url, true);
      const result = await sendRoomCommand('change_video', { url });
      if (result?.ok) {
        changeVideoInput.value = '';
        changeVideoBar.classList.add('hidden');
      } else if (changeVideoError) {
        changeVideoError.textContent = result?.error || 'Não foi possível trocar o vídeo.';
        changeVideoError.classList.remove('hidden');
      }
    }
    document.getElementById('wtPlayNowBtn')?.addEventListener('click', playNowFromChangeBar);
    document.getElementById('wtToggleQueueCollapseBtn')?.addEventListener('click', event => {
      const button = event.currentTarget;
      const collapsed = document.getElementById('wtQueuePanel').classList.toggle('collapsed');
      button.setAttribute('aria-expanded', String(!collapsed));
      button.textContent = collapsed ? 'Expandir' : 'Recolher';
    });

    const copyInviteHandler = async (btnEl) => {
      if (!activeRoomId) return;
      const link = await issueFreshInviteLink(activeRoomId);
      if (shareUrlInput) shareUrlInput.value = link;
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

    const executeCloseRoom = async () => {
      if (!iAmHost() || !activeRoomId || roomClosedPermanently) return;
      closeMoreMenu();
      const prevText = closeRoomBtn ? closeRoomBtn.textContent : '';
      if (closeRoomBtn) closeRoomBtn.disabled = true;
      try {
        const res = await sendRoomCommand('close_room', {});
        if (res && (res.ok || res.closed)) {
          finalizeClosedRoomUi();
        } else {
          setSyncBadge('error', (res && res.error) || 'Erro ao encerrar sala');
          showPlayerError(
            'Não foi possível encerrar a sala no servidor',
            (res && res.error) || 'Verifique sua conexão e tente novamente.'
          );
        }
      } finally {
        if (closeRoomBtn) {
          closeRoomBtn.disabled = false;
          if (prevText) closeRoomBtn.textContent = prevText;
        }
      }
    };

    if (closeRoomBtn) {
      closeRoomBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!iAmHost() || !activeRoomId || roomClosedPermanently) return;
        if (closeRoomConfirmRow) {
          closeRoomConfirmRow.classList.remove('hidden');
          showFsHud();
        } else {
          executeCloseRoom();
        }
      });
    }
    if (closeRoomConfirmBtn) {
      closeRoomConfirmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        executeCloseRoom();
      });
    }
    if (closeRoomCancelBtn) {
      closeRoomCancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (closeRoomConfirmRow) closeRoomConfirmRow.classList.add('hidden');
      });
    }

    // Ao retornar à aba do navegador, NUNCA dispara play automático se o estado autoritativo for PAUSED
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (!roomState || roomState.closed || roomClosedPermanently || !adapter || !adapter.ready) return;
      if (adapter.capabilities && adapter.capabilities.live) return;
      if (roomState.playback && roomState.playback.status === 'paused') {
        if (adapter.getPlaybackState() === 'playing') {
          setRemoteGuard(900);
          adapter.pause();
        }
      }
    });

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

    const DEFAULT_URL_PLACEHOLDER = urlInput ? urlInput.getAttribute('placeholder') || '' : '';
    function setEntryMode(mode) {
      entryMode = mode === 'lives' ? 'lives' : 'default';
      viewEl.classList.toggle('is-lives', entryMode === 'lives');
      viewEl.setAttribute('aria-label', entryMode === 'lives' ? 'Lives' : 'Assistir outros conteúdos');
      if (urlInput) {
        urlInput.setAttribute(
          'placeholder',
          entryMode === 'lives'
            ? 'Cole o link da live (twitch.tv/canal, kick.com/canal...)'
            : DEFAULT_URL_PLACEHOLDER
        );
        urlInput.setAttribute('aria-label', entryMode === 'lives' ? 'Link da live' : 'Link do vídeo ou playlist externa');
      }
      if (providerPill && !(urlInput && urlInput.value)) {
        providerPill.textContent = entryMode === 'lives' ? 'Ao vivo' : 'Multiplataforma';
      }
      if (submitBtn && !submitBtn.disabled) {
        submitBtn.textContent = entryMode === 'lives' ? '🔴 Criar sala da live' : '▶ Criar sala e assistir';
      }
    }

    // Na aba Lives, um link comum de vídeo do YouTube é tratado como transmissão ao vivo
    function normalizeLiveUrlForEntry(rawUrl, force = false) {
      if (entryMode !== 'lives' && !force) return rawUrl;
      try {
        const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
        const h = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
        let id = '';
        if (h === 'youtube.com' && u.pathname === '/watch') id = u.searchParams.get('v') || '';
        else if (h === 'youtu.be') id = u.pathname.split('/').filter(Boolean)[0] || '';
        if (/^[A-Za-z0-9_-]{11}$/.test(id)) return `https://www.youtube.com/live/${id}`;
      } catch (_) {}
      return rawUrl;
    }

    // Sala guardada de cada aba enquanto a pessoa está na outra (Lives x Outros conteúdos)
    const parkedRoomBySection = { default: '', lives: '' };

    // API pública de integração com o roteador principal em public/app.js
    const api = {
      isWatchTogetherPath: getRouteWatchTogetherInfo,
      async enterView({ roomId = '', pushUrl = true, mode = 'default' } = {}) {
        viewEl.classList.remove('hidden');
        setEntryMode(mode);
        const section = mode === 'lives' ? 'lives' : 'default';
        const routeInfo = getRouteWatchTogetherInfo();
        // Clique nas abas (pushUrl) ignora a sala do endereço atual; abrir um link/convite usa a sala do endereço
        const explicitRoomId = roomId || (pushUrl ? '' : routeInfo.roomId);
        // Lives e Outros conteúdos são salas separadas: ao trocar de aba, a sala da outra aba fica guardada
        // (sem tocar aqui e sem sair dela no servidor) e esta aba mostra a própria sala ou a tela inicial.
        if (!explicitRoomId && activeRoomId && roomState && roomSection(roomState) !== section) {
          parkedRoomBySection[roomSection(roomState)] = activeRoomId;
          await leaveCurrentRoom({ notifyServer: false, keepSession: true });
        }
        let targetRoomId = explicitRoomId || activeRoomId || '';
        if (!targetRoomId && parkedRoomBySection[section]) {
          targetRoomId = parkedRoomBySection[section];
          parkedRoomBySection[section] = '';
        }
        if (explicitRoomId && parkedRoomBySection[section] === explicitRoomId) parkedRoomBySection[section] = '';

        if (targetRoomId) {
          if (activeRoomId === targetRoomId && roomState) {
            if (adapter && typeof adapter.resume === 'function') adapter.resume();
            if (isLiveState(roomState)) handleLiveSyncState(roomState);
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
        if (isLiveState(roomState)) stopLiveSyncTimers();
        // Pausa reprodução externa ao navegar de volta para Catálogo ou Sala de Filmes (evita áudio duplo)
        if (adapter && adapter.ready) {
          try {
            setRemoteGuard(1000);
            adapter.pause();
          } catch (_) {}
        }
        // Live não pausa: descarrega o iframe até a pessoa voltar para a sala
        if (adapter && typeof adapter.suspend === 'function') adapter.suspend();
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
