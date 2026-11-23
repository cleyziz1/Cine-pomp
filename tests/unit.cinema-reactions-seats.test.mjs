import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

test('public/app.js corrige inicialização de ensureDefaultCinemaSession, reações com rate-limit, BroadcastChannel e contrato v1 de áudio', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

  // 1. Bug raiz corrigido: ensureDefaultCinemaSession não deve abortar porque mySocketId já vem preenchido
  assert.match(appJs, /function ensureDefaultCinemaSession\(initialMedia = null\)\s*\{\s*if \(roomState \|\| hasAutoJoinedDefaultRoom\) return;/);
  assert.match(appJs, /if \(!roomState\) ensureDefaultCinemaSession\(\);/);
  assert.match(appJs, /if \(!roomState\) \{\s*ensureDefaultCinemaSession\(mediaPayload\);\s*\}/);

  // 2. Reações com anti-spam, BroadcastChannel e feedback visual .is-reacting
  assert.match(appJs, /now - lastReactionSentAt < 320/);
  assert.match(appJs, /recentReactionTimestamps\.length >= 6/);
  assert.match(appJs, /btn\.classList\.add\('is-reacting'\)/);
  assert.match(appJs, /new BroadcastChannel\(channelName\)/);

  // 3. Poltronas acessíveis (<button type="button" class="cinema-seat ...">) + persistência de assento
  assert.match(appJs, /<button type="button" class="cinema-seat/);
  assert.match(appJs, /sessionStorage\.setItem\(`cine_pompeia_seat_\$\{roomId\}`/);

  // 4. Áudio: confirmação de sidecar antes de mutar vídeo e suporte a audioSelection v1
  assert.match(appJs, /diagOrTracks\.audioSelection\.version === 1/);
  assert.match(appJs, /compatSidecarAudio\.addEventListener\('canplay', confirmSidecarReady/);
  assert.match(appJs, /compatSidecarAudio\.addEventListener\('error', restoreNativeOnSidecarFail/);
});
