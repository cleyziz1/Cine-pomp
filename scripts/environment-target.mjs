const productionWorker = 'https://cine-pomp.cz-santosf.workers.dev';
const productionWeb = 'https://cine-pomp.vercel.app';
export const targets = ['local', 'cf-test', 'cf-prod', 'vercel-preview', 'vercel-prod'];
export const temporaryName = /^cine-pomp-t-codex(?:-[a-z0-9]{1,22})?$/;

export function args(argv = process.argv.slice(2)) {
  return Object.fromEntries(argv.map(value => {
    if (!/^--[\w-]+(?:=.*)?$/.test(value)) throw new Error('Use opções --nome=valor.');
    const index = value.indexOf('=');
    return index === -1 ? [value.slice(2), true] : [value.slice(2, index), value.slice(index + 1)];
  }));
}

export function origin(input) {
  const parsed = new URL(input);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('Informe somente uma origem HTTP(S).');
  return parsed.origin;
}

const localAddress = value => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname);
const testWorker = value => value.startsWith('https://') && new URL(value).hostname.endsWith('.workers.dev') &&
  temporaryName.test(new URL(value).hostname.split('.')[0]);
const branchWorker = value => /^https:\/\/codex-[a-z0-9-]+-cine-pomp\.cz-santosf\.workers\.dev$/.test(value);

export function environment(options, env = process.env) {
  const target = options.target || env.E2E_TARGET;
  if (!targets.includes(target)) throw new Error('Selecione --target=' + targets.join('|') + '.');
  const fallback = { local: 'http://127.0.0.1:3100', 'cf-prod': productionWorker, 'vercel-prod': productionWeb };
  const base = origin(options.base || env.E2E_BASE_URL || fallback[target] || 'about:blank');
  const api = origin(options.api || env.E2E_API_URL || (target === 'vercel-prod' ? productionWorker : base));
  const simulated = target === 'cf-test' && env.E2E_SIMULATE === '1';
  const branchPreview = target === 'cf-test' && options['branch-preview'] === true;
  if (target === 'local' && ![base, api].every(localAddress)) throw new Error('O alvo local exige loopback.');
  if (target === 'cf-test' && ![base, api].every(simulated ? localAddress : branchPreview ? branchWorker : testWorker)) {
    throw new Error('cf-test exige Worker de teste isolado do Codex.');
  }
  if (target === 'vercel-preview' && (base === productionWeb || !base.startsWith('https://') ||
      !new URL(base).hostname.endsWith('.vercel.app') || !testWorker(api))) throw new Error('Preview exige URL Vercel e backend temporário exclusivos.');
  if (target === 'cf-prod' && (base !== productionWorker || api !== productionWorker)) throw new Error('Use a origem oficial do Worker.');
  if (target === 'vercel-prod' && (base !== productionWeb || api !== productionWorker)) throw new Error('Use as origens oficiais da Vercel e Worker.');
  return { target, base, api, simulated, branchPreview, production: target.endsWith('-prod'), vercel: target.startsWith('vercel-') };
}

export function client(config, env = process.env) {
  return (input, init = {}) => {
    const url = new URL(input, config.base);
    const headers = new Headers(init.headers);
    if (config.target === 'vercel-preview' && url.origin === config.base && env.VERCEL_AUTOMATION_BYPASS_SECRET) {
      headers.set('x-vercel-protection-bypass', env.VERCEL_AUTOMATION_BYPASS_SECRET);
    }
    return fetch(url, { ...init, headers, redirect: 'manual', signal: init.signal || AbortSignal.timeout(15_000) });
  };
}

export function percentile(values, factor) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * factor) - 1] * 10) / 10;
}

export function potentialSecret(text, env = process.env) {
  const signatures = [
    ['Google', /AIza[A-Za-z0-9_-]{35}/],
    ['AWS', /(?:AKIA|ASIA)[A-Z0-9]{16}/],
    ['chave privada', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ['GitHub', /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
    ['OpenAI', /sk-(?:proj-)?[A-Za-z0-9_-]{35,}/],
    ['JWT', /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/]
  ];
  const found = signatures.find(([, re]) => re.test(text))?.[0];
  if (found) return found;
  return Object.entries(env).find(([name, value]) =>
    /(?:TMDB|GOOGLE|ADMIN|TOKEN|SECRET|API_KEY|PASSWORD)/i.test(name) && value?.length >= 12 && text.includes(value))?.[0] || null;
}
