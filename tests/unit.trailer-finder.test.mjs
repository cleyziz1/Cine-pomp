import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrailerFinder, parseApiVideos, parseSearchIds, parseYouTubeInitialData, trailerScore, youtubeVideoId } from '../src/shared/trailer-finder.mjs';
import { makeTrailers, handleTrailers, publicTrailerMovie, queueTrailer, queueStaleTrailers, quotaRecord, runTrailerJobs } from '../src/shared/trailer-catalog.mjs';

const id='ZiDphkXCZsQ';
const movie={id:'fixture',title:'F1 O Filme',originalTitle:'F1',year:'2025'};
const trailer={youtubeId:id,title:'F1 | Trailer Oficial Dublado',channel:'Warner Bros. Pictures Brasil',durationSec:149};
const dataVideo={id,status:{embeddable:true,privacyStatus:'public'},
  contentDetails:{duration:'PT2M29S'},snippet:{title:trailer.title,channelTitle:trailer.channel}};
const embed=()=>Response.json({type:'video',title:trailer.title,author_name:trailer.channel});

test('selects official dubbed videos above subtitles and rejects reactions, shorts, wrong films and durations',()=>{
  const best=trailerScore(movie,trailer);
  assert.ok(best>80);
  assert.ok(trailerScore({...movie,originalTitle:''},trailer)>80);
  assert.ok(best>trailerScore(movie,{...trailer,title:'F1 Trailer Oficial Legendado'}));
  for (const other of [
    {...trailer,title:'Reação ao F1 Trailer Oficial'}, {...trailer,title:'F1 Trailer #Shorts'},
    {...trailer,title:'F1 Trailer Oficial 2001'}, {...trailer,title:'Carros 2 Trailer Oficial'},
    {...trailer,durationSec:44},{...trailer,durationSec:241}
  ]) assert.equal(trailerScore(movie,other),0);
});

test('extracts valid Data API and nested ytInitialData entries without running markup',()=>{
  assert.deepEqual(parseSearchIds({items:[{id:{videoId:id}},{id:{videoId:'broken'}}]}),[id]);
  const videos=parseApiVideos({items:[dataVideo,{...dataVideo,status:{embeddable:false,privacyStatus:'public'}}]});
  assert.equal(videos.length,1);
  assert.equal(videos[0].durationSec,149);
  const document={contents:{a:[{videoRenderer:{videoId:id,title:{runs:[{text:'F1 "Trailer" {teste}'}]},
    lengthText:{simpleText:'2:29'},ownerText:{runs:[{text:trailer.channel}]}}},
    {videoRenderer:{videoId:'M7lc1UVf-VE',navigationEndpoint:{reelWatchEndpoint:{}}}}]}};
  const html='<script>var ytInitialData = '+JSON.stringify(document)+';</script>';
  assert.deepEqual(parseYouTubeInitialData(html),[{youtubeId:id,title:'F1 "Trailer" {teste}',durationSec:149,channel:trailer.channel}]);
  assert.equal(parseYouTubeInitialData('<html>consent</html>'),null);
});

test('validates ID and oEmbed, never fetching the input URL or following a redirect',async()=>{
  const calls=[];
  const responses=[embed(),new Response(null,{status:401}),new Response(null,{status:404})];
  const finder=createTrailerFinder({}, {fetchImpl:async(url,init)=>{calls.push({url,init});return responses.shift();}});
  assert.equal(youtubeVideoId('https://youtu.be/'+id),id);
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v='+id),id);
  for(const url of ['https://youtube.com.evil.test/watch?v='+id,'https://youtube.com@127.0.0.1/watch?v='+id,
    'https://www.youtube.com/shorts/'+id,'http://youtu.be/'+id,'https://www.youtube.com:8123/watch?v='+id]){
    assert.equal(youtubeVideoId(url),null);
    assert.equal((await finder.verify(url)).status,'not_found');
  }
  for(const expected of ['ok','embed_blocked','not_found']) assert.equal((await finder.verify(id)).status,expected);
  assert.equal(calls.length,3);
  assert.ok(calls.every(call=>call.url.hostname==='www.youtube.com' && call.init.redirect==='manual'));
});

