// Contas de usuário do Cine Pompeia (login, cadastro e personagem).
// Lógica comum ao Worker (Cloudflare D1) e ao servidor local (arquivo JSON).
// Senhas: PBKDF2-SHA256 com sal aleatório. Sessões: token aleatório; só o SHA-256 dele é guardado.

export const ACCOUNT_SESSION_HEADER = 'x-cine-session';
export const SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000; // limite máximo aceito pelo Web Crypto dos Workers
const AUTH_RATE_MAX = 10;
const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;

// Personagens originais do Cine Pompeia. O emoji é o que aparece nas salas (poltronas, chat, lista).
export const ACCOUNT_CHARACTERS = Object.freeze([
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
]);
const CHARACTER_BY_ID = new Map(ACCOUNT_CHARACTERS.map((c) => [c.id, c]));

export function characterById(id) {
  return CHARACTER_BY_ID.get(String(id || '')) || null;
}

export class AccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

export function validateUsername(raw) {
  const username = normalizeUsername(raw);
  if (!/^[a-z0-9_.]{3,20}$/.test(username)) {
    throw new AccountError(400, 'invalid_username', 'O usuário precisa ter de 3 a 20 letras, números, ponto ou _ (sem espaços).');
  }
  return username;
}

export function validatePassword(raw) {
  const password = String(raw || '');
  if (password.length < 6) throw new AccountError(400, 'weak_password', 'A senha precisa ter pelo menos 6 caracteres.');
  if (password.length > 128) throw new AccountError(400, 'invalid_password', 'Senha longa demais.');
  return password;
}

export function validateDisplayName(raw, fallback = '') {
  const name = String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 22);
  if (name) return name;
  if (fallback) return fallback;
  throw new AccountError(400, 'invalid_name', 'Informe como você quer aparecer nas salas.');
}

export function validateCharacter(raw) {
  const character = characterById(raw);
  if (!character) throw new AccountError(400, 'invalid_character', 'Escolha um personagem.');
  return character.id;
}

function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error('Web Crypto indisponível');
  return c;
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  subtle().getRandomValues(buf);
  return toHex(buf);
}

function randomToken() {
  const buf = new Uint8Array(32);
  subtle().getRandomValues(buf);
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(text) {
  const digest = await subtle().subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return toHex(digest);
}

export async function hashPassword(password, saltHex = randomHex(16), iterations = PBKDF2_ITERATIONS) {
  const key = await subtle().subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle().subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations },
    key,
    256
  );
  return `pbkdf2$${iterations}$${saltHex}$${toHex(bits)}`;
}

function timingSafeEqualStr(a, b) {
  const x = String(a);
  const y = String(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_ITERATIONS) return false;
  const again = await hashPassword(password, parts[2], iterations);
  return timingSafeEqualStr(again, stored);
}

export function publicUser(user) {
  if (!user) return null;
  const character = characterById(user.character) || ACCOUNT_CHARACTERS[0];
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    character: character.id,
    avatar: character.emoji,
    createdAt: user.created_at
  };
}

// ---------------------------------------------------------------------------
// Armazenamento
// ---------------------------------------------------------------------------

const D1_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    character TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)'
];

export function createD1AccountStore(db) {
  let ready = null;
  const init = () => {
    if (!ready) {
      ready = db.batch(D1_SCHEMA.map((sql) => db.prepare(sql))).catch((err) => {
        ready = null;
        throw err;
      });
    }
    return ready;
  };
  return {
    async findUserByUsername(username) {
      await init();
      return db.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
    },
    async findUserById(id) {
      await init();
      return db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    },
    async insertUser(user) {
      await init();
      try {
        await db
          .prepare('INSERT INTO users (id, username, display_name, password_hash, character, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(user.id, user.username, user.display_name, user.password_hash, user.character, user.created_at, user.updated_at)
          .run();
      } catch (err) {
        if (/UNIQUE/i.test(String(err && err.message))) return false;
        throw err;
      }
      return true;
    },
    async updateUser(id, fields) {
      await init();
      await db
        .prepare('UPDATE users SET display_name = ?, character = ?, updated_at = ? WHERE id = ?')
        .bind(fields.display_name, fields.character, fields.updated_at, id)
        .run();
    },
    async insertSession(session) {
      await init();
      await db
        .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .bind(session.token_hash, session.user_id, session.created_at, session.expires_at)
        .run();
      if (Math.random() < 0.05) {
        await db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run();
      }
    },
    async findSession(tokenHash) {
      await init();
      return db.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(tokenHash).first();
    },
    async deleteSession(tokenHash) {
      await init();
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
  };
}

// Armazenamento em memória, opcionalmente persistido por callbacks (servidor local usa arquivo JSON).
export function createMemoryAccountStore({ load, save } = {}) {
  const initial = (typeof load === 'function' && load()) || {};
  const users = new Map((initial.users || []).map((u) => [u.id, u]));
  const sessions = new Map((initial.sessions || []).map((s) => [s.token_hash, s]));
  const persist = () => {
    if (typeof save === 'function') save({ users: [...users.values()], sessions: [...sessions.values()] });
  };
  return {
    async findUserByUsername(username) {
      for (const u of users.values()) if (u.username === username) return { ...u };
      return null;
    },
    async findUserById(id) {
      const u = users.get(id);
      return u ? { ...u } : null;
    },
    async insertUser(user) {
      for (const u of users.values()) if (u.username === user.username) return false;
      users.set(user.id, { ...user });
      persist();
      return true;
    },
    async updateUser(id, fields) {
      const u = users.get(id);
      if (u) Object.assign(u, fields);
      persist();
    },
    async insertSession(session) {
      const now = Date.now();
      for (const [k, s] of sessions) if (s.expires_at < now) sessions.delete(k);
      sessions.set(session.token_hash, { ...session });
      persist();
    },
    async findSession(tokenHash) {
      const s = sessions.get(tokenHash);
      return s ? { ...s } : null;
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
      persist();
    }
  };
}

// ---------------------------------------------------------------------------
// Rotas HTTP (/api/account/*)
// ---------------------------------------------------------------------------

export function createAuthRateLimiter(max = AUTH_RATE_MAX, windowMs = AUTH_RATE_WINDOW_MS) {
  const buckets = new Map();
  return {
    check(key) {
      const now = Date.now();
      const rec = buckets.get(key);
      if (!rec || now - rec.firstAt > windowMs) return 0;
      return rec.count >= max ? Math.max(1, Math.ceil((windowMs - (now - rec.firstAt)) / 1000)) : 0;
    },
    fail(key) {
      const now = Date.now();
      const rec = buckets.get(key);
      if (!rec || now - rec.firstAt > windowMs) buckets.set(key, { count: 1, firstAt: now });
      else rec.count += 1;
      if (buckets.size > 5000) buckets.clear();
    },
    reset(key) {
      buckets.delete(key);
    }
  };
}

export function isAccountPath(path) {
  return typeof path === 'string' && path.startsWith('/api/account/');
}

async function startSession(store, userId) {
  const token = randomToken();
  const now = Date.now();
  await store.insertSession({ token_hash: await sha256Hex(token), user_id: userId, created_at: now, expires_at: now + SESSION_TTL_MS });
  return token;
}

async function userFromToken(store, token) {
  if (!token || token.length < 20 || token.length > 100) return null;
  const tokenHash = await sha256Hex(token);
  const session = await store.findSession(tokenHash);
  if (!session) return null;
  if (session.expires_at < Date.now()) {
    await store.deleteSession(tokenHash);
    return null;
  }
  return store.findUserById(session.user_id);
}

function requireObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AccountError(400, 'invalid_body', 'Requisição inválida.');
  }
  return body;
}

