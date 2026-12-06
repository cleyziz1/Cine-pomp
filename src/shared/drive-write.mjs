import { isValidDriveFileId } from './media-utils.mjs';

const GOOGLE_API = 'https://www.googleapis.com/drive/v3/';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const ARCHIVE_NAME = '_Removidos Cine Pompeia';
const FILE_FIELDS = 'id,name,mimeType,parents,trashed,capabilities,ownedByMe,appProperties,driveId';
// Escopo completo: a conta só enxerga o que foi compartilhado com ela (conta de serviço) ou o Drive do dono (OAuth),
// e precisa ler/mover vídeos que não foram criados pelo próprio app.
export const SCOPE = 'https://www.googleapis.com/auth/drive';
const encoder = new TextEncoder();

export class DriveWriteError extends Error {
  constructor(status, code, message, retryable = false) {
    super(message);
    Object.assign(this, { status, code, retryable });
  }
}

const blocked = message => new DriveWriteError(403, 'drive_scope_denied', message);

const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/x-m4v', mkv: 'video/x-matroska', webm: 'video/webm',
  mov: 'video/quicktime', avi: 'video/x-msvideo', ts: 'video/mp2t' };
export const UPLOAD_CHUNK_BYTES = 32 * 1024 * 1024; // múltiplo de 256 KiB exigido pelo Drive
export const UPLOAD_MAX_BYTES = 200 * 1024 ** 3;

export function uploadVideoType(fileName, mimeType) {
  const extension = /\.([a-z0-9]{2,4})$/i.exec(String(fileName || ''))?.[1]?.toLowerCase();
  if (typeof mimeType === 'string' && /^video\/[\w.+-]{1,60}$/.test(mimeType)) return mimeType;
  return VIDEO_TYPES[extension] || null;
}

export function uploadFileName(fileName) {
  const name = String(fileName || '').replace(/[\x00-\x1f/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!name) throw new DriveWriteError(400, 'invalid_drive_name', 'Nome do arquivo inválido.');
  return name;
}

function settings(env) {
  let account;
  try {
    const parsed = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON || 'null');
    if (parsed?.type === 'service_account' && typeof parsed.client_email === 'string' &&
        /^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(parsed.client_email) &&
        typeof parsed.private_key === 'string' && /^-----BEGIN PRIVATE KEY-----/.test(parsed.private_key)) account = parsed;
  } catch { /* Malformed credentials never reach logs. */ }
  // A conta do dono (OAuth) vem primeiro: só ela tem cota para receber filmes enviados pelo painel.
  if (env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REFRESH_TOKEN) {
    return { mode: 'oauth', clientId: env.GOOGLE_OAUTH_CLIENT_ID, clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      refreshToken: env.GOOGLE_OAUTH_REFRESH_TOKEN };
  }
  if (account) return { mode: 'service_account', account };
  return { mode: 'none' };
}

function base64url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function assertion(account, now) {
  const part = value => base64url(encoder.encode(JSON.stringify(value)));
  const keyBytes = Uint8Array.from(atob(account.private_key.replace(/-----[^\n]+-----|\s/g, '')), letter => letter.charCodeAt(0));
  const alg = 'RSASSA-PKCS1-v1_5';
  const key = await crypto.subtle.importKey('pkcs8', keyBytes, { name: alg, hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(now / 1000);
  const token = part({ alg: 'RS256', typ: 'JWT' }) + '.' +
    part({ iss: account.client_email, scope: SCOPE, aud: GOOGLE_TOKEN, iat, exp: iat + 3600 });
  const signature = await crypto.subtle.sign(alg, key, encoder.encode(token));
  return token + '.' + base64url(new Uint8Array(signature));
}
const queryString = value => String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'");
const validId = id => {
  if (!isValidDriveFileId(id)) throw new DriveWriteError(400, 'invalid_drive_id', 'Identificador do arquivo inválido.');
  return id;
};

export function driveFolders(catalog, env) {
  const configured = env.GOOGLE_DRIVE_FOLDER_ID;
  if (configured) return new Set(isValidDriveFileId(configured) ? [configured] : []);
  return new Set((catalog?.folders || []).map(folder => folder.folderId).filter(isValidDriveFileId));
}

export function driveAppProperties(movie) {
  const props = { cpTmdbId: movie.tmdbId, cpTitle: movie.title, cpYear: movie.year, cpPosterLocked: Boolean(movie.posterLocked) };
  return Object.fromEntries(Object.entries(props).map(([key, value]) => {
    const budget = 124 - encoder.encode(key).byteLength;
    let text = '', length = 0;
    for (const char of String(value ?? '')) {
      const size = encoder.encode(char).byteLength;
      if (length + size > budget) break;
      text += char;
      length += size;
    }
    return [key, text || null];
  }));
}

function folderProblem(error) {
  const reason = error?.reason || '';
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason)) {
    return 'A Google Drive API está desativada no projeto do Google Cloud. Ative em APIs e serviços → Biblioteca → Google Drive API.';
  }
  if (error?.status === 404 || /notFound/i.test(reason)) return 'A conta conectada não enxerga a pasta do catálogo. Conecte a conta dona da pasta ou compartilhe a pasta com ela como Editor.';
  if (/insufficient|scope/i.test(reason)) return 'A conta foi conectada sem permissão do Drive. Clique em Reconectar e marque o acesso ao Google Drive.';
  if (error?.status === 401 || /invalid_grant/i.test(reason)) return 'A conexão com o Google expirou. Clique em Reconectar Google Drive.';
  return 'Pasta do catálogo inacessível com esta credencial' + (error?.status ? ` (Google ${error.status}${reason ? ' ' + reason : ''}).` : '.');
}

