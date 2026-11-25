#!/usr/bin/env node
import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createCoverFinder, queryMovie } from '../src/shared/cover-finder.mjs';

const { values } = parseArgs({ options: {
  once: { type: 'boolean' }, prod: { type: 'boolean' }, fill: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  url: { type: 'string' }, report: { type: 'string' }
} });
const production = 'https://cine-pomp.cz-santosf.workers.dev';
const base = new URL(values.prod ? production : values.url || 'http://127.0.0.1:3000');
if (base.username || base.password || base.search || base.hash ||
    (!values.prod && !['127.0.0.1','localhost'].includes(base.hostname))) throw new Error('invalid_agent_target');
const finder = createCoverFinder(process.env, {resolveHost: async host =>
  (await lookup(host, { all: true })).map(entry => entry.address)});

async function api(path, config = {}) {
  const response = await fetch(new URL(path, base), { ...config, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('api_http_' + response.status);
  return response.json();
}

async function dryRun() {
  const catalogue = await api('/api/drive/catalog');
  const samples = [
    {title:'Clube da Luta', originalTitle:'Fight Club', year:'1999'},
    {title:'F1 O Filme', originalTitle:'F1', year:'2025'},
    {title:'Carros 2 JohnL', originalTitle:'Cars 2', year:'2011'},
    {title:'Transformers O Inicio', originalTitle:'Transformers One', year:'2024'},
    {title:'O Corcunda de Notre Dame', originalTitle:'The Hunchback of Notre Dame', year:'1996'},
    {title:'Gigantes de Aço', originalTitle:'Real Steel', year:'2011'},
    {title:'Looney Tunes O Filme', originalTitle:'The Day the Earth Blew Up A Looney Tunes Movie', year:'2024'},
    {title:'Pinóquio'}, {title:'A Odisseia', year:'2026'}
  ];
  const key = movie => queryMovie(movie).title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  for (const movie of catalogue.movies) {
    if (samples.length >= 19) break;
    const title = key(movie);
    if (title && !samples.some(sample => title === key(sample) || title.startsWith(key(sample) + ' '))) samples.push(movie);
  }
  const rows = [];
  for (let index = 0; index < samples.length; index += 2) {
    const chunk = await Promise.all(samples.slice(index,index+2).map(async movie => {
      const result = await finder.find(movie);
      return { title: movie.title, year: movie.year || null, source: result.match?.source || null,
        width: result.match?.width || null, height: result.match?.height || null, errors: result.errors };
    }));
    rows.push(...chunk);
  }
  const summary = { sources: finder.sources, total: rows.length, accepted: rows.filter(row => row.width >= 400).length, rows };
  if (values.report) await writeFile(values.report, JSON.stringify(summary, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(summary, null, 2));
}

async function runOnce() {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) throw new Error('admin_password_missing');
  const { token } = await api('/api/auth/login', {method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({password})});
  if (!token) throw new Error('admin_authentication_failed');
  const headers = {Authorization:'Bearer '+token};
  if (values.fill) {
    const before = await api('/api/admin/covers/backup', { headers });
    await mkdir('backups', { recursive: true });
    await writeFile('backups/covers-' + Date.now() + '-' + crypto.randomUUID() + '.json',
      JSON.stringify(before), { mode: 0o600, flag: 'wx' });
    const result = await api('/api/admin/covers/fill', { method: 'POST', headers });
    console.log(JSON.stringify({ result: 'queued', count: result.queued }));
    return;
  }
  const { jobs } = await api('/api/admin/covers/jobs',{headers});
  const pending = jobs.filter(job => job.eligible && (!values.prod || job.posterStatus === 'not_found'));
  if (values.prod && pending.length) {
    await mkdir('backups',{recursive:true});
    const snapshot = await api('/api/admin/covers/backup',{headers});
    await writeFile('backups/covers-'+Date.now()+'-'+crypto.randomUUID()+'.json',JSON.stringify(snapshot),{mode:0o600,flag:'wx'});
  }
  for (const job of pending) {
    const { match, errors } = await finder.find(job);
    if (!match) { console.log(JSON.stringify({id:job.id,errors}));continue; }
    const form = new FormData();
    form.append('poster',new Blob([match.bytes],{type:match.type}),'poster');
    form.append('source',match.source);
    form.append('sourceUrl',match.url);
    try {
      await api('/api/admin/movies/'+encodeURIComponent(job.id)+'/poster',{method:'POST',headers,body:form});
      console.log(JSON.stringify({id:job.id,source:match.source,result:'ok'}));
    } catch (error) {
      console.log(JSON.stringify({id:job.id,code:error.message}));
    }
  }
}

try {
  if (values['dry-run']) await dryRun();
  else {
    await runOnce();
    while (!values.once && !values.fill) {
      await delay(5*60_000);
      await runOnce();
    }
  }
} catch (error) {
  console.error(/^[a-z0-9_]+$/.test(error.message) ? error.message : 'cover_agent_failed');
  process.exitCode = 1;
}
