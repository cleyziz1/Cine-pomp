import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { potentialSecret } from './environment-target.mjs';

const issues = [];
let files = 0;
async function scan(root, optional = false) {
  const content = await readdir(root, { withFileTypes: true }).catch(error => {
    if (optional && error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of content) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) await scan(path);
    else if (entry.isFile() && /\.(?:map|[cm]?js|css|html|json|webmanifest)$/i.test(entry.name)) {
      files++;
      const source = await readFile(path, 'utf8');
      if (/\.map$/i.test(entry.name) || /sourceMappingURL\s*=/.test(source)) issues.push({ path, kind: 'source map' });
      const key = potentialSecret(source);
      if (key) issues.push({ path, kind: key });
    }
  }
}
await scan('public');
await scan('dist', true);
console.log(JSON.stringify({ files, issues }, null, 2));
if (issues.length) process.exitCode = 1;