export function createDriveClient(env = {}, { fetcher = fetch, now = Date.now } = {}) {
  const config = settings(env);
  let cached, refreshing;

  async function exchange() {
    let params;
    if (config.mode === 'service_account') {
      try {
        params = { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await assertion(config.account, now()) };
      } catch { throw new DriveWriteError(503, 'drive_credentials_invalid', 'Não foi possível assinar a credencial do Google.'); }
    } else if (config.mode === 'oauth') {
      params = { grant_type: 'refresh_token', client_id: config.clientId,
        client_secret: config.clientSecret, refresh_token: config.refreshToken };
    } else throw new DriveWriteError(503, 'drive_not_configured', 'Credencial de escrita no Google Drive ausente.');
    const token = await request(GOOGLE_TOKEN, { method: 'POST', body: new URLSearchParams(params) }, 'Não foi possível autenticar no Google.');
    if (typeof token?.access_token !== 'string' || !token.access_token ||
        !Number.isFinite(Number(token.expires_in)) || Number(token.expires_in) < 1) {
      throw new DriveWriteError(503, 'drive_credentials_invalid', 'Resposta de autenticação do Google inválida.');
    }
    cached = { token: token.access_token, expiresAt: now() + Number(token.expires_in) * 1000 };
    return cached.token;
  }

  async function request(url, init, failure = 'Não foi possível concluir a operação no Google Drive.') {
    let response;
    try { response = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(9000) }); }
    catch { throw new DriveWriteError(503, 'drive_network_error', failure, true); }
    if (!response.ok) {
      // Guarda só o motivo curto do Google (ex.: accessNotConfigured, notFound) para diagnóstico no painel.
      const reason = await response.json().then(body => body?.error?.errors?.[0]?.reason || body?.error?.status || body?.error)
        .catch(() => null);
      const error = new DriveWriteError(response.status, 'drive_request_failed', failure, response.status === 429 || response.status >= 500);
      if (typeof reason === 'string' && /^[\w.-]{1,60}$/.test(reason)) error.reason = reason;
      throw error;
    }
    if (response.status === 204) return null;
    try { return await response.json(); }
    catch { throw new DriveWriteError(502, 'drive_invalid_response', 'Resposta inválida do Google Drive.', true); }
  }

  function token() {
    if (cached && cached.expiresAt - now() > 60_000) return Promise.resolve(cached.token);
    refreshing ??= exchange().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function call(path, { method = 'GET', query = {}, data, jpeg } = {}) {
    const url = new URL(path, jpeg ? 'https://www.googleapis.com/upload/drive/v3/' : GOOGLE_API);
    const params = { supportsAllDrives: 'true', ...(jpeg ? { uploadType: 'multipart' } : {}), ...query };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let contentType = 'application/json';
    let body = data ? JSON.stringify(data) : undefined;
    if (jpeg) {
      const boundary = 'cine-' + crypto.randomUUID();
      contentType = 'multipart/related; boundary=' + boundary;
      body = new Blob(['--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
        body, '\r\n--' + boundary + '\r\nContent-Type: image/jpeg\r\n\r\n', jpeg, '\r\n--' + boundary + '--\r\n']);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const auth = await token();
      try {
        return await request(url, { method, headers: { Authorization: 'Bearer ' + auth, ...(body ? { 'Content-Type': contentType } : {}) }, body });
      } catch (error) {
        if (error.status !== 401 || attempt === 1) throw error;
        if (cached?.token === auth) cached = null;
      }
    }
  }

  const fileInfo = id => call('files/' + validId(id), { query: { fields: FILE_FIELDS } });
  async function validateFolder(id, allowed) {
    if (!allowed.has(validId(id))) throw blocked('Pasta fora da área configurada.');
    const folder = await fileInfo(id);
    if (folder.id !== id || folder.mimeType !== FOLDER_MIME || folder.trashed) throw blocked('A pasta configurada não está disponível.');
    return folder;
  }

  async function verifyVideo(id, allowed) {
    const file = await fileInfo(id);
    if (file?.id !== id || !file.mimeType?.startsWith('video/') || !Array.isArray(file.parents)) {
      throw blocked('O recurso não é um vídeo elegível.');
    }
    const parent = file.parents.find(folder => allowed.has(folder));
    if (!parent) throw blocked('O vídeo não pertence a uma pasta configurada.');
    return { file, parent };
  }

  async function archivedLocation(file, allowed) {
    if (!file.parents?.length) return null;
    for (const id of file.parents) {
      if (!isValidDriveFileId(id)) continue;
      const archive = await fileInfo(id);
      const parent = archive.parents?.find(folder => allowed.has(folder));
      if (archive.id === id && parent && archive.name === ARCHIVE_NAME && archive.mimeType === FOLDER_MIME &&
          archive.appProperties?.cpRemovalArchive === parent && !archive.trashed) return { archiveId: id, originalFolderId: parent };
    }
    return null;
  }

  async function children(folder, filter, fields, limit) {
    const rows = [];
    let next, page = 0;
    do {
      const query = { q: "'" + queryString(folder) + "' in parents and trashed=false" + (filter ? ' and ' + filter : ''),
        fields: 'nextPageToken,files(' + fields + ')', pageSize: String(limit || 1000), includeItemsFromAllDrives: 'true' };
      if (next) query.pageToken = next;
      const result = await call('files', { query });
      if (!Array.isArray(result?.files)) throw new DriveWriteError(502, 'drive_invalid_response', 'Listagem inválida do Google Drive.', true);
      rows.push(...result.files);
      next = result.nextPageToken;
    } while (next && !limit && ++page < 100);
    if (next && !limit) throw new DriveWriteError(503, 'drive_list_incomplete', 'A listagem da pasta não foi concluída.', true);
    return rows;
  }

  // Pasta onde o robô de áudio guarda as faixas convertidas (criada pelo próprio app).
  async function ensureChildFolder(parent, name, marker) {
    const found = await children(parent, "mimeType = '" + FOLDER_MIME + "' and name = '" + queryString(name) + "'", 'id,name,parents,mimeType,trashed,appProperties', 10);
    const existing = found.find(row => row.mimeType === FOLDER_MIME && row.parents?.includes(parent) && !row.trashed);
    if (existing) return validId(existing.id);
    const created = await call('files', { method: 'POST', data: { name, mimeType: FOLDER_MIME, parents: [parent], appProperties: marker },
      query: { fields: 'id,name,parents,mimeType' } });
    return validId(created?.id);
  }

  async function startUpload(folder, allowed, { fileName, mimeType, sizeBytes, origin }) {
    const name = uploadFileName(fileName);
    const type = uploadVideoType(fileName, mimeType);
    const size = Number(sizeBytes);
    if (!type) throw new DriveWriteError(400, 'invalid_upload_type', 'Envie um arquivo de vídeo (MP4, MKV, WebM, MOV...).');
    if (!Number.isSafeInteger(size) || size < 1 || size > UPLOAD_MAX_BYTES) {
      throw new DriveWriteError(400, 'invalid_upload_size', 'Tamanho do arquivo inválido.');
    }
    const target = await validateFolder(folder, allowed);
    if (config.mode === 'service_account' && !target.driveId) {
      throw new DriveWriteError(403, 'drive_upload_needs_oauth',
        'Contas de serviço não têm espaço no Drive pessoal. Conecte a conta Google dona da pasta para enviar filmes.');
    }
    if (target.capabilities?.canAddChildren !== true) throw blocked('A pasta do catálogo não permite adicionar arquivos.');
    const url = new URL('https://www.googleapis.com/upload/drive/v3/files');
    for (const [key, value] of Object.entries({ uploadType: 'resumable', supportsAllDrives: 'true', fields: 'id,name,mimeType,parents,size' })) {
      url.searchParams.set(key, value);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const auth = await token();
      let response;
      try {
        response = await fetcher(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(9000), headers: {
          Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(size),
          // O Google libera CORS da URL de sessão apenas para a origem informada aqui.
          ...(origin ? { Origin: origin } : {})
        }, body: JSON.stringify({ name, mimeType: type, parents: [folder], appProperties: { cpUploadedBy: 'admin' } }) });
      } catch { throw new DriveWriteError(503, 'drive_network_error', 'Não foi possível iniciar o envio no Google Drive.', true); }
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 && attempt === 0) { if (cached?.token === auth) cached = null; continue; }
      const location = response.headers.get('location');
      if (!response.ok || !location?.startsWith('https://www.googleapis.com/upload/drive/')) {
        throw new DriveWriteError(response.ok ? 502 : response.status, 'drive_upload_failed', 'O Google Drive recusou o início do envio.',
          response.status === 429 || response.status >= 500);
      }
      return { uploadUrl: location, mimeType: type, name, chunkSizeBytes: UPLOAD_CHUNK_BYTES };
    }
  }

  async function uploadedVideo(id, allowed) {
    const { file } = await verifyVideo(id, allowed);
    if (file.trashed) throw blocked('O vídeo enviado está na lixeira.');
    return { id: file.id, name: file.name, mimeType: file.mimeType };
  }

  return {
    mode: config.mode,
    startUpload,
    uploadedVideo,
    async status(allowed, writesEnabled = false) {
      const unconfigured = config.mode === 'none';
      const base = { read: false, write: false, upload: false, mode: config.mode, folderAccessible: false, canTrashSample: false };
      if (unconfigured || !allowed.size) return { ...base, detail: unconfigured ? 'Credencial do Google Drive ausente.' : 'Pasta do catálogo não configurada.' };
      let folderAccessible = false, lastError = null;
      for (const folder of allowed) {
        try {
          const info = await validateFolder(folder, allowed);
          folderAccessible = true;
          if ((config.mode === 'oauth' || info.driveId) && info.capabilities?.canAddChildren === true && writesEnabled) base.upload = true;
          const sample = (await children(folder, "mimeType contains 'video/'", FILE_FIELDS, 10))
            .find(row => row.mimeType?.startsWith('video/') && !row.trashed);
          if (!sample) continue;
          const canTrashSample = sample.capabilities?.canTrash === true;
          return { ...base, read: true, folderAccessible, canTrashSample, 
            write: writesEnabled && (canTrashSample || sample.capabilities?.canEdit === true),
            detail: writesEnabled ? 'Capacidades consultadas em modo somente leitura.' : 'Rotas de escrita remota ainda desabilitadas.' };
        } catch (error) { lastError = error; /* Try the next explicitly configured folder. */ }
      }
      return { ...base, folderAccessible, read: folderAccessible, write: Boolean(base.upload),
        ...(lastError && !folderAccessible ? { googleStatus: lastError.status || null, googleReason: lastError.reason || lastError.code || null } : {}),
        detail: folderAccessible ? 'Pasta acessível; nenhum vídeo de amostra encontrado.' : folderProblem(lastError) };
    },
    async listVideos(folder, allowed) {
      await validateFolder(folder, allowed);
      const files = await children(folder, "mimeType contains 'video/'", 'id,name,size,modifiedTime,mimeType,trashed');
      return files.filter(file => isValidDriveFileId(file?.id) && file.mimeType?.startsWith('video/') && !file.trashed);
    },
    async remove(id, allowed, { permanent = false, confirm, title, retry = false } = {}) {
      if (permanent && (typeof title !== 'string' || !title || confirm !== title)) {
        throw new DriveWriteError(400, 'drive_confirmation_required', 'Confirme o título exato antes de excluir permanentemente.');
      }
      let checked;
      try { checked = await verifyVideo(id, allowed); }
      catch (error) {
        if (!retry || permanent || error.code !== 'drive_scope_denied') throw error;
        const file = await fileInfo(id);
        const location = file.id === id && file.mimeType?.startsWith('video/') ? await archivedLocation(file, allowed) : null;
        if (!location) throw error;
        return { status: 'moved', detail: 'Arquivo já consta na subpasta de removidos.', ...location };
      }
      const { file, parent } = checked;
      if (permanent) {
        if (file.capabilities?.canDelete !== true) throw blocked('O Google Drive não permite excluir permanentemente este vídeo.');
        await call('files/' + id, { method: 'DELETE' });
        return { status: 'deleted_permanently', detail: 'Arquivo excluído permanentemente após confirmação explícita.' };
      }
      if (file.trashed || file.capabilities?.canTrash === true) {
        if (!file.trashed) await call('files/' + id, { method: 'PATCH', data: { trashed: true }, query: { fields: 'id,trashed' } });
        return { status: 'trashed', detail: 'Arquivo enviado à lixeira do Google Drive.' };
      }
      if (file.capabilities?.canMoveItemWithinDrive !== true) throw blocked('O Google Drive não permite enviar à lixeira nem mover este vídeo.');
      const source = await validateFolder(parent, allowed);
      if (source.capabilities?.canAddChildren !== true) throw blocked('A pasta não permite criar ou mover arquivos.');
      const candidates = await children(parent, "mimeType = '" + FOLDER_MIME + "' and name = '" + ARCHIVE_NAME + "'", 'id,name,parents,mimeType,trashed,appProperties');
      const archive = candidates.find(row => row.mimeType === FOLDER_MIME && row.parents?.includes(parent) && !row.trashed) ||
        await call('files', { method: 'POST', data: { name: ARCHIVE_NAME, mimeType: FOLDER_MIME, parents: [parent], appProperties: { cpRemovalArchive: parent } },
          query: { fields: 'id,name,parents,mimeType' } });
      const archiveId = validId(archive?.id);
      if (archive.mimeType !== FOLDER_MIME || !archive.parents?.includes(parent)) throw blocked('Pasta de remoção fora da área configurada.');
      await call('files/' + id, { method: 'PATCH', query: { addParents: archiveId, removeParents: parent, fields: 'id,parents' }, data: {} });
      return { status: 'moved', detail: 'Arquivo movido para a subpasta de removidos.', originalFolderId: parent, archiveId };
    },
    async restore(id, allowed, previous = {}) {
      const file = await fileInfo(id);
      if (file?.id !== id || !file.mimeType?.startsWith('video/')) throw blocked('O recurso não é um vídeo elegível.');
      const known = previous.archiveId && file.parents?.includes(previous.archiveId)
        ? previous : (file.parents?.some(folder => allowed.has(folder)) ? null : await archivedLocation(file, allowed));
      if (known?.archiveId) {
        const parent = await validateFolder(known.originalFolderId, allowed);
        const archive = await fileInfo(known.archiveId);
        if (archive.id !== known.archiveId || archive.mimeType !== FOLDER_MIME || archive.name !== ARCHIVE_NAME ||
            archive.trashed || !archive.parents?.includes(parent.id) || file.capabilities?.canMoveItemWithinDrive !== true ||
            parent.capabilities?.canAddChildren !== true) throw blocked('Não foi possível validar a pasta de remoção.');
        await call('files/' + id, { method: 'PATCH', query: { addParents: parent.id, removeParents: archive.id, fields: 'id,parents' }, data: {} });
      } else if (!file.parents?.some(folder => allowed.has(folder))) throw blocked('O vídeo não pertence a uma pasta configurada.');
      if (file.trashed) {
        if (file.capabilities?.canUntrash !== true) throw blocked('O Google Drive não permite restaurar este vídeo.');
        await call('files/' + id, { method: 'PATCH', data: { trashed: false }, query: { fields: 'id,trashed' } });
      }
      return { status: 'restored', detail: 'Vídeo disponível no Google Drive.' };
    },
    async reflect(id, allowed, movie, { rename = false, cover } = {}) {
      const { file, parent } = await verifyVideo(id, allowed);
      if (file.trashed || file.capabilities?.canEdit !== true) throw blocked('O Google Drive não permite editar este vídeo.');
      const data = { appProperties: driveAppProperties(movie) };
      if (rename) {
        const name = String(movie.title || '').trim();
        if (!name || name.length > 240 || /[\x00-\x1f/\\]/.test(name)) throw new DriveWriteError(400, 'invalid_drive_name', 'Nome do arquivo inválido.');
        const extension = /\.[\w]{2,5}$/.exec(file.name ?? '')?.[0] || '';
        data.name = extension && !name.endsWith(extension) ? name + extension : name;
      }
      await call('files/' + id, { method: 'PATCH', data, query: { fields: 'id,appProperties,name' } });
      if (!cover) return { status: 'updated', detail: 'Metadados atualizados no Google Drive.' };
      const name = (data.name || file.name) + '.cp-poster.jpg';
      const source = await validateFolder(parent, allowed);
      const siblings = await children(parent, "mimeType = 'image/jpeg' and appProperties has { key='cpPosterFor' and value='" +
        queryString(id) + "' }", 'id,parents,mimeType,trashed,appProperties');
      const sibling = siblings[0] ? await fileInfo(siblings[0].id) : null;
      if (sibling && (sibling.id !== siblings[0].id || sibling.appProperties?.cpPosterFor !== id ||
          sibling.mimeType !== 'image/jpeg' || sibling.trashed || sibling.parents?.length !== 1 ||
          sibling.parents[0] !== parent || sibling.capabilities?.canEdit !== true)) throw blocked('A capa existente do Drive não permite edição.');
      if (!sibling && source.capabilities?.canAddChildren !== true) throw blocked('A pasta não permite gravar uma capa no Drive.');
      await call(sibling ? 'files/' + validId(sibling.id) : 'files', { method: sibling ? 'PATCH' : 'POST', jpeg: cover,
        data: { name, mimeType: 'image/jpeg', appProperties: { cpPosterFor: id }, ...(!sibling ? { parents: [parent] } : {}) },
        query: { fields: 'id,name' } });
      try {
        // A imagem irmã permanece disponível se o Google ignorar a miniatura do vídeo.
        await verifyVideo(id, allowed);
        await call('files/' + id, { method: 'PATCH', query: { fields: 'id' },
          data: { contentHints: { thumbnail: { image: base64url(cover), mimeType: 'image/jpeg' } } } });
      } catch {}
      return { status: 'updated', detail: 'Metadados e capa atualizados no Google Drive.' };
    },
    // --- Robô de áudio em português (thread do áudio) ---
    ensureChildFolder,
    /** Lista arquivos (de qualquer pasta) que satisfazem a consulta `q` do Drive. */
    async findAppFiles(q, fields = 'id,name,mimeType,size,trashed,appProperties,modifiedTime', limit = 20) {
      const result = await call('files', { query: { q, fields: 'files(' + fields + ')', pageSize: String(limit), includeItemsFromAllDrives: 'true' } });
      return Array.isArray(result?.files) ? result.files.filter(row => isValidDriveFileId(row?.id) && !row.trashed) : [];
    },
    /** Abre uma sessão de upload resumable e devolve a URL (o envio dos bytes não passa pelo Worker). */
    async createResumableUpload({ name, mimeType, parents, appProperties, size }) {
      if (!Number.isFinite(Number(size)) || Number(size) <= 0) throw new DriveWriteError(400, 'invalid_upload_size', 'Tamanho do upload inválido.');
      const url = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size';
      for (let attempt = 0; attempt < 2; attempt++) {
        const auth = await token();
        let response;
        try {
          response = await fetcher(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(9000), headers: {
            Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(Number(size)) },
          body: JSON.stringify({ name, mimeType, parents, appProperties }) });
        } catch { throw new DriveWriteError(503, 'drive_network_error', 'Não foi possível abrir o upload no Google Drive.', true); }
        if (response.status === 401 && attempt === 0) { if (cached?.token === auth) cached = null; continue; }
        await response.body?.cancel().catch(() => {});
        const location = response.headers.get('location');
        if (!response.ok || !location || !location.startsWith('https://www.googleapis.com/upload/drive/')) {
          throw new DriveWriteError(response.ok ? 502 : response.status, 'drive_upload_session_failed', 'Não foi possível abrir o upload no Google Drive.', response.status >= 500);
        }
        return location;
      }
      throw new DriveWriteError(401, 'drive_credentials_invalid', 'Credencial do Google recusada.');
    },
    /** Metadados para streaming (tamanho, nome, permissão de download). */
    async mediaInfo(id) {
      return call('files/' + validId(id), { query: { fields: 'id,name,mimeType,size,trashed,capabilities(canDownload)' } });
    },
    /** Baixa (em streaming) o conteúdo de um arquivo do Drive, repassando o Range. Devolve a Response crua. */
    async fetchMedia(id, range) {
      validId(id);
      for (let attempt = 0; attempt < 2; attempt++) {
        const auth = await token();
        const headers = { Authorization: 'Bearer ' + auth };
        if (range) headers.Range = range;
        const response = await fetcher(GOOGLE_API + 'files/' + id + '?alt=media&supportsAllDrives=true', { headers, redirect: 'follow' });
        if (response.status === 401 && attempt === 0) { await response.body?.cancel().catch(() => {}); if (cached?.token === auth) cached = null; continue; }
        return response;
      }
    }
  };
}
