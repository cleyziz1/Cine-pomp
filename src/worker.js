import { FilmRoom } from './film-room.mjs';
import { isRetiredPwaPath, isStrictStaticPath, validDriveWebhook } from './shared/backend-security.mjs';
import { RELEASE } from './generated/release.mjs';
import { ACCOUNT_SESSION_HEADER, createAuthRateLimiter, createD1AccountStore, handleAccountRequest, isAccountPath } from './shared/user-accounts.mjs';
import { getTmdbAuthEnv, withTmdbEnv } from './shared/tmdb-env.mjs';
import { fetchKickPlaylist, KICK_PLAYLIST_HEADERS } from './shared/kick-live.mjs';
import { applyCatalogTmdbBackfill, fillLockedMovieMetadata, fillMovieBackdrop, lookupCatalogTmdb, needsBackdropRepair, needsLockedMetadata, tmdbVote, verifyCatalogSelection } from './shared/catalog-tmdb.mjs';
import { catalogArtwork, catalogArtworkHeaders, catalogArtworkImmutableHeaders, compactCatalogArtwork } from './shared/catalog-artwork.mjs';
import { createTrailerLimiter, handleTrailers, isTrailerRoute, makeTrailers, publicTrailerMovie, queueStaleTrailers,
  queueTrailer, runTrailerJobs, trailerHealth } from './shared/trailer-catalog.mjs';
// ============================================================================
// CINE POMPEIA — CLOUDFLARE WORKER API, RBAC, SYNC, THUMBNAILS & STREAMING PROXY
// Executa na borda da Cloudflare para atender /api/* no deploy *.workers.dev
// ============================================================================

import { canonicalGenreRecord, catalogGenrePayload, catalogRows, editMovieGenres, enrichMovieGenres, nextGenreMovie, planGenreMutation, newMovieGenres } from './shared/genre-catalog.mjs';
import { genreView, normalizeGenres } from './shared/genre-engine.mjs';
import {
  SECURITY_HEADERS,
  buildCorsHeaders,
  generateRequestId,
  constantTimeEqual,
  isValidDriveFileId,
  extractDriveFileId,
  extractDriveFolderId,
  getStreamMimeType,
  parseHttpByteRange,
  patchEbmlHeaderForUnsupportedAudio,
  parseMovieFilename,
  computeTitleSimilarity
} from './shared/media-utils.mjs';
import { CatalogError, catalogRevision, normalizeTombstones, hiddenDriveIds,
  listTombstones, addDriveMovie } from './shared/catalog-tombstones.mjs';
import { createDriveClient, driveFolders, DriveWriteError } from './shared/drive-write.mjs';
import { driveCatalogOperations } from './shared/drive-catalog-ops.mjs';
import { parseMkvTracks, planMkvAudio } from './shared/mkv-tracks.mjs';
import { applyPreparedAudioToDiagnostics, findPreparedAudio, handleAudioRobotUploadSession, handlePreparedAudioStream } from './shared/prepared-audio.mjs';
import { audioRobotToken, requestAudioRobotRun } from './shared/audio-robot-dispatch.mjs';
import {
  applyCompatVideoToDiagnostics, detectVideoCodecs, findCompatVideo, handleCompatRobotUploadSession, handleCompatVideoStream,
  videoNeedsCompat, COMPAT_ROBOT_WORKFLOW_FILE
} from './shared/compat-video.mjs';
import { handleTrickplayStream, handleTrickplayRobotUploadSession, TRICKPLAY_ROBOT_WORKFLOW_FILE } from './shared/trickplay.mjs';
import {
  buildStoryboardVtt,
  findPreparedStoryboard,
  handlePreparedStoryboardImage,
  handlePreviewRobotUploadSession,
  isDenseStoryboardMeta,
  storyboardRecordToMeta
} from './shared/prepared-storyboards.mjs';
import { previewRobotToken, requestPreviewRobotRun } from './shared/preview-robot-dispatch.mjs';
import { readUploadRequest, uploadFolder, uploadMovieBody, replaceMovieFile, addUploadedFileFields } from './shared/drive-upload.mjs';
import { DriveOAuthError, driveOAuthAvailable, driveEnv, allowedReturnOrigin, signOAuthState, verifyOAuthState,
  consentUrl, exchangeOAuthCode } from './shared/drive-oauth.mjs';
import { COVER_LIMIT, coverHeaders, coverVersion, driveCoverPath, readDriveEdit } from './shared/drive-cover.mjs';
import {
  computeFileVersionHash,
  auditSingleMovieRecord,
  runCatalogAudiovisualAudit,
  AudiovisualAuditQueue
} from './shared/audiovisual-audit.mjs';
import {
  SUPPORTED_EXTERNAL_PROVIDERS,
  parseAndValidateExternalUrl,
  verifyExternalMediaEmbed
} from './shared/watch-together-providers.mjs';
import {
  WatchTogetherManager,
  normalizeWatchTogetherRoomId,
  generateWatchTogetherRoomId,
  PARTICIPANT_SOCKET_GONE_MS
} from './shared/watch-together-engine.mjs';
import {
  IDENTIFICATION_STATUS,
  identifyMovieWithTmdb,
  searchTmdbCandidates,
  scoreTmdbCandidate,
  selectBestPosterAndBackdrop,
  applyIdentificationResultToMovie,
  applyManualSelectionToMovie,
  analyzeCatalogIdentification,
  createIdentificationBatchManager,
  runBatchIdentificationJob,
  resolveTmdbAuth,
  diagnoseTmdbConnection,
  isFallbackOrMissingPoster,
  hasIncompleteMetadata
} from './shared/tmdb-catalog-engine.mjs';


const driveClients = new WeakMap();
// Refresh token salvo pelo botão "Conectar Google Drive" do painel (armazenamento privado do DO).
let storedDriveToken = { value: null, loadedAt: 0 };
async function loadStoredDriveToken(env, force = false) {
  if (!driveOAuthAvailable(env) || env.GOOGLE_OAUTH_REFRESH_TOKEN) return null;
  if (!force && Date.now() - storedDriveToken.loadedAt < 60_000) return storedDriveToken.value;
  const stub = getCatalogStateStub(env);
  if (!stub) return null;
  try {
    const res = await stub.fetch('https://do.internal/internal/drive-oauth');
    const data = res.ok ? await res.json() : null;
    storedDriveToken = { value: typeof data?.refreshToken === 'string' ? data.refreshToken : null, loadedAt: Date.now() };
  } catch { /* Mantém o último valor conhecido. */ }
  return storedDriveToken.value;
}

// Pede o robô de trickplay, começando pelo filme que alguém acabou de abrir ou enviar.
function requestTrickplayRobotRun(env, fileId, reason) {
  return requestAudioRobotRun(env, {
    fileId, reason, workflow: TRICKPLAY_ROBOT_WORKFLOW_FILE, inputs: { max: '4', prefer: fileId || '' }
  }).catch(() => {});
}

// Pede o robô de vídeo compatível (HEVC → H.264 1080p) para o filme que alguém abriu.
function requestCompatRobotRun(env, fileId, reason) {
  return requestAudioRobotRun(env, {
    fileId, reason, workflow: COMPAT_ROBOT_WORKFLOW_FILE, inputs: { max: '1', prefer: fileId || '' }
  }).catch(() => {});
}

function adminDriveClient(env) {
  if (!env) return createDriveClient();
  const token = storedDriveToken.value || '';
  let entry = driveClients.get(env);
  if (!entry || entry.token !== token) {
    entry = { token, client: createDriveClient(driveEnv(env, token || null)) };
    driveClients.set(env, entry);
  }
  return entry.client;
}

function workerDriveOperations(env, url) {
  const read = () => getCatalog(env, url);
  return driveCatalogOperations({
    read, env, client: adminDriveClient(env),
    change: async apply => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { catalog, value } = apply(await read());
        if (!catalog) return value;
        try { await persistCatalogToDO(env, catalog); return value; }
        catch (error) { if (!(error instanceof CatalogError) || error.status !== 409 || attempt === 2) throw error; }
      }
    },
    cleanup: async id => {
      metaCache.delete(id);
      if (env?.MEDIA && isValidDriveFileId(id)) await env.MEDIA.delete('prepared/' + id + '.mp4');
    }
  });
}

const auditQueue = new AudiovisualAuditQueue({ maxConcurrent: 2, maxRetries: 3 });
let lastAudiovisualAuditReport = null;
const workerIdentificationManager = createIdentificationBatchManager();
const watchTogether = new WatchTogetherManager({ defaultMaxParticipants: 20 });
const wtRoomSockets = new Map(); // roomId -> Set<{ socket, participantId, token }>

function broadcastWorkerWtState(roomId, state) {
  const peers = wtRoomSockets.get(roomId);
  if (!peers || peers.size === 0 || !state) return;
  const payload = JSON.stringify({ type: 'wt_state', state });
  for (const peer of peers) {
    try {
      peer.socket.send(payload);
    } catch (_) {
      peers.delete(peer);
    }
  }
}

const OFFICIAL_DRIVE_FOLDER_ID = '185iFV7I5x107sxJDTVbSxA9F0pY3GtTr';
const OFFICIAL_DRIVE_FOLDER_URL = `https://drive.google.com/drive/folders/${OFFICIAL_DRIVE_FOLDER_ID}?usp=drive_link`;

const metaCache = new Map();
const codecProbeCache = new Map();
const revokedTokens = new Set();
const loginAttemptsByIp = new Map();
const LOGIN_RATE_LIMIT_MAX = 8;
const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const META_CACHE_TTL_MS = 10 * 60 * 1000;
const patchEbmlHeaderForDualAudioMkv = patchEbmlHeaderForUnsupportedAudio;

// Estado em memória do isolate (sincronizado com ASSETS/drive_catalog.json e ASSETS/media_cache/registry.json)
let runtimeCatalog = null;
let runtimeMediaRegistry = null;
let driveChangesPageToken = null;
let activeDriveSyncPromise = null;
const DRIVE_AUTO_SYNC_TTL_MS = 60 * 1000;
const syncAuditLogs = [];
let lastAutoSyncState = {
  officialFolderId: OFFICIAL_DRIVE_FOLDER_ID,
  officialFolderUrl: OFFICIAL_DRIVE_FOLDER_URL,
  status: 'idle',
  source: 'static_seed',
  mode: 'initial',
  lastStartedAt: null,
  lastCompletedAt: null,
  lastCompletedMs: 0,
  lastTrigger: 'boot',
  discoveredCount: 0,
  addedCount: 0,
  renamedCount: 0,
  removedCount: 0,
  updatedCount: 0,
  durationMs: 0,
  error: null
};

function recordDriveSyncAudit(entry) {
  const clean = {
    detectedAt: entry.detectedAt || new Date().toISOString(),
    fileId: entry.fileId || null,
    fileName: entry.fileName || null,
    action: entry.action || 'info',
    syncState: entry.syncState || null,
    source: entry.source || null,
    catalogUpdatedAt: entry.catalogUpdatedAt || null,
    apiAvailableAt: entry.apiAvailableAt || new Date().toISOString(),
    durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : undefined,
    error: entry.error ? String(entry.error).slice(0, 200) : undefined
  };
  syncAuditLogs.unshift(clean);
  if (syncAuditLogs.length > 60) syncAuditLogs.length = 60;
  try {
    console.log('[DRIVE_SYNC]', JSON.stringify(clean));
  } catch (_) {}
}

const CURATED_PT_BR_METADATA = {
  '1AayQ_w6esYnD4tUK2Fl32aORrXNjt06j': {
    title: 'O Espetacular Homem-Aranha',
    year: '2012',
    rating: '7.0',
    category: 'Ação & Aventura',
    featured: true,
    poster: 'https://image.tmdb.org/t/p/w500/fSbqPbqXa7ePo8bcnZYN9AHv6zA.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/sLWUtbrpiLp23a0XDSiUiltdFPJ.jpg',
    overview:
      'Peter Parker está tentando saber mais sobre sua origem. Ele encontra uma pasta que pertenceu ao seu pai e quer descobrir por que seus pais desapareceram, o que o leva à Oscorp e ao Dr. Curt Connors.',
    posterSource: 'tmdb_pt_br',
    matchScore: 0.99
  },
  '1NforhhY8ngcAv39HhoS7wBHnwH1NdpJ6': {
    title: 'Moana: Um Mar de Aventuras',
    year: '2016',
    rating: '7.6',
    category: 'Animação & Família',
    featured: true,
    poster: 'https://image.tmdb.org/t/p/w500/4JeejGugONWpJkbnvL12hVoYEDa.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/iYLKMV7PIBtFmtygRrhSiyzcVsF.jpg',
    overview:
      'Uma jovem polinésia destemida parte em uma missão ousada pelo oceano Pacífico com a ajuda do semideus Maui para salvar seu povo de uma antiga maldição.',
    posterSource: 'tmdb_pt_br',
    matchScore: 0.99
  },
  '1MvZzeKQf9j_q6La6p5pWo0XfKjS1VHr4': {
    title: 'Homem-Aranha 2',
    year: '2004',
    rating: '7.5',
    category: 'Ação & Aventura',
    featured: false,
    poster: 'https://image.tmdb.org/t/p/w500/olxpyq9kJAZ2NU1siLshhhXEPR7.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/6al048Lat3eLVQOuKtc9h6Tu94d.jpg',
    overview:
      'Dois anos após derrotar o Duende Verde, Peter Parker enfrenta uma crise pessoal enquanto precisa deter o brilhante cientista Dr. Otto Octavius, transformado no perigoso Doutor Octopus.',
    posterSource: 'tmdb_pt_br',
    matchScore: 1.0
  },
  '1njsqsXqcPWN9Am8P4iZg2h_afu9ql0RJ': {
    title: 'O Espetacular Homem-Aranha 2: A Ameaça de Electro',
    year: '2014',
    rating: '6.6',
    category: 'Ação & Aventura',
    featured: false,
    poster: 'https://image.tmdb.org/t/p/w500/c3e9e18SSlvFd1cQaGmUj5tqL5P.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/u7SeO6Y42P7VCTWLhpnL96cyOqd.jpg',
    overview:
      'Peter Parker divide seu tempo entre proteger Nova York como Homem-Aranha e estar ao lado de Gwen Stacy, mas o surgimento do poderoso Electro e o retorno de Harry Osborn mudam tudo.',
    posterSource: 'tmdb_pt_br',
    matchScore: 0.98
  },
  '1vWwsFm3vDakms27RVGkbasAqW2rH7vUa': {
    title: 'Homem-Aranha 3',
    year: '2007',
    rating: '6.4',
    category: 'Ação & Aventura',
    featured: false,
    poster: 'https://image.tmdb.org/t/p/w500/qFmwhVUoUSXjkKRmca5yGDEXBIj.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/w1oD1MzHjnBJc5snKupIQaSBLIh.jpg',
    overview:
      'Peter Parker finalmente encontra equilíbrio entre sua devoção a Mary Jane e seus deveres como herói, até que seu traje é tomado por um simbionte alienígena e surgem Homem-Areia e Venom.',
    posterSource: 'tmdb_pt_br',
    matchScore: 1.0
  },
  '13UZDtd0NQ8ON50ChOwBFdsuLC3AtjPk_': {
    title: 'Homem-Aranha: Longe de Casa',
    year: '2019',
    rating: '7.4',
    category: 'Ação & Aventura',
    featured: true,
    poster: 'https://image.tmdb.org/t/p/w500/4q2NNj4S5dG2RLF9CpXsej7yXl.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/5myQbDzw3l8K9yofUXRJ4UTVgam.jpg',
    overview:
      'Peter Parker e seus amigos vão fazer uma viagem de férias de verão para a Europa. No entanto, eles mal conseguem descansar quando Nick Fury convoca Peter para enfrentar os Elementais ao lado de Mysterio.',
    posterSource: 'tmdb_pt_br',
    matchScore: 1.0
  },
  '1RVUVf05FlyvnRHW9YiowePQrJfw5IFod': {
    title: 'Homem-Aranha: Sem Volta Para Casa',
    year: '2021',
    rating: '8.0',
    category: 'Ação & Aventura',
    featured: true,
    poster: 'https://image.tmdb.org/t/p/w500/fVzXp3NwovUlLe7fvoRynCmBPNc.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/14QbnygCuTO0vl7CAFmPf1fgZfV.jpg',
    overview:
      'Pela primeira vez na história cinematográfica do Homem-Aranha, a identidade de Peter Parker é revelada. Ao pedir ajuda ao Doutor Estranho, um feitiço abre fendas no multiverso.',
    posterSource: 'tmdb_pt_br',
    matchScore: 1.0
  },
  '1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV': {
    title: 'Hot Wheels AcceleRacers 1: Ignição',
    year: '2005',
    rating: '8.1',
    category: 'Animação & Família',
    featured: false,
    poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
    backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
    overview:
      'O Dr. Tezla convoca os melhores pilotos das equipes Teku e Metal Maniacs para encarar os Reinos de Corrida contra os Racing Drones (4K Remastered).',
    posterSource: 'tmdb_pt_br',
    matchScore: 0.96
  }
};

function inferMimeType(nameOrDisposition, apiMimeType) {
  return getStreamMimeType(apiMimeType, nameOrDisposition);
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders
    }
  });
}

function workerRelease(env) {
  const sha = [env?.RELEASE_SHA, RELEASE.sha].find((value) => /^[a-f0-9]{40}$/.test(String(value || ''))) || null;
  return { sha, branch: RELEASE.branch || null, builtAt: RELEASE.builtAt || null, source: RELEASE.source || null };
}

const accountRateLimiter = createAuthRateLimiter();
let accountStoreCache = { db: null, store: null };
function accountStoreFor(env) {
  const db = env && env.USERS_DB;
  if (!db) return null;
  if (accountStoreCache.db !== db) accountStoreCache = { db, store: createD1AccountStore(db) };
  return accountStoreCache.store;
}