test('quota is tracked separately for search, pauses on quotaExceeded, and resets at Pacific midnight',async()=>{
  let quota;
  const now=()=>Date.parse('2026-11-26T07:59:30Z');
  const calls=[];
  const finder=createTrailerFinder({YOUTUBE_API_KEY:'fixture'},{
    now,charge:async(kind,when)=>{const next=quotaRecord(quota,when,kind);if(next)quota=next;return Boolean(next);},
    exhaust:async when=>{quota=quotaRecord(quota,when,'pause');},
    fetchImpl:async url=>{
      calls.push(url.hostname);
      if(url.hostname==='www.googleapis.com')return Response.json({error:{errors:[{reason:'quotaExceeded'}]}},{status:403});
      return new Response(null,{status:429});
    }
  });
  assert.equal((await finder.find(movie)).errors.youtube_api,'quota_exhausted');
  assert.equal((await finder.find(movie)).errors.youtube_api,'quota_exhausted');
  assert.equal(calls.filter(host=>host==='www.googleapis.com').length,1);
  assert.equal(quota.searches,1);
  assert.equal(quota.used,100);
  assert.equal(quotaRecord(quota,Date.parse('2026-11-26T08:01:00Z')).used,0);
});

test('Data API verifies embeds and publishes only the player contract', async()=>{
  const calls=[];
  const finder=createTrailerFinder({YOUTUBE_API_KEY:'fixture',TRAILER_SOURCES:'youtube_api'},{
    fetchImpl:async url=>{
      calls.push(url.pathname);
      if(url.pathname.endsWith('/search')){
        assert.equal(url.searchParams.get('videoSyndicated'),'true');
        assert.equal(url.searchParams.get('videoEmbeddable'),'true');
        return Response.json({items:[{id:{videoId:id}}]});
      }
      if(url.pathname.endsWith('/videos'))return Response.json({items:[dataVideo]});
      return embed();
    }
  });
  const result=await finder.find(movie);
  assert.equal(result.trailer.status,'ok');
  assert.equal(result.trailer.language,'pt-BR');
  assert.deepEqual(calls,['/youtube/v3/search','/youtube/v3/videos','/oembed']);
  const published=publicTrailerMovie({...movie,trailer:result.trailer,trailerLocked:true,trailerCandidates:[trailer]});
  assert.deepEqual(published.trailer,{youtubeId:id,durationSec:149,language:'pt-BR',start:5,end:35});
  assert.equal(published.trailerLocked,undefined);
  assert.equal(published.trailerCandidates,undefined);
});

test('locked trailers are unchanged and failed revalidation retains the active trailer',async()=>{
  const saved={...movie,trailer:{...trailer,status:'ok',checkedAt:'2026-11-01T00:00:00Z'}};
  const locked={...saved,id:'manual',trailerLocked:true};
  assert.equal(queueTrailer(locked,0,'refresh'),locked);
  let movies=[queueTrailer(saved,0,'verify'),locked];
  const context={read:async()=>({movies}),change:async transform=>{movies=transform(movies);},
    finder:{verify:async()=>({status:'temporary'}),find:async()=>{throw Error('unexpected search');}}};
  assert.equal(await runTrailerJobs(context,1),60_001);
  assert.equal(movies[0].trailer.youtubeId,id);
  assert.equal(movies[1],locked);
  context.finder.verify=async()=>({status:'embed_blocked'});
  assert.equal(await runTrailerJobs(context,60_001),null);
  assert.equal(publicTrailerMovie(movies[0]).trailerYoutubeId,null);
  assert.ok(movies[0].trailerCheckedAt);
});

test('administrator fill backs up first, and a manual selection is locked', async()=>{
  const outcomes=[];
  let movies=[movie,{...movie,id:'miss',trailerCheckedAt:new Date().toISOString()},
    ...Array.from({length:100},(_,i)=>({...movie,id:'batch-'+i}))];
  const context={ read:async()=>({ movies }),backup:async()=>{outcomes.push('backup');},
    change:async transform=>{outcomes.push('write');movies=transform(movies);},schedule:async()=>{},
    replace:async(before,next)=>{movies=[next];return true;},
    finder:{verify:async()=>({status:'ok',title:'F1',channel:'Warner'})}
  };
  const base='https://fixture.example';
  const fill=await handleTrailers(new Request(base+'/api/admin/trailers/fill',{method:'POST'}),context);
  assert.equal(fill.status,202);
  assert.equal((await fill.json()).queued,50);
  assert.equal(movies[1].trailerJob,undefined);
  assert.deepEqual(outcomes,['backup','write']);
  const manual=await handleTrailers(new Request(base+'/api/admin/movies/fixture/trailer',{
    method:'POST',body:JSON.stringify({youtubeId:id})}),context);
  assert.equal(manual.status,200);
  assert.equal(movies[0].trailerLocked,true);
});

test('scheduled maintenance seeds legacy movies once and respects locks and exhausted jobs', () => {
  const exhausted = { ...movie, trailerJob: { attempts: 8, nextAt: null } };
  const locked = { ...movie, trailerLocked: true };
  const hidden = { ...movie, unavailable: true };
  const now = Date.now();
  const [queued, ...unchanged] = queueStaleTrailers([movie, exhausted, locked, hidden], now);
  assert.equal(queued.trailerJob.kind, 'find');
  assert.equal(queued.trailerJob.nextAt, now);
  assert.deepEqual(unchanged, [exhausted, locked, hidden]);
  assert.strictEqual(queueStaleTrailers([queued], now + 60_000)[0], queued);
});

