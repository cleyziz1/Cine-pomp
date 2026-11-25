import { parseMovieFilename } from './media-utils.mjs';
import { probeImage, readImageBytes } from './image-probe.mjs';

export const COVER_SOURCES = ['google_cse', 'wikipedia', 'duckduckgo', 'itunes_br', 'bing_images', 'google_images'];
export const COVER_LIMIT = 2 * 1024 * 1024;
const TRUSTED = ['upload.wikimedia.org', 'm.media-amazon.com', 'ia.media-imdb.com', 'image.tmdb.org',
  'impawards.com', 'www.impawards.com', 'images.fanart.tv', 'www.themoviedb.org', 'image.pmgstatic.com',
  'assets.mubicdn.net', 'a.ltrbxd.com', 'filmow.com', 'static.wikia.nocookie.net',
  'media.themoviedb.org', 'media.fstatic.com', 'br.web.img3.acsta.net', 'images.plex.tv',
  'media.formula1.com', 'images.justwatch.com', 'resizing.flixster.com', 'br.web.img2.acsta.net', 'www.movieposterdb.com'];
const watermark = /(?:shutterstock|alamy|gettyimages|istockphoto|dreamstime|123rf|depositphotos)/i;
const pause = millis => new Promise(resolve => setTimeout(resolve, millis));
const textNorm = text => String(text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[^\p{L}\d]+/gu, ' ').trim();

export function queryMovie(movie) {
  const raw = String(movie.fileName || movie.title || '').replace(/\(\s*Series\s*Zoiudo\s*\)/gi, ' ');
  const parsed = parseMovieFilename(raw);
  const confirmed = /^tmdb(?:_|$)/.test(movie.posterSource || '') || Boolean(movie.tmdbId && movie.identificationStatus === 'auto_matched');
  const cleaned = (confirmed ? movie.title || parsed.title : parsed.title).replace(/\s+\p{Lu}\p{Ll}+\p{Lu}[\p{L}\d]*$/u, '').replace(/[\s:–—-]+$/, '');
  const placeholderYear = movie.year === '2024' && ['pending','pending_review'].includes(movie.metadataSource);
  const suppliedYear = (confirmed && movie.year) || parsed.year || (!placeholderYear && movie.year) || '';
  const year = /^(19|20)\d{2}$/.test(String(suppliedYear)) ? String(suppliedYear) : '';
  return { title: cleaned, year, original: typeof movie.originalTitle === 'string' ? movie.originalTitle.trim() : '' };
}

export function coverQueries(movie) {
  const { title, year, original } = queryMovie(movie);
  const titled = [title, year].filter(Boolean).join(' ');
  return [...new Set([titled + ' poster', titled + ' capa filme', title + ' pôster oficial filme',
    ...(original ? [[original, year, 'poster'].filter(Boolean).join(' ')] : []), title + ' poster'])];
}