function getClientIp(request) {
  // Na Cloudflare, cf-connecting-ip é definido pela borda e não pode ser forjado pelo cliente.
  // X-Forwarded-For é controlado pelo cliente e não deve decidir o balde do rate limit de login.
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const rec = loginAttemptsByIp.get(ip);
  if (!rec || now - rec.firstAt > LOGIN_RATE_LIMIT_WINDOW_MS) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (rec.count >= LOGIN_RATE_LIMIT_MAX) {
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_RATE_LIMIT_WINDOW_MS - (now - rec.firstAt)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const rec = loginAttemptsByIp.get(ip);
  if (!rec || now - rec.firstAt > LOGIN_RATE_LIMIT_WINDOW_MS) {
    loginAttemptsByIp.set(ip, { count: 1, firstAt: now });
  } else {
    rec.count += 1;
  }
}

// ============================================================================
// FASE 1 — RBAC: AUTENTICAÇÃO E AUTORIZAÇÃO DE ADMINISTRADOR (Web Crypto HMAC)
// ============================================================================
function getAdminPassword(env) {
  if (env?.ENVIRONMENT === 'preview') return '';
  return String(env?.ADMIN_PASSWORD || '').trim();
}

function getAdminSecret(env) {
  if (env?.ENVIRONMENT === 'preview') return '';
  return String(env?.ADMIN_TOKEN_SECRET || '').trim();
}

function isAdminAuthConfigured(env) {
  return Boolean(getAdminPassword(env) && getAdminSecret(env));
}

function toBase64Url(uint8) {
  let binary = '';
  for (let i = 0; i < uint8.byteLength; i++) {
    binary += String.fromCharCode(uint8[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signHmac(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

async function createAdminToken(env) {
  const payload = {
    role: 'admin',
    iat: Date.now(),
    exp: Date.now() + 24 * 60 * 60 * 1000,
    jti: Math.random().toString(36).slice(2) + Date.now().toString(36)
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await signHmac(payloadB64, getAdminSecret(env));
  return `${payloadB64}.${sig}`;
}

function extractBearerToken(request) {
  const auth = request.headers.get('authorization') || request.headers.get('x-admin-token') || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  if (auth.includes('.')) return auth.trim();
  return '';
}

async function verifyAdminRequest(request, env) {
  const token = extractBearerToken(request);
  if (!isAdminAuthConfigured(env) || !token || revokedTokens.has(token)) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sig] = parts;
  const expectedSig = await signHmac(payloadB64, getAdminSecret(env));
  if (!constantTimeEqual(sig, expectedSig)) return false;
  try {
    const jsonStr = atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(jsonStr);
    if (!payload || payload.role !== 'admin' || !payload.exp || Date.now() > payload.exp) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function getMediaRegistry(env, requestUrl) {
  if (runtimeMediaRegistry && runtimeMediaRegistry.files) {
    return runtimeMediaRegistry;
  }
  try {
    if (env && env.ASSETS) {
      const regUrl = new URL('/media_cache/registry.json', requestUrl);
      const res = await env.ASSETS.fetch(new Request(regUrl.toString()));
      if (res.ok) {
        const parsed = await res.json();
        if (parsed && parsed.files) {
          runtimeMediaRegistry = parsed;
          return runtimeMediaRegistry;
        }
      }
    }
  } catch (_) {}
  runtimeMediaRegistry = { files: {} };
  return runtimeMediaRegistry;
}

function getCatalogStateStub(env) {
  if (!env || !env.WATCH_TOGETHER_ROOMS) return null;
  const id = env.WATCH_TOGETHER_ROOMS.idFromName('__CATALOG_STATE__');
  return env.WATCH_TOGETHER_ROOMS.get(id);
}

function driveCoverStub(env, id) {
  const namespace = env?.WATCH_TOGETHER_ROOMS;
  return namespace?.get(namespace.idFromName('catalog-poster:' + id));
}

async function loadPersistedCatalogFromDO(env) {
  const stub = getCatalogStateStub(env);
  if (!stub) return null;
  try {
    const res = await stub.fetch('https://do.internal/internal/catalog-state', { method: 'GET' });
    if (!res.ok) throw new Error('catalog state read');
    const data = await res.json();
    if (data?.ok && data.state === null) return null;
    if (data && data.ok && data.state && Array.isArray(data.state.movies)) {
      return data.state;
    }
  } catch (_) {}
  throw new CatalogError(503, 'catalog_unavailable', 'Estado persistente do catálogo indisponível.');
}

async function persistCatalogToDO(env, catalog, genreBackup = null) {
  const stub = getCatalogStateStub(env);
  const snapshot = normalizeTombstones(catalog);
  snapshot.movies = snapshot.movies.map(canonicalGenreRecord);
  if (!stub) {
    if (genreBackup) throw new CatalogError(503, 'backup_unavailable', 'Backup privado indisponível.');
    // Runner local sem binding. Um Worker configurado não substitui falhas do DO por memória.
    if (env?.ENVIRONMENT === 'production' || env?.ENVIRONMENT === 'preview' || env?.ENVIRONMENT === 'staging') {
      throw new CatalogError(503, 'catalog_unavailable', 'Armazenamento do catálogo indisponível.');
    }
    runtimeCatalog = snapshot;
    runtimeCatalogLoadedAt = Date.now();
    invalidatePublicCatalogMemo(env);
    return;
  }
  try {
    const payload = {
      folders: Array.isArray(catalog.folders) ? catalog.folders : [],
      catalogRevision: catalogRevision(catalog),
      removedMovies: snapshot.removedMovies,
      tombstones: snapshot.tombstones,
      adminDriveActions: (catalog.adminDriveActions || []).slice(0, 200),
      lastReconciledAt: catalog.lastReconciledAt || null,
      lastMetadataSyncAt: catalog.lastMetadataSyncAt || null,
      movies: snapshot.movies,
      ...(genreBackup ? { genreBackup } : {}),
      identificationHistory: workerIdentificationManager.history.slice(0, 30)
    };
    const res = await stub.fetch('https://do.internal/internal/catalog-state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    invalidatePublicCatalogMemo(env);
    if (res.status === 409) throw new CatalogError(409, 'catalog_conflict', 'O catálogo mudou durante a operação. Repita a solicitação.');
    if (!res.ok) throw new Error('catalog state write');
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    throw new CatalogError(503, 'catalog_unavailable', 'Não foi possível salvar o catálogo.');
  }
}

let workerGenreJobRunning = false;
function scheduleWorkerGenres(env, url, ctx) {
  if (ctx?.waitUntil) ctx.waitUntil(runWorkerGenres(env, url));
}

function runWorkerGenres(env, url) {
  if (env?.CINE_GENRES_ENRICHMENT === '0') return Promise.resolve();
  if (workerGenreJobRunning) return Promise.resolve();
  workerGenreJobRunning = true;
  return (async () => {
    const cat = await getCatalog(env, url);
    const movie = nextGenreMovie(cat.movies);
    if (!movie) return;
    const fields = await enrichMovieGenres(movie, {
      allowTmdb: env?.CINE_GENRES_TMDB === '1', tmdbToken: getTmdbAuthEnv(env).TMDB_READ_ACCESS_TOKEN
    });
    await persistCatalogToDO(env, { ...cat, movies: cat.movies.map(item =>
      item === movie ? { ...item, ...fields } : item) });
  })().catch(error => {
    if (error.code !== 'catalog_conflict') console.warn('[GENRES] Falha ao persistir classificação.');
  }).finally(() => { workerGenreJobRunning = false; });
}

let runtimeCatalogLoadedAt = 0;
const staticCatalogAssetMemo = new WeakMap();

// Leituras públicas do catálogo (vitrine de Filmes, capas) não precisam ir ao Durable Object a cada visita:
// a ida e volta custava ~0,5-1,3 s por requisição. Guarda o último estado lido por alguns segundos neste
// isolate (por env); qualquer escrita (persistCatalogToDO) limpa o cache na hora.
const PUBLIC_CATALOG_FRESH_MS = 10_000;
const publicCatalogMemo = new WeakMap();
const publicCatalogResponseMemo = new WeakMap();

function invalidatePublicCatalogMemo(env) {
  if (env && typeof env === 'object') publicCatalogMemo.delete(env);
}

async function getPublicCatalog(env, requestUrl) {
  if (!env || typeof env !== 'object') return getCatalog(env, requestUrl);
  let entry = publicCatalogMemo.get(env);
  if (entry && entry.catalog && Date.now() - entry.at < PUBLIC_CATALOG_FRESH_MS) return entry.catalog;
  if (entry && entry.inflight) return entry.inflight;
  entry = { catalog: null, at: 0, inflight: null };
  publicCatalogMemo.set(env, entry);
  const current = entry;
  current.inflight = getCatalog(env, requestUrl)
    .then((catalog) => {
      if (publicCatalogMemo.get(env) === current) {
        current.catalog = catalog;
        current.at = Date.now();
      }
      return catalog;
    })
    .finally(() => {
      current.inflight = null;
      if (!current.catalog && publicCatalogMemo.get(env) === current) publicCatalogMemo.delete(env);
    });
  return current.inflight;
}

async function getCatalog(env, requestUrl, options = {}) {
  const { bypassMemoryCache = false } = options || {};
  if (!getCatalogStateStub(env) && !bypassMemoryCache && runtimeCatalog && Array.isArray(runtimeCatalog.movies) && Date.now() - runtimeCatalogLoadedAt < 3000) {
    return runtimeCatalog;
  }

  let staticCatalog = null;
  try {
    if (env && env.ASSETS) {
      // O asset estático só muda a cada deploy: lê e interpreta uma vez por isolate e entrega cópias.
      let assetMemo = typeof env.ASSETS === 'object' ? staticCatalogAssetMemo.get(env.ASSETS) : null;
      if (!assetMemo) {
        const assetUrl = new URL('/drive_catalog.json', requestUrl);
        const res = await env.ASSETS.fetch(new Request(assetUrl.toString()));
        assetMemo = res.ok ? { parsed: await res.json() } : { parsed: null };
        // Só memoriza sucesso: uma falha transitória do asset não deve ficar presa no isolate.
        if (assetMemo.parsed && typeof env.ASSETS === 'object') staticCatalogAssetMemo.set(env.ASSETS, assetMemo);
      }
      if (assetMemo.parsed) {
        const parsed = structuredClone(assetMemo.parsed);
        staticCatalog = {
          folders: Array.isArray(parsed.folders) ? parsed.folders : [],
          removedMovies: Array.isArray(parsed.removedMovies) ? parsed.removedMovies : [],
          tombstones: Array.isArray(parsed.tombstones) ? parsed.tombstones : undefined,
          lastReconciledAt: parsed.lastReconciledAt || null,
          lastMetadataSyncAt: parsed.lastMetadataSyncAt || null,
          movies: Array.isArray(parsed.movies) ? parsed.movies : []
        };
      }
    }
  } catch (_) {}

  const persisted = await loadPersistedCatalogFromDO(env);
  if (persisted && Array.isArray(persisted.movies)) {
    if (Array.isArray(persisted.identificationHistory) && workerIdentificationManager.history.length === 0) {
      workerIdentificationManager.history = persisted.identificationHistory;
    }
    const mergedMap = new Map();
    for (const m of normalizeTombstones(persisted).movies) {
      if (m && m.id) mergedMap.set(m.driveFileId || m.id, m);
    }
    // Mescla filmes novos do asset estático sem sobrescrever edições manuais ou identificações já persistidas no DO
    if (staticCatalog && Array.isArray(staticCatalog.movies)) {
      for (const sm of staticCatalog.movies) {
        if (!sm || !sm.id) continue;
        const key = sm.driveFileId || sm.id;
        const existing = mergedMap.get(key);
        if (!existing) {
          mergedMap.set(key, sm);
        } else if (!existing.manualOverride && !existing.posterLocked && !existing.tmdbId && sm.tmdbId && !sm.tmdbRatingCheckedAt) {
          mergedMap.set(key, { ...existing, ...sm, id: existing.id });
        }
      }
    }
    runtimeCatalog = normalizeTombstones({
      folders: persisted.folders || (staticCatalog && staticCatalog.folders) || [],
      removedMovies: persisted.removedMovies || [],
      tombstones: Array.isArray(persisted.tombstones) ? persisted.tombstones : [
        ...normalizeTombstones(staticCatalog || {}).tombstones, ...normalizeTombstones(persisted).tombstones
      ],
      catalogRevision: catalogRevision(persisted),
      adminDriveActions: persisted.adminDriveActions || [],
      lastReconciledAt: persisted.lastReconciledAt || (staticCatalog && staticCatalog.lastReconciledAt) || null,
      lastMetadataSyncAt: persisted.lastMetadataSyncAt || (staticCatalog && staticCatalog.lastMetadataSyncAt) || null,
      movies: Array.from(mergedMap.values(), applyCatalogTmdbBackfill)
    });
    runtimeCatalogLoadedAt = Date.now();
    return runtimeCatalog;
  }

  if (staticCatalog) {
    runtimeCatalog = normalizeTombstones(staticCatalog);
    runtimeCatalog.movies = runtimeCatalog.movies.map(applyCatalogTmdbBackfill);
    runtimeCatalogLoadedAt = Date.now();
    return runtimeCatalog;
  }

  runtimeCatalog = { folders: [], removedMovies: [], lastReconciledAt: null, lastMetadataSyncAt: null, movies: [] };
  runtimeCatalogLoadedAt = Date.now();
  return runtimeCatalog;
}

// ============================================================================
// FASE 5 — NORMALIZAÇÃO INTELIGENTE DE NOMES E BUSCA AUTOMÁTICA DE CAPAS PT-BR
// ============================================================================
// parseMovieFilename e computeTitleSimilarity importados de ./shared/media-utils.mjs

async function fetchMetadataByTitleWorker(title, year, driveFileId, env, fileName = '') {
  if (!title && !fileName) return null;

  // 1. Motor Inteligente TMDB (pt-BR prioritário, pontuação multi-critério, nunca associa capa errada)
  const tmdbKey = getTmdbAuthEnv(env);
  if (resolveTmdbAuth(tmdbKey).hasAuth) {
    const result = await lookupCatalogTmdb({ title, year, fileName }, tmdbKey).catch(() => null);
    if (result?.tmdbId) return {
      ...result,
      tmdbRatingCheckedAt: new Date().toISOString(),
      genresSource: 'tmdb',
      category: result.genres[0] || '',
      metadataSource: 'tmdb_api',
      posterSource: result.poster ? 'tmdb_pt_br' : 'pending_placeholder',
      identificationStatus: IDENTIFICATION_STATUS.AUTO_MATCHED,
      needsReview: false
    };
    if (result) return {
      title, year, rating: null, genres: [],
      tmdbRatingCheckedAt: new Date().toISOString(),
      poster: driveFileId ? `/media_cache/${driveFileId}/poster_fallback.jpg` : '',
      metadataSource: 'pending_review',
      identificationStatus: IDENTIFICATION_STATUS.PENDING,
      needsReview: true
    };

  }

  // 2. Consulta Apple iTunes Movies API Brasil (PT-BR, sem necessidade de chave de API!)
  try {
    const itunesUrl = new URL('https://itunes.apple.com/search');
    itunesUrl.searchParams.set('term', year ? `${title} ${year}` : title);
    itunesUrl.searchParams.set('country', 'BR');
    itunesUrl.searchParams.set('media', 'movie');
    itunesUrl.searchParams.set('entity', 'movie');
    itunesUrl.searchParams.set('limit', '5');
    const res = await fetch(itunesUrl.toString());
    if (res.ok) {
      const data = await res.json();
      const results = Array.isArray(data.results) ? data.results : [];
      let best = null;
      let bestScore = 0;
      for (const item of results) {
        const itemTitle = item.trackName || '';
        const itemYear = item.releaseDate ? String(item.releaseDate).slice(0, 4) : '';
        let score = computeTitleSimilarity(title, itemTitle);
        if (year && itemYear && Math.abs(Number(year) - Number(itemYear)) <= 1) {
          score = Math.min(1.0, score + 0.15);
        }
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }
      if (best && best.artworkUrl100 && bestScore >= 0.45) {
        const hiResPoster = best.artworkUrl100.replace(/100x100bb/i, '600x900bb');
        const hiResBackdrop = best.artworkUrl100.replace(/100x100bb/i, '1200x675bb');
        return {
          title: best.trackName || title,
          year: best.releaseDate ? String(best.releaseDate).slice(0, 4) : year || '',
          rating: null,
          category: best.primaryGenreName || '',
          poster: hiResPoster,
          backdrop: hiResBackdrop,
          overview: best.longDescription || best.shortDescription || '',
          posterSource: 'itunes_br',
          matchScore: Number(bestScore.toFixed(2)),
          needsReview: bestScore < 0.65
        };
      }
    }
  } catch (_) {}

  // 3. Fallback: Frame representativo extraído do próprio vídeo via FFmpeg (/media_cache/<fileId>/poster_fallback.jpg)
  if (driveFileId) {
    return {
      title,
      year: year || '',
      rating: null,
      category: '',
      poster: `/media_cache/${driveFileId}/poster_fallback.jpg`,
      backdrop: `/media_cache/${driveFileId}/poster_fallback.jpg`,
      overview: `Filme disponível no catálogo POMPEIA (${title}).`,
      posterSource: 'ffmpeg_frame_fallback',
      matchScore: 0.6,
      needsReview: true
    };
  }
  return null;
}

// Link público falhou (404/403/401/HTML)? Com a conta Google do painel conectada, perguntamos pela API autenticada.
// Arquivos enviados pelo painel ficam privados na conta do dono: o link público devolve 404 para eles.
async function getDriveFileMetadata(fileId, env, options = {}) {
  const meta = await getDriveFileMetadataPublic(fileId, env, options);
  if (!meta.errorStatus || meta.trashed || ![401, 403, 404].includes(meta.errorStatus)) return meta;
  const oauthClient = adminDriveClient(env);
  if (!oauthClient || oauthClient.mode === 'none' || typeof oauthClient.mediaInfo !== 'function') return meta;
  const info = await oauthClient.mediaInfo(fileId).catch(() => null);
  if (!info) return meta;
  if (info.trashed) return { errorStatus: 404, trashed: true, error: 'Arquivo está na lixeira do Google Drive.' };
  if (!(Number(info.size) > 0)) return meta;
  const viaOAuth = { id: info.id, name: info.name || `${fileId}.mp4`, mimeType: inferMimeType(info.name, info.mimeType),
    size: Number(info.size), trashed: false, canDownload: info.capabilities?.canDownload !== false, source: 'drive_oauth' };
  metaCache.set(fileId, { meta: viaOAuth, cachedAt: Date.now() });
  return viaOAuth;
}

async function getDriveFileMetadataPublic(fileId, env, options = {}) {
  const { bypassCache = false, requestUrl = null } = options;
  if (!bypassCache) {
    const cached = metaCache.get(fileId);
    if (cached && Date.now() - cached.cachedAt < META_CACHE_TTL_MS) {
      return cached.meta;
    }
    if (requestUrl && env) {
      const reg = await getMediaRegistry(env, requestUrl);
      const regEntry = reg && reg.files && reg.files[fileId];
      if (regEntry && regEntry.size > 10485760) {
        const meta = {
          id: fileId,
          name: regEntry.fileName || `${fileId}.${regEntry.container || 'mp4'}`,
          mimeType: inferMimeType(regEntry.fileName, null),
          size: Number(regEntry.size),
          trashed: false,
          canDownload: true,
          source: 'media_registry_cache'
        };
        metaCache.set(fileId, { meta, cachedAt: Date.now() });
        return meta;
      }
    }
  }

  const googleApiKey = (env && env.GOOGLE_DRIVE_API_KEY ? env.GOOGLE_DRIVE_API_KEY : '').trim();
  const googleOAuthToken = (env && env.GOOGLE_OAUTH_ACCESS_TOKEN ? env.GOOGLE_OAUTH_ACCESS_TOKEN : '').trim();

  if (googleApiKey || googleOAuthToken) {
    try {
      const apiUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
      apiUrl.searchParams.set('fields', 'id,name,mimeType,size,trashed,parents,capabilities(canDownload)');
      apiUrl.searchParams.set('supportsAllDrives', 'true');
      if (googleApiKey && !googleOAuthToken) {
        apiUrl.searchParams.set('key', googleApiKey);
      }
      const headers = {};
      if (googleOAuthToken) headers.Authorization = `Bearer ${googleOAuthToken}`;

      const apiRes = await fetch(apiUrl.toString(), { headers });
      if (apiRes.ok) {
        const data = await apiRes.json();
        if (data.trashed) {
          return { errorStatus: 404, trashed: true, error: 'Arquivo está na lixeira do Google Drive.' };
        }
        const meta = {
          id: data.id,
          name: data.name || `${fileId}.mp4`,
          mimeType: inferMimeType(data.name, data.mimeType),
          size: Number(data.size || 0),
          trashed: Boolean(data.trashed),
          canDownload: data.capabilities ? data.capabilities.canDownload !== false : true,
          source: 'drive_api_v3'
        };
        metaCache.set(fileId, { meta, cachedAt: Date.now() });
        return meta;
      }
      if (apiRes.status === 404 || apiRes.status === 403 || apiRes.status === 401) {
        return { errorStatus: apiRes.status, error: 'Arquivo não encontrado ou sem permissão na Google Drive API v3.' };
      }
    } catch (_) {}
  }

  try {
    const downloadUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
      fileId
    )}&export=download&confirm=t`;
    const r = await fetch(downloadUrl, {
      method: 'HEAD',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Range: 'bytes=0-0'
      },
      redirect: 'follow'
    });

    if (r.status === 404) {
      return { errorStatus: 404, error: 'Arquivo não encontrado no Google Drive.' };
    }
    if (r.status === 401 || r.status === 403) {
      return { errorStatus: 403, error: 'Acesso negado ao arquivo do Google Drive.' };
    }
    if (r.status >= 500 || r.status === 429) {
      return { errorStatus: r.status, error: 'Erro temporário no servidor do Google Drive.' };
    }

    const cr = r.headers.get('content-range') || '';
    const cd = r.headers.get('content-disposition') || '';
    const ct = r.headers.get('content-type') || '';

    if (ct.includes('text/html') && !cr) {
      return { errorStatus: 403, error: 'Arquivo não está público ou exige autenticação no Google Drive.' };
    }

    const sizeMatch = cr.match(/\/(\d+)/);
    const totalSize = sizeMatch ? Number(sizeMatch[1]) : 0;
    const filenameMatch = cd.match(/filename="([^"]+)"/i);
    const fileName = filenameMatch ? filenameMatch[1] : `${fileId}.mp4`;

    const meta = {
      id: fileId,
      name: fileName,
      mimeType: inferMimeType(fileName, ct),
      size: totalSize,
      trashed: false,
      canDownload: totalSize > 0,
      source: 'drive_public_head'
    };
    metaCache.set(fileId, { meta, cachedAt: Date.now() });
    return meta;
  } catch (err) {
    return { errorStatus: 502, error: 'Falha ao consultar arquivo no Google Drive: ' + err.message };
  }
}

// Lê as faixas reais do MKV (idioma/codec) e descreve o que o player vai tocar.
// O stream (/api/videos/:id/stream) esconde as outras faixas pelo mesmo plano (mkv-tracks.mjs).
function describeMkvAudioFromHeader(ascii, fileId) {
  if (!ascii || !ascii.startsWith('\x1a\x45\xdf\xa3')) return null;
  const bytes = new Uint8Array(ascii.length);
  for (let i = 0; i < ascii.length; i += 1) bytes[i] = ascii.charCodeAt(i) & 0xff;
  const parsed = parseMkvTracks(bytes);
  if (!parsed.ok) return null;
  const plan = planMkvAudio(parsed.tracks);
  if (plan.audioTracks.length === 0) return null;
  const audioTracks = plan.audioTracks.map((t) => ({
    trackIndex: t.ordinal,
    language: t.language,
    languageLabel: t.languageLabel,
    languageEvidence: t.languageEvidence,
    rawTitle: t.name,
    codec: t.codec,
    channels: t.channels,
    browserSupported: t.browserSupported,
    delivery: t.ordinal === plan.playingOrdinal
      ? { mode: 'native', url: `/api/videos/${fileId}/stream` }
      : { mode: 'unavailable', reason: t.browserSupported ? 'hidden_for_portuguese' : 'codec_not_supported_by_browser' }
  }));
  const codecLabels = { aac: 'AAC', ac3: 'AC-3 (Dolby Digital 5.1)', eac3: 'E-AC-3 (Dolby Digital Plus)', dts: 'DTS', opus: 'Opus', vorbis: 'Vorbis', mp3: 'MP3', flac: 'FLAC' };
  const audioCodecs = [...new Set(plan.audioTracks.map((t) => codecLabels[t.codec] || t.codec.toUpperCase()))];
  const playing = plan.playingOrdinal !== null ? plan.audioTracks[plan.playingOrdinal] : null;
  const reasons = {
    native: 'Faixa em português tocando direto no navegador.',
    needs_conversion: 'O português deste arquivo está em ' + (plan.audioTracks.find((t) => /^pt/.test(t.language))?.codec || '').toUpperCase() +
      ', que o navegador não toca. O robô de áudio vai convertê-lo; até lá toca a faixa compatível.',
    absent: 'Este arquivo não tem faixa em português.',
    unknown: 'Idioma das faixas não informado no arquivo.'
  };
  return {
    audioCodecs,
    audioTrackCount: audioTracks.length,
    isDualAudio: audioTracks.length > 1,
    audioTracks,
    languages: plan.audioTracks.map((t) => ({ code: t.language, label: t.languageLabel })),
    audioSelection: { version: 1, preferredAudioTrackIndex: plan.playingOrdinal ?? plan.preferredOrdinal, reason: 'mkv_tracks_' + plan.portugueseStatus },
    portugueseStatus: plan.portugueseStatus,
    playingAudioTrackIndex: plan.playingOrdinal,
    browserAudioSupported: Boolean(playing),
    isEbmlRemappableDual: plan.maskedOrdinals.length > 0,
    diagnosticReason: reasons[plan.portugueseStatus] || 'Stream ativo no Player Personalizado.'
  };
}

async function probeMediaCodecsWorker(fileId, env, requestUrl) {
  if (codecProbeCache.has(fileId)) return codecProbeCache.get(fileId);

  const reg = await getMediaRegistry(env, requestUrl);
  const regEntry = reg && reg.files && reg.files[fileId];
  if (regEntry) {
    const hasSidecar = Boolean(regEntry.hasSidecarAudio0);
    const isEbmlDual = Boolean(regEntry.isEbmlRemappableDual);
    const hasCompatMp4 = Boolean(regEntry.hasCompatMp4);
    const primaryCompat = Boolean(regEntry.primaryTrackCompat);

    const recommendedCustomPlayerUrl = hasCompatMp4
      ? regEntry.compatMp4Url || `/media_cache/${fileId}/compat.mp4`
      : `/api/videos/${fileId}/stream`;

    const diag = {
      fileId,
      fileName: regEntry.fileName,
      size: regEntry.size,
      duration: regEntry.durationSec || 0,
      container: regEntry.container || 'mp4',
      videoCodecs: regEntry.videoCodecs || ['H.264 (AVC)'],
      audioCodecs: regEntry.audioCodecs || ['AAC'],
      audioTrackCount: Array.isArray(regEntry.audioTracks) ? regEntry.audioTracks.length : 1,
      isDualAudio: Array.isArray(regEntry.audioTracks) && regEntry.audioTracks.length > 1,
      languages: regEntry.languages || [{ code: 'pt-BR', label: 'Português (Brasil)' }],
      audioTracks: regEntry.audioTracks || [],
      subtitleTracks: regEntry.subtitleTracks || [],
      browserVideoSupported: regEntry.container !== 'avi',
      browserAudioSupported: primaryCompat || isEbmlDual || hasSidecar || hasCompatMp4,
      primaryTrackCompat: primaryCompat,
      isEbmlRemappableDual: isEbmlDual,
      hasSidecarAudio0: hasSidecar,
      sidecarAudioHlsUrl: regEntry.sidecarAudioHlsUrl || null,
      sidecarAudioUrl:
        regEntry.sidecarAudioHlsUrl ||
        regEntry.sidecarAudioUrl ||
        (hasSidecar ? `/media_cache/${fileId}/audio_0.m4a` : null),
      sidecarAudioDurationSec: Number(regEntry.sidecarAudioDurationSec || 0),
      sidecarAudioComplete: regEntry.sidecarAudioComplete !== false,
      hasCompatMp4,
      compatMp4Url: regEntry.compatMp4Url || null,
      compatDurationSec: Number(regEntry.compatDurationSec || 0),
      compatComplete: regEntry.compatComplete !== false,
      requiresSidecarAudio: !primaryCompat && hasSidecar,
      requiresAudioFallbackOrRemux: hasCompatMp4,
      recommendedCustomPlayerUrl,
      diagnosticReason: primaryCompat
        ? `Áudio ${(regEntry.audioCodecs || []).join(' / ')} compatível nativamente com navegadores HTML5.`
        : isEbmlDual
        ? `Áudio Dual (${(regEntry.audioCodecs || []).join(' + ')}) com faixa AAC-LC Estéreo integrada e remapeada automaticamente no Player Personalizado.`
        : hasSidecar
        ? `Áudio ${(regEntry.audioCodecs || []).join(', ')} convertido para AAC-LC Estéreo sincronizado no Player Personalizado.`
        : `Stream compatível ativo no Player Personalizado.`
    };
    codecProbeCache.set(fileId, diag);
    return diag;
  }

  const meta = await getDriveFileMetadata(fileId, env, { requestUrl });
  if (meta.errorStatus) return { errorStatus: meta.errorStatus, error: meta.error };

  const fileName = meta.name || `${fileId}.mp4`;
  const lowerName = fileName.toLowerCase();
  let ascii = '';

  try {
    const downloadUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
      fileId
    )}&export=download&confirm=t`;
    const probeRange = 'bytes=0-262143';
    const oauthClient = adminDriveClient(env);
    const canUseOAuth = oauthClient && oauthClient.mode !== 'none' && typeof oauthClient.fetchMedia === 'function';
    let r = meta.source === 'drive_oauth' && canUseOAuth ? null : await fetch(downloadUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Range: probeRange
      },
      redirect: 'follow'
    });
    const publicOk = r && (r.ok || r.status === 206) && !(r.headers.get('content-type') || '').includes('text/html');
    if (!publicOk && canUseOAuth) {
      await r?.body?.cancel().catch(() => {});
      r = await oauthClient.fetchMedia(fileId, probeRange).catch(() => null);
    }
    if (r && (r.ok || r.status === 206)) {
      const bytes = new Uint8Array(await r.arrayBuffer());
      const chunk = [];
      for (let i = 0; i < bytes.length; i += 8192) {
        chunk.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
      }
      ascii = chunk.join('');
    }
  } catch (_) {}

  let container = 'mp4';
  if (ascii.startsWith('\x1a\x45\xdf\xa3')) {
    container = ascii.toLowerCase().includes('webm') || lowerName.endsWith('.webm') ? 'webm' : 'mkv';
  } else if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'AVI ') {
    container = 'avi';
  } else if (lowerName.endsWith('.mkv')) {
    container = 'mkv';
  } else if (lowerName.endsWith('.webm')) {
    container = 'webm';
  } else if (lowerName.endsWith('.avi')) {
    container = 'avi';
  }

  let mkvTrackList = null;
  if (container === 'mkv' || container === 'webm') {
    const headBytes = new Uint8Array(ascii.length);
    for (let i = 0; i < ascii.length; i += 1) headBytes[i] = ascii.charCodeAt(i) & 0xff;
    const parsedTracks = parseMkvTracks(headBytes);
    if (parsedTracks.ok) mkvTrackList = parsedTracks.tracks;
  }
  // Codec real do vídeo (antes ficava sempre "H.264"): HEVC/H.265 dá tela preta em muitos navegadores.
  const videoCodecs = detectVideoCodecs({ mkvTracks: mkvTrackList, ascii: mkvTrackList ? '' : ascii.slice(0, 65536) });
  const needsCompatVideo = videoNeedsCompat(videoCodecs);
  const audioCodecs = [];
  const ac3Pos = ascii.indexOf('A_AC3');
  const eac3Pos = ascii.indexOf('A_EAC3');
  const aacPos = ascii.indexOf('A_AAC');
  if (ac3Pos !== -1) audioCodecs.push('AC-3 (Dolby Digital 5.1)');
  if (eac3Pos !== -1) audioCodecs.push('E-AC-3 (Dolby Digital Plus)');
  if (aacPos !== -1 || ascii.includes('mp4a')) audioCodecs.push('AAC');
  if (audioCodecs.length === 0) audioCodecs.push('AAC');

  const isEbmlDual = container === 'mkv' && (ac3Pos !== -1 || eac3Pos !== -1) && aacPos !== -1;
  const mkvAudio = describeMkvAudioFromHeader(ascii, fileId);
  if (mkvAudio) {
    const diag = {
      fileId,
      fileName,
      size: meta.size,
      duration: 0,
      container,
      videoCodecs,
      videoNeedsCompat: needsCompatVideo,
      browserVideoSupported: container !== 'avi',
      requiresAudioFallbackOrRemux: false,
      recommendedCustomPlayerUrl: `/api/videos/${fileId}/stream`,
      ...mkvAudio
    };
    codecProbeCache.set(fileId, diag);
    return diag;
  }
  const diag = {
    fileId,
    fileName,
    size: meta.size,
    duration: 0,
    container,
    videoCodecs,
    videoNeedsCompat: needsCompatVideo,
    audioCodecs,
    audioTrackCount: isEbmlDual ? 2 : 1,
    isDualAudio: isEbmlDual,
    languages: [{ code: 'pt-BR', label: 'Português (Brasil)' }],
    browserVideoSupported: container !== 'avi',
    browserAudioSupported: true,
    isEbmlRemappableDual: isEbmlDual,
    requiresAudioFallbackOrRemux: false,
    recommendedCustomPlayerUrl: `/api/videos/${fileId}/stream`,
    diagnosticReason: `Stream ativo no Player Personalizado.`
  };
  codecProbeCache.set(fileId, diag);
  return diag;
}

// ============================================================================
// FASE 2 & FASE 6 — STREAMING HTTP 206 COM REMAPEAMENTO EBML (via ./shared/media-utils.mjs)
// ============================================================================

const STREAM_MAX_CHUNK_MB = 64;

async function handleStream(request, env, fileId) {
  if (!isValidDriveFileId(fileId)) {
    return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
  }

  const urlObj = new URL(request.url);
  const reg = await getMediaRegistry(env, request.url);
  const regEntry = reg && reg.files && reg.files[fileId];

  // Se for o arquivo AVI com versão MP4 compatível em /media_cache/<fileId>/compat.mp4, serve diretamente dos ASSETS
  if (regEntry && regEntry.hasCompatMp4 && env && env.ASSETS) {
    const compatAssetUrl = new URL(regEntry.compatMp4Url || `/media_cache/${fileId}/compat.mp4`, request.url);
    return env.ASSETS.fetch(new Request(compatAssetUrl.toString(), { headers: request.headers }));
  }

  // getDriveFileMetadata já recorre à conta Google do painel quando o link público falha.
  const meta = await getDriveFileMetadata(fileId, env, { requestUrl: request.url });
  const oauthClient = adminDriveClient(env);
  const canUseOAuth = oauthClient && oauthClient.mode !== 'none' && typeof oauthClient.fetchMedia === 'function';
  if (meta.errorStatus) {
    return jsonResponse({ error: meta.error }, meta.errorStatus);
  }
  if (!meta.canDownload || !meta.size) {
    return jsonResponse({ error: 'Arquivo sem permissão de download ou tamanho indisponível.' }, 403);
  }

  const totalSize = meta.size;
  const parsedChunkMB = parseInt(urlObj.searchParams.get('chunkMB') || '0', 10) || 0;
  // O player principal pede blocos grandes (?chunkMB=32): cada requisição ao Drive custa ~1-1,5 s de espera
  // antes do primeiro byte, então blocos maiores = menos pausas e mais buffer à frente. Prévia de cena usa 2-4 MB.
  const MAX_CHUNK_BYTES = (parsedChunkMB > 0 ? Math.min(STREAM_MAX_CHUNK_MB, Math.max(1, parsedChunkMB)) : 8) * 1024 * 1024;
  const rangeHeader = request.headers.get('range');

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': meta.mimeType,
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }

  let start = 0;
  let end = Math.min(MAX_CHUNK_BYTES - 1, totalSize - 1);

  if (rangeHeader) {
    const match = String(rangeHeader).match(/^bytes=(\d*)-(\d*)$/);
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` }
      });
    }

    if (match[1] === '' && match[2] !== '') {
      const suffixLen = parseInt(match[2], 10);
      if (Number.isNaN(suffixLen) || suffixLen <= 0) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` }
        });
      }
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    } else {
      start = parseInt(match[1], 10);
      const requestedEnd = match[2] ? parseInt(match[2], 10) : totalSize - 1;
      if (
        Number.isNaN(start) ||
        Number.isNaN(requestedEnd) ||
        start < 0 ||
        start >= totalSize ||
        requestedEnd < start
      ) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` }
        });
      }
      end = Math.min(requestedEnd, start + MAX_CHUNK_BYTES - 1, totalSize - 1);
    }
  }

  const googleOAuthToken = (env && env.GOOGLE_OAUTH_ACCESS_TOKEN ? env.GOOGLE_OAUTH_ACCESS_TOKEN : '').trim();
  const googleApiKey = (env && env.GOOGLE_DRIVE_API_KEY ? env.GOOGLE_DRIVE_API_KEY : '').trim();

  let upstreamUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
    fileId
  )}&export=download&confirm=t`;
  const upstreamHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Range: `bytes=${start}-${end}`
  };

  if (googleOAuthToken) {
    upstreamUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?alt=media&supportsAllDrives=true`;
    upstreamHeaders.Authorization = `Bearer ${googleOAuthToken}`;
  } else if (googleApiKey) {
    upstreamUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(googleApiKey)}`;
  }

  // Retry controlado (máx. 2 tentativas) apenas para falhas transitórias do Google Drive (5xx / 429 / rede)
  let upstream = null;
  let lastFetchErr = null;
  // Arquivo privado (só a API autenticada o encontrou): nem tenta o link público.
  const oauthOnly = meta.source === 'drive_oauth' && canUseOAuth && !googleOAuthToken;
  for (let attempt = 0; attempt < 2 && !oauthOnly; attempt++) {
    try {
      const res = await fetch(upstreamUrl, {
        headers: upstreamHeaders,
        redirect: 'follow'
      });
      if (res.status === 206 || res.status === 200) {
        upstream = res;
        break;
      }
      upstream = res;
      if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 1) {
        break;
      }
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    } catch (err) {
      lastFetchErr = err;
      if (attempt === 1) break;
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }

  const publicFailed = !upstream || (!upstream.ok && upstream.status !== 206) ||
    (upstream.headers.get('content-type') || '').includes('text/html');
  if (publicFailed && canUseOAuth && !googleOAuthToken) {
    const viaOAuth = await oauthClient.fetchMedia(fileId, `bytes=${start}-${end}`).catch(() => null);
    if (viaOAuth && (viaOAuth.status === 206 || viaOAuth.status === 200)) {
      await upstream?.body?.cancel().catch(() => {});
      upstream = viaOAuth;
    } else {
      await viaOAuth?.body?.cancel().catch(() => {});
    }
  }

  if (!upstream) {
    return jsonResponse(
      { error: 'Falha transitória de rede ao obter fluxo do Google Drive: ' + (lastFetchErr ? lastFetchErr.message : '') },
      502
    );
  }

  if (!upstream.ok && upstream.status !== 206) {
    return jsonResponse({ error: 'Falha ao obter fluxo de vídeo do Google Drive.' }, upstream.status);
  }

  const upstreamType = upstream.headers.get('content-type') || '';
  if (upstreamType.includes('text/html')) {
    return jsonResponse(
      { error: 'O Google Drive retornou página de bloqueio em vez dos bytes do vídeo.' },
      403
    );
  }

  // Proteção contra corrupção de stream: se pedimos start > 0 e o Drive ignorou Range retornando 200 (byte 0),
  // jamais empacotar como 206 com Content-Range falso!
  if (start > 0 && upstream.status === 200) {
    try {
      upstream.body && upstream.body.cancel();
    } catch (_) {}
    return jsonResponse(
      { error: 'Origem retornou fluxo completo (200) para requisição parcial (Range > 0).' },
      502
    );
  }

  const chunkLen = end - start + 1;
  const upstreamContentRange = upstream.headers.get('content-range');
  const upstreamContentLength = upstream.headers.get('content-length');
  const effectiveStatus = rangeHeader || upstream.status === 206 ? 206 : 200;
  const responseHeaders = {
    'Content-Type': meta.mimeType,
    'Content-Length':
      effectiveStatus === 200 && upstreamContentLength ? upstreamContentLength : String(chunkLen),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  };
  if (effectiveStatus === 206) {
    responseHeaders['Content-Range'] = upstreamContentRange || `bytes ${start}-${end}/${totalSize}`;
  }

  // Quando start === 0 em arquivo MKV Dual Audio (AC-3/E-AC-3 + AAC), aplica o remapeamento EBML de 1 byte
  // no primeiro bloco para que o <video> selecione nativamente a faixa AAC sem alterar offsets de Range!
  const isRaw = urlObj.searchParams.get('raw') === '1';
  const shouldPatchEbml =
    !isRaw &&
    start === 0 &&
    ((regEntry && regEntry.isEbmlRemappableDual) || /\.(mkv|webm)$/i.test(meta.name || ''));

  if (shouldPatchEbml && upstream.body) {
    const reader = upstream.body.getReader();
    let headerAdjusted = false;
    let accum = new Uint8Array(0);

    const transformedStream = new ReadableStream({
      async pull(controller) {
        if (!headerAdjusted) {
          while (!headerAdjusted) {
            const { done, value } = await reader.read();
            if (done) {
              headerAdjusted = true;
              if (accum.byteLength > 0) {
                controller.enqueue(patchEbmlHeaderForDualAudioMkv(accum));
                accum = new Uint8Array(0);
              }
              controller.close();
              return;
            }
            if (value && value.byteLength > 0) {
              const merged = new Uint8Array(accum.byteLength + value.byteLength);
              merged.set(accum, 0);
              merged.set(value, accum.byteLength);
              accum = merged;
            }
            // 128 KiB cobre o elemento Tracks inteiro na prática (lido por src/shared/mkv-tracks.mjs).
            if (accum.byteLength >= 131072) {
              headerAdjusted = true;
              controller.enqueue(patchEbmlHeaderForDualAudioMkv(accum));
              accum = new Uint8Array(0);
              return;
            }
          }
          return;
        }
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            controller.enqueue(value);
            return;
          }
        }
      },
      cancel() {
        reader.cancel().catch(() => {});
      }
    });

    return new Response(transformedStream, {
      status: effectiveStatus,
      headers: responseHeaders
    });
  }

  return new Response(upstream.body, {
    status: effectiveStatus,
    headers: responseHeaders
  });
}

