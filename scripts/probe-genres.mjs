import { parseMovieFilename } from '../src/shared/media-utils.mjs';
import { classifyGenres } from '../src/shared/genre-engine.mjs';
const titles=['Clube da Luta','F1 O Filme','Carros 2','Transformers O Início','Gigantes de Aço','Looney Tunes O Filme',
  'Pinóquio','A Odisseia','O Corcunda de Notre Dame','Robôs','Super Mario Galaxy','Máquina de Guerra','Coração Selvagem'];
const data=await (await fetch('https://cine-pomp.cz-santosf.workers.dev/api/drive/catalog',{signal:AbortSignal.timeout(10_000)})).json();
const key=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\d]+/gu,' ').trim();
for(const title of titles){
  const existing=data.movies.find(movie=>key(movie.title)===key(title)||key(movie.title).startsWith(key(title)+' ') || key(parseMovieFilename(movie.fileName || '').title)===key(title));
  const input=existing||{title};
  const {genres,genresStatus,genresSource}=await classifyGenres(input);
  console.log(JSON.stringify({title,inCatalog:Boolean(existing),genres,genresStatus,genresSource}));
}
