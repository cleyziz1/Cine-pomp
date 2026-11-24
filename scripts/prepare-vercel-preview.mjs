import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { args, environment } from './environment-target.mjs';

const options = args();
const api = options.api || process.env.CLOUDFLARE_BACKEND_URL;
const validated = environment({ target: 'vercel-preview', base: 'https://cine-pomp-branch-preview.vercel.app', api });
const directory = await mkdtemp(join(tmpdir(), 'cine-vercel-preview-'));
const zip = directory + '.zip';
execFileSync('git', ['archive', '--format=zip', '-o', zip, 'HEAD']);
execFileSync('tar', ['-xf', zip, '-C', directory]);
const file = join(directory, 'vercel.json');
const config = JSON.parse(await readFile(file, 'utf8'));
for (const rewrite of config.rewrites) {
  if (rewrite.source === '/api/:path*' || rewrite.source === '/media_cache/:path*') {
    rewrite.destination = validated.api + rewrite.source;
  }
}
const csp = config.headers.flatMap(item => item.headers).find(header => header.key === 'Content-Security-Policy');
if (csp) {
  const socket = validated.api.replace('https:', 'wss:');
  csp.value = csp.value.split(';').map(value => {
    const directive = value.trim();
    if (directive.startsWith('connect-src ')) return directive + ' ' + validated.api + ' ' + socket;
    if (directive.startsWith('media-src ')) return directive + ' ' + validated.api;
    return directive;
  }).join('; ');
}
await writeFile(file, JSON.stringify(config, null, 2) + '\n');
console.log(JSON.stringify({ directory, backend: validated.api,
  use: 'Execute vercel deploy --cwd <directory> --build-env CLOUDFLARE_BACKEND_URL=<backend> sem --prod.' }, null, 2));
