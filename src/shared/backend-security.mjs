import { constantTimeEqual } from './media-utils.mjs';

export function adminConfigured(password, signingKey) {
  return Boolean(password && signingKey && password !== signingKey);
}

export function validDriveWebhook(expected, received) {
  return Boolean(expected && typeof received === 'string' && constantTimeEqual(expected, received));
}

export function socketOriginAllowed(origin, origins = '') {
  return !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    String(origins || '').split(',').some(value => value.trim() === origin);
}

export async function registerDriveWatch({ oauth, address, token, pageToken, fetchImpl = fetch }) {
  const headers = { Authorization: 'Bearer ' + oauth };
  const endpoint = 'https://www.googleapis.com/drive/v3/changes/';
  const options = { headers, redirect: 'error', signal: AbortSignal.timeout(8000) };
  if (!pageToken) {
    const response = await fetchImpl(endpoint + 'startPageToken?supportsAllDrives=true', options);
    if (!response.ok) throw new Error('A API Drive recusou o cursor de mudanças.');
    pageToken = (await response.json()).startPageToken;
    if (!pageToken) throw new Error('Cursor do Drive indisponível.');
  }
  const url = new URL(endpoint + 'watch');
  url.search = new URLSearchParams({ pageToken, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  const response = await fetchImpl(url, {
    ...options, method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: crypto.randomUUID(), type: 'web_hook', address, token,
      expiration: String(Date.now() + 7 * 86400000) })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('A API Drive recusou o registro do webhook.');
  return { pageToken, channel: { id: data.id, resourceId: data.resourceId, expiration: data.expiration } };
}

export function driveWatchAddress(value) {
  try {
    const address = new URL(value);
    return address.protocol === 'https:' && !address.username && !address.password &&
      !address.hash && address.pathname === '/api/drive/webhook' ? address.href : null;
  } catch {
    return null;
  }
}

export const MEDIA_PLACEHOLDER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 750"><rect width="500" height="750" fill="#151828"/><path fill="#f5c518" d="m222 330 65 45-65 45z"/></svg>';
