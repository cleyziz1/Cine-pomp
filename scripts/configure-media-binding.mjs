import { readFile, writeFile } from 'node:fs/promises';

const [production, staging] = process.argv.slice(2);
if (!production || !staging || production === staging ||
    [production, staging].some(name => !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name))) {
  throw new Error('Uso: node scripts/configure-media-binding.mjs bucket-producao bucket-staging');
}
const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
for (const [entry, bucket_name] of [[config, production], [config.env.staging, staging]]) {
  entry.r2_buckets = [...(entry.r2_buckets || []).filter(item => item.binding !== 'MEDIA'), { binding: 'MEDIA', bucket_name }];
}
await writeFile(new URL('../wrangler.media.generated.jsonc', import.meta.url), JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
