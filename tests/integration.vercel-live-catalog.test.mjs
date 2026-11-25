import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('Vercel build omits the static Drive seed so the live rewrite can run', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cine-vercel-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync('scripts/prepare-vercel.js', join(dir, 'scripts/prepare-vercel.js'));
  cpSync('public', join(dir, 'public'), {
    recursive: true,
    filter: source => !['media_cache', 'dist'].includes(source.split(/[\\/]/).at(-1))
  });
  const script = join(dir, 'scripts/prepare-vercel.js');
  const seed = join(dir, 'public/drive_catalog.json');
  const original = readFileSync(seed);
  execFileSync(process.execPath, [script]);
  assert.deepEqual(readFileSync(seed), original);

  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const flag = config.buildCommand.split(' ').at(-1);
  assert.equal(flag, '--exclude-drive-seed');
  assert.ok(config.rewrites.some(route => route.source === '/drive_catalog.json' && route.destination.endsWith('/drive_catalog.json')));
  execFileSync(process.execPath, [script, flag]);
  assert.equal(existsSync(seed), false);
  assert.deepEqual(readFileSync(join(dir, '.vercel-drive-catalog-seed.json')), original);
});
