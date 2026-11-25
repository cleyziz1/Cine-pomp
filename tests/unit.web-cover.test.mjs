import assert from 'node:assert/strict';
import test from 'node:test';
import { assertCoverUrl, coverQueries, coverScore, createCoverFinder, parseCoverResults } from '../src/shared/cover-finder.mjs';
import { finalizeCoverJob, newCoverMovie, queueCover, runCoverJobs } from '../src/shared/cover-catalog.mjs';
import { probeImage } from '../src/shared/image-probe.mjs';

const posterUrl = 'https://upload.wikimedia.org/wikipedia/en/a/a1/fixture.jpg';
const sourceTitle = 'Carros 2 (filme de 2011)';
const movie = { id: 'cars', title: 'Carros 2 JohnL', year: '2011' };
const sample = { url: posterUrl, title: sourceTitle };
const jpeg = Uint8Array.from([255,216,255,192,0,17,8,2,238,1,244,3,1,17,0,2,17,0,3,17,0,255,217,0]);
const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,1,244,0,0,2,238]);
const webp = new Uint8Array(30);
webp.set(new TextEncoder().encode('RIFF'),0);
webp.set(new TextEncoder().encode('WEBPVP8X'),8);
webp.set([243,1,0,237,2,0],24);

test('probes JPEG, PNG and WebP dimensions, rejecting HTML, SVG and GIF', () => {
  for (const [type, bytes] of [['jpeg',jpeg],['png',png],['webp',webp]]) {
    assert.deepEqual(probeImage(bytes), {type:'image/'+type,width:500,height:750});
  }
  for (const data of ['<html>'+'.'.repeat(30),'<svg>'+'.'.repeat(30),'GIF89a'+'.'.repeat(30)]) {
    assert.equal(probeImage(new TextEncoder().encode(data)), null);
  }
});

test('extracts web search result schemas without interpreting HTML', () => {
  assert.deepEqual(parseCoverResults('google_cse',{items:[{link:posterUrl,title:sourceTitle}]}),[sample]);
  assert.deepEqual(parseCoverResults('duckduckgo',{results:[{image:posterUrl,title:sourceTitle}]}),[sample]);
  assert.deepEqual(parseCoverResults('wikipedia',{query:{pages:{1:{title:sourceTitle,original:{source:posterUrl}}}}}),[sample]);
  assert.deepEqual(parseCoverResults('bing_images','<a m="{&quot;murl&quot;:&quot;'+posterUrl+'&quot;,&quot;t&quot;:&quot;'+sourceTitle+'&quot;}"></a>'),[sample]);
  assert.deepEqual(parseCoverResults('google_images','<img src="'+posterUrl+'" alt="'+sourceTitle+'">'),[sample]);
  const apple = parseCoverResults('itunes_br',{results:[{kind:'feature-movie',trackName:'Carros 2',
    releaseDate:'2011-01-01',artworkUrl100:'https://is1-ssl.mzstatic.com/image/100x100bb.jpg'}]});
  assert.equal(apple[0].url,'https://is1-ssl.mzstatic.com/image/600x900bb.jpg');
});

test('normalizes release groups, scores portraits and rejects incorrect title or year', () => {
  assert.equal(coverQueries(movie)[0],'Carros 2 2011 poster');
  const portrait = {width:500,height:750};
  const correct = coverScore(sample,movie,portrait);
  assert.ok(correct >= 80);
  assert.equal(coverScore(sample,movie,{width:750,height:500}),0);
  assert.equal(coverScore({...sample,title:'Carros (2006)'},movie,portrait),0);
  assert.ok(coverScore({...sample,url:'https://shutterstock.com/cars.jpg'},movie,portrait) < correct);
});

test('blocks nonapproved origins, nonpublic DNS and private redirects before download', async () => {
  for (const url of ['http://127.0.0.1','https://[::1]/','https://169.254.169.254/','https://10.0.0.1/',
    'https://upload.wikimedia.org:444/', 'https://upload.wikimedia.org@localhost/', 'https://cdn.example.test/']) {
    assert.throws(() => assertCoverUrl(url), /unsafe_image_origin/);
  }
  const resolver = createCoverFinder({}, {resolveHost:async()=>['10.2.3.4'],fetchImpl:()=>assert.fail('network call')});
  await assert.rejects(resolver.download(posterUrl), /unsafe_image_address/);
  const redirect = createCoverFinder({}, {fetchImpl:async()=>Response.redirect('https://192.168.1.2/')});
  await assert.rejects(redirect.download(posterUrl), /unsafe_image_origin/);
});

test('pauses a blocked source and does not require TMDB or CSE credentials', async () => {
  let calls = 0;
  const finder = createCoverFinder({COVER_SOURCES:'google_images,google_cse,tmdb'}, {
    fetchImpl:async()=>{calls++;return new Response(null,{status:429});}
  });
  assert.deepEqual(finder.sources,['google_images']);
  assert.equal((await finder.find(movie)).errors.google_images,'http_429');
  assert.equal((await finder.find(movie)).errors.google_images,'circuit_open:http_429');
  assert.equal(calls,1);
});

test('backs off a persisted job and preserves manual and TMDB posters', () => {
  assert.equal(queueCover({...movie,posterLocked:true}).coverJob,undefined);
  assert.equal(queueCover({...movie,posterSource:'tmdb_pt_br'}).coverJob,undefined);
  const start = newCoverMovie(movie,100);
  const failure = {match:null,candidates:[],errors:{wikipedia:'http_429'}};
  const one = finalizeCoverJob(start,failure,100);
  assert.equal(one.coverJob.nextAt,60_100);
  assert.equal(finalizeCoverJob(one,failure,100).coverJob.nextAt,300_100);
  assert.equal(finalizeCoverJob({...one,coverJob:{...one.coverJob,attempts:7}},failure,100).posterStatus,'not_found');
});


test('an automatic download cannot replace a cover edited while its job was running', async () => {
  const queued = newCoverMovie(movie, 5);
  let movies = [queued];
  let stored = false;
  const context = {
    read: async () => ({ movies }),
    change: async map => { movies = map(movies); },
    store: async () => { stored = true; },
    finder: { find: async () => {
      movies = [{ ...queued, poster: '/manual.jpg', customEdited: true }];
      return { match: { bytes: jpeg, type: 'image/jpeg', source: 'wikipedia', url: posterUrl }, candidates: [], errors: {} };
    } }
  };
  assert.equal(await runCoverJobs(context, 5), null);
  assert.equal(stored, true);
  assert.equal(movies[0].poster, '/manual.jpg');
});
