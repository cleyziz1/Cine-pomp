import { applyMovieTrailer } from './catalog-tmdb.mjs';
import { lookupMovieTrailer } from './tmdb-trailers.mjs';
import { resolveTmdbAuth } from './tmdb-catalog-engine.mjs';
import { createTrailerFinder, pacificDay, youtubeVideoId } from './trailer-finder.mjs';

const minute = 60_000;
const delays = [minute,5*minute,30*minute,6*60*minute,24*60*minute];
function cachedId(movie) {
  return youtubeVideoId(movie.trailerYoutubeId) || youtubeVideoId(movie.trailer_key) ||
    (ok(movie) ? movie.trailer.youtubeId : null);
}
const json = (value,status=200) => Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
const error = (code,status) => json({ok:false,code},status);
const available = movie => movie && !movie.unavailable && !movie.trashed;
const ok = movie => movie?.trailer?.status === 'ok' && typeof movie.trailer.youtubeId === 'string' && youtubeVideoId(movie.trailer.youtubeId) === movie.trailer.youtubeId;

export function publicTrailerMovie(movie) {
  const { trailer, trailerJob, trailerCandidates, trailerLocked, trailerStatus, trailerTmdbCheckedAt, trailerTmdbId, trailerManualIdentity, ...rest } = movie;
  rest.tmdb_id = movie.tmdbId ?? null;
  rest.poster = movie.poster || movie.posterLocal || null;
  rest.backdrop = movie.backdrop || movie.backdropUrl || rest.poster;
  rest.trailerYoutubeId = rest.trailer_key = cachedId(movie);
  rest.trailerCheckedAt = movie.trailerCheckedAt || trailer?.checkedAt || null;
  rest.trailer_alternatives = ok(movie) ? (movie.trailer_alternatives || []).filter(id =>
    typeof id === 'string' && youtubeVideoId(id) === id && id !== trailer.youtubeId).slice(0, 2) : [];
  if (!ok(movie)) return rest;
  const { youtubeId,durationSec,language,start,end } = trailer;
  return {...rest,trailer:{youtubeId,durationSec,language,start,end}};
}

export function queueTrailer(movie, now = Date.now(), mode = 'find') {
  if (!available(movie) || movie.trailerLocked) return movie;
  if ((movie.trailerTmdbCheckedAt && movie.trailerTmdbId !== (movie.tmdbId ?? null)) ||
      (movie.trailerJob && Object.hasOwn(movie.trailerJob, 'tmdbId') && movie.trailerJob.tmdbId !== (movie.tmdbId ?? null))) {
    movie = { ...movie, trailerYoutubeId:null,trailerCheckedAt:null,trailer: null, trailer_key: null, trailer_alternatives: [], trailerCandidates: [],
      trailerTmdbCheckedAt: null, trailerJob: null };
  }
  if (mode === 'find' && (cachedId(movie) || movie.trailerJob || movie.trailerCheckedAt)) return movie;
  if (movie.trailerJob?.nextAt != null && mode === 'verify') return movie;
  return {...movie,trailerJob:{id:crypto.randomUUID(),tmdbId:movie.tmdbId ?? null,kind:mode,attempts:0,nextAt:now}};
}

function statusOf(movie) {
  return ok(movie) ? 'ok' : movie.trailerStatus || (movie.trailerJob?.nextAt != null ? 'pending' : 'missing');
}

export function quotaRecord(record, when, kind) {
  const day = pacificDay(when);
  const current = record?.day===day ? record : {day,used:0,searches:0,paused:false};
  if (!kind) return current;
  if (kind==='pause') return {...current,paused:true};
  if (current.paused || (kind==='search' && current.searches>=100)) return null;
  return {...current,searches:current.searches+(kind==='search'?1:0),used:current.used+(kind==='search'?100:1)};
}

