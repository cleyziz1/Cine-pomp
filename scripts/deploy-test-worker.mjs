import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { args, temporaryName, origin } from './environment-target.mjs';

const opts = args();
const choice = ['deploy', 'delete', 'dry-run', 'dev'].filter(flag => opts[flag]);
if (choice.length !== 1) throw new Error('Selecione --deploy, --delete, --dry-run ou --dev.');
const [action] = choice;
const root = fileURLToPath(new URL('..', import.meta.url));
const name = opts.name || (action === 'delete' ? '' : 'cine-pomp-t-codex-' + Date.now().toString(36));
if (!temporaryName.test(name) || (action === 'delete' && name === 'cine-pomp-t-codex')) {
  throw new Error('Use um nome de teste exclusivo no formato cine-pomp-t-codex-<sufixo>.');
}
const directory = await mkdtemp(join(tmpdir(), 'cine-worker-test-'));
const source = JSON.parse(await readFile(join(root, 'wrangler.jsonc'), 'utf8'));
const buildDir = resolve(root, source.assets.directory);
const script = relative(directory, join(root, source.main)).replaceAll('\\', '/');
const configPath = join(directory, 'wrangler.json');
const workerPath = join(directory, 'test-worker.mjs');
const allowed = (process.env.E2E_ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean).map(origin);
await writeFile(workerPath, `import worker from ${JSON.stringify(script.startsWith('.') ? script : './' + script)};
export * from ${JSON.stringify(script.startsWith('.') ? script : './' + script)};
export default { async fetch(request, env, ctx) {
  const response = await worker.fetch(request, env, ctx);
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('X-Cine-Test-Worker', ${JSON.stringify(name)});
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
} };`);
await writeFile(configPath, JSON.stringify({
  name, main: workerPath, compatibility_date: source.compatibility_date,
  ...(source.compatibility_flags ? { compatibility_flags: source.compatibility_flags } : {}),
  workers_dev: true,
  vars: { ENVIRONMENT: 'test', ALLOWED_ORIGINS: allowed.join(',') },
  assets: { directory: buildDir, binding: 'ASSETS', not_found_handling: 'single-page-application', run_worker_first: true },
  durable_objects: { bindings: source.durable_objects.bindings.filter(binding => !binding.script_name) },
  migrations: source.migrations
}, null, 2));
const commands = action === 'delete' ? ['delete', '--name', name, '--force']
  : action === 'dev' ? ['dev', '--ip', '127.0.0.1', '--port', String(opts.port || 8789), '--persist-to', join(directory, 'state')]
  : ['deploy', '--name', name, ...(action === 'dry-run' ? ['--dry-run', '--outdir', join(directory, 'build')] : [])];
const cli = join(root, 'node_modules/wrangler/bin/wrangler.js');
console.log(JSON.stringify({ testWorker: name, action, configPath }));
const runtime = spawn(process.execPath, [cli, ...commands, '--config', configPath], { cwd: root, stdio: 'inherit' });
runtime.once('error', error => { console.error(error.message); process.exitCode = 1; });
runtime.once('exit', code => { process.exitCode = code ?? 1; });
