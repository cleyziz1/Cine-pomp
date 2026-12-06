import { parseMovieFilename } from './media-utils.mjs';

export const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
export const normalizeTrailerText = value => String(value || '').toLowerCase().normalize('NFD')
  .replace(/\p{M}/gu, '').replace(/[^\p{L}\d]+/gu, ' ').trim();
const DEFAULT_CHANNELS = ['Sony Pictures Brasil','Warner Bros Pictures Brasil','Disney Brasil',
  'Universal Pictures Brasil','Paramount Pictures Brasil','Netflix Brasil','Imagem Filmes','Diamond Films',
  'Paris Filmes','California Filmes','20th Century Studios Brasil','Pixar Brasil','Warner Bros Pictures',
  'Sony Pictures Entertainment','Universal Pictures','Paramount Pictures','Pixar','Walt Disney Studios','Netflix'];
const OFF_TOPIC = /\b(?:react|reacao|reaction|review|critica|analise|explicacao|fan made|fan trailer|concept|cena|clip|clipe|making of|tudo sobre|compilacao|shorts)\b/;
const DUBBED = /\b(?:dub(?:lado|lada)|audio (?:em )?(?:portugues brasileiro|pt br))\b/;
const MAX_RESPONSE = 8 * 1024 * 1024;

export function youtubeVideoId(input) {
  if (typeof input !== 'string' || input.length > 300) return null;
  const value = input.trim();
  if (YOUTUBE_ID.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const candidate = url.hostname === 'youtu.be' ? url.pathname.slice(1) :
      ['youtube.com','www.youtube.com','m.youtube.com','www.youtube-nocookie.com'].includes(url.hostname)
        ? (url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/embed\/([^/]+)$/)?.[1]) : null;
    return candidate && YOUTUBE_ID.test(candidate) ? candidate : null;
  } catch { return null; }
}

export function titleForTrailer(movie) {
  const cleaned = String(movie.fileName || movie.title || '').replace(/\(\s*Series\s*Zoiudo\s*\)/gi, '');
  const parsed = parseMovieFilename(cleaned);
  const title = (parsed.title || movie.title || '').replace(/\s+\p{Lu}\p{Ll}+\p{Lu}[\p{L}\d]*$/u, '')
    .replace(/[\s:–—-]+$/,'');
  const confirmed = movie.tmdbId || /^tmdb(?:_|$)/.test(movie.metadataSource || '');
  const fallbackYear = movie.year === '2024' && movie.metadataSource === 'pending_review' ? '' : movie.year;
  return { title: confirmed ? movie.title || title : title, original: movie.originalTitle || '',
    year: String((confirmed && movie.year) || parsed.year || fallbackYear || '') };
}

export function trailerQueries(movie) {
  const { title, original, year } = titleForTrailer(movie);
  const y = [title,year].filter(Boolean).join(' ');
  return [...new Set([y+' trailer oficial dublado', y+' trailer oficial', y+' trailer legendado',
    ...(original && normalizeTrailerText(original) !== normalizeTrailerText(title) ? [original+' official trailer'] : []),
    title+' trailer'])];
}

export function trailerSources(config) {
  return [...new Set(String(config.TRAILER_SOURCES || 'youtube_api,youtube_html').split(',').map(x => x.trim()))]
    .filter(source => source === 'youtube_html' || (source === 'youtube_api' && config.YOUTUBE_API_KEY) ||
      (source === 'tmdb_videos' && config.TMDB_READ_ACCESS_TOKEN));
}

