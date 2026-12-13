import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeGenres,genreView,buildHomeRows,classifyGenres,shelfGenres,isNewRelease} from '../src/shared/genre-engine.mjs';

test('canonical aliases and placeholders',()=>{
  assert.deepEqual(normalizeGenres(['Thriller','filme de comédia romântica','Ação']),['Suspense','Comédia','Romance','Ação']);
  assert.deepEqual(normalizeGenres('filme de super-herói'),['Ação','Ficção científica']);
  for(const category of ['Auto','Filme','Filmes','Google Drive','Filmes do Google Drive','Filmes no Google Drive','Lançamentos & Destaques',''])
    assert.equal(genreView({category}).category,'');
  assert.deepEqual(genreView({category:'Animação & Família'}).genres,['Animação','Família']);
  assert.equal(genreView({title:'Clube da Luta -',rating:'8.0',metadataSource:'pending_review'}).rating,null);
  assert.equal(genreView({title:'Clube da Luta -',customEdited:true}).title,'Clube da Luta -');
});

test('home rows use addition dates, include all genres and group unknown films',()=>{
  const now = Date.parse('2026-11-26T09:00Z');
  const movies=[{id:'a',addedAt:now-2,year:2020,genres:['Comédia','Romance']},{id:'b',addedAt:1,year:2026,genres:['Romance']},
    {id:'c',addedAt:now-1,year:2012,category:'Auto'}];
  const rows=buildHomeRows(movies,now);
  assert.deepEqual(rows.map(row=>[row.title,row.movieIds]),[
    ['Novidades',['c','a']],['Adicionados recentemente',['c','a','b']],['Romance',['a','b']],
    ['Comédia',['a']],['Outros',['c']],['Todos os filmes',['c','a','b']]
  ]);
});

test('shelves keep each film in its main categories only',()=>{
  assert.deepEqual(shelfGenres({genres:['Animação','Família','Fantasia','Aventura','Comédia','Romance']}),['Animação']);
  assert.deepEqual(shelfGenres({genres:['Família','Comédia','Aventura','Fantasia','Animação']}),['Animação']);
  assert.deepEqual(shelfGenres({genres:['Ação','Aventura','Ficção científica']}),['Ação','Aventura']);
  assert.deepEqual(shelfGenres({genres:['Animação','Família','Aventura'],genresLocked:true}),['Animação','Família','Aventura']);
  const now=Date.parse('2026-12-07T13:00Z');
  const movies=[{id:'hercules',addedAt:now-3600e3,genres:['Animação','Família','Aventura','Comédia']},
    {id:'odisseia',addedAt:now-12*86400e3,genres:['Aventura','Ação','Fantasia']},
    {id:'aranha',addedAt:now-20*86400e3,genres:['Ação','Aventura','Ficção científica']}];
  const rows=Object.fromEntries(buildHomeRows(movies,now).map(row=>[row.title,row.movieIds]));
  assert.deepEqual(rows['Novidades'],['hercules']);
  assert.deepEqual(rows['Aventura'],['odisseia','aranha']);
  assert.deepEqual(rows['Animação'],['hercules']);
  assert.equal(rows['Família'],undefined);
  assert.equal(rows['Ficção científica'],undefined);
  assert.equal(isNewRelease({addedAt:now-8*86400e3},now),false);
});

test('recognized genres and manual locks avoid lookup',async()=>{
  const fetchImpl=()=>assert.fail('unexpected network');
  assert.equal((await classifyGenres({title:'X',genresLocked:true},{fetchImpl})).genresLocked,true);
  assert.deepEqual((await classifyGenres({title:'X',genres:['Drama']},{fetchImpl})).genres,['Drama']);
});

test('Wikidata resolves a film by year and reads its P136 labels',async()=>{
  const mock=async url=>{
    if(url.hostname==='pt.wikipedia.org')return Response.json({query:{pages:[
      {title:'F1 (filme)',description:'filme',pageprops:{wikibase_item:'Q1'}}
    ]}});
    if(url.searchParams.get('props')?.includes('claims'))return Response.json({entities:{Q1:{id:'Q1',claims:{
      P577:[{mainsnak:{datavalue:{value:{time:'+2025-01-01'}}}}],
      P136:[{mainsnak:{datavalue:{value:{id:'Q2'}}}}]
    }}}});
    return Response.json({entities:{Q2:{labels:{pt:{value:'filme de ação'}}}}});
  };
  assert.equal((await classifyGenres({title:'F1',year:'2025'},{fetchImpl:mock})).genresSource,'wikidata');
});

test('falls back to iTunes or optional TMDB without accepting homonyms',async()=>{
  const mock=async url=>Response.json(url.hostname==='itunes.apple.com'?{results:[
    {kind:'feature-movie',trackName:'Outro filme',releaseDate:'2025-01-01',primaryGenreName:'Terror'},
    {kind:'feature-movie',trackName:'F1',releaseDate:'2025-01-01',primaryGenreName:'Ação e aventura'}
  ]}:url.hostname==='api.themoviedb.org'?{genres:[{name:'Thriller'}]}:{});
  assert.deepEqual((await classifyGenres({title:'F1',year:'2025'},{fetchImpl:mock})).genres,['Ação','Aventura']);
  assert.equal((await classifyGenres({title:'X',tmdbId:123},{fetchImpl:mock,allowTmdb:true,tmdbToken:'fixture'})).genresSource,'tmdb');
  assert.equal((await classifyGenres({title:'X',overview:'Fantasia medieval'},{fetchImpl:async()=>Response.json({})})).genresStatus,'review');
});
