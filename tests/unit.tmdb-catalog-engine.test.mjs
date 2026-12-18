import test from 'node:test';
import assert from 'node:assert/strict';

import { parseMovieFilename } from '../src/shared/media-utils.mjs';
import {
  IDENTIFICATION_STATUS,
  buildSearchQueries,
  scoreTmdbCandidate,
  selectBestPosterAndBackdrop,
  identifyMovieWithTmdb,
  applyIdentificationResultToMovie,
  applyManualSelectionToMovie,
  analyzeCatalogIdentification,
  createIdentificationBatchManager,
  runBatchIdentificationJob,
  resolveTmdbAuth,
  diagnoseTmdbConnection,
  isFallbackOrMissingPoster,
  verifyImageUrlAccessible
} from '../src/shared/tmdb-catalog-engine.mjs';

function makeTmdbMockFetch(fixtures) {
  const calls = [];
  const fetchImpl = async (urlStr, opts = {}) => {
    calls.push({ url: String(urlStr), method: (opts && opts.method) || 'GET' });
    const u = new URL(String(urlStr));

    if (fixtures.onRequest) {
      const custom = await fixtures.onRequest(u, calls.length, opts);
      if (custom) return custom;
    }

    if (u.pathname.endsWith('/search/movie')) {
      const q = (u.searchParams.get('query') || '').toLowerCase();
      const y = u.searchParams.get('year') || '';
      const hits = (fixtures.searchMovie && fixtures.searchMovie(q, y)) || [];
      return new Response(JSON.stringify({ results: hits }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const movieDetMatch = u.pathname.match(/\/3\/movie\/(\d+)$/);
    if (movieDetMatch) {
      const id = Number(movieDetMatch[1]);
      const det = fixtures.details && fixtures.details[id];
      if (!det) return new Response(JSON.stringify({ status_message: 'Not found' }), { status: 404 });
      return new Response(JSON.stringify(det), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('Busca automática recupera a capa de 1917 sem confundir título, ano e grupo', async () => {
  const movie = { id: 'drive_test', title: '1917 -LAPUMiA', year: '2019',
    fileName: '1917.2019.720p.BluRay.6CH.x264.DUBLADO-LAPUMiA.mp4',
    posterSource: 'ffmpeg_frame_fallback', identificationStatus: 'pending' };
  assert.deepEqual(parseMovieFilename(movie.fileName), { title: '1917', year: '2019' });
  assert.deepEqual(buildSearchQueries(movie).queries, ['1917']);
  assert.equal(parseMovieFilename('Outro.2022.1080p-GRUPO.mkv').title, 'Outro');
  assert.equal(parseMovieFilename('Homem-Aranha.2002.mp4').title, 'Homem-Aranha');
  const film = { id: 530915, title: '1917', release_date: '2019-12-25', poster_path: '/1917.jpg' };
  const fetchImpl = makeTmdbMockFetch({
    searchMovie: q => q === '1917' ? [film] : [],
    details: { [film.id]: film }
  });
  let updates;
  await runBatchIdentificationJob(createIdentificationBatchManager(),
    () => [movie, { ...movie, id: 'locked', posterLocked: true }],
    map => { updates = map; }, { tmdbKey: 'mock', fetchImpl });
  assert.equal(updates.size, 1);
  const updated = updates.get(movie.id);
  assert.equal(updated.tmdbId, film.id);
  assert.equal(updated.title, '1917');
  assert.match(updated.poster, /1917.jpg$/);
  assert.equal(updated.needsReview, false);
});

test('1-6. Normalização inteligente de nomes técnicos, acentos, com/sem ano', () => {
  const f1 = parseMovieFilename('Robo.Selvagem.2024.1080p.BluRay.mkv');
  assert.equal(f1.year, '2024');
  assert.equal(f1.title, 'Robo Selvagem');

  const f2 = parseMovieFilename('Interestelar.2014.2160p.WEB-DL.mp4');
  assert.equal(f2.year, '2014');
  assert.equal(f2.title, 'Interestelar');

  const f3 = parseMovieFilename('Avatar.The.Way.of.Water.2022.DUAL.mkv');
  assert.equal(f3.year, '2022');
  assert.equal(f3.title, 'Avatar The Way of Water');

  const f4 = parseMovieFilename('Gigantes de Aço (2011) BluRay.1080p.5.1.x264.WWW.BLUDV.COM.mkv');
  assert.equal(f4.year, '2011');
  assert.equal(f4.title, 'Gigantes de Aço');

  const f5 = parseMovieFilename('Bird Box.mp4');
  assert.equal(f5.year, '');
  assert.equal(f5.title, 'Bird Box');

  const queries = buildSearchQueries({
    title: 'Super Mario Galaxy - O Filme',
    fileName: 'Super Mario Galaxy - O Filme 2026 WEB-DL 1080p FULL HD x264 DUAL 5.1.mkv'
  });
  assert.equal(queries.year, '2026');
  assert.ok(queries.queries.includes('Super Mario Galaxy - O Filme'));
  assert.ok(queries.queries.includes('Super Mario Galaxy'));
});

test('7-8. Filmes homônimos de anos diferentes e remakes escolhem o ano exato', () => {
  const dune1984 = {
    id: 841,
    media_type: 'movie',
    title: 'Duna',
    original_title: 'Dune',
    release_date: '1984-12-14',
    runtime: 137,
    popularity: 40,
    vote_count: 3000
  };
  const dune2021 = {
    id: 438631,
    media_type: 'movie',
    title: 'Duna',
    original_title: 'Dune',
    release_date: '2021-09-15',
    runtime: 155,
    popularity: 180,
    vote_count: 10000
  };

  const s1984 = scoreTmdbCandidate({ primaryTitle: 'Duna', year: '1984', runtimeMinutes: 137 }, dune1984);
  const s2021For1984 = scoreTmdbCandidate({ primaryTitle: 'Duna', year: '1984', runtimeMinutes: 137 }, dune2021);
  assert.ok(s1984.confidence > s2021For1984.confidence + 0.2);

  const s2021 = scoreTmdbCandidate({ primaryTitle: 'Duna', year: '2021' }, dune2021);
  const s1984For2021 = scoreTmdbCandidate({ primaryTitle: 'Duna', year: '2021' }, dune1984);
  assert.ok(s2021.confidence > s1984For2021.confidence + 0.2);
});

test('2 & 17. Seleção prioritária de capa pt-BR e fallback oficial quando ausente', () => {
  const detPt = {
    poster_path: '/default.jpg',
    backdrop_path: '/bg.jpg',
    images: {
      posters: [
        { iso_639_1: 'en', file_path: '/en.jpg', vote_average: 8 },
        { iso_639_1: 'pt', file_path: '/pt_br.jpg', vote_average: 6 }
      ],
      backdrops: [{ iso_639_1: null, file_path: '/clean_bg.jpg', vote_average: 7 }]
    }
  };
  const bestPt = selectBestPosterAndBackdrop(detPt);
  assert.equal(bestPt.posterLang, 'pt-BR');
  assert.ok(bestPt.poster.endsWith('/pt_br.jpg'));
  assert.ok(bestPt.backdrop.endsWith('/clean_bg.jpg'));

  const detEnFallback = {
    poster_path: null,
    backdrop_path: '/bg2.jpg',
    images: {
      posters: [{ iso_639_1: 'en', file_path: '/en_only.jpg', vote_average: 7 }],
      backdrops: []
    }
  };
  const bestEn = selectBestPosterAndBackdrop(detEnFallback);
  assert.equal(bestEn.posterLang, 'en');
  assert.ok(bestEn.poster.endsWith('/en_only.jpg'));
});

test('10. Correspondência duvidosa (ambígua) não associa capa aleatória', async () => {
  const fetchImpl = makeTmdbMockFetch({
    searchMovie: () => [
      { id: 101, title: 'Eclipse', release_date: '2010-06-30', poster_path: '/a.jpg' },
      { id: 102, title: 'Eclipse', release_date: '2010-08-12', poster_path: '/b.jpg' }
    ],
    details: {
      101: { id: 101, title: 'Eclipse', original_title: 'Eclipse', release_date: '2010-06-30', poster_path: '/a.jpg', popularity: 25, vote_count: 200 },
      102: { id: 102, title: 'Eclipse', original_title: 'Eclipse', release_date: '2010-08-12', poster_path: '/b.jpg', popularity: 24, vote_count: 190 }
    }
  });

  const originalPoster = '/media_cache/abc/poster_fallback.jpg';
  const movie = { id: 'drive_abc', title: 'Eclipse', year: '2010', poster: originalPoster, posterSource: 'ffmpeg_frame_fallback' };
  const result = await identifyMovieWithTmdb(movie, { tmdbKey: 'test_key', fetchImpl });
  assert.equal(result.status, IDENTIFICATION_STATUS.AMBIGUOUS);
  assert.equal(result.match, null);
  assert.equal(result.candidates.length, 2);

  const updated = applyIdentificationResultToMovie(movie, result);
  assert.equal(updated.poster, originalPoster);
  assert.equal(updated.identificationStatus, IDENTIFICATION_STATUS.AMBIGUOUS);
  assert.equal(updated.matchCandidates.length, 2);
});

test('11 & 19. Preservação de capa personalizada / manualOverride e edição manual', async () => {
  const movie = {
    id: 'drive_manual',
    title: 'Meu Filme Custom',
    poster: 'https://cdn.example.com/custom.jpg'
  };
  const manuallySelected = applyManualSelectionToMovie(movie, {
    tmdbId: 555,
    title: 'Meu Filme Oficial',
    poster: 'https://image.tmdb.org/t/p/w500/official.jpg',
    backdrop: 'https://image.tmdb.org/t/p/original/bg.jpg'
  });
  assert.equal(manuallySelected.manualOverride, true);
  assert.equal(manuallySelected.posterLocked, true);
  assert.equal(manuallySelected.identificationStatus, IDENTIFICATION_STATUS.MANUAL_LOCKED);

  const recheck = await identifyMovieWithTmdb(manuallySelected, { tmdbKey: 'test_key' });
  assert.equal(recheck.skipped, true);
  assert.equal(recheck.status, IDENTIFICATION_STATUS.MANUAL_LOCKED);
});

test('14. Falha temporária da API (HTTP 429) faz retry com backoff e conclui com sucesso', async () => {
  let attempt = 0;
  const fetchImpl = makeTmdbMockFetch({
    onRequest: async () => {
      attempt++;
      if (attempt === 1) {
        return new Response('Rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return null;
    },
    searchMovie: () => [{ id: 157336, title: 'Interestelar', release_date: '2014-11-05', poster_path: '/interstellar.jpg' }],
    details: {
      157336: {
        id: 157336,
        title: 'Interestelar',
        original_title: 'Interstellar',
        release_date: '2014-11-05',
        runtime: 169,
        genres: [{ id: 878, name: 'Ficção científica' }],
        original_language: 'en',
        vote_average: 8.4,
        poster_path: '/interstellar.jpg',
        backdrop_path: '/interstellar_bg.jpg',
        overview: 'Uma equipe de exploradores viaja através de um buraco de minhoca.',
        popularity: 150,
        vote_count: 32000
      }
    }
  });

  const movie = {
    id: 'drive_inter',
    title: 'Interestelar',
    fileName: 'Interestelar.2014.2160p.WEB-DL.mp4',
    poster: '/media_cache/drive_inter/poster_fallback.jpg',
    posterSource: 'ffmpeg_frame_fallback'
  };
  const result = await identifyMovieWithTmdb(movie, { tmdbKey: 'test_key', fetchImpl });
  assert.equal(result.status, IDENTIFICATION_STATUS.AUTO_MATCHED);
  assert.equal(result.match.tmdbId, 157336);
  assert.equal(result.match.runtimeMinutes, 169);
  assert.ok(attempt >= 2);
});

test('9, 12, 13, 15, 16, 18. Lote de 20 filmes, deduplicação, verificação de imagem quebrada e resumo', async () => {
  const movies = Array.from({ length: 20 }, (_, i) => ({
    id: `drive_batch_${i}`,
    title: `Filme Teste ${i}`,
    year: '2024',
    fileName: `Filme.Teste.${i}.2024.1080p.WEB-DL.mkv`,
    poster: i === 0 ? 'https://broken.invalid/404.jpg' : `/media_cache/batch_${i}/poster_fallback.jpg`,
    posterSource: i === 0 ? 'tmdb_api' : 'ffmpeg_frame_fallback'
  }));

  const fetchImpl = makeTmdbMockFetch({
    onRequest: async (u, _c, opts) => {
      if (u.hostname === 'broken.invalid' && opts.method === 'HEAD') {
        return new Response('', { status: 404 });
      }
      return null;
    },
    searchMovie: (q) => {
      const numMatch = q.match(/(\d+)/);
      const num = numMatch ? Number(numMatch[1]) : 0;
      const id = 5000 + num;
      return [{ id, title: `Filme Teste ${num}`, release_date: '2024-05-01', poster_path: `/p${num}.jpg` }];
    },
    details: Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [
        5000 + i,
        {
          id: 5000 + i,
          title: `Filme Teste ${i}`,
          original_title: `Test Movie ${i}`,
          release_date: '2024-05-01',
          runtime: 105,
          genres: [{ id: 28, name: 'Ação' }],
          original_language: 'en',
          poster_path: `/p${i}.jpg`,
          backdrop_path: `/b${i}.jpg`,
          overview: `Sinopse oficial ${i}`,
          popularity: 50,
          vote_count: 500
        }
      ])
    )
  });

  assert.equal(isFallbackOrMissingPoster(movies[1]), true);
  assert.equal(await verifyImageUrlAccessible('https://broken.invalid/404.jpg', fetchImpl), false);

  const mgr = createIdentificationBatchManager();
  let current = movies;
  const runPromise = runBatchIdentificationJob(
    mgr,
    () => current,
    async (updatedMap) => {
      current = current.map((m) => updatedMap.get(m.id) || m);
    },
    { tmdbKey: 'test_key', fetchImpl, checkBrokenImages: true, concurrency: 3 }
  );

  // Tenta disparar duplicado enquanto em execução
  const dup = await runBatchIdentificationJob(mgr, () => current, async () => {}, { tmdbKey: 'test_key' });
  assert.ok(dup.deduplicated || dup.alreadyRunning);

  const finished = await runPromise;
  assert.equal(finished.job.status, 'completed');
  assert.equal(finished.job.processed, 20);
  assert.equal(finished.job.autoMatched, 20);

  const summary = analyzeCatalogIdentification(current, { history: mgr.history });
  assert.equal(summary.total, 20);
  assert.equal(summary.autoMatched, 20);
  assert.equal(summary.missingCover, 0);
  assert.equal(summary.history.length, 1);
});

test('21. resolveTmdbAuth prioriza TMDB_READ_ACCESS_TOKEN sem misturar api_key e diagnoseTmdbConnection valida /configuration e The Wild Robot', async () => {
  const authBoth = resolveTmdbAuth({
    TMDB_READ_ACCESS_TOKEN: 'eyJhbGciOiJIUzI1NiJ9.dummy.sig',
    TMDB_API_KEY: 'invalid_old_key_should_not_be_used'
  });
  assert.equal(authBoth.mode, 'read_access_token');
  assert.equal(authBoth.apiKeyParam, null);
  assert.equal(authBoth.headers.Authorization, 'Bearer eyJhbGciOiJIUzI1NiJ9.dummy.sig');
  assert.equal(authBoth.headers.Accept, 'application/json');

  const seenRequests = [];
  const mockFetch = async (urlStr, opts = {}) => {
    seenRequests.push({ url: String(urlStr), headers: opts.headers || {} });
    const u = new URL(String(urlStr));
    assert.equal(u.searchParams.get('api_key'), null);
    assert.equal(opts.headers.Authorization, 'Bearer eyJhbGciOiJIUzI1NiJ9.dummy.sig');

    if (u.pathname.endsWith('/configuration')) {
      return new Response(JSON.stringify({ images: { secure_base_url: 'https://image.tmdb.org/t/p/' } }), { status: 200 });
    }
    if (u.pathname.endsWith('/search/movie')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 1184918,
              title: 'Robô Selvagem',
              original_title: 'The Wild Robot',
              release_date: '2024-09-12',
              poster_path: '/gAHNIZKG8fmK7njOTpMmLKJXiag.jpg',
              backdrop_path: '/1pmXyN3sKeYoUhu5VBZiDU4BX21.jpg'
            }
          ]
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const diag = await diagnoseTmdbConnection(
    { TMDB_READ_ACCESS_TOKEN: 'eyJhbGciOiJIUzI1NiJ9.dummy.sig', TMDB_API_KEY: 'ignored' },
    { fetchImpl: mockFetch }
  );
  assert.equal(diag.ok, true);
  assert.equal(diag.authMode, 'read_access_token');
  assert.equal(diag.configuration.secureBaseUrl, 'https://image.tmdb.org/t/p/');
  assert.equal(diag.searchTest.match.tmdbId, 1184918);
  assert.equal(diag.searchTest.match.title, 'Robô Selvagem');
  assert.equal(diag.searchTest.match.year, '2024');
  assert.equal(seenRequests.length, 2);
});
