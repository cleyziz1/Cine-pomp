import { parseMovieFilename } from './media-utils.mjs';

export const GENRES = ['Ação','Aventura','Animação','Comédia','Crime','Documentário','Drama','Família','Fantasia',
  'Ficção científica','Guerra','História','Mistério','Música','Romance','Suspense','Terror','Faroeste'];
const normalize = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,' ').trim();
const aliases = new Map(GENRES.map(genre=>[normalize(genre),[genre]]));
for(const [names,genres] of [
  ['acao e aventura|acao aventura|action adventure',['Ação','Aventura']],
  ['animacao familia',['Animação','Família']],
  ['infantil|infantil e familia|family',['Família']],
  ['ficcao fantasia|ficcao e fantasia|ficcao cientifica e fantasia|sci fi fantasy',['Ficção científica','Fantasia']],
  ['ficcao cientifica|science fiction|sci fi',['Ficção científica']],
  ['terror suspense',['Terror','Suspense']],
  ['comedia romantica|romantic comedy',['Comédia','Romance']],
  ['super heroi|super herois|superhero',['Ação','Ficção científica']],
  ['thriller|thrillers|thriller psicologico|psychological thriller',['Suspense']],
  ['policial',['Crime']],['historico',['História']],
  ['action',['Ação']],['adventure',['Aventura']],['animation',['Animação']],['comedy',['Comédia']],
  ['documentary',['Documentário']],['fantasy',['Fantasia']],['horror',['Terror']],['musical',['Música']],
  ['mystery',['Mistério']],['war',['Guerra']],['western',['Faroeste']],['history',['História']],['music',['Música']]
]) for(const name of names.split('|')) aliases.set(name,genres);

export function normalizeGenres(values) {
  const labels = Array.isArray(values) ? values : [values];
  const result = labels.flatMap(value=>{
    const label = normalize(typeof value==='object' ? value?.name : value)
      .replace(/^(?:filme|cinema) (?:de |do |da )?/,'').replace(/ films?$/,'');
    return aliases.get(label) || [];
  });
  return [...new Set(result)];
}

const tmdbGenres = new Map([
  [28, 'Ação'], [12, 'Aventura'], [16, 'Animação'], [35, 'Comédia'], [80, 'Crime'],
  [99, 'Documentário'], [18, 'Drama'], [10751, 'Família'], [14, 'Fantasia'], [878, 'Ficção científica'],
  [27, 'Terror'], [9648, 'Mistério'], [10749, 'Romance'], [53, 'Suspense'], [10752, 'Guerra'],
  [37, 'Faroeste'], [10402, 'Música'], [36, 'História']
]);

export function tmdbGenreNames(genres = []) {
  return normalizeGenres(genres.map(genre => tmdbGenres.get(Number(genre?.id ?? genre)) || genre?.name));
}

export function genreFields(movie) {
  const existing=normalizeGenres(movie.genres);
  const genres=existing.length ? existing : normalizeGenres(movie.category);
  const primaryGenre=genres[0] || '';
  return {genres,primaryGenre,category:primaryGenre,genresStatus:genres.length
    ? movie.genresStatus==='review'?'review':'ok' : 'pending',
  genresSource:movie.genresSource || 'legacy',genresLocked:movie.genresLocked===true};
}

export function genreView(movie) {
  const {enrichment,...publicMovie}=movie;
  if (!movie.customEdited) publicMovie.title=movie.title?.replace(/[\s:–—-]+$/,'') || movie.title;
  if (/^Filme armazenado no (?:seu )?Google Drive(?: pessoal pronto para reprodução sincronizada)?\.$/.test(movie.overview || ''))
    publicMovie.overview = '';
  if (!movie.tmdbRatingCheckedAt && !movie.tmdbId) publicMovie.rating = null;
  return {...publicMovie,...genreFields(movie)};
}

export function genreCounts(movies) {
  return GENRES.map(name=>({name,count:movies.filter(movie=>genreFields(movie).genres.includes(name)).length}))
    .filter(row=>row.count).sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name,'pt-BR'));
}

export function catalogAddedAt(movie) {
  const value = movie.addedAt;
  return typeof value === 'number' && Number.isFinite(value) ? value : Date.parse(value) || 0;
}