export function createTrailerLimiter() {
  const entries = new Map();
  return (ip,time=Date.now())=>{
    if (entries.size>=2048) {
      for (const [key,record] of entries) if (record.until<=time) entries.delete(key);
      if (entries.size>=2048 && !entries.has(ip)) return false;
    }
    let record = entries.get(ip);
    if (!record || record.until<=time) record={count:0,until:time+5*minute};
    entries.set(ip,record);
    return ++record.count<=4;
  };
}

export function isTrailerRoute(path,method) {
  return (method==='GET' && path==='/api/admin/trailers/status') || (method==='POST' && (
    /^\/api\/admin\/trailers\/(?:fill|find\/[^/]+)$/.test(path) ||
    /^\/api\/admin\/movies\/[^/]+\/trailer$/.test(path) || path==='/api/admin/trailers/lookup' || path==='/api/trailers/report-bad'));
}

export function makeTrailers(config, updateQuota, options = {}) {
  const { verify, searchCatalog } = createTrailerFinder(config, {...options,
    charge:(kind,when)=>updateQuota(record=>quotaRecord(record,when,kind)),
    exhaust:when=>updateQuota(record=>quotaRecord(record,when,'pause'))});
  if (config.YOUTUBE_API_KEY && config.YOUTUBE_API_KEY !== 'COLE_SUA_CHAVE_AQUI') {
    return {verify, sources:['youtube_api'], find:searchCatalog};
  }
  return { verify, sources: resolveTmdbAuth(config).hasAuth ? ['tmdb_videos'] : [],
    find: async movie => ({ record: await lookupMovieTrailer(movie, config, options.fetchImpl) }) };
}

export function trailerHealth(sources, quota) {
  return {enabled:sources.length>0,sources,quotaUsedToday:quotaRecord(quota,Date.now()).used};
}

const workers = new WeakMap();
export function runTrailerJobs(context, when = Date.now(), movieId) {
  const prior = workers.get(context.finder) || Promise.resolve();
  const work = prior.then(()=>processTrailer(context, when, movieId));
  workers.set(context.finder,work.catch(()=>{}));
  return work;
}
function quotaReset(when) {
  let reset = when - when % 3600000 + 3600000;
  while (pacificDay(reset) === pacificDay(when)) reset += 3600000;
  return reset;
}
async function processTrailer(context, when, movieId) {
  const quota = quotaRecord(await context.quota?.(),when);
  if (quota.paused || quota.searches >= 100) {
    return quotaReset(when);
  }
  const saved = await context.read();
  const batch = saved.movies.filter(movie=>available(movie) && !movie.trailerLocked &&
    (!movieId || movie.id===movieId) && movie.trailerJob?.nextAt != null && movie.trailerJob.nextAt<=when)
    .sort((a,b)=>a.trailerJob.nextAt-b.trailerJob.nextAt).slice(0,1);
  for (const movie of batch) {
    let result;
    if (movie.trailerJob.kind==='verify' && ok(movie)) {
      const check = await context.finder.verify(movie.trailer.youtubeId);
      if (check.status==='ok') result={trailer:{...movie.trailer,checkedAt:new Date(when).toISOString()},candidates:movie.trailerCandidates||[]};
      else if (check.status==='temporary') result={status:'not_found',errors:{oembed:'temporarily_unavailable'}};
      else result={youtubeId:null};
    }
    try {
      if (!result && movie.trailerJob.kind==='find' && cachedId(movie)) result={youtubeId:cachedId(movie)};
      result ||= await context.finder.find(movie);
    }
    catch (failure) {
      if (failure.message==='quota_exhausted') return quotaReset(when);
      result={status:'not_found',errors:{job:'temporary_failure'}};
    }
    const attempts = movie.trailerJob.attempts+1;
    const nextAt = result.record || result.trailer || attempts>=8 ? null : when+delays[Math.min(attempts-1,delays.length-1)];
    await context.change(current=>current.map(item=>{
      if (item.id!==movie.id || !available(item) || item.trailerLocked || item.trailerJob?.id!==movie.trailerJob.id) return item;
      if (Object.hasOwn(result,'youtubeId')) {
        const checkedAt = new Date(when).toISOString();
        const id = result.youtubeId;
        return {...item,trailerYoutubeId:id,trailerCheckedAt:checkedAt,trailer_key:id,trailer_alternatives:[],
          trailerCandidates:[],trailerJob:null,trailerStatus:id?'ok':'not_found',
          trailer:id?{youtubeId:id,source:'youtube_api',status:'ok',start:5,end:35,checkedAt}:null};
      }
      if (result.record) return { ...applyMovieTrailer(item, result.record, new Date(when).toISOString()),
        trailerJob: { ...item.trailerJob, attempts, nextAt, checkedAt: new Date(when).toISOString() } };
      return {...item,trailer:result.trailer || item.trailer,
        trailerCandidates:result.trailer ? result.candidates || [] : item.trailerCandidates,
        trailerStatus:result.trailer ? 'ok' : nextAt==null ? result.status : 'pending',
        trailerJob:{...item.trailerJob,attempts,nextAt,checkedAt:new Date(when).toISOString(),errors:result.errors||{}}};
    }));
  }
  const pending = (await context.read()).movies.filter(movie=>available(movie) && !movie.trailerLocked &&
    movie.trailerJob?.nextAt!=null);
  return pending.length ? Math.min(...pending.map(movie=>movie.trailerJob.nextAt)) : null;
}