/**
 * @param {{method:string,path:string,token?:string,body?:any,ip?:string,store:any,limiter:any}} req
 * @returns {Promise<{status:number, body:any, headers?:Record<string,string>}>}
 */
export async function handleAccountRequest({ method, path, token = '', body = null, ip = 'unknown', store, limiter }) {
  try {
    if (path === '/api/account/characters' && method === 'GET') {
      return { status: 200, body: { ok: true, characters: ACCOUNT_CHARACTERS } };
    }
    if (!store) {
      return { status: 503, body: { ok: false, code: 'accounts_unavailable', error: 'Contas indisponíveis no servidor agora.' } };
    }

    if ((path === '/api/account/register' || path === '/api/account/login') && method === 'POST') {
      const wait = limiter ? limiter.check(ip) : 0;
      if (wait) {
        return {
          status: 429,
          headers: { 'Retry-After': String(wait) },
          body: { ok: false, code: 'rate_limited', error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' }
        };
      }
      const data = requireObject(body);

      if (path === '/api/account/register') {
        const username = validateUsername(data.username);
        const password = validatePassword(data.password);
        const displayName = validateDisplayName(data.displayName, data.username ? String(data.username).trim().slice(0, 22) : '');
        const character = validateCharacter(data.character);
        const now = Date.now();
        const user = {
          id: `u_${randomHex(12)}`,
          username,
          display_name: displayName,
          password_hash: await hashPassword(password),
          character,
          created_at: now,
          updated_at: now
        };
        if (!(await store.insertUser(user))) {
          if (limiter) limiter.fail(ip);
          return { status: 409, body: { ok: false, code: 'username_taken', error: 'Esse usuário já existe. Escolha outro ou entre na sua conta.' } };
        }
        const sessionToken = await startSession(store, user.id);
        return { status: 201, body: { ok: true, token: sessionToken, user: publicUser(user) } };
      }

      const username = normalizeUsername(data.username);
      const password = String(data.password || '');
      const user = username ? await store.findUserByUsername(username) : null;
      const valid = user ? await verifyPassword(password, user.password_hash) : false;
      if (!user || !valid) {
        if (limiter) limiter.fail(ip);
        return { status: 401, body: { ok: false, code: 'invalid_credentials', error: 'Usuário ou senha incorretos.' } };
      }
      if (limiter) limiter.reset(ip);
      const sessionToken = await startSession(store, user.id);
      return { status: 200, body: { ok: true, token: sessionToken, user: publicUser(user) } };
    }

    if (path === '/api/account/logout' && method === 'POST') {
      if (token) await store.deleteSession(await sha256Hex(token));
      return { status: 200, body: { ok: true } };
    }

    if (path === '/api/account/me' && (method === 'GET' || method === 'PATCH')) {
      const user = await userFromToken(store, token);
      if (!user) return { status: 401, body: { ok: false, code: 'not_logged_in', error: 'Faça login para continuar.' } };
      if (method === 'GET') return { status: 200, body: { ok: true, user: publicUser(user) } };
      const data = requireObject(body);
      const fields = {
        display_name: data.displayName === undefined ? user.display_name : validateDisplayName(data.displayName),
        character: data.character === undefined ? user.character : validateCharacter(data.character),
        updated_at: Date.now()
      };
      await store.updateUser(user.id, fields);
      return { status: 200, body: { ok: true, user: publicUser({ ...user, ...fields }) } };
    }

    return { status: 404, body: { ok: false, code: 'not_found', error: 'Rota de conta não encontrada.' } };
  } catch (err) {
    if (err instanceof AccountError) return { status: err.status, body: { ok: false, code: err.code, error: err.message } };
    throw err;
  }
}