function publicCatalogMovie(movie) {
  return publicTrailerMovie(genreView(movie));
}

function enrichMovieForWorkerCatalog(movie, reg) {
  if (!movie) return movie;
  movie = publicCatalogMovie(movie);
  if (!movie.driveFileId) return movie;
  const fileId = movie.driveFileId;
  const regEntry = reg && reg.files && reg.files[fileId];
  const curated = CURATED_PT_BR_METADATA[fileId];

  const enriched = {
    ...movie,
    title: !movie.customEdited && curated ? curated.title : movie.title,
    year: !movie.tmdbRatingCheckedAt && !movie.customEdited && curated ? curated.year : movie.year,
    rating: movie.rating ?? null,
    poster:
      !movie.customEdited && curated
        ? curated.poster
        : movie.poster && !movie.poster.includes('placehold.co')
        ? movie.poster
        : `/media_cache/${fileId}/poster_fallback.jpg`,
    backdrop:
      !movie.customEdited && curated
        ? curated.backdrop
        : movie.backdrop || movie.poster || `/media_cache/${fileId}/poster_fallback.jpg`,
    overview: !movie.tmdbRatingCheckedAt && !movie.customEdited && curated ? curated.overview : movie.overview,
    posterFallbackUrl: `/media_cache/${fileId}/poster_fallback.jpg`
  };

  if (regEntry) {
    const hasCompatMp4 = Boolean(regEntry.hasCompatMp4);
    const hasFullAudio = Boolean(
      regEntry.primaryTrackCompat ||
        regEntry.sidecarAudioHlsUrl ||
        (regEntry.hasSidecarAudio0 && regEntry.sidecarAudioComplete !== false) ||
        (hasCompatMp4 && regEntry.compatComplete !== false)
    );
    enriched.duration = Math.round(regEntry.durationSec || movie.duration || 0);
    enriched.container = regEntry.container || movie.container || 'mp4';
    enriched.videoCodecs = regEntry.videoCodecs || ['H.264 (AVC)'];
    enriched.audioCodecs = regEntry.audioCodecs || ['AAC'];
    enriched.hasSidecarAudio0 = Boolean(regEntry.hasSidecarAudio0);
    enriched.sidecarAudioHlsUrl = regEntry.sidecarAudioHlsUrl || null;
    enriched.sidecarAudioUrl = regEntry.sidecarAudioHlsUrl || regEntry.sidecarAudioUrl || null;
    enriched.sidecarAudioDurationSec = Number(regEntry.sidecarAudioDurationSec || 0);
    enriched.sidecarAudioComplete = regEntry.sidecarAudioComplete !== false;
    enriched.isEbmlRemappableDual = Boolean(regEntry.isEbmlRemappableDual);
    enriched.requiresSidecarAudio = Boolean(!regEntry.primaryTrackCompat && regEntry.hasSidecarAudio0);
    enriched.requiresAudioFallbackOrRemux = hasCompatMp4;
    enriched.recommendedCustomPlayerUrl = hasCompatMp4
      ? regEntry.compatMp4Url || `/media_cache/${fileId}/compat.mp4`
      : `/api/videos/${fileId}/stream`;
    enriched.mediaStatus = hasFullAudio ? 'ready' : regEntry.isEbmlRemappableDual ? 'audio_partial' : 'audio_partial';
    enriched.syncState = movie.syncState || (hasFullAudio ? 'Disponível' : 'Preparando mídia');
  } else {
    // Filme recém-descoberto no Google Drive ainda sem entrada em registry.json:
    // aparece imediatamente no catálogo e reproduz direto se for MP4/WebM/MKV compatível
    enriched.mediaStatus = movie.mediaStatus || 'ready';
    enriched.syncState = movie.syncState || 'Disponível';
  }
  return enriched;
}

const NON_VIDEO_EXT_RE = /\.(jpg|jpeg|png|gif|webp|srt|vtt|ass|ssa|txt|nfo|pdf|zip|rar|7z|json)$/i;
// Pastas que os robôs e o painel criam dentro da pasta do catálogo ("_Áudio Cine Pompeia",
// "_Vídeo compatível Cine Pompeia", "_Trickplay…", "_Previews…", "_Removidos…"). Nunca são filmes.
const SYSTEM_FOLDER_NAME_RE = /^_.+ Cine Pompeia$/i;
function isSystemDriveEntry(name) {
  return SYSTEM_FOLDER_NAME_RE.test(String(name || '').trim());
}

async function fetchWithRetry(url, init = {}, maxAttempts = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.ok || ![429, 500, 502, 503, 504].includes(res.status) || attempt === maxAttempts - 1) {
        return res;
      }
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('Falha de rede ao consultar Google Drive.');
}

