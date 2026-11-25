import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { worker: { type: 'string' }, output: { type: 'string' } } });
const worker = values.worker && new URL(values.worker);
const production = 'https://cine-pomp.cz-santosf.workers.dev';
if (!worker || !values.output || worker.origin === production ||
    !/^https:\/\/[a-z0-9-]+\.cz-santosf\.workers\.dev\/$/.test(worker.href)) {
  throw new Error('Informe a URL HTTPS do Worker de teste e um novo arquivo de configuração.');
}
const template = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const config = {
  ...template,
  rewrites: template.rewrites.map(rule => {
    if (!rule.destination.startsWith(production + '/')) return rule;
    return { source: rule.source, destination: worker.origin + new URL(rule.destination).pathname };
  }),
  headers: template.headers.map(group => ({ ...group, headers: group.headers.map(header =>
    header.key.toLowerCase() === 'content-security-policy'
      ? { ...header, value: header.value.replaceAll(production, worker.origin) }
      : header) }))
};
await writeFile(values.output, JSON.stringify(config, null, 2), { flag: 'wx' });
