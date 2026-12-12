// Dispara o "Robô de previews (storyboards)" no GitHub Actions quando um filme
// é enviado no painel admin ou aberto sem storyboard denso estilo Netflix.
// Reaproveita o mesmo segredo GITHUB_ROBOT_TOKEN já configurado no Worker.

export const PREVIEW_ROBOT_REPO = 'cleyziz1/Cine-pomp';
export const PREVIEW_ROBOT_DISPATCH_WORKFLOW = 'preview-storyboards.yml';

const PER_FILE_INTERVAL_MS = 30 * 60 * 1000;
const GLOBAL_INTERVAL_MS = 3 * 60 * 1000;
const memory = new Map();

export function previewRobotToken(env) {
  const token = String(env?.GITHUB_ROBOT_TOKEN || '').trim();
  return token || null;
}

function throttleUrl(key) {
  return `https://preview-robot.internal/throttle/${encodeURIComponent(key)}`;
}

async function readStamp(key, cache) {
  if (memory.has(key)) return memory.get(key);
  if (!cache) return 0;
  const hit = await cache.match(throttleUrl(key)).catch(() => null);
  if (!hit) return 0;
  const at = Number(await hit.text().catch(() => 0)) || 0;
  if (at) memory.set(key, at);
  return at;
}

async function writeStamp(key, at, ttlMs, cache) {
  memory.set(key, at);
  if (!cache) return;
  const res = new Response(String(at), { headers: { 'Cache-Control': `max-age=${Math.ceil(ttlMs / 1000)}` } });
  await cache.put(throttleUrl(key), res).catch(() => {});
}

function defaultCache() {
  try {
    return typeof caches !== 'undefined' && caches.default ? caches.default : null;
  } catch (_) {
    return null;
  }
}

/**
 * Pede uma execução do robô de storyboards.
 * @returns {Promise<{status: string, detail?: string}>}
 */
export async function requestPreviewRobotRun(
  env,
  { fileId = '', reason = '', max = '12', now = Date.now(), fetchImpl = fetch, cache = defaultCache() } = {}
) {
  const token = previewRobotToken(env);
  if (!token) return { status: 'no_token' };
  if (fileId) {
    const last = await readStamp('file:' + fileId, cache);
    if (last !== null && last !== 0 && now - last < PER_FILE_INTERVAL_MS) return { status: 'throttled', detail: 'file' };
  }
  const lastAny = await readStamp('global', cache);
  if (lastAny && now - lastAny < GLOBAL_INTERVAL_MS) {
    if (fileId) await writeStamp('file:' + fileId, now, PER_FILE_INTERVAL_MS, cache);
    return { status: 'throttled', detail: 'global' };
  }
  await writeStamp('global', now, GLOBAL_INTERVAL_MS, cache);
  if (fileId) await writeStamp('file:' + fileId, now, PER_FILE_INTERVAL_MS, cache);

  const res = await fetchImpl(
    `https://api.github.com/repos/${PREVIEW_ROBOT_REPO}/actions/workflows/${PREVIEW_ROBOT_DISPATCH_WORKFLOW}/dispatches`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'cine-pompeia-worker',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: fileId ? { max: String(max), priority_file_id: String(fileId) } : { max: String(max) }
      })
    }
  ).catch((error) => ({ ok: false, status: 0, text: async () => String(error?.message || error) }));

  if (res.ok || res.status === 204) {
    console.log(JSON.stringify({ event: 'preview_robot_dispatched', fileId, reason }));
    return { status: 'dispatched' };
  }
  memory.delete('global');
  if (fileId) memory.delete('file:' + fileId);
  const detail = String(await res.text().catch(() => '')).slice(0, 200);
  console.warn(JSON.stringify({ event: 'preview_robot_dispatch_failed', status: res.status, detail, reason }));
  return { status: 'failed', detail: `HTTP ${res.status}` };
}

export function _resetPreviewRobotDispatchMemory() {
  memory.clear();
}