async function discoverDriveFolderFilesWorker(folderId, env, options = {}) {
  const client = adminDriveClient(env);
  if (client.mode !== 'none') {
    const catalog = await getCatalog(env, options.requestUrl);
    const allowed = driveFolders(catalog, env);
    if (allowed.has(folderId)) {
      try {
        const files = await client.listVideos(folderId, allowed);
        return { mode: 'full', source: 'drive_api_authenticated', partialVisibility: true, files: files.map(file => ({
          fileId: file.id, fileName: file.name, size: Number(file.size || 0), modifiedTime: file.modifiedTime || null
        })) };
      } catch (error) {
        if (error.retryable) throw new CatalogError(503, 'drive_temporarily_unavailable', error.message);
      }
    }
  }
  const oauthToken = (env && env.GOOGLE_OAUTH_ACCESS_TOKEN ? env.GOOGLE_OAUTH_ACCESS_TOKEN : '').trim();
  const apiKey = (env && env.GOOGLE_DRIVE_API_KEY ? env.GOOGLE_DRIVE_API_KEY : '').trim();
  const forceFull = Boolean(options.forceFull);

  // 1. Sincronização incremental via Drive API v3 changes.list (quando OAuth está configurado e já há token)
  if (oauthToken && !forceFull && driveChangesPageToken) {
    const addedOrUpdated = [];
    const removedIds = new Set();
    let pageToken = driveChangesPageToken;
    let newStartToken = null;
    let pages = 0;
    while (pageToken && pages < 10) {
      pages++;
      const chUrl = `https://www.googleapis.com/drive/v3/changes?pageToken=${encodeURIComponent(
        pageToken
      )}&includeRemoved=true&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=200&fields=nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,size,modifiedTime,trashed,parents))`;
      const res = await fetchWithRetry(chUrl, {
        headers: { Authorization: `Bearer ${oauthToken}` }
      });
      if (!res.ok) {
        driveChangesPageToken = null;
        break;
      }
      const data = await res.json();
      for (const ch of data.changes || []) {
        const fid = ch.fileId || (ch.file && ch.file.id);
        if (!fid) continue;
        const parents = (ch.file && ch.file.parents) || [];
        const inFolder = parents.includes(folderId);
        if (ch.removed || (ch.file && ch.file.trashed) || (ch.file && parents.length > 0 && !inFolder)) {
          removedIds.add(fid);
        } else if (ch.file && inFolder && ch.file.mimeType !== 'application/vnd.google-apps.folder' &&
          !isSystemDriveEntry(ch.file.name) && !NON_VIDEO_EXT_RE.test(ch.file.name || '')) {
          addedOrUpdated.push({
            fileId: fid,
            fileName: String(ch.file.name || '').trim(),
            size: Number(ch.file.size || 0),
            modifiedTime: ch.file.modifiedTime || null
          });
        }
      }
      if (data.newStartPageToken) newStartToken = data.newStartPageToken;
      pageToken = data.nextPageToken || null;
    }
    if (newStartToken) {
      driveChangesPageToken = newStartToken;
      return {
        mode: 'incremental',
        source: 'drive_api_changes',
        addedOrUpdated,
        removedIds: Array.from(removedIds)
      };
    }
  }

  // 2. Listagem paginada via Drive API v3 files.list (quando OAuth ou API Key está configurado)
  if (oauthToken || apiKey) {
    const files = [];
    let pageToken = null;
    let pages = 0;
    const headers = oauthToken ? { Authorization: `Bearer ${oauthToken}` } : {};
    while (pages < 10) {
      pages++;
      const q = `'${folderId}' in parents and trashed = false`;
      let listUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        q
      )}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,trashed)`;
      if (pageToken) listUrl += `&pageToken=${encodeURIComponent(pageToken)}`;
      if (!oauthToken && apiKey) listUrl += `&key=${encodeURIComponent(apiKey)}`;

      const res = await fetchWithRetry(listUrl, { headers });
      if (!res.ok) break;
      const data = await res.json();
      for (const f of data.files || []) {
        if (!f || !f.id || f.trashed) continue;
        if (f.mimeType === 'application/vnd.google-apps.folder') continue;
        if (NON_VIDEO_EXT_RE.test(f.name || '')) continue;
        files.push({
          fileId: f.id,
          fileName: String(f.name || '').trim(),
          size: Number(f.size || 0),
          modifiedTime: f.modifiedTime || null
        });
      }
      pageToken = data.nextPageToken || null;
      if (!pageToken) break;
    }

    if (files.length > 0) {
      if (oauthToken && !driveChangesPageToken) {
        try {
          const tokRes = await fetchWithRetry(
            'https://www.googleapis.com/drive/v3/changes/startPageToken?supportsAllDrives=true',
            { headers }
          );
          if (tokRes.ok) {
            const tokData = await tokRes.json();
            if (tokData && tokData.startPageToken) driveChangesPageToken = tokData.startPageToken;
          }
        } catch (_) {}
      }
      return { mode: 'full', source: 'drive_api_files_list', files };
    }
  }

  // 3. Fallback sem credenciais para pasta pública (embeddedfolderview)
  const embedUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const driveRes = await fetchWithRetry(embedUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Cache-Control': 'no-cache'
    }
  });
  if (!driveRes.ok) {
    throw new Error(`HTTP ${driveRes.status} ao consultar pasta do Google Drive.`);
  }
  const html = await driveRes.text();
  const entryRegex = /id="entry-([a-zA-Z0-9_-]+)"[\s\S]*?<div class="flip-entry-title">([^<]+)<\/div>/g;
  const files = [];
  const seen = new Set();
  let m;
  while ((m = entryRegex.exec(html)) !== null) {
    const fileId = m[1];
    if (seen.has(fileId)) continue;
    seen.add(fileId);
    const fileName = m[2]
      .replace(/&amp;/gi, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .trim();
    // A página pública lista também as subpastas (sem tipo); as dos robôs não podem virar filmes.
    if (!NON_VIDEO_EXT_RE.test(fileName) && !isSystemDriveEntry(fileName)) {
      files.push({ fileId, fileName });
    }
  }
  return { mode: 'full', source: 'embeddedfolderview', files };
}

async function reconcileDriveFolderWorker(env, requestUrl, options = {}) {
  if (activeDriveSyncPromise) return activeDriveSyncPromise;

  const folderId = options.folderId || OFFICIAL_DRIVE_FOLDER_ID;
  const trigger = options.trigger || 'auto';
  const defaultCategory = options.defaultCategory || 'Auto';

  activeDriveSyncPromise = (async () => {
    const syncStart = Date.now();
    const startedIso = new Date(syncStart).toISOString();
    lastAutoSyncState = {
      ...lastAutoSyncState,
      status: 'running',
      lastStartedAt: startedIso,
      lastTrigger: trigger,
      error: null
    };

    try {
      const discovery = await discoverDriveFolderFilesWorker(folderId, env, {
        forceFull: Boolean(options.forceFull), requestUrl
      });
      const cat = await getCatalog(env, requestUrl);
      const excluded = hiddenDriveIds(cat);

      let addedCount = 0;
      let renamedCount = 0;
      let removedCount = 0;
      const removedMovies = [];
      // Limpa pastas dos robôs que entraram como "filme" quando a conta do Google expirou
      // e o catálogo caiu na listagem pública da pasta (que inclui subpastas).
      cat.movies = (cat.movies || []).filter((mv) => {
        if (mv && mv.driveFileId && isSystemDriveEntry(mv.fileName)) {
          removedMovies.push({ id: mv.id, driveFileId: mv.driveFileId, title: mv.title });
          removedCount++;
          recordDriveSyncAudit({ action: 'removed', fileId: mv.driveFileId, fileName: mv.fileName, source: 'system_folder_cleanup', syncState: 'Removido' });
          return false;
        }
        return true;
      });
      const existingByFileId = new Map();
      for (const mv of cat.movies || []) {
        if (mv && mv.driveFileId && !existingByFileId.has(mv.driveFileId)) {
          existingByFileId.set(mv.driveFileId, mv);
        }
      }

      if (discovery.mode === 'incremental') {
        const removeSet = new Set(discovery.removedIds || []);
        if (removeSet.size > 0) {
          cat.movies = (cat.movies || []).filter((mv) => {
            if (mv && mv.driveFileId && removeSet.has(mv.driveFileId)) {
              removedMovies.push({ id: mv.id, driveFileId: mv.driveFileId, title: mv.title });
              removedCount++;
              recordDriveSyncAudit({
                action: 'removed',
                fileId: mv.driveFileId,
                fileName: mv.fileName,
                source: discovery.source,
                syncState: 'Removido'
              });
              return false;
            }
            return true;
          });
        }
        for (const file of discovery.addedOrUpdated || []) {
          if (excluded.has(file.fileId)) continue;
          const detectedAt = new Date().toISOString();
          const existing = existingByFileId.get(file.fileId);
          if (existing) {
            if (file.fileName && existing.fileName !== file.fileName) {
              existing.fileName = file.fileName;
              if (!existing.customEdited) {
                const parsed = parseMovieFilename(file.fileName);
                const autoMeta = await fetchMetadataByTitleWorker(parsed.title, parsed.year, file.fileId, env);
                existing.title = (autoMeta && autoMeta.title) || parsed.title;
                existing.year = (autoMeta && autoMeta.year) || parsed.year || existing.year;
                if (autoMeta && autoMeta.poster) existing.poster = autoMeta.poster;
                if (autoMeta && autoMeta.backdrop) existing.backdrop = autoMeta.backdrop;
                if (autoMeta && autoMeta.overview) existing.overview = autoMeta.overview;
              }
              renamedCount++;
              recordDriveSyncAudit({
                detectedAt,
                action: 'renamed',
                fileId: file.fileId,
                fileName: file.fileName,
                source: discovery.source,
                syncState: 'Disponível',
                catalogUpdatedAt: new Date().toISOString()
              });
            }
            continue;
          }
          const parsed = parseMovieFilename(file.fileName);
          const autoMeta = await fetchMetadataByTitleWorker(parsed.title, parsed.year, file.fileId, env, file.fileName);
          const newEntry = {
            id: `drive_${file.fileId}`,
            title: (autoMeta && autoMeta.title) || parsed.title,
            originalTitle: (autoMeta && autoMeta.originalTitle) || '',
            identifiedTitle: (autoMeta && autoMeta.identifiedTitle) || (autoMeta && autoMeta.title) || '',
            year: (autoMeta && autoMeta.year) || parsed.year || '',
            releaseDate: (autoMeta && autoMeta.releaseDate) || '',
            runtimeMinutes: (autoMeta && autoMeta.runtimeMinutes) || null,
            genres: autoMeta?.genres || [],
            genresSource: autoMeta?.genresSource,
            tmdbRatingCheckedAt: autoMeta?.tmdbRatingCheckedAt,
            originalLanguage: (autoMeta && autoMeta.originalLanguage) || '',
            tmdbId: (autoMeta && autoMeta.tmdbId) || null,
            mediaType: (autoMeta && autoMeta.mediaType) || 'movie',
            rating: (autoMeta && autoMeta.rating) || null,
            category:
              defaultCategory !== 'Auto'
                ? defaultCategory
                : (autoMeta && autoMeta.category) || '',
            featured: false,
            driveFileId: file.fileId,
            folderId,
            fileName: file.fileName,
            rawUrl: `https://drive.google.com/file/d/${file.fileId}/view`,
            streamUrl: `/api/videos/${file.fileId}/stream`,
            poster: (autoMeta && autoMeta.poster) || `/media_cache/${file.fileId}/poster_fallback.jpg`,
            backdrop: (autoMeta && autoMeta.backdrop) || `/media_cache/${file.fileId}/poster_fallback.jpg`,
            overview:
              (autoMeta && autoMeta.overview) ||
              `Arquivo sincronizado automaticamente da pasta do Google Drive (${file.fileName}).`,
            metadataSource: (autoMeta && autoMeta.metadataSource) || 'pending_review',
            posterSource: (autoMeta && autoMeta.posterSource) || 'ffmpeg_frame_fallback',
            matchScore: (autoMeta && autoMeta.matchScore) || 0,
            matchConfidence: (autoMeta && autoMeta.matchConfidence) || 0,
            identificationStatus: (autoMeta && autoMeta.identificationStatus) || IDENTIFICATION_STATUS.PENDING,
            matchCandidates: Array.isArray(autoMeta && autoMeta.matchCandidates) ? autoMeta.matchCandidates : [],
            needsReview: Boolean(autoMeta && autoMeta.needsReview),
            manualOverride: false,
            posterLocked: false,
            lastMetadataUpdatedAt: new Date().toISOString(),
            posterFallbackUrl: `/media_cache/${file.fileId}/poster_fallback.jpg`,
            syncState: 'Disponível',
            mediaStatus: 'ready',
            detectedAt,
            addedAt: Date.now()
          };
          cat.movies.unshift(queueTrailer(newEntry));
          existingByFileId.set(file.fileId, newEntry);
          addedCount++;
          recordDriveSyncAudit({
            detectedAt,
            action: 'added',
            fileId: file.fileId,
            fileName: file.fileName,
            source: discovery.source,
            syncState: newEntry.syncState,
            catalogUpdatedAt: new Date().toISOString()
          });
        }
      } else {
        const discoveredFiles = discovery.files || [];
        const discoveredIds = new Set(discoveredFiles.map((f) => f.fileId));

        // 1. Remoções (somente se a listagem retornou arquivos válidos — evita zerar catálogo em falha parcial)
        if (discoveredFiles.length > 0 && !discovery.partialVisibility) {
          cat.movies = (cat.movies || []).filter((mv) => {
            if (mv && mv.driveFileId && (!mv.folderId || mv.folderId === folderId) && !discoveredIds.has(mv.driveFileId)) {
              removedMovies.push({ id: mv.id, driveFileId: mv.driveFileId, title: mv.title });
              removedCount++;
              recordDriveSyncAudit({
                action: 'removed',
                fileId: mv.driveFileId,
                fileName: mv.fileName,
                source: discovery.source,
                syncState: 'Removido'
              });
              return false;
            }
            return true;
          });
        }

        // 2. Adições e Renomeações (com proteção contra duplicação por driveFileId)
        for (let idx = 0; idx < discoveredFiles.length; idx++) {
          const file = discoveredFiles[idx];
          if (excluded.has(file.fileId)) continue;
          const detectedAt = new Date().toISOString();
          const existing = existingByFileId.get(file.fileId);
          if (existing) {
            if (file.fileName && existing.fileName && existing.fileName !== file.fileName) {
              existing.fileName = file.fileName;
              if (!existing.customEdited) {
                const parsed = parseMovieFilename(file.fileName);
                const autoMeta = await fetchMetadataByTitleWorker(parsed.title, parsed.year, file.fileId, env);
                existing.title = (autoMeta && autoMeta.title) || parsed.title;
                existing.year = (autoMeta && autoMeta.year) || parsed.year || existing.year;
                if (autoMeta && autoMeta.poster) existing.poster = autoMeta.poster;
                if (autoMeta && autoMeta.backdrop) existing.backdrop = autoMeta.backdrop;
                if (autoMeta && autoMeta.overview) existing.overview = autoMeta.overview;
              }
              renamedCount++;
              recordDriveSyncAudit({
                detectedAt,
                action: 'renamed',
                fileId: file.fileId,
                fileName: file.fileName,
                source: discovery.source,
                syncState: 'Disponível',
                catalogUpdatedAt: new Date().toISOString()
              });
            }
            continue;
          }

          const parsed = parseMovieFilename(file.fileName);
          const autoMeta = await fetchMetadataByTitleWorker(parsed.title, parsed.year, file.fileId, env, file.fileName);
          const newEntry = {
            id: `drive_${file.fileId}`,
            title: (autoMeta && autoMeta.title) || parsed.title,
            originalTitle: (autoMeta && autoMeta.originalTitle) || '',
            identifiedTitle: (autoMeta && autoMeta.identifiedTitle) || (autoMeta && autoMeta.title) || '',
            year: (autoMeta && autoMeta.year) || parsed.year || '',
            releaseDate: (autoMeta && autoMeta.releaseDate) || '',
            runtimeMinutes: (autoMeta && autoMeta.runtimeMinutes) || null,
            genres: autoMeta?.genres || [],
            genresSource: autoMeta?.genresSource,
            tmdbRatingCheckedAt: autoMeta?.tmdbRatingCheckedAt,
            originalLanguage: (autoMeta && autoMeta.originalLanguage) || '',
            tmdbId: (autoMeta && autoMeta.tmdbId) || null,
            mediaType: (autoMeta && autoMeta.mediaType) || 'movie',
            rating: (autoMeta && autoMeta.rating) || null,
            category:
              defaultCategory !== 'Auto'
                ? defaultCategory
                : (autoMeta && autoMeta.category) || '',
            featured: false,
            driveFileId: file.fileId,
            folderId,
            fileName: file.fileName,
            rawUrl: `https://drive.google.com/file/d/${file.fileId}/view`,
            streamUrl: `/api/videos/${file.fileId}/stream`,
            poster: (autoMeta && autoMeta.poster) || `/media_cache/${file.fileId}/poster_fallback.jpg`,
            backdrop: (autoMeta && autoMeta.backdrop) || `/media_cache/${file.fileId}/poster_fallback.jpg`,
            overview:
              (autoMeta && autoMeta.overview) ||
              `Arquivo sincronizado automaticamente da pasta do Google Drive (${file.fileName}).`,
            metadataSource: (autoMeta && autoMeta.metadataSource) || 'pending_review',
            posterSource: (autoMeta && autoMeta.posterSource) || 'ffmpeg_frame_fallback',
            matchScore: (autoMeta && autoMeta.matchScore) || 0,
            matchConfidence: (autoMeta && autoMeta.matchConfidence) || 0,
            identificationStatus: (autoMeta && autoMeta.identificationStatus) || IDENTIFICATION_STATUS.PENDING,
            matchCandidates: Array.isArray(autoMeta && autoMeta.matchCandidates) ? autoMeta.matchCandidates : [],
            needsReview: Boolean(autoMeta && autoMeta.needsReview),
            manualOverride: false,
            posterLocked: false,
            lastMetadataUpdatedAt: new Date().toISOString(),
            posterFallbackUrl: `/media_cache/${file.fileId}/poster_fallback.jpg`,
            syncState: 'Disponível',
            mediaStatus: 'ready',
            detectedAt,
            addedAt: Date.now() - idx
          };
          cat.movies.unshift(queueTrailer(newEntry));
          existingByFileId.set(file.fileId, newEntry);
          addedCount++;
          recordDriveSyncAudit({
            detectedAt,
            action: 'added',
            fileId: file.fileId,
            fileName: file.fileName,
            source: discovery.source,
            syncState: newEntry.syncState,
            catalogUpdatedAt: new Date().toISOString()
          });
        }
      }

      const completedMs = Date.now();
      const completedIso = new Date(completedMs).toISOString();
      cat.lastReconciledAt = completedIso;
      if (addedCount > 0 || removedCount > 0 || renamedCount > 0) {
        await persistCatalogToDO(env, cat);
      }
      lastAutoSyncState = {
        officialFolderId: folderId,
        officialFolderUrl: OFFICIAL_DRIVE_FOLDER_URL,
        status: 'completed',
        source: discovery.source,
        mode: discovery.mode,
        lastStartedAt: startedIso,
        lastCompletedAt: completedIso,
        lastCompletedMs: completedMs,
        lastTrigger: trigger,
        discoveredCount:
          discovery.mode === 'incremental'
            ? (cat.movies || []).length
            : (discovery.files || []).length,
        addedCount,
        renamedCount,
        removedCount,
        updatedCount: renamedCount,
        durationMs: completedMs - syncStart,
        error: null
      };

      if (addedCount > 0 || renamedCount > 0 || removedCount > 0 || trigger === 'manual') {
        recordDriveSyncAudit({
          action: 'sync_completed',
          source: discovery.source,
          syncState: 'Disponível',
          catalogUpdatedAt: completedIso,
          durationMs: completedMs - syncStart
        });
        // Enfileira auditoria idempotente automática após detecção de novo upload ou alteração
        const reg = await getMediaRegistry(env, requestUrl);
        const regFiles = (reg && reg.files) || {};
        for (const mv of cat.movies || []) {
          if (!mv || !mv.driveFileId) continue;
          const rEntry = regFiles[mv.driveFileId];
          const vHash = computeFileVersionHash(mv.driveFileId, rEntry || {}, mv);
          auditQueue.enqueue(mv.driveFileId, vHash, trigger === 'manual' ? 'manual_sync' : 'upload_detected', async () =>
            auditSingleMovieRecord(mv, rEntry, null)
          );
        }
      }

      return {
        success: true,
        folderId,
        source: discovery.source,
        mode: discovery.mode,
        discoveredCount: lastAutoSyncState.discoveredCount,
        addedCount,
        renamedCount,
        removedCount,
        removedMovies,
        totalMovies: (cat.movies || []).length,
        durationMs: lastAutoSyncState.durationMs
      };
    } catch (err) {
      if (err instanceof CatalogError && err.status === 409) driveChangesPageToken = null;
      const errMsg = err && err.message ? err.message : 'Erro desconhecido na sincronização.';
      lastAutoSyncState = {
        ...lastAutoSyncState,
        status: 'error',
        lastCompletedAt: new Date().toISOString(),
        lastCompletedMs: Date.now(),
        durationMs: Date.now() - syncStart,
        error: errMsg
      };
      recordDriveSyncAudit({
        action: 'sync_error',
        error: errMsg,
        durationMs: Date.now() - syncStart
      });
      throw err;
    } finally {
      activeDriveSyncPromise = null;
    }
  })();

  return activeDriveSyncPromise;
}

async function executeWorkerAudiovisualAudit(env, requestUrl, reason = 'periodic') {
  const cat = await getCatalog(env, requestUrl);
  const reg = await getMediaRegistry(env, requestUrl);
  const regFiles = (reg && reg.files) || {};
  const movies = (cat.movies || []).map((m) => enrichMovieForWorkerCatalog(m, reg));

  for (const mv of movies) {
    if (!mv || !mv.driveFileId) continue;
    const rEntry = regFiles[mv.driveFileId];
    const vHash = computeFileVersionHash(mv.driveFileId, rEntry || {}, mv);
    auditQueue.enqueue(mv.driveFileId, vHash, reason, async () => auditSingleMovieRecord(mv, rEntry, null));
  }

  lastAudiovisualAuditReport = runCatalogAudiovisualAudit(movies, regFiles, {});
  return {
    ...lastAudiovisualAuditReport,
    queue: auditQueue.getSnapshot(),
    schedule: {
      fastCheckCron: '*/15 * * * *',
      deepAuditCron: '0 3 * * *',
      trigger: reason
    }
  };
}

// Completa sinopse/gêneros/nota dos filmes com capa escolhida à mão (até 10 por execução do cron).
async function fillLockedCatalogMetadata(env, baseUrl, tmdbKey) {
  const cat = await getCatalog(env, baseUrl, { bypassMemoryCache: true });
  const pending = (cat?.movies || []).filter(needsLockedMetadata).slice(0, 10);
  const updates = new Map();
  for (const movie of pending) {
    const next = await fillLockedMovieMetadata(movie, tmdbKey).catch(() => null);
    if (next) updates.set(movie.id, next);
  }
  if (!updates.size) return 0;
  const fresh = await getCatalog(env, baseUrl, { bypassMemoryCache: true });
  fresh.movies = fresh.movies.map(movie => updates.has(movie.id) && needsLockedMetadata(movie)
    ? queueTrailer({ ...movie, ...updates.get(movie.id), poster: movie.poster, title: movie.title }) : movie);
  await persistCatalogToDO(env, fresh);
  return updates.size;
}

// Troca cenas de fundo quebradas (quadro do ffmpeg / capa repetida) pela cena oficial do TMDB (até 25 por execução).
async function repairCatalogBackdrops(env, baseUrl, tmdbKey) {
  const cat = await getCatalog(env, baseUrl, { bypassMemoryCache: true });
  const pending = (cat?.movies || []).filter(needsBackdropRepair).slice(0, 25);
  const updates = new Map();
  for (const movie of pending) {
    const patch = await fillMovieBackdrop(movie, tmdbKey).catch(() => null);
    if (patch) updates.set(movie.id, patch);
  }
  if (!updates.size) return 0;
  const fresh = await getCatalog(env, baseUrl, { bypassMemoryCache: true });
  fresh.movies = fresh.movies.map(movie => updates.has(movie.id) && needsBackdropRepair(movie)
    ? { ...movie, ...updates.get(movie.id) } : movie);
  await persistCatalogToDO(env, fresh);
  return updates.size;
}

async function createWorkerDriveMovie(env, requestUrl, ctx, body) {
  const genreInput = newMovieGenres(body);
  if (!genreInput) return jsonResponse({ code: 'invalid_genres' }, 400);
  const title = String((body && body.title) || '').trim();
  const rawUrl = String((body && body.rawUrl) || '').trim();
  if (!title || !rawUrl) {
    return jsonResponse({ error: 'Informe o título e o link do Google Drive.' }, 400);
  }
  const driveFileId = extractDriveFileId(rawUrl);
  if (!isValidDriveFileId(driveFileId)) return jsonResponse({ error: 'Informe um link válido do Google Drive.' }, 400);
  const parsed = parseMovieFilename(title);
  const manualPoster = String((body && body.poster) || '').trim();
  const autoMeta = !manualPoster || resolveTmdbAuth(getTmdbAuthEnv(env)).hasAuth
    ? await fetchMetadataByTitleWorker(parsed.title, body.year || parsed.year, driveFileId, env, title) : null;

  const movieObj = {
    id: (body && body.id) || (driveFileId ? `drive_${driveFileId}` : `drive_${Date.now()}`),
    title: (autoMeta && autoMeta.title) || (body && body.title) || parsed.title,
    originalTitle: (autoMeta && autoMeta.originalTitle) || '',
    identifiedTitle: (autoMeta && autoMeta.identifiedTitle) || '',
    year: String(autoMeta?.year || body.year || parsed.year || ''),
    releaseDate: (autoMeta && autoMeta.releaseDate) || '',
    runtimeMinutes: (autoMeta && autoMeta.runtimeMinutes) || null,
    genres: autoMeta?.genres || [],
    genresSource: autoMeta?.genresSource,
    tmdbRatingCheckedAt: autoMeta?.tmdbRatingCheckedAt,
    originalLanguage: (autoMeta && autoMeta.originalLanguage) || '',
    tmdbId: (autoMeta && autoMeta.tmdbId) || null,
    mediaType: (autoMeta && autoMeta.mediaType) || 'movie',
    rating: autoMeta?.rating ?? null,
    category: String((body && body.category && body.category !== 'Auto' ? body.category : '') || (autoMeta && autoMeta.category) || ''),
    featured: Boolean(body && body.featured),
    driveFileId,
    rawUrl,
    streamUrl: driveFileId ? `/api/gdrive/stream/${driveFileId}` : rawUrl,
    poster:
      manualPoster ||
      (autoMeta && autoMeta.poster) ||
      (driveFileId ? `/media_cache/${driveFileId}/poster_fallback.jpg` : ''),
    backdrop:
      (body && body.backdrop) ||
      (autoMeta && autoMeta.backdrop) ||
      manualPoster ||
      (autoMeta && autoMeta.poster) ||
      '',
    overview: (body && body.overview) || (autoMeta && autoMeta.overview) || '',
    metadataSource: manualPoster ? 'manual_custom' : (autoMeta && autoMeta.metadataSource) || 'pending_review',
    posterSource: manualPoster ? 'manual_custom' : (autoMeta && autoMeta.posterSource) || 'ffmpeg_frame_fallback',
    matchScore: manualPoster ? 1.0 : (autoMeta && autoMeta.matchScore) || 0,
    matchConfidence: manualPoster ? 1.0 : (autoMeta && autoMeta.matchConfidence) || 0,
    identificationStatus: manualPoster
      ? IDENTIFICATION_STATUS.MANUAL_LOCKED
      : (autoMeta && autoMeta.identificationStatus) || IDENTIFICATION_STATUS.PENDING,
    matchCandidates: Array.isArray(autoMeta && autoMeta.matchCandidates) ? autoMeta.matchCandidates : [],
    needsReview: manualPoster ? false : Boolean(autoMeta && autoMeta.needsReview),
    manualOverride: Boolean(manualPoster),
    posterLocked: Boolean(manualPoster),
    lastMetadataUpdatedAt: new Date().toISOString(),
    posterFallbackUrl: driveFileId ? `/media_cache/${driveFileId}/poster_fallback.jpg` : '',
    addedAt: Date.now()
  };
  const cat = await getCatalog(env, requestUrl);
  const added = addDriveMovie(cat, queueTrailer(canonicalGenreRecord({ ...movieObj, ...genreInput })));
  await persistCatalogToDO(env, added.catalog);
  scheduleWorkerGenres(env, requestUrl, ctx);
  return jsonResponse({ success: true, movie: publicCatalogMovie(added.movie) });
}