function forbiddenAddress(address) {
  const normalized = address.toLowerCase();
  if (normalized.includes(':')) return !/^[23]/.test(normalized);
  const parts = normalized.split('.').map(Number);
  if (parts.length !== 4 || parts.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const [a, b, c] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}

export function assertCoverUrl(input) {
  const url = new URL(input);
  const host = url.hostname;
  const known = TRUSTED.includes(host) || /^(?:is[1-5](-ssl)?|a[1-9])\.mzstatic\.com$/.test(host);
  if (!known || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    throw new Error('unsafe_image_origin');
  }
  return url;
}

export function coverScore(candidate, movie, image) {
  const ratio = image.width / image.height;
  if (image.width < 300 || ratio < .55 || ratio > .80) return 0;
  const title = textNorm(candidate.title);
  const wanted = queryMovie(movie);
  const words = new Set(title.split(' '));
  const names = [wanted.title, wanted.original].filter(Boolean).map(textNorm);
  const useful = name => name.split(' ').filter(word => !['o', 'a', 'de', 'da', 'do', 'the', 'e'].includes(word));
  if (!names.some(name => useful(name).length && useful(name).every(word => words.has(word)))) return 0;
  const titleYear = title.match(/\b(?:19|20)\d{2}\b/g) || [];
  if (wanted.year && titleYear.length && !titleYear.includes(wanted.year)) return 0;
  const exact = names.some(name => title === name || title.startsWith(name + ' '));
  const source = candidate.source;
  const reliable = ['wikipedia', 'itunes_br', 'tmdb'].includes(source);
  let knownHost = false;
  try { knownHost = Boolean(assertCoverUrl(candidate.url)); } catch { /* unapproved host */ }
  if (!wanted.year && source === 'itunes_br' && !exact) return 0;
  return 45 + (exact ? 10 : 0) + (ratio >= .62 && ratio <= .72 ? 18 : 5) + (image.width >= 400 ? 10 : 0) +
    (wanted.year && titleYear.includes(wanted.year) ? 12 : 0) + (reliable ? 8 : 0) + (knownHost ? 3 : 0) -
    (watermark.test(candidate.url) ? 50 : 0);
}

const item = (url, title) => ({ url, title: String(title || '').slice(0, 220) });
const htmlDecode = value => value.replace(/&quot;|&#34;/g, '"').replace(/&#39;|&#x27;/g, "'")
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

export function parseCoverResults(source, data) {
  if (source === 'google_cse') return (data.items || []).map(x => item(x.link, x.title));
  if (source === 'duckduckgo') return (data.results || []).map(x => ({ ...item(x.image, x.title),
    ...(Number(x.width) > 0 ? { reportedWidth: Number(x.width) } : {}) }));
  if (source === 'itunes_br') return (data.results || []).filter(x => x.kind === 'feature-movie' && x.artworkUrl100)
    .map(x => item(x.artworkUrl100.replace(/\/100x100bb\./, '/600x900bb.'), [x.trackName, x.releaseDate?.slice(0, 4)].filter(Boolean).join(' ')));
  if (source === 'wikipedia') return Object.values(data.query?.pages || {}).filter(x =>
    /\b(?:filme|film)\b/i.test([x.title, x.description, x.extract].join(' ')) && x.original?.source)
    .map(x => item(x.original.source, [x.title, ([x.description, x.extract].join(' ').match(/\b(?:19|20)\d{2}\b/) || [])[0]].filter(Boolean).join(' ')));
  if (source === 'tmdb') return (data.results || []).filter(x => /^\/[\w.-]+$/.test(x.poster_path || ''))
    .map(x => item('https://image.tmdb.org/t/p/w500' + x.poster_path, [x.title, x.release_date?.slice(0, 4)].filter(Boolean).join(' ')));
  if (source === 'bing_images') {
    return Array.from(data.matchAll(/\bm=(["'])(.*?)\1/gs), match => {
      try { const value = JSON.parse(htmlDecode(match[2])); return item(value.murl, value.t || value.title); } catch { return null; }
    }).filter(Boolean);
  }
  if (source === 'google_images') {
    return Array.from(data.matchAll(/<img\b[^>]*>/gi), ([tag]) => {
      const src = tag.match(/\b(?:data-src|src)=["'](https:[^"']+)["']/i);
      const alt = tag.match(/\balt=["']([^"']+)["']/i);
      return src && alt ? item(htmlDecode(src[1]), htmlDecode(alt[1])) : null;
    }).filter(Boolean);
  }
  return [];
}

function queryUrl(origin, params) {
  const url = new URL(origin);
  url.search = new URLSearchParams(params);
  return url;
}

export function createCoverFinder(config = {}, { fetchImpl = fetch, resolveHost, clock = Date.now, sleep = pause } = {}) {
  const sources = [...new Set(config.COVER_SOURCES ? config.COVER_SOURCES.split(',').map(name => name.trim()) : COVER_SOURCES)]
    .filter(name => [...COVER_SOURCES, 'tmdb'].includes(name))
    .filter(name => name !== 'google_cse' || (config.GOOGLE_CSE_API_KEY && config.GOOGLE_CSE_ID))
    .filter(name => name !== 'tmdb' || config.TMDB_READ_ACCESS_TOKEN);
  const breakers = new Map();
  const hostTurns = new Map();
  const addressesByHost = new Map();

  function publicAddresses(host) {
    if (resolveHost) return resolveHost(host);
    if (!config.ENVIRONMENT) return null; // tests can supply their own transport or resolver
    const cached = addressesByHost.get(host);
    if (cached?.until > clock()) return cached.promise;
    const promise = Promise.all(['A', 'AAAA'].map(async type => {
      const url = queryUrl('https://cloudflare-dns.com/dns-query', { name: host, type });
      const response = await fetchImpl(url, { headers: { accept: 'application/dns-json' },
        redirect: 'error', signal: AbortSignal.timeout(3500) });
      if (!response.ok) throw new Error('dns_unavailable');
      const data = await response.json();
      if (data.Status !== 0) throw new Error('dns_unavailable');
      return (data.Answer || []).filter(entry => entry.type === 1 || entry.type === 28).map(entry => entry.data);
    })).then(results => results.flat());
    addressesByHost.set(host, { until: clock() + 60_000, promise });
    return promise;
  }

  async function request(url, signal, headers = {}) {
    const previous = hostTurns.get(url.hostname) || 0;
    const now = clock();
    const at = Math.max(now, previous + 1000);
    hostTurns.set(url.hostname, at);
    if (at > now) await sleep(at - now);
    signal.throwIfAborted();
    return fetchImpl(url, { signal, redirect: 'manual', headers });
  }

  async function search(source, movie, signal, variant = 0) {
    const { title, original, year } = queryMovie(movie);
    const queries = coverQueries(movie);
    const query = queries[variant] || queries[0];
    const json = async (url, headers) => {
      const response = await request(url, signal, headers);
      if (!response.ok) { await response.body?.cancel(); throw new Error('http_' + response.status); }
      return response.json();
    };
    const html = async url => {
      const response = await request(url, signal);
      if (!response.ok) { await response.body?.cancel(); throw new Error('http_' + response.status); }
      const data = new TextDecoder().decode(await readImageBytes(response, 2 * 1024 * 1024));
      if (/g-recaptcha|captcha-form|id=["']captcha|\/sorry\/index/i.test(data)) throw new Error('captcha');
      return data;
    };
    if (source === 'wikipedia') {
      for (const lang of ['pt', 'en']) {
        const name = lang === 'en' && original ? original : title;
        const wiki = 'https://' + lang + '.wikipedia.org/w/api.php';
        const pages = await json(queryUrl(wiki, { action: 'query', generator: 'search', gsrlimit: '5',
          gsrsearch: [name, year, lang === 'pt' ? 'filme' : 'film'].filter(Boolean).join(' '),
          prop: 'pageimages|extracts', exintro: '1', explaintext: '1', exsentences: '2', exlimit: 'max',
          piprop: 'original', pilicense: 'any', origin: '*', format: 'json' }),
        { 'Api-User-Agent': 'CinePompeiaCoverFinder/1.0' });
        const relevant = parseCoverResults(source, pages).filter(candidate =>
          (!year || textNorm(candidate.title).includes(year)) && candidate.url);
        if (relevant.length) return relevant;
      }
      return [];
    }
    if (source === 'google_cse') return parseCoverResults(source, await json(queryUrl('https://www.googleapis.com/customsearch/v1',
      { q: query, key: config.GOOGLE_CSE_API_KEY, cx: config.GOOGLE_CSE_ID, searchType: 'image', num: '7' })));
    if (source === 'itunes_br') return parseCoverResults(source, await json(queryUrl('https://itunes.apple.com/search',
      { term: title, media: 'movie', entity: 'movie', country: 'BR', limit: '8' })));
    if (source === 'tmdb') return parseCoverResults(source, await json(queryUrl('https://api.themoviedb.org/3/search/movie',
      { query: title, language: 'pt-BR', primary_release_year: year }), { Authorization: 'Bearer ' + config.TMDB_READ_ACCESS_TOKEN }));
    if (source === 'duckduckgo') {
      const data = await html(queryUrl('https://duckduckgo.com/', { q: query }));
      const token = data.match(/\bvqd\s*[:=]\s*["']([0-9-]+)["']/)?.[1];
      if (!token) throw new Error('vqd_missing');
      return parseCoverResults(source, await json(queryUrl('https://duckduckgo.com/i.js', { q: query, vqd: token, o: 'json' })));
    }
    const url = source === 'bing_images' ? queryUrl('https://www.bing.com/images/search', { q: query })
      : queryUrl('https://www.google.com/search', { q: query, tbm: 'isch', hl: 'pt-BR' });
    const candidates = parseCoverResults(source, await html(url));
    if (!candidates.length) throw new Error('html_no_candidates');
    return candidates;
  }

  async function download(input) {
    let url = assertCoverUrl(input);
    const signal = AbortSignal.timeout(8000);
    for (let redirects = 0; redirects <= 3; redirects++) {
      const addresses = await publicAddresses(url.hostname);
      if (addresses && (!addresses.length || addresses.some(forbiddenAddress))) throw new Error('unsafe_image_address');
      const response = await request(url, signal);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error('image_redirect_invalid');
        url = assertCoverUrl(new URL(location, url));
        continue;
      }
      if (response.status !== 200) { await response.body?.cancel(); throw new Error('image_http_' + response.status); }
      const bytes = await readImageBytes(response, COVER_LIMIT);
      const image = probeImage(bytes);
      if (!image) throw new Error('invalid_image');
      return { ...image, url: url.href, bytes };
    }
    throw new Error('image_redirect_limit');
  }

  async function find(movie) {
    const accepted = [];
    const errors = {};
    const seen = new Set();
    for (const source of sources) {
      if (breakers.get(source)?.until > clock()) { errors[source] = 'circuit_open:' + breakers.get(source).code; continue; }
      let results;
      try {
        const signal = AbortSignal.timeout(8000);
        results = await search(source, movie, signal);
        if (!results.some(entry => entry.reportedWidth >= 400 ||
          coverScore({ ...entry, source }, movie, {width: 500, height: 750}) >= 83) &&
          ['google_cse', 'duckduckgo'].includes(source)) {
          const alternatives = await search(source, movie, signal, queryMovie(movie).original ? 3 : 1);
          results = results.concat(alternatives);
        }
        breakers.delete(source);
      } catch (error) {
        const code = /^[a-z0-9_]+$/.test(error.message) ? error.message : error.name === 'TimeoutError' ? 'timeout' : 'network_error';
        const failures = (breakers.get(source)?.failures || 0) + 1;
        const blocked = ['captcha', 'http_403', 'http_429'].includes(code);
        breakers.set(source, { failures, code, until: failures >= 3 || blocked ? clock() + 30 * 60_000 : 0 });
        errors[source] = code;
        continue;
      }
      let reason = 'no_match';
      const ranked = results.slice(0, 30).filter(candidate => {
        try { return Boolean(assertCoverUrl(candidate.url)); } catch { reason = 'unsafe_image_origin'; return false; }
      }).map(candidate => ({ ...candidate, expected: coverScore({ ...candidate, source }, movie, {width: 500, height: 750}) }))
        .filter(candidate => candidate.expected >= 75).sort((a,b) =>
          Number((b.reportedWidth || 500) >= 400) - Number((a.reportedWidth || 500) >= 400) || b.expected - a.expected);
      for (const candidate of [...new Map(ranked.map(candidate => [candidate.url, candidate])).values()].slice(0, 5)) {
        if (seen.has(candidate.url) || seen.size >= 20) continue;
        seen.add(candidate.url);
        try {
          const image = await download(candidate.url);
          const score = coverScore({ ...candidate, source }, movie, image);
          if (score >= 75) accepted.push({ ...image, source, score, year: textNorm(candidate.title).match(/\b(?:19|20)\d{2}\b/)?.[0] || null, host: new URL(image.url).hostname });
          else reason = 'image_dimensions_or_title';
        } catch (error) {
          reason = /^[a-z0-9_]+$/.test(error.message) ? error.message : 'image_unavailable';
        }
      }
      if (!accepted.some(candidate => candidate.source === source)) errors[source] = reason;
      if (accepted.some(candidate => candidate.score >= 83 && candidate.width >= 400)) break;
    }
    accepted.sort((a, b) => Number(b.width >= 400) - Number(a.width >= 400) || b.score - a.score);
    const conflictingYears = !queryMovie(movie).year && new Set(accepted.map(entry => entry.year).filter(Boolean)).size > 1;
    if (conflictingYears) errors.qualification = 'ambiguous_year';
    return { match: conflictingYears ? null : accepted[0] || null,
      candidates: accepted.slice(0, 5).map(({ bytes, ...entry }) => entry), errors };
  }
  return { sources, find, download };
}