export function pacificDay(now = Date.now()) {
  const format = new Intl.DateTimeFormat('en-US',{ timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit' });
  return format.format(now);
}

function seconds(input) {
  const iso = String(input || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (iso) return Number(iso[1] || 0)*3600 + Number(iso[2] || 0)*60 + Number(iso[3] || 0);
  if (!/^(?:\d+:)?\d{1,2}:\d{2}$/.test(input || '')) return 0;
  return input.split(':').reduce((total, part) => total*60 + Number(part),0);
}

export function parseSearchIds(data) {
  return (data.items || []).map(item => item.id?.videoId).filter(id => YOUTUBE_ID.test(id || ''));
}

export function parseApiVideos(data) {
  return (data.items || []).filter(item => item.status?.embeddable === true && item.status.privacyStatus === 'public')
    .map(item => ({
      youtubeId:item.id, title:item.snippet?.title, channel:item.snippet?.channelTitle,
      published:item.snippet?.publishedAt, durationSec:seconds(item.contentDetails?.duration)
    }));
}

const ytText = value => value?.simpleText || value?.runs?.map(part => part.text).join('') || '';

export function parseYouTubeInitialData(html) {
  const start = /(?:var\s+ytInitialData|window\["ytInitialData"\]|ytInitialData)\s*=\s*\{/.exec(html);
  if (!start) return null;
  const begin = start.index + start[0].length - 1;
  let depth = 0, quoted = false, escaped = false, cursor = begin;
  for (;cursor<html.length;cursor++) {
    const char = html[cursor];
    if (escaped) { escaped = false; continue; }
    if (quoted && char === '\\') { escaped = true; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (char === '{') depth++;
    if (char === '}' && --depth === 0) break;
  }
  let data;
  try { data = JSON.parse(html.slice(begin,cursor+1)); } catch { return null; }
  const candidates = [];
  const stack = [data.contents || data];
  while (stack.length && candidates.length < 20) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    if (current.videoRenderer) {
      const item = current.videoRenderer;
      if (item.navigationEndpoint?.reelWatchEndpoint) continue;
      candidates.push({ youtubeId:item.videoId, title:ytText(item.title), channel:ytText(item.ownerText || item.shortBylineText),
        durationSec:seconds(ytText(item.lengthText)) });
    } else {
      for (const item of Object.values(current).reverse()) stack.push(item);
    }
  }
  return candidates;
}

export function trailerScore(movie, video, channels = DEFAULT_CHANNELS) {
  const title = normalizeTrailerText(video.title);
  if (!YOUTUBE_ID.test(video.youtubeId || '') || video.durationSec < 45 || video.durationSec > 240 ||
      !Number.isFinite(video.durationSec) || !/\b(?:trailer|teaser)\b/.test(title) || OFF_TOPIC.test(title)) return 0;
  const movieTitle = titleForTrailer(movie);
  const names = [movieTitle.title,movieTitle.original].map(normalizeTrailerText)
    .flatMap(name=>[name,name.replace(/ (?:o filme|the movie)$/,'')]).filter(Boolean);
  const words = new Set(title.split(' '));
  const wordsMatch = names.some(name => {
    const required=name.split(' ').filter(word=>!['a','o','de','da','do','e','the'].includes(word));
    return required.length && required.every(word=>words.has(word));
  });
  if (!wordsMatch) return 0;
  const explicitYear = /\b(?:19|20)\d{2}\b/.exec(title)?.[0];
  if (movieTitle.year && explicitYear && explicitYear !== movieTitle.year) return 0;
  const known = channels.some(channel => normalizeTrailerText(channel) === normalizeTrailerText(video.channel));
  const dubbed = DUBBED.test(title);
  const subtitled = /\b(?:legendado|legendada|subtitulado)\b/.test(title);
  const official = /\b(?:oficial|official)\b/.test(title);
  if (!known && !official && !dubbed && !subtitled) return 0;
  const publishedYear = Number(String(video.published || '').slice(0,4));
  return 40 + (known ? 24 : 0) + (dubbed ? 22 : subtitled ? 10 : 0) + (official ? 13 : 0) +
    (explicitYear ? 9 : 0) + (movieTitle.year && Math.abs(publishedYear-Number(movieTitle.year)) <= 1 ? 3 : 0);
}

function endpoint(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  return url;
}

async function limitedText(response) {
  if (!response.body || Number(response.headers.get('content-length')) > MAX_RESPONSE) {
    await response.body?.cancel();
    throw new Error('response_limit');
  }
  let text = '', size = 0;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const {done,value} = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_RESPONSE) { await reader.cancel(); throw new Error('response_limit'); }
    text += decoder.decode(value,{stream:true});
  }
}

export function createTrailerFinder(config = {}, options = {}) {
  const { fetchImpl = fetch, charge = async () => true, exhaust = async () => {}, now = Date.now } = options;
  const sources = trailerSources(config);
  const channels = config.TRAILER_CHANNELS ? DEFAULT_CHANNELS.concat(config.TRAILER_CHANNELS.split(',')) : DEFAULT_CHANNELS;
  let htmlPausedUntil = 0;
  let nextHtmlAt = 0;
  const request = (url, init = {}) => fetchImpl(url, { redirect:'manual', ...init, signal:AbortSignal.timeout(6500) });
  async function verify(id) {
    if (!YOUTUBE_ID.test(id || '')) return { status:'not_found' };
    const url = endpoint('https://www.youtube.com/oembed',{ url:'https://www.youtube.com/watch?v='+id,format:'json' });
    try {
      const response = await request(url);
      if (response.status === 200) {
        const body = await response.json();
        return body.type === 'video' && typeof body.title === 'string' ?
          {status:'ok',title:body.title,channel:body.author_name || ''} : {status:'temporary'};
      }
      await response.body?.cancel();
      if ([401,403].includes(response.status)) return {status:'embed_blocked'};
      return {status:response.status === 404 ? 'not_found' : 'temporary'};
    } catch { return {status:'temporary'}; }
  }

  async function dataApi(kind, params) {
    if (!await charge(kind, now())) throw new Error('quota_exhausted');
    const url = endpoint('https://www.googleapis.com/youtube/v3/'+kind,params);
    const response = await request(url,{headers:{'X-Goog-Api-Key':config.YOUTUBE_API_KEY}});
    const body = await response.json().catch(()=>({}));
    if (response.status === 403 && body.error?.errors?.some(item => ['quotaExceeded','dailyLimitExceeded'].includes(item.reason))) {
      await exhaust(now());
      throw new Error('quota_exhausted');
    }
    if (!response.ok) throw new Error('youtube_api_'+response.status);
    return body;
  }

  async function htmlSearch(query) {
    if (now() < htmlPausedUntil) throw new Error('youtube_html_paused');
    const delay = Math.max(0, nextHtmlAt-now());
    if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
    nextHtmlAt=now()+1000;
    try {
      const response = await request(endpoint('https://www.youtube.com/results',{search_query:query,sp:'EgIQAQ%3D%3D',hl:'pt-BR',gl:'BR'}),{redirect:'manual'});
      if (!response.ok) {
        const location=response.headers.get('location');
        await response.body?.cancel();
        if (location && new URL(location,'https://www.youtube.com').hostname==='consent.youtube.com') {
          throw new Error('youtube_html_consent');
        }
        throw new Error('youtube_html_'+response.status);
      }
      const parsed = parseYouTubeInitialData(await limitedText(response));
      if (!parsed) throw new Error('youtube_html_markup_unavailable');
      return parsed;
    } catch (error) {
      if (/^youtube_html_(?:302|403|429|503|consent)$/.test(error.message)) htmlPausedUntil = now()+300_000;
      throw error;
    }
  }

  async function find(movie) {
    const errors = {};
    let blocked = false;
    const seen = new Set();
    const queries = trailerQueries(movie);
    for (const source of sources) {
      let alternate;
      try {
        for (const query of source === 'tmdb_videos' ? queries.slice(0,1) : queries.slice(0,5)) {
          let videos = [];
          if (source === 'youtube_api') {
            const result = await dataApi('search',{part:'snippet',type:'video',videoEmbeddable:'true',videoSyndicated:'true',
              regionCode:'BR',relevanceLanguage:'pt',maxResults:'8',q:query});
            const ids = [...new Set(parseSearchIds(result))].filter(id => !seen.has(id));
            if (ids.length) videos = parseApiVideos(await dataApi('videos',{part:'contentDetails,status,snippet',id:ids.join(',')}));
          } else if (source === 'youtube_html') {
            try { videos=await htmlSearch(query); }
            catch (error) {
              if (/paused|302|403|429|503|consent/.test(error.message)) throw error;
              errors[source]=/^[a-z0-9_]+$/.test(error.message) ? error.message : 'network_error';
              continue;
            }
          } else if (/^[1-9]\d*$/.test(String(movie.tmdbId || ''))) {
            const response = await request(endpoint('https://api.themoviedb.org/3/movie/'+movie.tmdbId+'/videos',
              {language:'pt-BR'}),{headers:{Authorization:'Bearer '+config.TMDB_READ_ACCESS_TOKEN}});
            if (!response.ok) { await response.body?.cancel(); throw new Error('tmdb_videos_'+response.status); }
            const items = (await response.json()).results || [];
            const ids = new Set(items.filter(item => item.site === 'YouTube' && YOUTUBE_ID.test(item.key) &&
              ['Trailer','Teaser'].includes(item.type)).map(item => item.key));
            if (ids.size && config.YOUTUBE_API_KEY) videos = parseApiVideos(await dataApi('videos',
              {part:'contentDetails,status,snippet',id:[...ids].slice(0,12).join(',')}));
            else if (ids.size) videos = (await htmlSearch(query)).filter(item=>ids.has(item.youtubeId));
          }
          const scored = videos.filter(video => !seen.has(video.youtubeId)).map(video => ({
            ...video, score:trailerScore(movie,video,channels)
          })).filter(video=>video.score>=53).sort((a,b)=>b.score-a.score).slice(0,4);
          const eligible = [];
          for (const video of scored) {
            if (seen.has(video.youtubeId)) continue;
            seen.add(video.youtubeId);
            const checked = await verify(video.youtubeId);
            if (checked.status === 'embed_blocked') blocked = true;
            if (checked.status === 'ok') eligible.push(video);
            if (checked.status === 'temporary') errors.oembed = 'temporarily_unavailable';
          }
          if (eligible.length) {
            const [best,...rest] = eligible;
            const dubbed = DUBBED.test(normalizeTrailerText(best.title));
            const result = { trailer: {
              youtubeId:best.youtubeId,title:best.title,channel:best.channel,durationSec:best.durationSec,
              language:dubbed?'pt-BR':'original',source,status:'ok',start:5,end:35,checkedAt:new Date(now()).toISOString()
            }, candidates:rest.slice(0,3).map(({youtubeId,title,channel})=>({youtubeId,title,channel})), errors };
            if (dubbed) return result;
            alternate ||= result;
          }
        }
        if (alternate) return alternate;
        errors[source] ||= 'no_match';
      } catch (error) {
        if (alternate) return alternate;
        errors[source] = /^[a-z0-9_]+$/.test(error.message) ? error.message : /timeout/i.test(error.name) ? 'timeout' : 'network_error';
      }
    }
    return { status:blocked?'embed_blocked':'not_found',candidates:[],errors };
  }
  async function searchCatalog(movie) {
    const prefix = [movie.title, movie.year].filter(Boolean).join(' ');
    for (const suffix of ['trailer oficial dublado', 'official trailer']) {
      const data = await dataApi('search', {part:'snippet', type:'video', videoEmbeddable:'true',
        regionCode:'BR', relevanceLanguage:'pt', maxResults:'5', q:prefix+' '+suffix});
      const matches = (data.items || []).map(item => ({
        id:item.id?.videoId, title:normalizeTrailerText(item.snippet?.title)
      })).filter(item => YOUTUBE_ID.test(item.id || '') && /\btrailer\b/.test(item.title) &&
        !OFF_TOPIC.test(item.title) && !/\b(?:reviews?|reacts?|reactions?|cenas?|scenes?)\b/.test(item.title));
      const names = [movie.title,movie.originalTitle].filter(Boolean).map(normalizeTrailerText);
      const relevant = matches.filter(item=>names.some(name=>name.split(' ').every(word=>item.title.split(' ').includes(word))));
      const best = relevant.find(item => /\b(?:oficial|official)\b/.test(item.title)) || relevant[0];
      if (best) return {youtubeId:best.id};
    }
    return {youtubeId:null};
  }
  return { sources,find,verify,searchCatalog };
}
