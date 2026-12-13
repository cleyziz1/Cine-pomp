import test from 'node:test';
import assert from 'node:assert/strict';
import { getTmdbAuthEnv, withTmdbEnv } from '../src/shared/tmdb-env.mjs';
import { resolveTmdbAuth } from '../src/shared/tmdb-catalog-engine.mjs';
import { makeTrailers } from '../src/shared/trailer-catalog.mjs';

test('nomes oficiais continuam funcionando', () => {
  assert.deepEqual(getTmdbAuthEnv({ TMDB_READ_ACCESS_TOKEN: ' eyJabc ', TMDB_API_KEY: 'k3' }),
    { TMDB_READ_ACCESS_TOKEN: 'eyJabc', TMDB_API_KEY: 'k3' });
});

test('aceita nomes alternativos do segredo na Cloudflare', () => {
  assert.equal(getTmdbAuthEnv({ TMDB_TOKEN: 'eyJx' }).TMDB_READ_ACCESS_TOKEN, 'eyJx');
  assert.equal(getTmdbAuthEnv({ TMDB_KEY: 'abc123' }).TMDB_API_KEY, 'abc123');
  assert.ok(resolveTmdbAuth(getTmdbAuthEnv({ TMDB_ACCESS_TOKEN: 'eyJy' })).hasAuth);
});

test('token v4 colado no campo da chave v3 vira token', () => {
  assert.deepEqual(getTmdbAuthEnv({ TMDB_API_KEY: 'eyJz' }), { TMDB_READ_ACCESS_TOKEN: 'eyJz', TMDB_API_KEY: '' });
});

test('sem chave, não há autenticação', () => {
  assert.equal(resolveTmdbAuth(getTmdbAuthEnv({ TMDB_TOKEN: '  ' })).hasAuth, false);
  assert.equal(resolveTmdbAuth(getTmdbAuthEnv(undefined)).hasAuth, false);
});

test('trailers do TMDB usam a chave com nome alternativo', () => {
  const finder = makeTrailers(withTmdbEnv({ TMDB_KEY: 'abc123' }), () => null);
  assert.deepEqual(finder.sources, ['tmdb_videos']);
});
