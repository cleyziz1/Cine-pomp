#!/usr/bin/env node
import { readFile,writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createTrailerFinder,normalizeTrailerText } from '../src/shared/trailer-finder.mjs';
import { quotaRecord } from '../src/shared/trailer-catalog.mjs';
const {values}=parseArgs({options:{catalog:{type:'string'},report:{type:'string'}}});
const current=values.catalog ? JSON.parse(await readFile(values.catalog,'utf8')) :
  await (await fetch('https://cine-pomp.cz-santosf.workers.dev/api/drive/catalog',{signal:AbortSignal.timeout(8000)})).json();
const samples=[
  {title:'Clube da Luta',originalTitle:'Fight Club',year:'1999'},
  {title:'F1 O Filme',originalTitle:'F1',year:'2025'},
  {title:'Carros 2',originalTitle:'Cars 2',year:'2011'},
  {title:'Transformers O Início',originalTitle:'Transformers One',year:'2024'},
  {title:'Gigantes de Aço',originalTitle:'Real Steel',year:'2011'},
  {title:'Looney Tunes O Filme',originalTitle:'The Day the Earth Blew Up',year:'2024'},
  {title:'Pinóquio'}, {title:'A Odisseia',originalTitle:'The Odyssey',year:'2026'},
  {title:'O Corcunda de Notre Dame',originalTitle:'The Hunchback of Notre Dame',year:'1996'}
];
for(const movie of current.movies){
  if(samples.length>=19)break;
  const title=normalizeTrailerText(movie.title);
  if(title && !samples.some(sample=>title===normalizeTrailerText(sample.title)||title.startsWith(normalizeTrailerText(sample.title)+' ')))samples.push(movie);
}
let quota;
const finder=createTrailerFinder(process.env,{charge:async(kind,when)=>{
  const next=quotaRecord(quota,when,kind);
  if(next)quota=next;
  return Boolean(next);
},exhaust:async when=>{quota=quotaRecord(quota,when,'pause');}});
const rows=[];
for(const movie of samples){
  const result=await finder.find(movie);
  rows.push({movieTitle:movie.title,...(result.trailer || {}),errors:result.errors});
}
const report={sources:finder.sources,verified:rows.filter(row=>row.youtubeId).length,total:rows.length,rows};
if(values.report)await writeFile(values.report,JSON.stringify(report,null,2),{flag:'wx'});
console.log(JSON.stringify(report,null,2));