// "Novidades" = filmes que entraram no catálogo nos últimos dias, não o catálogo inteiro.
export const NEW_RELEASE_DAYS = 7;

export function isNewRelease(movie, now = Date.now()) {
  const addedAt = catalogAddedAt(movie);
  return addedAt >= now - NEW_RELEASE_DAYS * 86400_000 && addedAt <= now;
}

// Prateleiras do catálogo. O TMDB dá até 6 gêneros por filme (Hércules: Animação, Família, Fantasia,
// Aventura, Comédia, Romance), o que repetia os mesmos desenhos em Aventura, Família, Comédia etc.
// Aqui cada filme entra em poucas prateleiras: animação fica só em Animação e os demais ficam nos
// dois gêneros principais (o TMDB lista o mais relevante primeiro). Gêneros que o admin travou à mão
// são respeitados como estão.
export const SHELF_MAX_GENRES = 2;

export function shelfGenres(movie) {
  const { genres, genresLocked } = genreFields(movie);
  if (genresLocked) return genres;
  if (genres.includes('Animação')) return ['Animação'];
  return genres.slice(0, SHELF_MAX_GENRES);
}

export function shelfGenreCounts(movies) {
  return GENRES.map(name=>({name,count:movies.filter(movie=>shelfGenres(movie).includes(name)).length}))
    .filter(row=>row.count).sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name,'pt-BR'));
}

export function buildHomeRows(movies, now = Date.now()) {
  const ordered = [...movies].sort((a, b) => catalogAddedAt(b) - catalogAddedAt(a) || String(a.id).localeCompare(String(b.id)));
  const latest = ordered.filter(movie => isNewRelease(movie, now));
  const others = ordered.filter(movie => !genreFields(movie).genres.length);
  const row=(id,title,kind,items)=>({id,title,kind,movieIds:items.map(movie=>movie.id)});
  return [
    row('new','Novidades','new',latest),
    row('recent','Adicionados recentemente','recent',ordered.filter(movie => catalogAddedAt(movie) > 0).slice(0,20)),
    ...shelfGenreCounts(movies).map(({name})=>row('genre-'+normalize(name).replaceAll(' ','-'),name,'genre',
      ordered.filter(movie=>shelfGenres(movie).includes(name)))),
    row('others','Outros','other',others),
    row('all','Todos os filmes','all',ordered)
  ].filter(item=>item.movieIds.length);
}

async function query(origin,params,fetchImpl,headers={}) {
  const url=new URL(origin);
  url.search=new URLSearchParams(params);
  const response=await fetchImpl(url,{headers:{'Api-User-Agent':'CinePompeiaGenreClassifier/1.0',...headers},
    redirect:'manual',signal:AbortSignal.timeout(4500)});
  if(!response.ok) {await response.body?.cancel();return {};}
  return response.json();
}

// Títulos brasileiros confirmados que diferem do nome da página. Gêneros continuam vindo do provedor.
const localizedTitles = new Map([
  ['clube da luta 1999', 'Fight Club'],
  ['transformers o inicio 2024', 'Transformers: O Início'],
  ['maquina de guerra 2026', 'War Machine (2026)'],
  ['o corcunda de notre dame 1996', 'The Hunchback of Notre Dame (1996 film)'],
  ['coracao selvagem 2026', 'Heart of the Beast']
]);