export function queueStaleTrailers(movies, when = Date.now(), youtube = true) {
  let capacity = Math.max(0,50 - movies.filter(movie=>movie.trailerJob?.nextAt!=null).length);
  return movies.map(movie => {
    const id = cachedId(movie);
    if (id) {
      if (movie.trailerYoutubeId === id && movie.trailerCheckedAt) return movie;
      return {...movie,trailerYoutubeId:id,trailerCheckedAt:movie.trailerCheckedAt || movie.trailer?.checkedAt ||
        movie.trailerTmdbCheckedAt || new Date(when).toISOString()};
    }
    if (!capacity || movie.trailerCheckedAt || movie.trailerJob?.nextAt!=null) return movie;
    if (!youtube && movie.trailerTmdbCheckedAt && Date.parse(movie.trailerTmdbCheckedAt)>when-7*24*60*minute) return movie;
    const next = queueTrailer(movie,when,movie.trailerTmdbCheckedAt?'refresh':'find');
    if (next!==movie) capacity--;
    return next;
  });
}

export async function handleTrailers(request, context, ip) {
  const path = new URL(request.url).pathname;
  const previous = await context.read();
  if (request.method==='GET') {
    const counts={ok:0,pending:0,not_found:0,embed_blocked:0,missing:0};
    for (const movie of previous.movies) counts[statusOf(movie)]++;
    return json({ok:true,counts,...trailerHealth(context.finder.sources,await context.quota()),
      movies:previous.movies.map(movie=>({id:movie.id,title:movie.title,status:statusOf(movie),
        locked:Boolean(movie.trailerLocked),trailer:movie.trailer || null,candidates:movie.trailerCandidates || [],
        lastErrors:movie.trailerJob?.errors || {}}))});
  }
  if (path.endsWith('/fill')) {
    await context.backup(previous);
    let queued=0;
    await context.change(movies=>{
      const next = queueStaleTrailers(movies,Date.now(),context.finder?.sources?.includes('youtube_api'));
      queued = next.filter((item,index)=>item.trailerJob?.nextAt!=null && movies[index].trailerJob?.nextAt==null).length;
      return next;
    });
    if (queued) await context.schedule(Date.now());
    return json({ok:true,queued},202);
  }
  const reader=request.body?.getReader();
  let raw='',bytes=0;
  const decoder=new TextDecoder();
  while(reader) {
    const {done,value}=await reader.read();
    if(done){raw+=decoder.decode();break;}
    bytes+=value.length;
    if(bytes>4096){await reader.cancel();return error('payload_too_large',413);}
    raw+=decoder.decode(value,{stream:true});
  }
  let body;
  try { body=JSON.parse(raw || '{}'); } catch { return error('invalid_request',400); }
  if (!body || typeof body !=='object') return error('invalid_request',400);
  if (path==='/api/admin/trailers/lookup') {
    if (typeof body.title!=='string' || !body.title.trim() || !/^\d{4}$/.test(String(body.year))) return error('invalid_movie',400);
    const matches = previous.movies.filter(item=>available(item) && item.title?.toLowerCase()===body.title.trim().toLowerCase() &&
      String(item.year)===String(body.year));
    if (matches.length!==1) return error(matches.length?'ambiguous_movie':'movie_not_found',matches.length?409:404);
    let movie = matches[0];
    if (!cachedId(movie) && !movie.trailerCheckedAt) {
      if (!context.finder.sources.includes('youtube_api')) return error('youtube_unavailable',503);
      await context.change(movies=>movies.map(item=>item.id===movie.id && !cachedId(item) && !item.trailerCheckedAt &&
        item.trailerJob?.nextAt==null ? queueTrailer(item,Date.now(),'refresh') : item));
      const next = await runTrailerJobs(context,Date.now(),movie.id);
      if (next!=null) await context.schedule(next);
      movie=(await context.read()).movies.find(item=>item.id===movie.id);
      if (!available(movie)) return error('movie_not_found',404);
    }
    const view=publicTrailerMovie(movie);
    return json({ok:true,trailerYoutubeId:view.trailerYoutubeId,trailerCheckedAt:view.trailerCheckedAt},view.trailerCheckedAt || view.trailerYoutubeId?200:202);
  }
  const report = path==='/api/trailers/report-bad';
  if (report && !context.report(ip)) return error('rate_limited',429);
  const id = report ? body.movieId : decodeURIComponent(path.match(/\/(?:find|movies)\/([^/]+)/)?.[1] || '');
  if (typeof id !== 'string' || id.length>150) return error('invalid_movie_id',400);
  const movie=previous.movies.find(entry=>entry.id===id);
  if (!available(movie)) return error('movie_not_found',404);
  if (report || path.includes('/find/')) {
    if (report && (movie.trailerLocked || !ok(movie) || movie.trailerJob?.nextAt!=null ||
      Date.now()-(Date.parse(movie.trailerJob?.checkedAt)||0)<60*minute)) return json({ok:true},202);
    if (movie.trailerLocked && body.refresh!==true) return error('trailer_locked',409);
    const next = queueTrailer(!report && body.refresh===true ? {...movie,trailerLocked:false} : movie,Date.now(), report?'verify':body.refresh===true?'refresh':'find');
    if (next===movie) return json({ok:true,queued:0},202);
    if (!await context.replace(movie,next)) return error('catalog_conflict',409);
    await context.schedule(Date.now());
    return json({ok:true,queued:1},202);
  }
  const youtubeId = youtubeVideoId(body.youtubeId || body.url);
  if (!youtubeId) return error('invalid_youtube_id',422);
  const verified = await context.finder.verify(youtubeId);
  if (verified.status==='temporary') return error('youtube_unavailable',503);
  if (verified.status!=='ok') return error(verified.status,422);
  const next = {...movie,trailerYoutubeId:youtubeId,trailerCheckedAt:new Date().toISOString(),trailer_key:youtubeId,trailer_alternatives:[],trailerCandidates:[],trailerLocked:true,trailerStatus:'ok',trailerJob:null,
    trailer:{youtubeId,title:verified.title,channel:verified.channel,durationSec:null,
      language:body.language==='pt-BR'?'pt-BR':'original',source:'manual',status:'ok',start:5,end:35,checkedAt:new Date().toISOString()}};
  if (!await context.replace(movie,next)) return error('catalog_conflict',409);
  return json({ok:true,movie:publicTrailerMovie(next)});
}
