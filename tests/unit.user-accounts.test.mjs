import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ACCOUNT_CHARACTERS, createAuthRateLimiter, createMemoryAccountStore, handleAccountRequest, hashPassword, verifyPassword
} from '../src/shared/user-accounts.mjs';

const call = (store, limiter, method, path, body, token = '', ip = '1.1.1.1') =>
  handleAccountRequest({ method, path, body, token, ip, store, limiter });

test('senha usa PBKDF2 com sal e confere só a senha certa', async () => {
  const a = await hashPassword('segredo1');
  const b = await hashPassword('segredo1');
  assert.notEqual(a, b);
  assert.match(a, /^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(await verifyPassword('segredo1', a), true);
  assert.equal(await verifyPassword('segredo2', a), false);
  assert.equal(await verifyPassword('segredo1', 'lixo'), false);
});

test('cadastro, login, perfil, edição e logout', async () => {
  const store = createMemoryAccountStore();
  const limiter = createAuthRateLimiter();
  const reg = await call(store, limiter, 'POST', '/api/account/register', { username: 'Carlos_Cine', password: 'abc123', displayName: 'Carlos', character: 'raposa' });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.username, 'carlos_cine');
  assert.equal(reg.body.user.avatar, '🦊');
  assert.ok(!('password_hash' in reg.body.user));

  const dup = await call(store, limiter, 'POST', '/api/account/register', { username: 'carlos_cine', password: 'abc123', character: 'pipoca' });
  assert.equal(dup.status, 409);

  const bad = await call(store, limiter, 'POST', '/api/account/login', { username: 'carlos_cine', password: 'errada' });
  assert.equal(bad.status, 401);
  const unknown = await call(store, limiter, 'POST', '/api/account/login', { username: 'ninguem', password: 'abc123' });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.error, bad.body.error);

  const login = await call(store, limiter, 'POST', '/api/account/login', { username: 'CARLOS_CINE', password: 'abc123' });
  assert.equal(login.status, 200);
  const token = login.body.token;

  const me = await call(store, limiter, 'GET', '/api/account/me', null, token);
  assert.equal(me.body.user.displayName, 'Carlos');

  const edit = await call(store, limiter, 'PATCH', '/api/account/me', { displayName: '  Carlão <b> ', character: 'polvo' }, token);
  assert.equal(edit.status, 200);
  assert.equal(edit.body.user.displayName, 'Carlão b');
  assert.equal(edit.body.user.avatar, '🐙');

  const badChar = await call(store, limiter, 'PATCH', '/api/account/me', { character: 'mickey' }, token);
  assert.equal(badChar.status, 400);

  assert.equal((await call(store, limiter, 'GET', '/api/account/me', null, 'x'.repeat(43))).status, 401);
  assert.equal((await call(store, limiter, 'GET', '/api/account/me', null, '')).status, 401);

  await call(store, limiter, 'POST', '/api/account/logout', null, token);
  assert.equal((await call(store, limiter, 'GET', '/api/account/me', null, token)).status, 401);
});

test('valida usuário, senha e personagem no cadastro', async () => {
  const store = createMemoryAccountStore();
  const limiter = createAuthRateLimiter(100);
  const base = { username: 'joana', password: 'abc123', character: 'gata' };
  assert.equal((await call(store, limiter, 'POST', '/api/account/register', { ...base, username: 'a b' })).body.code, 'invalid_username');
  assert.equal((await call(store, limiter, 'POST', '/api/account/register', { ...base, password: '123' })).body.code, 'weak_password');
  assert.equal((await call(store, limiter, 'POST', '/api/account/register', { ...base, character: '' })).body.code, 'invalid_character');
  assert.equal((await call(store, limiter, 'POST', '/api/account/register', 'texto')).status, 400);
  const ok = await call(store, limiter, 'POST', '/api/account/register', base);
  assert.equal(ok.body.user.displayName, 'joana');
});

test('limita tentativas de login erradas por IP', async () => {
  const store = createMemoryAccountStore();
  const limiter = createAuthRateLimiter(3, 60000);
  await call(store, limiter, 'POST', '/api/account/register', { username: 'beto', password: 'abc123', character: 'robo' });
  for (let i = 0; i < 3; i += 1) await call(store, limiter, 'POST', '/api/account/login', { username: 'beto', password: 'x' });
  const blocked = await call(store, limiter, 'POST', '/api/account/login', { username: 'beto', password: 'abc123' });
  assert.equal(blocked.status, 429);
  const otherIp = await call(store, limiter, 'POST', '/api/account/login', { username: 'beto', password: 'abc123' }, '', '2.2.2.2');
  assert.equal(otherIp.status, 200);
});

test('sem banco configurado responde 503 em vez de quebrar', async () => {
  const res = await handleAccountRequest({ method: 'GET', path: '/api/account/me', store: null });
  assert.equal(res.status, 503);
  assert.equal(res.body.code, 'accounts_unavailable');
});

test('personagens do frontend batem com o servidor e têm imagem', () => {
  const front = fs.readFileSync(new URL('../public/account.js', import.meta.url), 'utf8');
  for (const c of ACCOUNT_CHARACTERS) {
    assert.ok(front.includes(`{ id: '${c.id}', name: '${c.name}', emoji: '${c.emoji}' }`), c.id);
    assert.ok(fs.existsSync(new URL(`../public/assets/characters/${c.id}.svg`, import.meta.url)), c.id);
    assert.ok(c.emoji.length <= 8);
  }
});