export async function classifyGenres(movie,{fetchImpl=fetch,tmdbToken,allowTmdb=false}={}) {
  const initial=genreFields(movie);
  if(movie.genresLocked || (initial.genres.length && initial.genresStatus==='ok')) return initial;
  const parsed=parseMovieFilename(movie.fileName || movie.title);
  const year=parsed.year || (movie.metadataSource==='pending_review' ? '' : movie.year) || '';
  const title=parsed.title.replace(/\s+\p{Lu}\p{Ll}+\p{Lu}[\p{L}\d]*$/u,'').replace(/[\s:–—-]+$/,'');
  const preferred = localizedTitles.get(normalize(title) + ' ' + year) ||
    localizedTitles.get(normalize(movie.title) + ' ' + year);
  const terms = [...new Set([preferred, title, movie.title, movie.originalTitle].filter(Boolean))];
  const titles = new Set(terms.map(normalize));
  const wiki='https://pt.wikipedia.org/w/api.php', data='https://www.wikidata.org/w/api.php';
  const label=entity=>entity?.labels?.pt?.value || entity?.labels?.en?.value;
  const entity=async(ids,props)=> (await query(data,{action:'wbgetentities',ids,props,languages:'pt|en',format:'json'},fetchImpl)).entities || {};
  let genres=[];
  try {
    const params={action:'query',prop:'pageprops|description',ppprop:'wikibase_item',format:'json',formatversion:'2'};
    const getPages=async (extra, endpoint=wiki)=>(await query(endpoint,{...params,...extra},fetchImpl)).query?.pages || [];
    const film=page=>/^Q\d+$/.test(page.pageprops?.wikibase_item || '') &&
      (!page.description || /\bfilms?\b|\bfilme\b/i.test(page.description));
    const direct=(await getPages({titles:terms.join('|'),redirects:'1'})).filter(film);
    if (preferred && !direct.some(page => normalize(page.title) === normalize(preferred))) {
      direct.push(...(await getPages({titles:preferred,redirects:'1'}, 'https://en.wikipedia.org/w/api.php')).filter(film));
    }
    const candidates=direct.length ? direct : (await getPages({generator:'search',gsrsearch:[preferred || title,year,'filme'].filter(Boolean).join(' '),
      gsrlimit:'8'})).filter(film);
    const ids=[...new Set(candidates.map(page=>page.pageprops.wikibase_item))];
    const works=ids.length ? Object.values(await entity(ids.join('|'),'claims|aliases|labels')) : [];
    const matched=works.filter(work=>{
      const directMatch=direct.some(page=>page.pageprops.wikibase_item===work.id);
      const queryMatch=candidates.some(page=>page.pageprops.wikibase_item===work.id &&
        titles.has(normalize(page.title.replace(/\([^)]*\)$/,''))));
      const aliasMatch=[...Object.values(work.labels||{}),...Object.values(work.aliases||{}).flat()]
        .some(item=>titles.has(normalize(item.value)));
      return (directMatch || queryMatch || aliasMatch) && work.claims?.P136?.length &&
        (!year || work.claims?.P577?.some(claim=>claim.mainsnak?.datavalue?.value?.time?.slice(1,5)===String(year)));
    });
    if(matched.length===1){
      const claims = [...(matched[0].claims.P31 || []), ...matched[0].claims.P136];
      const ids=claims.filter(claim=>claim.rank!=='deprecated').map(claim=>claim.mainsnak?.datavalue?.value?.id)
        .filter(id=>/^Q\d+$/.test(id || '')).slice(0,15);
      if(ids.length){const labels=await entity(ids.join('|'),'labels');genres=normalizeGenres(ids.map(id=>label(labels[id])));}
    }
  } catch { /* tente o próximo fornecedor */ }
  const fields=(values,source,status='ok')=>({...genreFields({genres:values,genresSource:source,genresStatus:status})});
  if(genres.length)return fields(genres,'wikidata');
  try {
    const result=await query('https://itunes.apple.com/search',{term:title,country:'BR',media:'movie',entity:'movie',limit:'8'},fetchImpl);
    const matches=(result.results||[]).filter(item=>item.kind==='feature-movie' && titles.has(normalize(item.trackName)) &&
      (!year || item.releaseDate?.slice(0,4)===String(year)));
    const options=new Set(matches.map(item=>normalizeGenres(item.primaryGenreName).join('|')).filter(Boolean));
    if(options.size===1 && (year || new Set(matches.map(item=>item.releaseDate?.slice(0,4))).size===1))
      return fields([...options][0].split('|'),'itunes');
  } catch { /* tente o próximo fornecedor */ }
  if(allowTmdb && tmdbToken && /^[1-9]\d*$/.test(String(movie.tmdbId))){
    try {
      const details=await query('https://api.themoviedb.org/3/movie/'+movie.tmdbId,{language:'pt-BR'},fetchImpl,
        {Authorization:'Bearer '+tmdbToken});
      genres=normalizeGenres(details.genres);
      if(genres.length)return fields(genres,'tmdb');
    } catch { /* tente a heurística */ }
  }
  const text=normalize(movie.overview || '');
  genres=GENRES.filter(genre=>new RegExp('\\b'+normalize(genre)+'\\b').test(text)).slice(0,3);
  return genres.length ? fields(genres,'heuristic','review') : initial;
}
