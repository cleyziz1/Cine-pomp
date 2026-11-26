import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { lookupCatalogTmdb } from '../src/shared/catalog-tmdb.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Informe o JSON do catálogo e o caminho de saída.');
const auth = { readAccessToken: process.env.TMDB_READ_ACCESS_TOKEN, apiKey: process.env.TMDB_API_KEY };
const { movies } = JSON.parse(fs.readFileSync(input, 'utf8'));
const checkedAt = new Date().toISOString();
const records = {};
const pacedFetch = async (url, options) => {
  await delay(300);
  return fetch(url, options);
};
let failed = 0;
for (const movie of movies) {
  if (!movie.driveFileId) continue;
  try {
    const result = await lookupCatalogTmdb(movie, auth, pacedFetch);
    records[movie.driveFileId] = { fileName: movie.fileName || movie.driveFileName || '', title: movie.title, ...result };
    console.log(movie.title, movie.rating ?? '—', '→', result.rating ?? '—', result.tmdbId ?? '', result.genres.join(', '));
  } catch (error) {
    failed++;
    console.error(movie.title, error.status || error.code || 'erro de consulta');
    if ([401, 403, 429].includes(error.status)) break;
  }
}
if (failed) throw new Error('Backfill interrompido com falhas de consulta.');
fs.writeFileSync(output, JSON.stringify({ checkedAt, records }, null, 2) + '\n');
