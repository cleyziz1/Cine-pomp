// Regras de segurança compartilhadas entre server.js (Node) e src/worker.js (Cloudflare).
// Origem: auditoria do PR #25 (codex/fix-security), reaplicada sobre a main atual.
import { constantTimeEqual } from './media-utils.mjs';

// Webhook do Google Drive (changes.watch): o Google reenvia o token do canal em
// X-Goog-Channel-Token. Sem token configurado, o webhook fica desativado (fail-closed).
export function validDriveWebhook(expected, received) {
  const secret = String(expected || '').trim();
  return Boolean(secret && typeof received === 'string' && received && constantTimeEqual(secret, received));
}

// Só aceita a URL HTTPS exata do webhook configurado no servidor, sem credenciais nem fragmento.
export function driveWatchAddress(value) {
  try {
    const address = new URL(String(value || '').trim());
    return address.protocol === 'https:' && !address.username && !address.password &&
      !address.hash && address.pathname === '/api/drive/webhook' ? address.href : null;
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(value = '') {
  return String(value || '').split(',').map(item => item.trim().replace(/\/+$/, '')).filter(Boolean);
}

// Socket.IO: aceita clientes sem Origin (Node, testes), a mesma origem do Host, localhost e a lista
// ALLOWED_ORIGINS. Bloqueia páginas de terceiros abrindo sockets com a sessão do visitante.
export function socketOriginAllowed(origin, { host = '', allowed = '' } = {}) {
  if (!origin) return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname)) return true;
  if (host && parsed.host.toLowerCase() === String(host).toLowerCase()) return true;
  return parseAllowedOrigins(allowed).includes(parsed.origin);
}

// Rotas estáticas que precisam responder 404 de verdade em vez do index.html da SPA.
// O PWA foi removido (docs/DECISIONS.md, 2026-11-24) e mídias ausentes não podem virar HTML 200.
const STRICT_STATIC_PATHS = new Set(['/sw.js', '/service-worker.js', '/manifest.webmanifest', '/manifest.json']);

export function isStrictStaticPath(pathname = '') {
  return STRICT_STATIC_PATHS.has(pathname) || pathname.startsWith('/media_cache/') || pathname.startsWith('/posters/');
}

export function isRetiredPwaPath(pathname = '') {
  return STRICT_STATIC_PATHS.has(pathname);
}
