// Conexão OAuth da conta Google dona da pasta do catálogo, feita pelo painel administrativo.
// Precisa apenas de GOOGLE_OAUTH_CLIENT_ID e GOOGLE_OAUTH_CLIENT_SECRET no ambiente; o refresh token
// obtido no consentimento fica no armazenamento privado do servidor (nunca no catálogo público).
import { SCOPE } from './drive-write.mjs';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const STATE_TTL = 10 * 60 * 1000;
const encoder = new TextEncoder();

export class DriveOAuthError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

export const driveOAuthAvailable = env => Boolean(env?.GOOGLE_OAUTH_CLIENT_ID && env?.GOOGLE_OAUTH_CLIENT_SECRET);

// O refresh token do ambiente tem prioridade; o salvo pelo painel só completa o que falta.
export function driveEnv(env = {}, storedRefreshToken = null) {
  if (env.GOOGLE_OAUTH_REFRESH_TOKEN || !storedRefreshToken || !driveOAuthAvailable(env)) return env;
  return { ...env, GOOGLE_OAUTH_REFRESH_TOKEN: storedRefreshToken };
}

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const fromB64url = text => atob(text.replaceAll('-', '+').replaceAll('_', '/'));

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text))));
}

export function allowedReturnOrigin(origin) {
  try {
    const url = new URL(String(origin || ''));
    if (url.origin !== origin) return null;
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) return origin;
    if (url.protocol === 'https:' && /(^|\.)(vercel\.app|workers\.dev)$/.test(url.hostname)) return origin;
    if (url.protocol === 'https:' && /(^|\.)cine-?pomp/i.test(url.hostname)) return origin;
  } catch { /* origem inválida */ }
  return null;
}

export async function signOAuthState(secret, { returnOrigin, redirectUri }, now = Date.now()) {
  if (!secret) throw new DriveOAuthError(503, 'admin_secret_missing', 'Segredo administrativo ausente.');
  const payload = b64url(encoder.encode(JSON.stringify({ r: returnOrigin, u: redirectUri, e: now + STATE_TTL,
    n: crypto.randomUUID() })));
  return payload + '.' + await hmac(secret, 'drive-oauth:' + payload);
}

export async function verifyOAuthState(secret, state, now = Date.now()) {
  const [payload, signature] = String(state || '').split('.');
  if (!secret || !payload || !signature) return null;
  const expected = await hmac(secret, 'drive-oauth:' + payload);
  if (expected.length !== signature.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (diff) return null;
  try {
    const data = JSON.parse(fromB64url(payload));
    if (!data || typeof data.e !== 'number' || data.e < now) return null;
    return { returnOrigin: allowedReturnOrigin(data.r), redirectUri: String(data.u || '') };
  } catch { return null; }
}

export function consentUrl(env, redirectUri, state) {
  if (!driveOAuthAvailable(env)) {
    throw new DriveOAuthError(503, 'drive_oauth_not_configured',
      'Cadastre GOOGLE_OAUTH_CLIENT_ID e GOOGLE_OAUTH_CLIENT_SECRET no servidor antes de conectar o Google Drive.');
  }
  const url = new URL(AUTH_URL);
  for (const [key, value] of Object.entries({ client_id: env.GOOGLE_OAUTH_CLIENT_ID, redirect_uri: redirectUri,
    response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state })) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export async function exchangeOAuthCode(env, code, redirectUri, fetcher = fetch) {
  if (!driveOAuthAvailable(env)) throw new DriveOAuthError(503, 'drive_oauth_not_configured', 'OAuth do Google não configurado.');
  if (typeof code !== 'string' || !code || code.length > 2048) throw new DriveOAuthError(400, 'invalid_code', 'Código de autorização inválido.');
  let response;
  try {
    response = await fetcher(TOKEN_URL, { method: 'POST', signal: AbortSignal.timeout(9000), body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri,
      client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET }) });
  } catch { throw new DriveOAuthError(503, 'drive_network_error', 'Não foi possível falar com o Google.'); }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new DriveOAuthError(502, 'drive_oauth_exchange_failed', 'O Google recusou a autorização.');
  if (!String(data.scope || '').split(' ').includes(SCOPE)) {
    throw new DriveOAuthError(403, 'drive_scope_denied', 'Marque a permissão de acesso ao Google Drive na tela de consentimento.');
  }
  if (typeof data.refresh_token !== 'string' || !data.refresh_token) {
    throw new DriveOAuthError(502, 'drive_refresh_token_missing',
      'O Google não devolveu um token permanente. Remova o acesso do app em myaccount.google.com/permissions e conecte de novo.');
  }
  return data.refresh_token;
}