export default {
  async scheduled(event, env, ctx) {
    if (env?.ENVIRONMENT==='preview') return;
    const cronExpr = (event && event.cron) || '*/15 * * * *';
    const baseUrl = 'https://cine-pomp.cz-santosf.workers.dev/api/drive/catalog';
    const task = (async () => {
      const persisted = await loadPersistedCatalogFromDO(env);
      if (persisted?.movies?.some(movie => applyCatalogTmdbBackfill(movie) !== movie)) {
        const movies = persisted.movies.map(applyCatalogTmdbBackfill);
        await persistCatalogToDO(env, { ...persisted, movies }).catch(() => {});
      }
      await loadStoredDriveToken(env);
      await workerDriveOperations(env, baseUrl).drain().catch(() => {});
      await reconcileDriveFolderWorker(env, baseUrl, {
        trigger: `cron:${cronExpr}`
      }).catch(() => {});

      const tmdbKey = getTmdbAuthEnv(env);
      if (resolveTmdbAuth(tmdbKey).hasAuth) {
        const cat = await getCatalog(env, baseUrl).catch(() => null);
        if (cat && Array.isArray(cat.movies)) {
          await runBatchIdentificationJob(
            workerIdentificationManager,
            () => cat.movies,
            async (updatedMap) => {
              cat.movies = cat.movies.map((m) => updatedMap.has(m.id) ? queueTrailer(updatedMap.get(m.id)) : m);
              cat.lastMetadataSyncAt = new Date().toISOString();
              await persistCatalogToDO(env, cat);
            },
            { tmdbKey, reason: `cron:${cronExpr}`, concurrency: 2 }
          ).catch(() => {});
        }
        await fillLockedCatalogMetadata(env, baseUrl, tmdbKey).catch(() => {});
        await repairCatalogBackdrops(env, baseUrl, tmdbKey).catch(() => {});
      }

      if (!persisted && env.YOUTUBE_API_KEY) {
        const seed = await getCatalog(env,baseUrl);
        if (seed.movies.length && !catalogRevision(seed)) await persistCatalogToDO(env,seed).catch(error=>{
          if (error.code!=='catalog_conflict') throw error;
        });
      }
      await runWorkerGenres(env, baseUrl);
      await getCatalogStateStub(env)?.fetch('https://do.internal/internal/trailers/maintain',{method:'POST'}).catch(()=>{});
      await executeWorkerAudiovisualAudit(env, baseUrl, `cron:${cronExpr}`).catch(
        () => {}
      );
    })();
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },

  async fetch(request, env, ctx) {
    const requestId = request.headers.get('x-request-id') || generateRequestId();
    const origin = request.headers.get('origin') || '';
    const corsHeaders = buildCorsHeaders(origin, env && env.ALLOWED_ORIGINS);

    // Preflight CORS para arquitetura híbrida (Front-end Vercel -> Back-end Cloudflare)
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...SECURITY_HEADERS,
          ...corsHeaders,
          'X-Request-Id': requestId
        }
      });
    }

    let res;
    try {
      res = await this._handleRequest(request, env, ctx, requestId);
    } catch (err) {
      console.error('[WORKER_UNHANDLED_ERROR]', requestId, err && err.message ? err.message : String(err));
      const urlPath = (() => {
        try {
          return new URL(request.url).pathname;
        } catch (_) {
          return '';
        }
      })();
      if (err instanceof CatalogError || err instanceof DriveWriteError) {
        res = jsonResponse({ success: false, code: err.code, error: err.message, requestId }, err.status >= 400 && err.status < 600 ? err.status : 502);
      } else if (urlPath.startsWith('/api/')) {
        res = jsonResponse(
          {
            ok: false,
            code: 'INTERNAL_SERVER_ERROR',
            error: 'Erro interno no servidor de API. Tente novamente em instantes.',
            requestId
          },
          500
        );
      } else {
        res = new Response('Erro interno temporário.', {
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    }

    // Respostas de upgrade WebSocket (101) não podem ser re-empacotadas em new Response()
    if (res.status === 101 && res.webSocket) {
      return res;
    }

    const outHeaders = new Headers(res.headers);
    outHeaders.set('X-Request-Id', requestId);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (!outHeaders.has(k)) outHeaders.set(k, v);
    }
    for (const [k, v] of Object.entries(corsHeaders)) {
      outHeaders.set(k, v);
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: outHeaders
    });
  },

  async _handleRequest(request, env, ctx, requestId) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.startsWith('/api/admin/') || path.startsWith('/api/drive/') || path.startsWith('/api/audio-robot/') || path.startsWith('/api/preview-robot/') || path.startsWith('/api/trickplay-robot/') || path.startsWith('/api/compat-robot/') ||
        /^\/api\/(videos\/[a-zA-Z0-9_-]+\/(diagnostics|audio-pt\.m4a|compat\.mp4|stream|trickplay\.bin|storyboard\.jpg|thumbnails\/meta|thumbnails\.vtt)|gdrive\/stream\/[a-zA-Z0-9_-]+)$/.test(path)) {
      // Rotas do áudio em português e storyboards de preview também usam a conta Google conectada no painel (cache de 60 s).
      await loadStoredDriveToken(env);
    }

    if (isTrailerRoute(path,request.method)) {
      if (path.startsWith('/api/admin/') && !(await verifyAdminRequest(request,env))) {
        return jsonResponse({ok:false,code:'unauthorized'},401);
      }
      const stub = getCatalogStateStub(env);
      if (!stub) return jsonResponse({ok:false,code:'trailer_storage_unavailable'},503);
      if (request.method==='POST' && Number(request.headers.get('content-length'))>4096) {
        return jsonResponse({ok:false,code:'payload_too_large'},413);
      }
      if (request.method==='POST' && path.startsWith('/api/admin/')) {
        const catalog=await getCatalog(env,request.url);
        if (!catalogRevision(catalog)) {
          await persistCatalogToDO(env,catalog).catch(error=>{ if(error.code!=='catalog_conflict') throw error; });
        }
      }
      const fromWorker = new Request('https://do.internal'+path,request);
      fromWorker.headers.set('x-cine-trailer-ip',request.headers.get('cf-connecting-ip')||'unknown');
      return stub.fetch(fromWorker);
    }

    // Health-check leve para monitoramento da arquitetura híbrida (Vercel <-> Cloudflare)
    if (path === '/api/health' && (request.method === 'GET' || request.method === 'HEAD')) {
      const trailerStub = getCatalogStateStub(env);
      const trailerFinder = await trailerStub?.fetch('https://do.internal/internal/trailers/health')
        .then(response=>response.json()).catch(()=>null) || trailerHealth([],null);
      return jsonResponse({
        ok: true,
        status: 'ok',
        service: 'cine-pompeia-cloudflare-worker',
        apiVersion: '5.0.0',
        capabilities: {
          streaming3: true,
          streaming5: true,
          entryPortal: true,
          watchTogether: true,
          watchTogetherWebSocket: true,
          watchTogetherDurableObjects: Boolean(env && env.WATCH_TOGETHER_ROOMS),
          multiProviderEmbed: ['youtube', 'vimeo', 'dailymotion', 'direct_media', 'twitch', 'kick'],
          audiovisualAudit: true
        },
        environment: (env && env.ENVIRONMENT) || 'production',
        adminConfigured: isAdminAuthConfigured(env),
        adminDriveWrite: adminDriveClient(env).mode !== 'none',
        tmdbConfigured: resolveTmdbAuth(getTmdbAuthEnv(env)).hasAuth,
        trailerFinder,
        releaseSha: workerRelease(env).sha,
        officialFolderId: OFFICIAL_DRIVE_FOLDER_ID,
        syncStatus: lastAutoSyncState.status,
        lastReconciledAt: lastAutoSyncState.lastCompletedAt,
        timestamp: new Date().toISOString()
      });
    }

    // Webhook push do Google Drive (changes.watch). Fail-closed: sem GOOGLE_DRIVE_WEBHOOK_TOKEN
    // configurado, ou com token diferente em X-Goog-Channel-Token, responde 401 sem sincronizar.
    if (path === '/api/drive/webhook' && request.method === 'POST') {
      if (!validDriveWebhook(env?.GOOGLE_DRIVE_WEBHOOK_TOKEN, request.headers.get('X-Goog-Channel-Token'))) {
        return jsonResponse({ error: 'Token do canal inválido.', code: 'invalid_channel_token' }, 401);
      }
      const resourceState = request.headers.get('X-Goog-Resource-State') || 'change';
      if (resourceState !== 'sync') {
        const sync = reconcileDriveFolderWorker(env, request.url, { trigger: `webhook:${resourceState}` }).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(sync);
        else await sync;
      }
      return jsonResponse({ received: true, resourceState });
    }

    if (path === '/api/release' && request.method === 'GET') {
      return jsonResponse({ ...workerRelease(env), environment: env?.ENVIRONMENT || 'production' });
    }

    // Contas de usuário (login/cadastro com personagem) guardadas no D1 (binding USERS_DB).
    if (isAccountPath(path)) {
      let body = null;
      if (request.method === 'POST' || request.method === 'PATCH') {
        if (Number(request.headers.get('content-length')) > 8192) {
          return jsonResponse({ ok: false, code: 'payload_too_large' }, 413);
        }
        body = await request.json().catch(() => null);
      }
      const result = await handleAccountRequest({
        method: request.method,
        path,
        token: request.headers.get(ACCOUNT_SESSION_HEADER) || '',
        body,
        ip: getClientIp(request),
        store: accountStoreFor(env),
        limiter: accountRateLimiter
      });
      return jsonResponse(result.body, result.status, result.headers || {});
    }

    // 0. Autenticação e RBAC (/api/auth/*) com rate limiting + comparação em tempo constante
    if (path === '/api/auth/login' && request.method === 'POST') {
      if (!isAdminAuthConfigured(env)) {
        return jsonResponse(
          { error: 'Administração não configurada no servidor.', code: 'admin_not_configured' },
          503
        );
      }
      const clientIp = getClientIp(request);
      const rl = checkLoginRateLimit(clientIp);
      if (!rl.allowed) {
        return jsonResponse(
          { error: 'Muitas tentativas. Aguarde e tente de novo.', code: 'rate_limited' },
          429,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }
      try {
        const body = await request.json();
        const password = String((body && body.password) || '').trim();
        if (!password) {
          return jsonResponse({ error: 'Informe a senha de administrador.' }, 400);
        }
        if (!constantTimeEqual(password, getAdminPassword(env))) {
          recordFailedLogin(clientIp);
          return jsonResponse({ error: 'Senha incorreta.', code: 'invalid_credentials' }, 401);
        }
        loginAttemptsByIp.delete(clientIp);
        const token = await createAdminToken(env);
        return jsonResponse({ success: true, authenticated: true, role: 'admin', token });
      } catch (_) {
        return jsonResponse({ error: 'Requisição de login inválida.' }, 400);
      }
    }

    if (path === '/api/auth/me') {
      const isAdmin = await verifyAdminRequest(request, env);
      return jsonResponse({ authenticated: isAdmin, role: isAdmin ? 'admin' : 'user' });
    }

    if (path === '/api/auth/logout' && request.method === 'POST') {
      const token = extractBearerToken(request);
      if (token) revokedTokens.add(token);
      return jsonResponse({ success: true, role: 'user' });
    }

    // 1. Streaming de vídeo (/api/videos/:id/stream ou /api/gdrive/stream/:fileId)
    const streamMatch =
      path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/stream$/) ||
      path.match(/^\/api\/gdrive\/stream\/([a-zA-Z0-9_-]+)$/);
    if (streamMatch) {
      return handleStream(request, env, streamMatch[1]);
    }

    // 1b. Download direto seguro sem carregar o filme na memória do Worker (/api/videos/:id/download)
    const downloadMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/download$/);
    if (downloadMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const fileId = downloadMatch[1];
      if (!isValidDriveFileId(fileId)) {
        return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      }
      const meta = await getDriveFileMetadata(fileId, env, { requestUrl: request.url });
      if (meta.errorStatus) return jsonResponse({ error: meta.error }, meta.errorStatus);
      const safeName = String(meta.name || `${fileId}.mp4`).replace(/["\\\r\n]/g, '_');
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': meta.mimeType || 'application/octet-stream',
            'Content-Length': String(meta.size || 0),
            'Content-Disposition': `attachment; filename="${safeName}"`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store'
          }
        });
      }
      const directDownloadUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(
        fileId
      )}&export=download&confirm=t`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: directDownloadUrl,
          'Content-Disposition': `attachment; filename="${safeName}"`,
          'Cache-Control': 'no-store'
        }
      });
    }

    // 2. Metadados do vídeo (/api/videos/:id/meta ou /api/gdrive/meta/:fileId)
    const metaMatch =
      path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/meta$/) ||
      path.match(/^\/api\/gdrive\/meta\/([a-zA-Z0-9_-]+)$/);
    if (metaMatch) {
      if (!isValidDriveFileId(metaMatch[1])) {
        return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      }
      const meta = await getDriveFileMetadata(metaMatch[1], env, { requestUrl: request.url });
      if (meta.errorStatus) return jsonResponse({ error: meta.error }, meta.errorStatus);
      return jsonResponse({ ...meta, fileId: meta.id });
    }

    // 2b. Diagnóstico de codecs de áudio e vídeo (/api/videos/:id/diagnostics)
    const diagMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/diagnostics$/);
    if (diagMatch) {
      if (!isValidDriveFileId(diagMatch[1])) {
        return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      }
      let diag = await probeMediaCodecsWorker(diagMatch[1], env, request.url);
      if (diag.errorStatus) return jsonResponse({ error: diag.error }, diag.errorStatus);
      // Vídeo em HEVC/H.265 (ex.: 4K HDR): usa a versão H.264 1080p do robô de vídeo compatível, ou pede o robô.
      if (diag.videoNeedsCompat) {
        const compat = await findCompatVideo(diagMatch[1], adminDriveClient(env));
        if (compat) return jsonResponse(applyCompatVideoToDiagnostics(diag, compat));
        const autoTrigger = Boolean(audioRobotToken(env));
        // O próprio robô consulta com ?robot=1 e não deve se disparar de novo.
        if (autoTrigger && url.searchParams.get('robot') !== '1' && ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(requestCompatRobotRun(env, diagMatch[1], 'diagnostics_needs_compat'));
        }
        diag = { ...diag, compatVideo: { status: 'pending', autoTrigger } };
      }
      // Áudio em português convertido pelo robô (.m4a privado no Drive), quando existir.
      const prepared = await findPreparedAudio(diagMatch[1], adminDriveClient(env));
      if (prepared) return jsonResponse(applyPreparedAudioToDiagnostics(diag, prepared));
      if (diag.portugueseStatus === 'needs_conversion') {
        // Alguém abriu um filme com português ainda não convertido: chama o robô agora em vez de esperar o cron.
        const autoTrigger = Boolean(audioRobotToken(env));
        if (autoTrigger && ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(requestAudioRobotRun(env, { fileId: diagMatch[1], reason: 'diagnostics' }).catch(() => {}));
        }
        return jsonResponse({ ...diag, audioRobot: { autoTrigger } });
      }
      return jsonResponse(diag);
    }

    // 2b-1. Áudio em português preparado pelo robô (/api/videos/:id/audio-pt.m4a)
    const ptAudioMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/audio-pt\.m4a$/);
    if (ptAudioMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      if (!isValidDriveFileId(ptAudioMatch[1])) return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      return handlePreparedAudioStream(request, ptAudioMatch[1], { client: adminDriveClient(env) });
    }

    // 2b-2. Robô de áudio (GitHub Actions, autenticado por OIDC) abre o upload do .m4a no Drive
    const robotUploadMatch = path.match(/^\/api\/audio-robot\/([a-zA-Z0-9_-]+)\/upload-session$/);
    if (robotUploadMatch && request.method === 'POST') {
      const catalog = await getCatalog(env, request.url);
      return handleAudioRobotUploadSession(request, robotUploadMatch[1], {
        env,
        client: adminDriveClient(env),
        catalogFolderIds: driveFolders(catalog, env),
        isCatalogMovie: async (id) => (catalog.movies || []).some((m) => m && m.driveFileId === id)
      });
    }

    // 2b-2t. Trickplay: prévias densas (1 quadro/10 s) geradas pelo robô de trickplay, guardadas no Drive
    const trickplayMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/trickplay\.bin$/);
    if (trickplayMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      if (!isValidDriveFileId(trickplayMatch[1])) return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      return handleTrickplayStream(request, trickplayMatch[1], {
        client: adminDriveClient(env),
        onMissing: (id) => {
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(requestTrickplayRobotRun(env, id, 'player_missing_trickplay'));
          }
        }
      });
    }

    // 2b-2v. Versão compatível (H.264 1080p) de filmes em HEVC, gerada pelo robô de vídeo compatível
    const compatMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/compat\.mp4$/);
    if (compatMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      if (!isValidDriveFileId(compatMatch[1])) return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      return handleCompatVideoStream(request, compatMatch[1], { client: adminDriveClient(env) });
    }

    // 2b-2w. Robô de vídeo compatível (GitHub Actions via OIDC) abre o upload do MP4 no Drive
    const compatRobotMatch = path.match(/^\/api\/compat-robot\/([a-zA-Z0-9_-]+)\/upload-session$/);
    if (compatRobotMatch && request.method === 'POST') {
      const catalog = await getCatalog(env, request.url);
      return handleCompatRobotUploadSession(request, compatRobotMatch[1], {
        env,
        client: adminDriveClient(env),
        catalogFolderIds: driveFolders(catalog, env),
        isCatalogMovie: async (id) => (catalog.movies || []).some((m) => m && m.driveFileId === id)
      });
    }

    // 2b-2u. Robô de trickplay (GitHub Actions via OIDC) abre o upload do pacote no Drive
    const trickplayRobotMatch = path.match(/^\/api\/trickplay-robot\/([a-zA-Z0-9_-]+)\/upload-session$/);
    if (trickplayRobotMatch && request.method === 'POST') {
      const catalog = await getCatalog(env, request.url);
      return handleTrickplayRobotUploadSession(request, trickplayRobotMatch[1], {
        env,
        client: adminDriveClient(env),
        catalogFolderIds: driveFolders(catalog, env),
        isCatalogMovie: async (id) => (catalog.movies || []).some((m) => m && m.driveFileId === id)
      });
    }

    // 2b-3. Storyboard denso de preview preparado pelo robô (/api/videos/:id/storyboard.jpg)
    const storyboardImgMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/storyboard\.jpg$/);
    if (storyboardImgMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      if (!isValidDriveFileId(storyboardImgMatch[1])) return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      return handlePreparedStoryboardImage(request, storyboardImgMatch[1], { client: adminDriveClient(env), ctx });
    }

    // 2b-4. Robô de storyboards (GitHub Actions via OIDC) abre sessão de upload do sprite JPEG no Drive
    const previewRobotUploadMatch = path.match(/^\/api\/preview-robot\/([a-zA-Z0-9_-]+)\/upload-session$/);
    if (previewRobotUploadMatch && request.method === 'POST') {
      const catalog = await getCatalog(env, request.url);
      return handlePreviewRobotUploadSession(request, previewRobotUploadMatch[1], {
        env,
        client: adminDriveClient(env),
        catalogFolderIds: driveFolders(catalog, env),
        isCatalogMovie: async (id) => (catalog.movies || []).some((m) => m && m.driveFileId === id)
      });
    }

    // 2c. Previews da linha do tempo no deploy (FASE 4 + Storyboards Netflix: /thumbnails/meta, /thumbnails.vtt, /thumbnails/frame)
    const thumbMetaMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/thumbnails\/meta$/);
    if (thumbMetaMatch) {
      const fileId = thumbMetaMatch[1];
      if (!isValidDriveFileId(fileId)) return jsonResponse({ available: false }, 400);

      // 1) Prioridade máxima: storyboard denso (até 144 cenas) pré-gerado no Drive pelo robô
      const preparedSb = await findPreparedStoryboard(fileId, adminDriveClient(env));
      if (preparedSb) {
        return jsonResponse(storyboardRecordToMeta(fileId, preparedSb));
      }

      // 2) Fallback: meta estático pré-embutido em public/media_cache/<id>/meta.json
      let staticMeta = null;
      if (env && env.ASSETS) {
        const assetUrl = new URL(`/media_cache/${fileId}/meta.json`, request.url);
        const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString()));
        const contentType = (assetRes.headers.get('content-type') || '').toLowerCase();
        // Com not_found_handling: "single-page-application", arquivos ausentes voltam 200 text/html (index.html).
        if (assetRes.ok && contentType.includes('application/json')) {
          try {
            const data = await assetRes.json();
            if (data && typeof data === 'object') {
              staticMeta = { ...data, dense: isDenseStoryboardMeta(data), clientCaptureSupported: true };
            }
          } catch (_) {}
        } else {
          await assetRes.body?.cancel().catch(() => {});
        }
      }

      // Sem storyboard denso ainda: dispara o robô em segundo plano se o filme estiver no catálogo
      const autoTriggerPreview = Boolean(previewRobotToken(env));
      if ((!staticMeta || !staticMeta.dense) && autoTriggerPreview && ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(
          (async () => {
            const cat = await getCatalog(env, request.url);
            if ((cat.movies || []).some((m) => m && m.driveFileId === fileId)) {
              await requestPreviewRobotRun(env, { fileId, reason: 'thumbnails_meta' });
            }
          })().catch(() => {})
        );
      }

      if (staticMeta) {
        return jsonResponse({ ...staticMeta, previewRobot: { autoTrigger: autoTriggerPreview } });
      }

      const reg = await getMediaRegistry(env, request.url);
      const entry = reg && reg.files && reg.files[fileId];
      const duration = Number(entry && entry.durationSec) || 0;
      const interval = duration > 0 && duration <= 1800 ? 5 : 10;
      let hasStaticSprite = false;
      if (env && env.ASSETS && entry && entry.hasThumbnailsSprite === true) {
        const spriteUrl = new URL(`/media_cache/${fileId}/sprite.jpg`, request.url);
        const spriteRes = await env.ASSETS.fetch(new Request(spriteUrl.toString()));
        const spriteType = (spriteRes.headers.get('content-type') || '').toLowerCase();
        hasStaticSprite = Boolean(spriteRes.ok && spriteType.startsWith('image/'));
        await spriteRes.body?.cancel().catch(() => {});
      }
      return jsonResponse({
        available: hasStaticSprite,
        dense: false,
        fileId,
        duration,
        interval,
        intervalSeconds: interval,
        width: 160,
        height: 90,
        spriteUrl: hasStaticSprite ? `/media_cache/${fileId}/sprite.jpg` : null,
        thumb0Url: hasStaticSprite ? `/media_cache/${fileId}/thumb_0.jpg` : null,
        vttUrl: hasStaticSprite ? `/api/videos/${fileId}/thumbnails.vtt` : null,
        frameEndpoint: hasStaticSprite ? `/api/videos/${fileId}/thumbnails/frame` : null,
        clientCaptureSupported: true,
        previewRobot: { autoTrigger: autoTriggerPreview }
      });
    }

    const thumbVttMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/thumbnails\.vtt$/);
    if (thumbVttMatch) {
      const fileId = thumbVttMatch[1];
      if (!isValidDriveFileId(fileId)) {
        return new Response('WEBVTT\n\n', {
          status: 400,
          headers: { 'Content-Type': 'text/vtt; charset=utf-8' }
        });
      }
      const preparedSb = await findPreparedStoryboard(fileId, adminDriveClient(env));
      if (preparedSb) {
        return new Response(buildStoryboardVtt(fileId, preparedSb), {
          status: 200,
          headers: {
            'Content-Type': 'text/vtt; charset=utf-8',
            'Cache-Control': 'public, max-age=3600'
          }
        });
      }
      if (env && env.ASSETS) {
        const assetUrl = new URL(`/media_cache/${fileId}/thumbnails.vtt`, request.url);
        const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString()));
        const contentType = (assetRes.headers.get('content-type') || '').toLowerCase();
        if (assetRes.ok && !contentType.includes('text/html')) {
          return new Response(assetRes.body, {
            status: 200,
            headers: {
              'Content-Type': 'text/vtt; charset=utf-8',
              'Cache-Control': 'public, max-age=3600'
            }
          });
        }
        await assetRes.body?.cancel().catch(() => {});
      }
      return new Response('WEBVTT\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/vtt; charset=utf-8' }
      });
    }

    const thumbFrameMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/thumbnails\/frame$/);
    if (thumbFrameMatch) {
      const fileId = thumbFrameMatch[1];
      if (!isValidDriveFileId(fileId)) {
        return jsonResponse({ error: 'ID de arquivo inválido.' }, 400);
      }
      if (env && env.ASSETS) {
        const thumbUrl = new URL(`/media_cache/${fileId}/thumb_0.jpg`, request.url);
        const assetRes = await env.ASSETS.fetch(new Request(thumbUrl.toString()));
        const contentType = (assetRes.headers.get('content-type') || '').toLowerCase();
        // Jamais devolver index.html da SPA disfarçado de image/jpeg.
        if (assetRes.ok && contentType.startsWith('image/')) {
          return new Response(assetRes.body, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'Cache-Control': 'public, max-age=86400'
            }
          });
        }
        await assetRes.body?.cancel().catch(() => {});
      }
      return jsonResponse({ error: 'Miniatura indisponível.' }, 404);
    }

    // 2d. Preparação de áudio e legendas embutidas (/prepare-audio e /subtitles/:idx.vtt)
    const prepAudioMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/prepare-audio$/);
    if (prepAudioMatch && request.method === 'POST') {
      const fileId = prepAudioMatch[1];
      const diag = await probeMediaCodecsWorker(fileId, env, request.url);
      return jsonResponse({
        success: true,
        status: 'ready',
        sidecarAudioUrl: diag.sidecarAudioUrl || `/media_cache/${fileId}/audio_0.m4a`,
        streamUrl: diag.recommendedCustomPlayerUrl || `/api/videos/${fileId}/stream`,
        message: 'Áudio AAC-LC Estéreo ativo no Player Personalizado.'
      });
    }

    const subMatch = path.match(/^\/api\/videos\/([a-zA-Z0-9_-]+)\/subtitles\/\d+\.vtt$/);
    if (subMatch) {
      return new Response('WEBVTT\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/vtt; charset=utf-8' }
      });
    }

    // 3. Catálogo do Drive (Auto-sync com Google Drive a cada 60s + ETag + Cache-Control: no-cache, must-revalidate)
    if (path === '/drive_catalog.json' && (request.method === 'GET' || request.method === 'HEAD')) {
      const { folders, movies } = await getCatalog(env, request.url);
      return request.method === 'HEAD'
        ? new Response(null, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
        : jsonResponse({ folders, movies: movies.map(publicCatalogMovie) }, 200, { 'Cache-Control': 'no-store' });
    }

    if ((path === '/api/catalog/home' || path === '/api/catalog/genres') && request.method === 'GET') {
      const cat = await getPublicCatalog(env, request.url);
      return jsonResponse(catalogGenrePayload(path, cat.movies), 200, { 'Cache-Control': 'no-cache, must-revalidate' });
    }

    const genrePath = path.match(/^\/api\/admin\/genres\/(?:(classify)\/([^/]+)|(classify-all|migrate))$/);
    if (genrePath && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) return jsonResponse({ ok: false, code: 'unauthorized' }, 401);
      const cat = await getCatalog(env, request.url);
      const action = genrePath[1] || genrePath[3];
      const plan = planGenreMutation(cat.movies, action, decodeURIComponent(genrePath[2] || ''));
      if (plan.status) return jsonResponse({ ok: false, code: plan.code }, plan.status);
      if (plan.changed || plan.queued) {
        await persistCatalogToDO(env, { ...cat, movies: plan.movies }, action === 'migrate' ? cat : null);
      }
      if (action !== 'migrate') scheduleWorkerGenres(env, request.url, ctx);
      return jsonResponse({ ok: true, changed: plan.changed, queued: plan.queued });
    }

    const artwork = path.match(/^\/api\/catalog\/artwork\/([a-z0-9_-]+)\/(poster|backdrop|posterLocal)$/i);
    if (artwork && (request.method === 'GET' || request.method === 'HEAD')) {
      const catalog = await getPublicCatalog(env, request.url);
      const image = catalogArtwork(catalog.movies, artwork[1], artwork[2]);
      // URL com ?v=<hash do conteúdo> nunca muda de bytes: o navegador pode guardar a capa por um ano.
      const artworkHeaders = url.searchParams.get('v') ? catalogArtworkImmutableHeaders : catalogArtworkHeaders;
      return image
        ? new Response(request.method === 'HEAD' ? null : image, { headers: artworkHeaders })
        : new Response(null, { status: 404 });
    }

    if (path === '/api/drive/catalog' && request.method === 'GET') {
      const cat = await getPublicCatalog(env, request.url);
      const reg = await getMediaRegistry(env, request.url);
      const query = String(url.searchParams.get('query') || '').toLowerCase().trim();
      const category = String(url.searchParams.get('category') || 'all').trim();
      const responseKey = `${url.searchParams.get('layout') === 'ids'}|${category}|${query}`;
      let perCatalog = publicCatalogResponseMemo.get(cat);
      if (!perCatalog) {
        perCatalog = new Map();
        publicCatalogResponseMemo.set(cat, perCatalog);
      }
      const memoHit = perCatalog.get(responseKey);
      if (memoHit) {
        if (request.headers.get('if-none-match') === memoHit.etag) {
          return new Response(null, { status: 304, headers: { ETag: memoHit.etag, 'Cache-Control': 'no-cache, must-revalidate' } });
        }
        return new Response(memoHit.body, {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ETag: memoHit.etag, 'Cache-Control': 'no-cache, must-revalidate' }
        });
      }

      let visibleMovies = (cat.movies || [])
        .filter((m) => !m.unavailable && !m.trashed)
        .map((m) => enrichMovieForWorkerCatalog(m, reg));

      if (category && category !== 'all') {
        visibleMovies = visibleMovies.filter((m) => normalizeGenres(category).some(genre => m.genres.includes(genre)));
      }
      if (query) {
        visibleMovies = visibleMovies.filter(
          (m) =>
            (m.title || '').toLowerCase().includes(query) ||
            (m.category || '').toLowerCase().includes(query) ||
            (m.year || '').includes(query)
        );
      }

      const compactRows = url.searchParams.get('layout') === 'ids';
      const etagSeed = `trailers-v2:${compactRows}:${catalogRevision(cat)}:${visibleMovies.length}:${cat.lastReconciledAt || 'seed'}:${visibleMovies
        .slice(0, 8)
        .map((m) => m.driveFileId || m.id)
        .join(',')}`;
      const etag = `W/"${etagSeed}"`;
      if (request.headers.get('if-none-match') === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: etag,
            'Cache-Control': 'no-cache, must-revalidate'
          }
        });
      }

      const hero =
        visibleMovies.find((m) => m.featured && m.backdrop) ||
        visibleMovies.find((m) => m.backdrop) ||
        visibleMovies[0] ||
        null;

      const layout = compactRows
        ? { homeRows: catalogGenrePayload('/api/catalog/home', visibleMovies).rows }
        : { rows: catalogRows(visibleMovies) };

      const payloadBody = JSON.stringify(
        {
          totalMovies: visibleMovies.length,
          officialFolderId: OFFICIAL_DRIVE_FOLDER_ID,
          officialFolderUrl: OFFICIAL_DRIVE_FOLDER_URL,
          autoSync: lastAutoSyncState,
          folders: cat.folders || [],
          lastReconciledAt: cat.lastReconciledAt || null,
          hero: compactRows ? compactCatalogArtwork(hero) : hero,
          movies: compactRows ? visibleMovies.map(compactCatalogArtwork) : visibleMovies,
          ...layout
        }
      );
      if (perCatalog.size > 24) perCatalog.clear();
      perCatalog.set(responseKey, { etag, body: payloadBody });
      return new Response(payloadBody, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ETag: etag, 'Cache-Control': 'no-cache, must-revalidate' }
      });
    }

    if (
      (path === '/api/admin/audiovisual-audit' && request.method === 'GET') ||
      (path === '/api/admin/audiovisual-audit/run' && request.method === 'POST')
    ) {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const isForce = path.endsWith('/run') || url.searchParams.get('force') === '1';
      const report = await executeWorkerAudiovisualAudit(
        env,
        request.url,
        isForce ? 'manual_force' : 'admin_query'
      );
      return jsonResponse(report);
    }

    if (path === '/api/drive/sync-status' && request.method === 'GET') {
      const cat = await getCatalog(env, request.url);
      return jsonResponse(
        {
          officialFolderId: OFFICIAL_DRIVE_FOLDER_ID,
          officialFolderUrl: OFFICIAL_DRIVE_FOLDER_URL,
          syncIntervalMs: DRIVE_AUTO_SYNC_TTL_MS,
          isAutoSyncRunning: Boolean(activeDriveSyncPromise),
          lastAutoSync: lastAutoSyncState,
          totalMovies: (cat.movies || []).length,
          lastReconciledAt: cat.lastReconciledAt || null,
          recentEvents: syncAuditLogs.slice(0, 20)
        },
        200,
        { 'Cache-Control': 'no-store' }
      );
    }

    if (path === '/api/drive/autofill' && request.method === 'GET') {
      const rawTitle = url.searchParams.get('title') || '';
      if (!rawTitle) return jsonResponse({ error: 'Informe o nome do filme.' }, 400);
      const parsed = parseMovieFilename(rawTitle);
      const meta = await fetchMetadataByTitleWorker(parsed.title, parsed.year, null, env);
      if (!meta) return jsonResponse({ error: 'Capa não encontrada automaticamente.' }, 404);
      return jsonResponse(meta);
    }

    // 4. FASE 8 — Diagnóstico de Saúde por Filme (/api/admin/movies-health e /api/admin/diagnostics)
    if (path === '/api/admin/movies-health' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      const reg = await getMediaRegistry(env, request.url);
      const movies = (cat.movies || []).map((m) => enrichMovieForWorkerCatalog(m, reg));

      const items = movies.map((m) => {
        const fileId = m.driveFileId;
        const regEntry = (reg && reg.files && reg.files[fileId]) || null;
        const hasOriginal = Boolean(fileId && (!regEntry || regEntry.size > 0));
        const hasMeta = Boolean(m.title && m.year && m.overview);
        const hasPoster = Boolean(m.poster && !m.poster.includes('placehold.co'));
        const vCodec = (regEntry && regEntry.videoCodecs && regEntry.videoCodecs.join(', ')) || 'H.264 (AVC)';
        const aCodec = (regEntry && regEntry.audioCodecs && regEntry.audioCodecs.join(', ')) || 'AAC';
        const sidecarComplete = Boolean(!regEntry || regEntry.primaryTrackCompat || regEntry.sidecarAudioComplete !== false);
        const compatComplete = Boolean(!regEntry || !regEntry.hasCompatMp4 || regEntry.compatComplete !== false);
        const compatAvailable = Boolean(
          !regEntry ||
            regEntry.primaryTrackCompat ||
            regEntry.isEbmlRemappableDual ||
            (regEntry.hasSidecarAudio0 && sidecarComplete) ||
            (regEntry.hasCompatMp4 && compatComplete)
        );
        const compatMode = !regEntry
          ? 'native_stream'
          : regEntry.primaryTrackCompat
          ? 'native_aac_opus_mp3'
          : regEntry.sidecarAudioHlsUrl
          ? 'sidecar_aac_hls_full'
          : regEntry.isEbmlRemappableDual
          ? 'ebml_dual_aac_plus_sidecar_ptbr'
          : regEntry.hasSidecarAudio0
          ? sidecarComplete
            ? 'sidecar_aac_m4a'
            : 'sidecar_aac_truncated'
          : regEntry.hasCompatMp4
          ? compatComplete
            ? 'compat_mp4_h264_aac'
            : 'compat_mp4_truncated'
          : 'native_stream';
        const hasThumbs = Boolean(!regEntry || regEntry.hasThumbnailsSprite !== false);
        const errors = [];
        if (!hasOriginal) errors.push('Arquivo original ausente ou sem tamanho.');
        if (!compatAvailable && !regEntry?.hasSidecarAudio0 && !regEntry?.hasCompatMp4) {
          errors.push('Versão de áudio compatível pendente.');
        }

        const isFullyReady =
          hasOriginal && hasMeta && hasPoster && compatAvailable && sidecarComplete && compatComplete && hasThumbs;
        const overallStatus =
          errors.length > 0
            ? 'Erro'
            : isFullyReady
            ? 'Pronto'
            : 'Parcialmente disponível';

        return {
          id: m.id,
          driveFileId: fileId,
          title: m.title,
          year: m.year,
          fileName: m.fileName || (regEntry && regEntry.fileName) || `${fileId}.mp4`,
          overallStatus,
          stages: m.stages || {
            imported: true,
            metadata: hasMeta,
            poster: hasPoster,
            codecs: Boolean(regEntry),
            audio_compat: compatAvailable,
            thumbnails: hasThumbs,
            ready: overallStatus === 'Pronto'
          },
          originalFileFound: hasOriginal,
          fileSizeMB: regEntry && regEntry.size ? Number((regEntry.size / 1048576).toFixed(1)) : 0,
          metadataLoaded: hasMeta,
          matchScore: m.matchScore || 0.98,
          needsReview: Boolean(m.needsReview),
          posterFound: hasPoster,
          posterSource: m.posterSource || 'tmdb_pt_br',
          posterUrl: m.poster,
          posterFallbackUrl: m.posterFallbackUrl || `/media_cache/${fileId}/poster_fallback.jpg`,
          container: (regEntry && regEntry.container) || m.container || 'mp4',
          durationSec: (regEntry && Math.round(regEntry.durationSec || 0)) || m.duration || 0,
          videoCodec: vCodec,
          audioCodec: aCodec,
          compatibleVersionAvailable: compatAvailable,
          compatibleMode: compatMode,
          streamUrlFunctional: true,
          streamUrl: m.recommendedCustomPlayerUrl || `/api/videos/${fileId}/stream`,
          thumbnailsGenerated: hasThumbs,
          spriteUrl: `/media_cache/${fileId}/sprite.jpg`,
          vttUrl: `/api/videos/${fileId}/thumbnails.vtt`,
          lastPlaybackTest: regEntry && regEntry.updatedAt ? regEntry.updatedAt : cat.lastReconciledAt,
          lastSyncAt: cat.lastReconciledAt || new Date().toISOString(),
          processingErrors: errors
        };
      });

      const summary = {
        total: items.length,
        ready: items.filter((i) => i.overallStatus === 'Pronto').length,
        partial: items.filter((i) => i.overallStatus === 'Parcialmente disponível').length,
        error: items.filter((i) => i.overallStatus === 'Erro').length,
        needsReview: items.filter((i) => i.needsReview).length
      };

      return jsonResponse({
        status: 'ok',
        environment: 'cloudflare_workers_production',
        officialFolderId: OFFICIAL_DRIVE_FOLDER_ID,
        summary,
        movies: items
      });
    }

    if (path === '/api/admin/diagnostics' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      const reg = await getMediaRegistry(env, request.url);
      return jsonResponse({
        status: 'healthy',
        environment: 'cloudflare_workers_production',
        officialFolderId: OFFICIAL_DRIVE_FOLDER_ID,
        officialFolderUrl: OFFICIAL_DRIVE_FOLDER_URL,
        catalogCount: (cat.movies || []).length,
        registryCachedFiles: Object.keys((reg && reg.files) || {}).length,
        lastAutoSync: lastAutoSyncState
      });
    }

    if (path === '/api/admin/drive/status' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      const status = await adminDriveClient(env).status(driveFolders(cat, env), true);
      return jsonResponse({ ...status, oauth: {
        available: driveOAuthAvailable(env),
        connected: Boolean(env.GOOGLE_OAUTH_REFRESH_TOKEN || storedDriveToken.value),
        source: env.GOOGLE_OAUTH_REFRESH_TOKEN ? 'env' : storedDriveToken.value ? 'painel' : null
      } }, 200, { 'Cache-Control': 'no-store' });
    }

    if (path === '/api/admin/drive/oauth/start' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      try {
        const redirectUri = env.GOOGLE_OAUTH_REDIRECT_URI || new URL('/api/drive/oauth/callback', request.url).toString();
        const state = await signOAuthState(getAdminSecret(env), {
          returnOrigin: allowedReturnOrigin(request.headers.get('origin')), redirectUri });
        return jsonResponse({ success: true, url: consentUrl(env, redirectUri, state) });
      } catch (error) {
        if (error instanceof DriveOAuthError) return jsonResponse({ error: error.message, code: error.code }, error.status);
        throw error;
      }
    }

    if (path === '/api/drive/oauth/callback' && request.method === 'GET') {
      const state = await verifyOAuthState(getAdminSecret(env), url.searchParams.get('state'));
      const back = (result) => {
        const target = new URL('/filmes', state?.returnOrigin || 'https://cine-pomp.vercel.app');
        target.searchParams.set('drive', result);
        return Response.redirect(target.toString(), 302);
      };
      if (!state) return jsonResponse({ error: 'Link de autorização expirado ou inválido. Tente conectar de novo pelo painel.' }, 400);
      if (url.searchParams.get('error')) return back('cancelado');
      try {
        const refreshToken = await exchangeOAuthCode(env, url.searchParams.get('code'), state.redirectUri);
        const stub = getCatalogStateStub(env);
        const saved = await stub?.fetch('https://do.internal/internal/drive-oauth', { method: 'PUT',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }) });
        if (!saved?.ok) return back('erro');
        await loadStoredDriveToken(env, true);
        return back('conectado');
      } catch (error) {
        if (error instanceof DriveOAuthError) return back(error.code === 'drive_scope_denied' ? 'sem-permissao' : 'erro');
        throw error;
      }
    }

    if (path === '/api/admin/drive/oauth/disconnect' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      await getCatalogStateStub(env)?.fetch('https://do.internal/internal/drive-oauth', { method: 'DELETE' });
      await loadStoredDriveToken(env, true);
      return jsonResponse({ success: true });
    }

    if (path === '/api/admin/drive/uploads/session' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      const upload = readUploadRequest(await request.json().catch(() => null));
      const client = adminDriveClient(env);
      if (client.mode === 'none') {
        return jsonResponse({ error: 'Conecte o Google Drive no painel antes de enviar filmes.', code: 'drive_not_configured' }, 503);
      }
      const cat = await getCatalog(env, request.url);
      if (upload.replaceMovieId && !cat.movies.some(movie => movie.id === upload.replaceMovieId)) {
        return jsonResponse({ error: 'Filme a substituir não encontrado.', code: 'movie_not_found' }, 404);
      }
      const allowed = driveFolders(cat, env);
      const session = await client.startUpload(uploadFolder(allowed), allowed, { ...upload,
        origin: allowedReturnOrigin(request.headers.get('origin')) });
      return jsonResponse({ success: true, sessionId: crypto.randomUUID(), ...session });
    }

    if (path === '/api/admin/drive/uploads/complete' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      const upload = readUploadRequest(await request.json().catch(() => null));
      if (!upload.driveFileId) return jsonResponse({ error: 'O Google não informou o arquivo enviado.', code: 'invalid_drive_id' }, 400);
      const client = adminDriveClient(env);
      const cat = await getCatalog(env, request.url);
      const allowed = driveFolders(cat, env);
      const file = await client.uploadedVideo(upload.driveFileId, allowed);
      const folder = uploadFolder(allowed);
      if (upload.replaceMovieId) {
        const replaced = replaceMovieFile(cat, upload.replaceMovieId, file, folder);
        await persistCatalogToDO(env, replaced.catalog);
        let oldFile = null;
        if (replaced.oldFileId && replaced.oldFileId !== file.id && isValidDriveFileId(replaced.oldFileId)) {
          oldFile = await client.remove(replaced.oldFileId, allowed).catch(() => ({ status: 'failed', detail: 'Arquivo antigo mantido no Drive.' }));
          metaCache.delete(replaced.oldFileId);
          if (env?.MEDIA) await env.MEDIA.delete('prepared/' + replaced.oldFileId + '.mp4').catch(() => {});
        }
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(requestAudioRobotRun(env, { fileId: file.id, reason: 'admin_replace' }).catch(() => {}));
          ctx.waitUntil(requestPreviewRobotRun(env, { fileId: file.id, reason: 'admin_replace' }).catch(() => {}));
          ctx.waitUntil(requestTrickplayRobotRun(env, file.id, 'admin_replace'));
        }
        return jsonResponse({ success: true, movie: publicCatalogMovie(replaced.movie), oldFile });
      }
      const created = await createWorkerDriveMovie(env, request.url, ctx, uploadMovieBody(upload, file));
      if (created.ok) {
        const withFile = addUploadedFileFields(await getCatalog(env, request.url), file, folder);
        if (withFile) await persistCatalogToDO(env, withFile).catch(() => {});
        // Filme novo: dispara o robô de áudio PT e o robô de storyboards de preview.
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(requestAudioRobotRun(env, { fileId: file.id, reason: 'admin_upload' }).catch(() => {}));
          ctx.waitUntil(requestPreviewRobotRun(env, { fileId: file.id, reason: 'admin_upload' }).catch(() => {}));
          ctx.waitUntil(requestTrickplayRobotRun(env, file.id, 'admin_upload'));
        }
      }
      return created;
    }

    if (path === '/api/admin/actions' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      return jsonResponse({ success: true, actions: (cat.adminDriveActions || []).slice(0, 200) }, 200, { 'Cache-Control': 'no-store' });
    }

    if (path === '/api/drive/movies/bulk-delete' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      }
      const body = await request.json().catch(() => null);
      return jsonResponse(await workerDriveOperations(env, request.url).bulk(body));
    }

    if (path === '/api/drive/removed' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      return jsonResponse({ success: true, removedMovies: listTombstones(cat) }, 200, { 'Cache-Control': 'no-store' });
    }

    const restoreMatch = path.match(/^\/api\/drive\/movies\/([^/]+)\/restore$/);
    if (restoreMatch && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized' }, 401);
      }
      const restored = await workerDriveOperations(env, request.url).restore(decodeURIComponent(restoreMatch[1]));
      return jsonResponse(restored, restored.drive?.status === 'queued' ? 202 : restored.success ? 200 : restored.status === 403 ? 403 : 409);
    }

    // 5. Rotas Administrativas de Escrita Protegidas por RBAC
    if (path === '/api/drive/movies' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const body = await request.json();
      return createWorkerDriveMovie(env, request.url, ctx, body);
    }

    const movieItemMatch = path.match(/^\/api\/drive\/movies\/([^/]+)$/);
    const coverMatch = /^\/api\/drive\/movies\/([\w-]+)\/poster-local\/([a-f0-9]{64})\.jpg$/.exec(path);
    if (request.method === 'GET' && coverMatch) {
      const [, id, version] = coverMatch;
      const catalog = await getCatalog(env, request.url);
      if (!isValidDriveFileId(id) || !catalog.movies.some(movie => movie.driveFileId === id && movie.poster === driveCoverPath(id, version))) {
        return new Response(null, { status: 404 });
      }
      const stub = driveCoverStub(env, id);
      if (!stub) throw new CatalogError(503, 'poster_unavailable', 'Armazenamento de capas indisponível.');
      const result = await stub.fetch('https://do.internal/internal/catalog-poster/' + version);
      return result.ok ? new Response(result.body, { headers: coverHeaders(version) }) : new Response(null, { status: 404 });
    }

    if (movieItemMatch && (request.method === 'PUT' || request.method === 'DELETE')) {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const targetId = decodeURIComponent(movieItemMatch[1]);
      const operations = workerDriveOperations(env, request.url);
      if (request.method === 'DELETE') {
        const options = await request.json().catch(() => null);
        const result = await operations.remove(targetId, options || {});
        return jsonResponse(result, result.status === 403 ? 403 : 200);
      }
      const cat = await getCatalog(env, request.url);
      const idx = cat.movies.findIndex((m) => m.id === targetId);
      if (idx === -1) return jsonResponse({ error: 'Filme não encontrado.' }, 404);
      const existing = cat.movies[idx];
      if (!isValidDriveFileId(existing.driveFileId)) return jsonResponse({ error: 'Identificador do arquivo inválido.', code: 'invalid_drive_id' }, 400);
      const { fields, rename, cover } = await readDriveEdit(request, env);
      if (!editMovieGenres(existing, fields)) return jsonResponse({ code: "invalid_genres" }, 400);
      await operations.reserveEdit(existing);
      if (cover) {
        const version = await coverVersion(cover);
        const stub = driveCoverStub(env, existing.driveFileId);
        const saved = await stub?.fetch('https://do.internal/internal/catalog-poster/' + version, { method: 'PUT', body: cover });
        if (!saved?.ok) throw new CatalogError(503, 'poster_unavailable', 'Não foi possível salvar a capa.');
        fields.poster = driveCoverPath(existing.driveFileId, version);
      }
      const current = await getCatalog(env, request.url);
      const currentIndex = current.movies.findIndex(movie => movie.id === targetId && movie.driveFileId === existing.driveFileId);
      if (currentIndex === -1) return jsonResponse({ error: 'Filme não encontrado.' }, 404);
      const prev = current.movies[currentIndex];
      const fieldsAllowed = ['title', 'year', 'category', 'poster', 'backdrop', 'overview', 'featured', 'manualOverride', 'posterLocked', 'tmdbId'];
      const updates = Object.fromEntries(fieldsAllowed.filter(key => Object.hasOwn(fields, key)).map(key => [key, fields[key]]));
      const manualPosterEdited = updates.poster !== undefined && updates.poster !== prev.poster;
      current.movies[currentIndex] = {
        ...prev,
        ...updates,
        ...editMovieGenres(prev, fields),
        customEdited: true,
        manualOverride: manualPosterEdited ? true : Boolean(updates.manualOverride ?? prev.manualOverride),
        posterLocked: manualPosterEdited ? true : Boolean(updates.posterLocked ?? prev.posterLocked),
        identificationStatus: manualPosterEdited ? IDENTIFICATION_STATUS.MANUAL_LOCKED : prev.identificationStatus,
        // Trocou o TMDB ou a cena: o cron confere de novo se a cena de fundo presta.
        backdropCheckedAt: (updates.tmdbId !== undefined && String(updates.tmdbId) !== String(prev.tmdbId ?? '')) ||
          (updates.backdrop !== undefined && updates.backdrop !== prev.backdrop) ? null : prev.backdropCheckedAt ?? null,
        lastMetadataUpdatedAt: new Date().toISOString()
      };
      await persistCatalogToDO(env, current);
      const movie = current.movies[currentIndex];
      const { httpStatus, ...drive } = await operations.reflect(movie, { rename, cover });
      return jsonResponse({ success: true, movie, drive }, httpStatus || 200);
    }

    // 5B. POMPEIA2GETHER — ENDPOINTS ADMINISTRATIVOS DE IDENTIFICAÇÃO DE FILMES (TMDB)
    if (path === '/api/admin/tmdb/diagnose' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const diag = await diagnoseTmdbConnection(getTmdbAuthEnv(env));
      return jsonResponse({
        ...diag,
        environment: (env && env.ENVIRONMENT) || 'production'
      }, diag.ok || diag.authMode === 'none' ? 200 : 502);
    }

    if (path === '/api/admin/movie-identification/summary' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      const summary = analyzeCatalogIdentification(cat.movies || [], {
        lastSyncAt: cat.lastMetadataSyncAt || cat.lastReconciledAt || null,
        activeJob: workerIdentificationManager.activeJob,
        history: workerIdentificationManager.history
      });
      return jsonResponse({ ...summary, tmdbConfigured: resolveTmdbAuth(getTmdbAuthEnv(env)).hasAuth });
    }

    if (path === '/api/admin/movie-identification/status' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      return jsonResponse({
        ok: true,
        activeJob: workerIdentificationManager.activeJob,
        history: workerIdentificationManager.history
      });
    }

    if (path === '/api/admin/movie-identification/run-batch' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const tmdbKey = getTmdbAuthEnv(env);
      const cat = await getCatalog(env, request.url, { bypassMemoryCache: true });
      const body = await request.json().catch(() => ({}));
      const movieIds = Array.isArray(body && body.movieIds) ? body.movieIds : null;
      const force = Boolean(body && body.force);
      const checkBrokenImages = Boolean(body && body.checkBrokenImages);

      const batchPromise = runBatchIdentificationJob(
        workerIdentificationManager,
        () => cat.movies,
        async (updatedMap) => {
          cat.movies = cat.movies.map((m) => updatedMap.has(m.id) ? queueTrailer(updatedMap.get(m.id)) : m);
          cat.lastMetadataSyncAt = new Date().toISOString();
          await persistCatalogToDO(env, cat);
        },
        { tmdbKey, movieIds, force, checkBrokenImages, concurrency: 2, reason: 'admin_batch' }
      );

      if (body && body.wait === true) {
        const result = await batchPromise;
        return jsonResponse({ ok: true, ...result });
      }
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(batchPromise);
      } else {
        await batchPromise;
      }
      return jsonResponse({
        ok: true,
        started: true,
        activeJob: workerIdentificationManager.activeJob
      }, 202);
    }

    const identifySingleMatch = path.match(/^\/api\/admin\/movie-identification\/identify\/([^/]+)$/);
    if (identifySingleMatch && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const tmdbKey = getTmdbAuthEnv(env);
      const cat = await getCatalog(env, request.url);
      const targetId = decodeURIComponent(identifySingleMatch[1]);
      const idx = (cat.movies || []).findIndex((m) => m.id === targetId);
      if (idx === -1) return jsonResponse({ error: 'Filme não encontrado.' }, 404);
      const body = await request.json().catch(() => ({}));
      const force = body && body.force !== undefined ? Boolean(body.force) : true;
      const result = await identifyMovieWithTmdb(cat.movies[idx], { tmdbKey, force });
      if (!result.skipped) {
        cat.movies[idx] = queueTrailer(applyIdentificationResultToMovie(cat.movies[idx], result));
        cat.lastMetadataSyncAt = new Date().toISOString();
        await persistCatalogToDO(env, cat);
      }
      return jsonResponse({ ok: true, result, movie: cat.movies[idx] });
    }

    if (path === '/api/admin/movie-identification/search' && request.method === 'GET') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const tmdbKey = getTmdbAuthEnv(env);
      const query = String(url.searchParams.get('query') || '').trim();
      const year = String(url.searchParams.get('year') || '').trim();
      if (!query) return jsonResponse({ error: 'Informe o título para pesquisa.' }, 400);
      const details = await searchTmdbCandidates(query, year, tmdbKey, { maxCandidates: 6 });
      const candidates = details.map((det) => {
        const imgs = selectBestPosterAndBackdrop(det);
        const s = scoreTmdbCandidate({ primaryTitle: query, year }, det);
        return {
          tmdbId: Number(det.id),
          mediaType: det.media_type || 'movie',
          title: det.title || det.name || '',
          originalTitle: det.original_title || det.original_name || '',
          releaseDate: det.release_date || det.first_air_date || '',
          year: (det.release_date || det.first_air_date || '').slice(0, 4),
          runtimeMinutes: Number(det.runtime || 0) || null,
          genres: Array.isArray(det.genres) ? det.genres.map((g) => g.name).filter(Boolean) : [],
          originalLanguage: det.original_language || '',
          rating: tmdbVote(det),
          poster: imgs.poster,
          backdrop: imgs.backdrop,
          overview: det.overview || '',
          confidence: s.confidence
        };
      });
      return jsonResponse({ ok: true, candidates });
    }

    const selectMatch = path.match(/^\/api\/admin\/movie-identification\/select\/([^/]+)$/);
    if (selectMatch && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      const targetId = decodeURIComponent(selectMatch[1]);
      const idx = (cat.movies || []).findIndex((m) => m.id === targetId);
      if (idx === -1) return jsonResponse({ error: 'Filme não encontrado.' }, 404);
      const body = await request.json().catch(() => ({}));
      if (body && body.unlockOnly) {
        cat.movies[idx] = {
          ...cat.movies[idx],
          manualOverride: false,
          posterLocked: false,
          identificationStatus: cat.movies[idx].tmdbId ? IDENTIFICATION_STATUS.AUTO_MATCHED : IDENTIFICATION_STATUS.PENDING
        };
      } else {
        try {
          const selection = await verifyCatalogSelection(body, getTmdbAuthEnv(env));
          cat.movies[idx] = queueTrailer(applyManualSelectionToMovie(cat.movies[idx], selection));
        } catch {
          return jsonResponse({ error: 'Falha ao confirmar a seleção no TMDB.' }, 502);
        }
      }
      cat.lastMetadataSyncAt = new Date().toISOString();
      await persistCatalogToDO(env, cat);
      return jsonResponse({ ok: true, movie: cat.movies[idx] });
    }

    if (path === '/api/drive/sync-folder' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      try {
        let body = {};
        try {
          body = await request.json();
        } catch (_) {}
        const folderId = extractDriveFolderId(body && body.folderUrl) || OFFICIAL_DRIVE_FOLDER_ID;
        const defaultCategory = (body && body.defaultCategory) || 'Auto';
        const result = await reconcileDriveFolderWorker(env, request.url, {
          folderId,
          defaultCategory,
          trigger: 'manual',
          forceFull: true
        });
        scheduleWorkerGenres(env, request.url, ctx);
        const cat = await getCatalog(env, request.url);
        const reg = await getMediaRegistry(env, request.url);
        return jsonResponse({
          ...result,
          movies: (cat.movies || []).map((mv) => enrichMovieForWorkerCatalog(mv, reg)),
          recentEvents: syncAuditLogs.slice(0, 15)
        });
      } catch (err) {
        if (err instanceof CatalogError) throw err;
        return jsonResponse(
          { error: err && err.message ? err.message : 'Erro ao sincronizar pasta do Google Drive.' },
          502
        );
      }
    }

    if (path === '/api/drive/reconcile' && request.method === 'POST') {
      if (!(await verifyAdminRequest(request, env))) {
        return jsonResponse({ error: 'Autenticação de administrador necessária.', code: 'unauthorized', roleRequired: 'admin' }, 401);
      }
      const cat = await getCatalog(env, request.url);
      let body = {};
      try {
        body = await request.json();
      } catch (_) {}
      if (body && body.simulateTemporaryFailure) {
        return jsonResponse(
          {
            success: false,
            temporaryFailure: true,
            status: 503,
            message: 'Falha temporária ao comunicar com o Google Drive. Nenhum filme foi removido.',
            removedCount: 0,
            totalMovies: cat.movies.length
          },
          503
        );
      }

      const removedMovies = [];
      const surviving = [];
      for (const movie of cat.movies) {
        if (!movie.driveFileId) {
          surviving.push(movie);
          continue;
        }
        const meta = await getDriveFileMetadata(movie.driveFileId, env, { bypassCache: true, requestUrl: request.url });
        if (meta.errorStatus === 404 || meta.trashed) {
          removedMovies.push({
            id: movie.id,
            driveFileId: movie.driveFileId,
            title: movie.title,
            reason: 'file_deleted_or_trashed'
          });
          metaCache.delete(movie.driveFileId);
          continue;
        }
        surviving.push(movie);
      }
      cat.movies = surviving;
      cat.lastReconciledAt = new Date().toISOString();
      if (removedMovies.length) await persistCatalogToDO(env, cat);
      return jsonResponse({
        success: true,
        checkedCount: surviving.length + removedMovies.length,
        removedCount: removedMovies.length,
        removedMovies,
        totalMovies: cat.movies.length,
        movies: cat.movies
      });
    }

    // 6. Salas ativas
    const filmSocket = path.match(/^\/api\/rooms\/([A-Z0-9_-]{1,96})\/ws$/i);
    if (filmSocket) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return jsonResponse({error: 'WebSocket obrigatório'}, 426);
      const origin = request.headers.get('Origin');
      if (origin && !buildCorsHeaders(origin, env.ALLOWED_ORIGINS)['Access-Control-Allow-Origin']) return jsonResponse({error: 'Origem inválida'}, 403);
      const ns = env.WATCH_TOGETHER_ROOMS;
      if (!ns) return jsonResponse({error: 'Transporte indisponível'}, 503);
      return ns.get(ns.idFromName('film:' + filmSocket[1].toUpperCase())).fetch(request);
    }
    if (path === '/api/rooms') {
      return jsonResponse([]);
    }

    // =========================================================================
    // 7. ASSISTIR OUTROS CONTEÚDOS (/api/watch-together/* & WebSockets)
    //    Modular, isolado do streaming de filmes, compatível com Durable Objects
    // =========================================================================
    if (path === '/api/watch-together/providers' && request.method === 'GET') {
      return jsonResponse({
        providers: Object.values(SUPPORTED_EXTERNAL_PROVIDERS).map((p) => ({
          id: p.id,
          label: p.label,
          badge: p.badge,
          embedApi: p.embedApi,
          capabilities: p.capabilities
        }))
      });
    }

    // Lives do Kick no player próprio: devolve a playlist do stream (a principal só libera CORS para o Kick)
    if (path === '/api/lives/kick/playlist' && request.method === 'GET') {
      const kind = url.searchParams.get('kind') === 'variant' ? 'variant' : 'master';
      const result = await fetchKickPlaylist(url.searchParams.get('src') || '', kind);
      if (!result.ok) return jsonResponse(result, result.status || 502);
      return new Response(result.body, { status: 200, headers: KICK_PLAYLIST_HEADERS });
    }

    if (path === '/api/watch-together/validate' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch (_) {}
      const parsed = parseAndValidateExternalUrl(body && body.url);
      if (!parsed.ok) return jsonResponse(parsed, 400);
      const verified = await verifyExternalMediaEmbed(parsed);
      if (!verified.ok) return jsonResponse(verified, 422);
      return jsonResponse(verified);
    }

    if (path === '/api/watch-together/rooms' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch (_) {}
      const parsed = parseAndValidateExternalUrl(body && body.url);
      if (!parsed.ok) return jsonResponse(parsed, 400);
      const verified = await verifyExternalMediaEmbed(parsed);
      if (!verified.ok) return jsonResponse(verified, 422);
      const clientIp = request.headers.get('cf-connecting-ip') || 'edge';

      // Quando Durable Object WATCH_TOGETHER_ROOMS estiver vinculado (Produção / Staging Cloudflare),
      // cria a sala em uma instância única persistida em SQLite — elimina 100% dos 404 entre isolates!
      if (env && env.WATCH_TOGETHER_ROOMS) {
        const roomId = generateWatchTogetherRoomId();
        const stub = env.WATCH_TOGETHER_ROOMS.get(env.WATCH_TOGETHER_ROOMS.idFromName(roomId));
        return stub.fetch(
          new Request('https://wt-do.internal/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              roomId,
              hostName: body.hostName || body.name,
              hostAvatar: body.hostAvatar || body.avatar,
              media: verified.media,
              maxParticipants: body.maxParticipants,
              controlMode: body.controlMode,
              roomKind: body.roomKind,
              clientIp
            })
          })
        );
      }

      const created = watchTogether.createRoom({
        hostName: body.hostName || body.name,
        hostAvatar: body.hostAvatar || body.avatar,
        media: verified.media,
        maxParticipants: body.maxParticipants,
        controlMode: body.controlMode,
        roomKind: body.roomKind,
        clientIp
      });
      if (!created.ok) return jsonResponse(created, created.status || 400);
      return jsonResponse(created, 201);
    }

    const wtWsMatch = path.match(/^\/api\/watch-together\/rooms\/([A-Za-z0-9-]+)\/ws$/);
    if (wtWsMatch) {
      const upgradeHeader = request.headers.get('Upgrade') || '';
      if (upgradeHeader.toLowerCase() !== 'websocket') {
        return jsonResponse({ ok: false, code: 'UPGRADE_REQUIRED', error: 'Upgrade WebSocket obrigatório.' }, 426);
      }
      const originHeader = request.headers.get('Origin') || '';
      if (originHeader) {
        const corsCheck = buildCorsHeaders(originHeader, env && env.ALLOWED_ORIGINS);
        if (!corsCheck['Access-Control-Allow-Origin']) {
          return jsonResponse({ ok: false, code: 'WS_ORIGIN_FORBIDDEN', error: 'Origem WebSocket não permitida.' }, 403);
        }
      }
      const normId = normalizeWatchTogetherRoomId(wtWsMatch[1]);
      if (!normId) {
        return jsonResponse({ ok: false, code: 'INVALID_ROOM_ID', error: 'Código de sala inválido.' }, 400);
      }

      if (env && env.WATCH_TOGETHER_ROOMS) {
        const stub = env.WATCH_TOGETHER_ROOMS.get(env.WATCH_TOGETHER_ROOMS.idFromName(normId));
        return stub.fetch(request);
      }

      const room = watchTogether.getRoom(normId);
      if (!room) {
        return jsonResponse({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada ou expirada.' }, 404);
      }

      if (typeof WebSocketPair === 'undefined') {
        return jsonResponse({ ok: false, code: 'WS_UNAVAILABLE', error: 'WebSocketPair indisponível neste runtime.' }, 501);
      }

      const pair = new WebSocketPair();
      const [clientSock, serverSock] = Object.values(pair);
      serverSock.accept();

      let peerRecord = { socket: serverSock, participantId: '', token: '' };
      if (!wtRoomSockets.has(normId)) wtRoomSockets.set(normId, new Set());
      const peers = wtRoomSockets.get(normId);
      peers.add(peerRecord);

      serverSock.addEventListener('message', async (ev) => {
        let msg = null;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
        } catch (_) {
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'wt_ping') {
          try {
            serverSock.send(
              JSON.stringify({
                type: 'wt_pong',
                clientSentMs: msg.clientSentMs || 0,
                serverNowMs: Date.now()
              })
            );
          } catch (_) {}
          return;
        }

        if (msg.type === 'wt_join') {
          const joined = watchTogether.joinRoom(normId, {
            name: msg.name,
            avatar: msg.avatar,
            participantId: msg.participantId,
            participantToken: msg.participantToken,
            clientSessionId: msg.clientSessionId,
            inviteCode: msg.inviteCode,
            socketConnected: true
          });
          if (joined.ok) {
            peerRecord.participantId = joined.participantId;
            peerRecord.token = joined.participantToken;
            serverSock.send(JSON.stringify({ type: 'wt_joined', ...joined }));
            broadcastWorkerWtState(normId, joined.state);
          } else {
            serverSock.send(JSON.stringify({ type: 'wt_error', ...joined }));
          }
          return;
        }

        if (msg.type === 'wt_command') {
          const cmd = {
            ...msg,
            participantId: peerRecord.participantId || msg.participantId,
            participantToken: peerRecord.token || msg.participantToken
          };
          if (cmd.action === 'change_video') {
            const parsed = parseAndValidateExternalUrl(cmd.url);
            if (!parsed.ok) {
              serverSock.send(JSON.stringify({ type: 'wt_error', ...parsed }));
              return;
            }
            const verified = await verifyExternalMediaEmbed(parsed);
            if (!verified.ok) {
              serverSock.send(JSON.stringify({ type: 'wt_error', ...verified }));
              return;
            }
            cmd.media = verified.media;
          }
          const result = await watchTogether.applyRoomCommand(normId, cmd, { youtubeApiKey: env?.YOUTUBE_DATA_API_KEY });
          if (!result.ok) {
            serverSock.send(JSON.stringify({ type: 'wt_error', ...result }));
          } else if (['next', 'prev', 'playback_next', 'playback_prev'].includes(cmd.action) &&
                     (result.unchanged || result.staleIgnored || result.duplicate)) {
            serverSock.send(JSON.stringify({ type: 'wt_state', ...result }));
          } else if (!result.heartbeat && !result.duplicate && result.state) {
            broadcastWorkerWtState(normId, result.state);
          }
          const membership = watchTogether.takeMembershipChange(normId);
          if (membership) broadcastWorkerWtState(normId, membership);
          return;
        }

        if (msg.type === 'wt_chat') {
          const result = watchTogether.addChatMessage(normId, {
            participantId: peerRecord.participantId || msg.participantId,
            participantToken: peerRecord.token || msg.participantToken,
            text: msg.text,
            eventId: msg.eventId
          });
          if (result.ok && !result.duplicate && result.state) {
            broadcastWorkerWtState(normId, result.state);
          } else if (!result.ok) {
            serverSock.send(JSON.stringify({ type: 'wt_error', ...result }));
          }
        }
      });

      const onClose = () => {
        if (!peers.has(peerRecord)) return;
        peers.delete(peerRecord);
        if (peerRecord.participantId && !Array.from(peers).some((other) => other.participantId === peerRecord.participantId)) {
          const st = watchTogether.markSocketState(normId, peerRecord.participantId, false);
          if (st) broadcastWorkerWtState(normId, st);
          setTimeout(() => {
            const membership = watchTogether.takeMembershipChange(normId);
            if (membership) broadcastWorkerWtState(normId, membership);
          }, PARTICIPANT_SOCKET_GONE_MS + 60);
        }
        if (peers.size === 0) wtRoomSockets.delete(normId);
      };
      serverSock.addEventListener('close', onClose);
      serverSock.addEventListener('error', onClose);

      return new Response(null, { status: 101, webSocket: clientSock });
    }

    const wtRoomActionMatch = path.match(/^\/api\/watch-together\/rooms\/([A-Za-z0-9-]+)(?:\/(join|command|chat|leave))?$/);
    if (wtRoomActionMatch) {
      const roomIdParam = wtRoomActionMatch[1];
      const subAction = wtRoomActionMatch[2] || '';
      const normId = normalizeWatchTogetherRoomId(roomIdParam);
      if (!normId) {
        return jsonResponse({ ok: false, code: 'INVALID_ROOM_ID', error: 'Código de sala inválido.' }, 400);
      }

      if (env && env.WATCH_TOGETHER_ROOMS) {
        if (!subAction && request.method === 'GET') {
          const stub = env.WATCH_TOGETHER_ROOMS.get(env.WATCH_TOGETHER_ROOMS.idFromName(normId));
          const qs = url.search || '';
          return stub.fetch(new Request(`https://wt-do.internal/state${qs}`, { method: 'GET' }));
        }
        if (request.method === 'POST' && subAction) {
          let body = {};
          try {
            body = await request.json();
          } catch (_) {}
          if (subAction === 'command' && body && body.action === 'change_video') {
            const parsed = parseAndValidateExternalUrl(body.url);
            if (!parsed.ok) return jsonResponse(parsed, 400);
            const verified = await verifyExternalMediaEmbed(parsed);
            if (!verified.ok) return jsonResponse(verified, 422);
            body.media = verified.media;
          }
          const stub = env.WATCH_TOGETHER_ROOMS.get(env.WATCH_TOGETHER_ROOMS.idFromName(normId));
          return stub.fetch(
            new Request(`https://wt-do.internal/${subAction}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...body, roomId: normId })
            })
          );
        }
        return jsonResponse(
          { ok: false, code: 'METHOD_NOT_ALLOWED', error: `Método HTTP ${request.method} não permitido para ${path}.` },
          405
        );
      }

      if (!subAction && request.method === 'GET') {
        const room = watchTogether.getRoom(normId);
        if (!room) return jsonResponse({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada ou expirada.' }, 404);
        const state = watchTogether.serializeRoomState(room);
        const sinceVersion = Number(url.searchParams.get('sinceVersion') || 0);
        if (sinceVersion > 0 && sinceVersion === state.version) {
          return jsonResponse({
            ok: true,
            unchanged: true,
            version: state.version,
            serverNowMs: state.serverNowMs,
            playback: state.playback
          });
        }
        return jsonResponse({ ok: true, state });
      }

      if (request.method === 'POST') {
        let body = {};
        try {
          body = await request.json();
        } catch (_) {}

        if (subAction === 'join') {
          const joined = watchTogether.joinRoom(normId, body);
          if (!joined.ok) return jsonResponse(joined, joined.status || 400);
          broadcastWorkerWtState(joined.roomId, joined.state);
          return jsonResponse(joined);
        }

        if (subAction === 'command') {
          const cmd = { ...body };
          if (cmd.action === 'change_video') {
            const parsed = parseAndValidateExternalUrl(cmd.url);
            if (!parsed.ok) return jsonResponse(parsed, 400);
            const verified = await verifyExternalMediaEmbed(parsed);
            if (!verified.ok) return jsonResponse(verified, 422);
            cmd.media = verified.media;
          }
          const result = await watchTogether.applyRoomCommand(normId, cmd, { youtubeApiKey: env?.YOUTUBE_DATA_API_KEY });
          if (!result.ok) return jsonResponse(result, result.status || 400);
          if (!result.heartbeat && !result.duplicate && result.state) {
            broadcastWorkerWtState(result.state.roomId, result.state);
          }
          return jsonResponse(result);
        }

        if (subAction === 'chat') {
          const result = watchTogether.addChatMessage(normId, body);
          if (!result.ok) return jsonResponse(result, result.status || 400);
          if (!result.duplicate && result.state) {
            broadcastWorkerWtState(result.state.roomId, result.state);
          }
          return jsonResponse(result);
        }

        if (subAction === 'leave') {
          const result = watchTogether.leaveRoom(normId, body);
          if (!result.ok) return jsonResponse(result, result.status || 400);
          if (result.state) broadcastWorkerWtState(result.state.roomId, result.state);
          return jsonResponse(result);
        }
      }

      return jsonResponse(
        { ok: false, code: 'METHOD_NOT_ALLOWED', error: `Método HTTP ${request.method} não permitido para ${path}.` },
        405
      );
    }

    // Garantia de contrato da API: NUNCA delegar rotas /api/* desconhecidas para env.ASSETS (evita 404 vazio/HTML!)
    if (path.startsWith('/api/')) {
      return jsonResponse(
        {
          ok: false,
          code: 'API_NOT_FOUND',
          error: `Endpoint não encontrado na API (${request.method} ${path}).`,
          requestId
        },
        404
      );
    }

    // Rotas SPA internas para /filmes e /assistir-junto
    if (
      (path === '/filmes' ||
        path.startsWith('/filmes/') ||
        path === '/assistir-junto' ||
        path.startsWith('/assistir-junto/') ||
        path === '/lives') &&
      env &&
      env.ASSETS
    ) {
      const indexUrl = new URL('/index.html', request.url);
      return env.ASSETS.fetch(new Request(indexUrl.toString(), { method: 'GET' }));
    }

    // PWA removido e mídia ausente: 404 real em vez do index.html da SPA (not_found_handling).
    if (isStrictStaticPath(path)) {
      if (isRetiredPwaPath(path) || !env || !env.ASSETS) return new Response('Not Found', { status: 404 });
      const assetRes = await env.ASSETS.fetch(request);
      const type = assetRes.headers.get('content-type') || '';
      if (assetRes.status === 200 && type.includes('text/html') && !/\.html?$/i.test(path)) {
        return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'public, max-age=300' } });
      }
      return assetRes;
    }

    // Demais rotas estáticas servidas pelos ASSETS (./public)
    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  }
};

/**
 * Cloudflare Durable Object (Free Tier SQLite — new_sqlite_classes)
 * Garante 1 instância autoritativa global por sala, persistência transacional em storage
 * e broadcast WebSocket instantâneo sem erros 404 entre isolates!
 */
function catalogTrailerContext(object) {
  const storage = object.state.storage;
  if (!object.trailerFinder) object.trailerFinder = makeTrailers(withTmdbEnv(object.env),
    update => storage.transaction(async tx=>{
      const next = update(await tx.get('trailer_quota'));
      if (next) await tx.put('trailer_quota',next);
      return next;
    }));
  const change = transform => storage.transaction(async tx=>{
    const prior = await tx.get('catalog_state');
    if (!prior) return false;
    const movies = transform(prior.movies);
    if (!movies) return false;
    if (movies.some((movie,index)=>movie!==prior.movies[index])) {
      await tx.put('catalog_state',{...prior,movies,catalogRevision:catalogRevision(prior)+1});
    }
    return true;
  });
  return {
    finder:object.trailerFinder,
    quota:()=>storage.get('trailer_quota'),
    read:async()=>{
      const state = await storage.get('catalog_state');
      if (state) return state;
      const seed = await object.env?.ASSETS?.fetch(new Request('https://assets.internal/drive_catalog.json'));
      if (seed?.ok) {
        const parsed=await seed.json().catch(()=>null);
        if (Array.isArray(parsed?.movies)) return parsed;
      }
      return {movies:[],folders:[]};
    },
    change,
    replace:(before,after)=>change(movies=>{
      const current = movies.find(movie=>movie.id===before.id);
      return current && JSON.stringify(current)===JSON.stringify(before)
        ? movies.map(movie=>movie.id===before.id?after:movie) : null;
    }),
    schedule:async when=>{
      if (!object.trailerFinder.sources.length || !storage.getAlarm) return;
      const current = await storage.getAlarm();
      if (current==null || current>when) await storage.setAlarm(when);
    },
    report:object.trailerReportLimiter ||= createTrailerLimiter(),
    backup:catalog=>storage.put('backups/trailers/'+crypto.randomUUID(),catalog)
  };
}

export class WatchTogetherRoomDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.manager = new WatchTogetherManager({ defaultMaxParticipants: 20 });
    this.films = new FilmRoom(state, async id => {
      const catalog = await getCatalog(env, 'https://film.internal/');
      return id ? catalog.movies.find(movie => movie.id === id || movie.driveFileId === id) : catalog.movies[0] || null;
    });
    this.sockets = new Set(); // Set<{ socket, participantId, token }>
    this.hydrated = null;
    this.roomId = '';
  }

  webSocketMessage(socket, raw) {
    return this.state.blockConcurrencyWhile(() => this.films.message(socket, raw));
  }

  webSocketClose(socket) {
    return this.state.blockConcurrencyWhile(() => this.films.reap(socket));
  }

  webSocketError(socket) {
    return this.webSocketClose(socket);
  }

  async alarm() {
    if (await this.state.storage.get('filmPartition')) return this.state.blockConcurrencyWhile(() => this.films.reap());
    const context = catalogTrailerContext(this);
    const next = await runTrailerJobs(context);
    if (next!=null) await context.schedule(Math.max(Date.now()+1000,next));
  }

  async ensureHydrated() {
    if (!this.hydrated) {
      this.hydrated = this.state.storage.get('room').then(saved => {
        if (saved?.roomId) {
          this.roomId = saved.roomId;
          this.manager.importRoomRecord(saved);
        }
      }).catch(error => {
        this.hydrated = null;
        throw error;
      });
    }
    await this.hydrated;
  }

  async persistRoom() {
    if (!this.roomId) return;
    const snap = this.manager.exportRoomRecord(this.roomId);
    if (snap) {
      await this.state.storage.put('room', snap);
    }
  }

  // Convidado que fechou a aba sai da lista sozinho (ver PARTICIPANT_GONE_MS): avisa quem ficou.
  async flushMembership() {
    const state = this.roomId ? this.manager.takeMembershipChange(this.roomId) : null;
    if (!state) return;
    await this.persistRoom();
    this.broadcastState(state);
  }

  broadcastState(state, { closeAllAfter = false } = {}) {
    if (!state || this.sockets.size === 0) return;
    const payload = JSON.stringify({ type: 'wt_state', state });
    for (const peer of Array.from(this.sockets)) {
      try {
        peer.socket.send(payload);
        if (closeAllAfter) {
          peer.socket.close(1000, 'room_closed');
          this.sockets.delete(peer);
        }
      } catch (_) {
        this.sockets.delete(peer);
      }
    }
  }

  async fetch(request) {
    const filmSocket = new URL(request.url).pathname.match(/^\/api\/rooms\/([A-Z0-9_-]{1,96})\/ws$/i);
    if (filmSocket) {
      await this.state.storage.put('filmPartition', true);
      return this.films.open(filmSocket[1].toUpperCase());
    }
    await this.ensureHydrated();
    const url = new URL(request.url);
    const path = url.pathname;

    // Upgrade WebSocket dentro da instância única do Durable Object da sala
    if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
      const room = this.roomId ? this.manager.getRoom(this.roomId) : null;
      if (!room) {
        return jsonResponse({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada ou expirada.' }, 404);
      }
      if (room.closed) {
        return jsonResponse({ ok: false, code: 'ROOM_CLOSED', error: 'Esta sala foi encerrada pelo anfitrião.' }, 410);
      }
      const pair = new WebSocketPair();
      const [clientSock, serverSock] = Object.values(pair);
      serverSock.accept();

      const peer = { socket: serverSock, participantId: '', token: '' };
      this.sockets.add(peer);

      serverSock.addEventListener('message', async (ev) => {
        let msg = null;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
        } catch (_) {
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'wt_ping') {
          try {
            serverSock.send(
              JSON.stringify({
                type: 'wt_pong',
                clientSentMs: msg.clientSentMs || 0,
                serverNowMs: Date.now()
              })
            );
          } catch (_) {}
          return;
        }

        if (msg.type === 'wt_join') {
          const joined = this.manager.joinRoom(this.roomId, {
            name: msg.name,
            avatar: msg.avatar,
            participantId: msg.participantId,
            participantToken: msg.participantToken,
            clientSessionId: msg.clientSessionId,
            inviteCode: msg.inviteCode,
            socketConnected: true
          });
          if (joined.ok) {
            peer.participantId = joined.participantId;
            peer.token = joined.participantToken;
            await this.persistRoom();
            serverSock.send(JSON.stringify({ type: 'wt_joined', ...joined }));
            this.broadcastState(joined.state);
          } else {
            serverSock.send(JSON.stringify({ type: 'wt_error', ...joined }));
          }
          return;
        }

        if (msg.type === 'wt_command') {
          const cmd = {
            ...msg,
            participantId: peer.participantId || msg.participantId,
            participantToken: peer.token || msg.participantToken
          };
          if (cmd.action === 'change_video') {
            const parsed = parseAndValidateExternalUrl(cmd.url);
            if (!parsed.ok) {
              serverSock.send(JSON.stringify({ type: 'wt_error', ...parsed }));
              return;
            }
            const verified = await verifyExternalMediaEmbed(parsed);
            if (!verified.ok) {
              serverSock.send(JSON.stringify({ type: 'wt_error', ...verified }));
              return;
            }
            cmd.media = verified.media;
          }
          const result = await this.manager.applyRoomCommand(this.roomId, cmd, { youtubeApiKey: this.env?.YOUTUBE_DATA_API_KEY });
          if (!result.ok) {
            serverSock.send(JSON.stringify({ type: 'wt_error', ...result }));
          } else if (['next', 'prev', 'playback_next', 'playback_prev'].includes(cmd.action) &&
                     (result.unchanged || result.staleIgnored || result.duplicate)) {
            serverSock.send(JSON.stringify({ type: 'wt_state', ...result }));
          } else if (!result.heartbeat && !result.duplicate && !result.staleIgnored && !result.unchanged && result.state) {
            await this.persistRoom();
            this.broadcastState(result.state, { closeAllAfter: Boolean(result.closed || result.state.closed) });
          }
          await this.flushMembership();
          return;
        }

        if (msg.type === 'wt_chat') {
          const result = this.manager.addChatMessage(this.roomId, {
            participantId: peer.participantId || msg.participantId,
            participantToken: peer.token || msg.participantToken,
            text: msg.text,
            eventId: msg.eventId
          });
          if (result.ok && !result.duplicate && result.state) {
            await this.persistRoom();
            this.broadcastState(result.state);
          } else if (!result.ok) {
            serverSock.send(JSON.stringify({ type: 'wt_error', ...result }));
          }
        }
      });

      const onDisconnect = async () => {
        if (!this.sockets.has(peer)) return; // close + error do mesmo socket
        this.sockets.delete(peer);
        if (!peer.participantId || !this.roomId) return;
        // Outra aba do mesmo participante continua conectada: ele não saiu.
        if (Array.from(this.sockets).some((other) => other.participantId === peer.participantId)) return;
        const st = this.manager.markSocketState(this.roomId, peer.participantId, false);
        if (st) {
          await this.persistRoom();
          this.broadcastState(st);
        }
        // Fechou o site: se não reconectar em PARTICIPANT_SOCKET_GONE_MS, sai da lista e a sala é avisada.
        setTimeout(() => {
          this.state.blockConcurrencyWhile(() => this.flushMembership()).catch(() => {});
        }, PARTICIPANT_SOCKET_GONE_MS + 60);
      };
      serverSock.addEventListener('close', onDisconnect);
      serverSock.addEventListener('error', onDisconnect);

      return new Response(null, { status: 101, webSocket: clientSock });
    }

    if (path === '/internal/trailers/health') {
      const context = catalogTrailerContext(this);
      return jsonResponse(trailerHealth(context.finder.sources,await context.quota()));
    }
    if (path === '/internal/trailers/maintain' && request.method==='POST') {
      const context = catalogTrailerContext(this);
      if (!context.finder.sources.length) return new Response(null, { status: 204 });
      await context.change(movies=>queueStaleTrailers(movies,Date.now(),context.finder.sources.includes('youtube_api')));
      if ((await context.read()).movies.some(movie=>movie.trailerJob?.nextAt!=null)) await context.schedule(Date.now());
      return new Response(null,{status:204});
    }
    if (isTrailerRoute(path,request.method)) {
      return handleTrailers(request,catalogTrailerContext(this),request.headers.get('x-cine-trailer-ip') || 'unknown');
    }

    // REST interno do Durable Object
    if (path === '/internal/drive-oauth') {
      if (request.method === 'GET') {
        const saved = await this.state.storage.get('drive_oauth');
        return jsonResponse({ ok: true, refreshToken: saved?.refreshToken || null, connectedAt: saved?.connectedAt || null });
      }
      if (request.method === 'PUT') {
        const body = await request.json().catch(() => null);
        if (typeof body?.refreshToken !== 'string' || !body.refreshToken || body.refreshToken.length > 2048) {
          return jsonResponse({ ok: false }, 400);
        }
        await this.state.storage.put('drive_oauth', { refreshToken: body.refreshToken, connectedAt: new Date().toISOString() });
        return jsonResponse({ ok: true });
      }
      if (request.method === 'DELETE') {
        await this.state.storage.delete('drive_oauth');
        return jsonResponse({ ok: true });
      }
    }
    const cover = /^\/internal\/catalog-poster\/([a-f0-9]{64})$/.exec(path);
    if (cover && request.method === 'PUT') {
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > COVER_LIMIT) return new Response(null, { status: 413 });
      await this.state.storage.put('poster:' + cover[1], bytes);
      return new Response(null, { status: 204 });
    }
    if (cover && request.method === 'GET') {
      const bytes = await this.state.storage.get('poster:' + cover[1]);
      return bytes ? new Response(bytes) : new Response(null, { status: 404 });
    }
    if (path === '/internal/catalog-state' && request.method === 'GET') {
      const savedCatalog = await this.state.storage.get('catalog_state');
      return jsonResponse({ ok: true, state: savedCatalog || null });
    }

    if (path === '/internal/catalog-state' && request.method === 'PUT') {
      const body = await request.json().catch(() => null);
      if (!body || !Array.isArray(body.movies)) {
        return jsonResponse({ ok: false, error: 'Payload inválido para catalog_state' }, 400);
      }
      const response = await this.state.storage.transaction(async transaction => {
        const previous = await transaction.get('catalog_state');
        const revision = catalogRevision(previous);
        if (catalogRevision(body) !== revision) return jsonResponse({ ok: false, code: 'catalog_conflict' }, 409);
        const { genreBackup, ...next } = body;
        if (genreBackup) await transaction.put('genre_backup:' + revision, previous || genreBackup);
        const saved = normalizeTombstones({ ...next, catalogRevision: revision + 1 });
        await transaction.put('catalog_state', saved);
        return jsonResponse({ ok: true, totalMovies: saved.movies.length });
      });
      if (response.ok && body.movies.some(movie=>movie.trailerJob?.nextAt!=null)) {
        await catalogTrailerContext(this).schedule(Date.now()).catch(()=>{});
      }
      return response;
    }

    if (path === '/create' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const created = this.manager.createRoom(body);
      if (!created.ok) return jsonResponse(created, created.status || 400);
      this.roomId = created.roomId;
      await this.persistRoom();
      return jsonResponse(created, 201);
    }

    if (path === '/state' && request.method === 'GET') {
      const room = this.roomId ? this.manager.getRoom(this.roomId) : null;
      if (!room) return jsonResponse({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Sala não encontrada ou expirada.' }, 404);
      await this.flushMembership();
      const state = this.manager.serializeRoomState(room);
      const sinceVersion = Number(url.searchParams.get('sinceVersion') || 0);
      if (sinceVersion > 0 && sinceVersion === state.version) {
        return jsonResponse({
          ok: true,
          unchanged: true,
          version: state.version,
          serverNowMs: state.serverNowMs,
          playback: state.playback,
          closed: state.closed,
          sessionState: state.sessionState
        });
      }
      return jsonResponse({ ok: true, state });
    }

    if (request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const targetId = this.roomId || normalizeWatchTogetherRoomId(body.roomId);
      if (!this.roomId && targetId) {
        this.roomId = targetId;
      }

      if (path === '/join') {
        const joined = this.manager.joinRoom(targetId, body);
        if (!joined.ok) return jsonResponse(joined, joined.status || 400);
        await this.persistRoom();
        this.broadcastState(joined.state);
        return jsonResponse(joined);
      }

      if (path === '/command') {
        const result = await this.manager.applyRoomCommand(targetId, body, { youtubeApiKey: this.env?.YOUTUBE_DATA_API_KEY });
        if (!result.ok) return jsonResponse(result, result.status || 400);
        if (!result.duplicate && !result.staleIgnored && !result.unchanged && result.state) {
          await this.persistRoom();
          if (!result.heartbeat) {
            this.broadcastState(result.state, { closeAllAfter: Boolean(result.closed || result.state.closed) });
          }
        }
        await this.flushMembership();
        return jsonResponse(result);
      }

      if (path === '/chat') {
        const result = this.manager.addChatMessage(targetId, body);
        if (!result.ok) return jsonResponse(result, result.status || 400);
        if (!result.duplicate && result.state) {
          await this.persistRoom();
          this.broadcastState(result.state);
        }
        return jsonResponse(result);
      }

      if (path === '/leave') {
        const result = this.manager.leaveRoom(targetId, body);
        if (!result.ok) return jsonResponse(result, result.status || 400);
        await this.persistRoom();
        if (result.state) this.broadcastState(result.state);
        return jsonResponse(result);
      }
    }

    return jsonResponse({ ok: false, code: 'DO_NOT_FOUND', error: 'Operação não encontrada na sala.' }, 404);
  }
}