test('TMDB ranks trailers, official status, language and region, with two distinct alternates', async () => {
  const { selectMovieTrailer } = await import('../src/shared/tmdb-trailers.mjs');
  const video = { type:'Trailer', official:true, site:'YouTube', iso_639_1:'pt', iso_3166_1:'BR', key:id };
  const result = selectMovieTrailer([
    {...video, site:'Vimeo'}, {...video, type:'Clip'}, {...video, key:'broken'},
    {...video, type:'Teaser', key:'aaaaaaaaaaa'}, {...video, official:false, key:'bbbbbbbbbbb'},
    {...video, iso_639_1:'en', key:'ccccccccccc'}, {...video, iso_3166_1:'PT', key:'ddddddddddd'}, video, video
  ]);
  assert.deepEqual(result, {trailer_key:id, trailer_alternatives:['ddddddddddd','ccccccccccc'], language:'pt'});
  assert.equal(selectMovieTrailer([{...video,type:'Teaser'}]).trailer_key,id);
  assert.equal(selectMovieTrailer([]).trailer_key,null);
});

test('manual TMDB correction survives queue persistence and reads only the selected movie videos', async () => {
  const { applyCatalogTmdbBackfill } = await import('../src/shared/catalog-tmdb.mjs');
  const { lookupMovieTrailer } = await import('../src/shared/tmdb-trailers.mjs');
  const seeded = applyCatalogTmdbBackfill({ driveFileId:'1wdhY9Qa7GqyCo0EoqBDpZ8ULdkANw5vn' });
  const pending = queueTrailer({ ...seeded, tmdbId:123, metadataSource:'tmdb_manual' });
  assert.strictEqual(applyCatalogTmdbBackfill(pending),pending);
  assert.equal(pending.trailer_key,null);
  const record = await lookupMovieTrailer(pending,{apiKey:'fixture'},async input=>{
    assert.equal(new URL(input).pathname,'/3/movie/123/videos');
    return Response.json({results:[]});
  });
  assert.equal(record.tmdbId,123);
});


test('catalog lookup serializes requests, saves matches and misses, and pauses globally on quota', async()=>{
  let movies=[movie,{...movie,id:'empty',title:'Empty',poster:'/cover.jpg'},{...movie,id:'other',title:'Other'}];
  const queries=[];
  let quota;
  const finder=makeTrailers({YOUTUBE_API_KEY:'test'},async update=>{
    const value=update(quota);
    if (value) quota=value;
    return value;
  },{fetchImpl:async (url,init)=>{
    assert.equal(init.headers['X-Goog-Api-Key'],'test');
    assert.equal(url.searchParams.has('key'),false);
    assert.deepEqual(['type','videoEmbeddable','maxResults','regionCode','relevanceLanguage'].map(k=>url.searchParams.get(k)),
      ['video','true','5','BR','pt']);
    const query=url.searchParams.get('q');
    queries.push(query);
    if (query.startsWith('Other')) return Response.json({error:{errors:[{reason:'quotaExceeded'}]}},{status:403});
    const titles=['F1 O Filme Trailer Oficial Cenas','F1 O Filme Trailer','F1 O Filme Trailer Oficial'];
    return Response.json({items:query.startsWith('Empty')?[]:titles.map((title,i)=>({
      snippet:{title},id:{videoId:['aaaaaaaaaaa','bbbbbbbbbbb',id][i]}}))});
  }});
  const context={finder,quota:async()=>quota,read:async()=>({movies}),change:async fn=>{movies=fn(movies);},schedule:async()=>{}};
  const lookup=title=>handleTrailers(new Request('https://fixture.test/api/admin/trailers/lookup',{
    method:'POST',body:JSON.stringify({title,year:movie.year})}),context);
  const responses=await Promise.all([lookup(movie.title),lookup(movie.title)]);
  for (const response of responses) assert.equal((await response.json()).trailerYoutubeId,id);
  assert.equal(queries.length,1);
  await lookup('Empty');
  await lookup('Empty');
  assert.deepEqual(queries.slice(1),['Empty 2025 trailer oficial dublado','Empty 2025 official trailer']);
  assert.equal(movies[1].trailerYoutubeId,null);
  assert.ok(movies[1].trailerCheckedAt);
  assert.equal(publicTrailerMovie(movies[1]).backdrop,'/cover.jpg');
  assert.equal((await lookup('Other')).status,202);
  assert.equal((await lookup('Other')).status,202);
  assert.equal(queries.length,4);
  assert.ok(quota.paused);
});
