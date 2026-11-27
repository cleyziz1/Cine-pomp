import fs from 'node:fs/promises';
import { lookupMovieTrailer } from '../src/shared/tmdb-trailers.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Informe o catálogo JSON e o módulo de saída.');
const { movies } = JSON.parse(await fs.readFile(input, 'utf8'));
const records = {};
const checkedAt = new Date().toISOString();
for (const movie of movies) {
  if (!movie.driveFileId || movie.trailerLocked) continue;
  records[movie.driveFileId] = await lookupMovieTrailer(movie, process.env);
  console.log(movie.title, records[movie.driveFileId].trailer_key);
}
await fs.writeFile(output, 'export default ' + JSON.stringify({ checkedAt, records }, null, 2) + ';\n');
