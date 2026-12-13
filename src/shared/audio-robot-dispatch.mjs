// Dispara o "Robô de áudio em português" (GitHub Actions) na hora em que um filme precisa dele:
// logo depois de um envio pelo admin e quando alguém abre um filme cujo português ainda não foi convertido.
// O agendamento do GitHub (cron) atrasa ou pula execuções, então ele fica só como rede de segurança.
//
// Precisa do segredo GITHUB_ROBOT_TOKEN no Worker: token "fine-grained" do GitHub com acesso
// apenas ao repositório do site e permissão "Actions: Read and write". Sem ele, nada é disparado.

export const AUDIO_ROBOT_REPO = 'cleyziz1/Cine-pomp';
export const AUDIO_ROBOT_WORKFLOW = 'audio-pt.yml';

const PER_FILE_INTERVAL_MS = 20 * 60 * 1000; // o mesmo filme no máximo a cada 20 min
const GLOBAL_INTERVAL_MS = 2 * 60 * 1000; // qualquer disparo no máximo a cada 2 min
const memory = new Map();

export function audioRobotToken(env) {
  const token = String(env?.GITHUB_ROBOT_TOKEN || '').trim();
  return token || null;
}

function throttleUrl(key) {
  return `https://audio-robot.internal/throttle/${encodeURIComponent(key)}`;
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
 * Pede uma execução do robô. Não passa file_id: o workflow só guarda uma execução pendente
 * (concurrency), então um disparo genérico garante que nenhum filme novo seja descartado.
 * @returns {Promise<{status: string, detail?: string}>}
 */
export async function requestAudioRobotRun(env, {
  fileId = '', reason = '', now = Date.now(), fetchImpl = fetch, cache = defaultCache(),
  workflow = AUDIO_ROBOT_WORKFLOW, inputs = { max: '5' }
} = {}) {
  const token = audioRobotToken(env);
  if (!token) return { status: 'no_token' };
  // Cada robô (áudio, prévias) tem o próprio limite: um disparo de um não segura o outro.
  const ns = workflow === AUDIO_ROBOT_WORKFLOW ? '' : workflow + ':';
  if (fileId) {
    const last = await readStamp(ns + 'file:' + fileId, cache);
    if (last !== null && last !== 0 && now - last < PER_FILE_INTERVAL_MS) return { status: 'throttled', detail: 'file' };
  }
  const lastAny = await readStamp(ns + 'global', cache);
  if (lastAny && now - lastAny < GLOBAL_INTERVAL_MS) {
    // Uma execução acabou de ser pedida e vai analisar todos os pendentes, inclusive este filme.
    if (fileId) await writeStamp(ns + 'file:' + fileId, now, PER_FILE_INTERVAL_MS, cache);
    return { status: 'throttled', detail: 'global' };
  }
  await writeStamp(ns + 'global', now, GLOBAL_INTERVAL_MS, cache);
  if (fileId) await writeStamp(ns + 'file:' + fileId, now, PER_FILE_INTERVAL_MS, cache);

  const res = await fetchImpl(`https://api.github.com/repos/${AUDIO_ROBOT_REPO}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'cine-pompeia-worker',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ref: 'main', inputs })
  }).catch((error) => ({ ok: false, status: 0, text: async () => String(error?.message || error) }));
  if (res.ok || res.status === 204) {
    console.log(JSON.stringify({ event: 'audio_robot_dispatched', workflow, fileId, reason }));
    return { status: 'dispatched' };
  }
  // Libera nova tentativa logo, já que nada foi disparado.
  memory.delete(ns + 'global');
  if (fileId) memory.delete(ns + 'file:' + fileId);
  const detail = String(await res.text().catch(() => '')).slice(0, 200);
  console.warn(JSON.stringify({ event: 'audio_robot_dispatch_failed', workflow, status: res.status, detail, reason }));
  return { status: 'failed', detail: `HTTP ${res.status}` };
}

export function _resetAudioRobotDispatchMemory() {
  memory.clear();
}
