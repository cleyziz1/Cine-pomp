// Servidor de fixture descartável para Playwright. O bind permanece em loopback.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const directory = fs.mkdtempSync(path.join(os.tmpdir(),'cine-trailer-ci-'));
const file = path.join(directory,'catalog.json');
const movies = ['ZiDphkXCZsQ','Fs0-4NLSO2Y'].map((youtubeId,index)=>({
  id:'trailer-fixture-'+index,driveFileId:'TEST_TRAILER_DRIVE_00'+index,
  title:index?'Clube da Luta':'F1 O Filme',year:index?'1999':'2025',category:'Testes',
  poster:'/assets/poster-placeholder.svg',
  trailer:{youtubeId,status:'ok',language:'pt-BR',durationSec:149,start:5,end:35,
    checkedAt:new Date().toISOString()}
}));
fs.writeFileSync(file,JSON.stringify({folders:[],movies}));
process.env.CINE_CATALOG_FILE=file;
process.env.VERCEL='1';
process.env.TRAILER_SOURCES='none';
require('../server.js').listen(Number(process.env.TRAILER_TEST_PORT || 3390),'127.0.0.1');
