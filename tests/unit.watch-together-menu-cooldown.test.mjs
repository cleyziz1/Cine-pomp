// Testes unitários dedicados ao menu ⋯ (Adicionar/Trocar, Sair, Encerrar sala com confirmação inline)
// e ao cooldown de 5s entre seeks duros da correção de drift (PR #64, pendência do docs/handoff.md).
//
// public/watch-together.js é um IIFE de navegador sem exports, então estes testes recortam do
// código-fonte real os trechos relevantes (por casamento de chaves) e os executam num sandbox
// node:vm com DOM, relógio e adaptador falsos. Assim o comportamento testado é o da produção,
// sem mudar o arquivo do app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const WT_SRC = fs.readFileSync(path.join(process.cwd(), 'public', 'watch-together.js'), 'utf8');
const HTML = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');

// ---------------------------------------------------------------------------
// Utilitários de recorte do código-fonte
// ---------------------------------------------------------------------------

/** Retorna o texto de `startMarker` até a chave que fecha o primeiro `{` do trecho (inclui `;` final). */
function extractBlock(src, startMarker) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `trecho não encontrado em watch-together.js: ${startMarker}`);
  const open = src.indexOf('{', start);
  let depth = 0;
  let quote = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const end = src[i + 1] === ';' ? i + 2 : i + 1;
        return src.slice(start, end);
      }
    }
  }
  throw new Error(`chave de fechamento não encontrada para: ${startMarker}`);
}

function readNumericConst(name) {
  const m = WT_SRC.match(new RegExp(`const ${name} = ([\\d.]+);`));
  assert.ok(m, `constante ${name} não encontrada`);
  return Number(m[1]);
}

// ---------------------------------------------------------------------------
// DOM falso mínimo
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor(initial = []) {
    this.set = new Set(initial);
  }
  add(c) { this.set.add(c); }
  remove(c) { this.set.delete(c); }
  contains(c) { return this.set.has(c); }
  toggle(c, force) {
    const on = force === undefined ? !this.set.has(c) : Boolean(force);
    if (on) this.set.add(c);
    else this.set.delete(c);
    return on;
  }
}

class FakeElement {
  constructor(id, { classes = [], parent = null, text = '' } = {}) {
    this.id = id;
    this.classList = new FakeClassList(classes);
    this.attributes = {};
    this.listeners = {};
    this.parent = parent;
    this.textContent = text;
    this.disabled = false;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  contains(node) {
    for (let n = node; n; n = n.parent) if (n === this) return true;
    return false;
  }
  /** Simula um clique com propagação até o document (respeita stopPropagation). */
  click(document) {
    const event = { target: this, stopped: false, stopPropagation() { this.stopped = true; } };
    for (let n = this; n && !event.stopped; n = n.parent) {
      for (const fn of n.listeners.click || []) fn(event);
    }
    if (!event.stopped) for (const fn of document.listeners.click || []) fn(event);
    return event;
  }
}

function buildMenuDom() {
  const document = new FakeElement('document');
  const moreMenuWrap = new FakeElement('wtMoreMenuWrap', { classes: ['wt-more-menu-wrap'] });
  const moreMenuBtn = new FakeElement('wtMoreMenuBtn', { parent: moreMenuWrap });
  moreMenuBtn.setAttribute('aria-expanded', 'false');
  const moreMenuPopover = new FakeElement('wtMoreMenuPopover', { classes: ['hidden'], parent: moreMenuWrap });
  const changeVideoToggleBtn = new FakeElement('wtChangeVideoToggleBtn', { parent: moreMenuPopover });
  const closeRoomBtn = new FakeElement('wtCloseRoomBtn', { parent: moreMenuPopover, text: '⛔ Encerrar sala' });
  const closeRoomConfirmRow = new FakeElement('wtCloseRoomConfirmRow', { classes: ['hidden'], parent: moreMenuPopover });
  const closeRoomConfirmBtn = new FakeElement('wtCloseRoomConfirmBtn', { parent: closeRoomConfirmRow });
  const closeRoomCancelBtn = new FakeElement('wtCloseRoomCancelBtn', { parent: closeRoomConfirmRow });
  const changeVideoBar = new FakeElement('wtChangeVideoBar', { classes: ['hidden'] });
  const outside = new FakeElement('wtPlayerStage');
  return {
    document, moreMenuWrap, moreMenuBtn, moreMenuPopover, changeVideoToggleBtn, closeRoomBtn,
    closeRoomConfirmRow, closeRoomConfirmBtn, closeRoomCancelBtn, changeVideoBar, outside
  };
}

/**
 * Executa no sandbox o código real de: closeMoreMenu, abertura/fechamento do menu ⋯,
 * executeCloseRoom e os handlers de Encerrar/Confirmar/Cancelar.
 */
function loadMenuHarness({ isHost = true, closeResult = { ok: true }, roomId = 'room_1' } = {}) {
  const dom = buildMenuDom();
  const calls = { sendRoomCommand: [], finalize: 0, showFsHud: 0, schedule: 0, badge: [], playerError: [] };

  const closeMoreMenuSrc = extractBlock(WT_SRC, 'const closeMoreMenu = () =>');
  const menuToggleSrc = extractBlock(WT_SRC, 'if (moreMenuBtn && moreMenuPopover) {');
  const changeVideoToggleSrc = extractBlock(WT_SRC, 'if (changeVideoToggleBtn && changeVideoBar) {');
  const executeCloseRoomSrc = extractBlock(WT_SRC, 'const executeCloseRoom = async () =>');
  const closeRoomBtnSrc = extractBlock(WT_SRC, 'if (closeRoomBtn) {\n      closeRoomBtn.addEventListener(\'click\'');
  const confirmSrc = extractBlock(WT_SRC, 'if (closeRoomConfirmBtn) {');
  const cancelSrc = extractBlock(WT_SRC, 'if (closeRoomCancelBtn) {');

  const context = vm.createContext({
    document: dom.document,
    ...dom,
    changeVideoError: null,
    changeVideoInput: null,
    activeRoomId: roomId,
    roomClosedPermanently: false,
    calls,
    iAmHost: () => isHost,
    showFsHud: () => { calls.showFsHud++; },
    scheduleFsHudAutoHide: () => { calls.schedule++; },
    sendRoomCommand: async (type, payload) => {
      calls.sendRoomCommand.push({ type, payload, disabledDuringCall: dom.closeRoomBtn.disabled });
      return typeof closeResult === 'function' ? closeResult() : closeResult;
    },
    finalizeClosedRoomUi: () => { calls.finalize++; },
    setSyncBadge: (mode, text) => { calls.badge.push({ mode, text }); },
    showPlayerError: (title, detail) => { calls.playerError.push({ title, detail }); }
  });

  vm.runInContext(
    [closeMoreMenuSrc, menuToggleSrc, changeVideoToggleSrc, executeCloseRoomSrc, closeRoomBtnSrc, confirmSrc, cancelSrc,
      'globalThis.__closeMoreMenu = closeMoreMenu; globalThis.__executeCloseRoom = executeCloseRoom;'].join('\n'),
    context,
    { filename: 'watch-together.menu-slice.js' }
  );

  const isOpen = () => !dom.moreMenuPopover.classList.contains('hidden');
  const confirmVisible = () => !dom.closeRoomConfirmRow.classList.contains('hidden');
  const click = (el) => el.click(dom.document);
  const flush = () => new Promise((r) => setImmediate(r));
  return { dom, calls, context, isOpen, confirmVisible, click, flush };
}

// ---------------------------------------------------------------------------
// Menu ⋯
// ---------------------------------------------------------------------------

test('Menu ⋯: HTML agrupa Adicionar/Trocar, Sair e Encerrar (com confirmação inline) dentro do popover acessível', () => {
  const wrapStart = HTML.indexOf('<div id="wtMoreMenuWrap"');
  const wrapEnd = HTML.indexOf('<form id="wtChangeVideoBar"', wrapStart);
  assert.ok(wrapStart !== -1 && wrapEnd > wrapStart, 'bloco do menu ⋯ não encontrado em index.html');
  const wrap = HTML.slice(wrapStart, wrapEnd);
  assert.match(wrap, /id="wtMoreMenuBtn"[^>]*aria-haspopup="true"[^>]*aria-expanded="false"[^>]*aria-controls="wtMoreMenuPopover"/);
  assert.match(wrap, /id="wtMoreMenuPopover"[^>]*class="[^"]*\bhidden\b[^"]*"[^>]*role="menu"/);
  for (const id of ['wtChangeVideoToggleBtn', 'wtLeaveRoomBtn', 'wtCloseRoomBtn']) {
    assert.match(wrap, new RegExp(`id="${id}"[^>]*role="menuitem"`), `${id} deveria ser item do menu ⋯`);
  }
  assert.match(wrap, /id="wtCloseRoomBtn"[^>]*class="[^"]*\bhidden\b/, 'Encerrar sala começa oculto (só anfitrião vê)');
  assert.match(wrap, /id="wtCloseRoomConfirmRow"[^>]*class="[^"]*\bhidden\b/);
  assert.match(wrap, /id="wtCloseRoomConfirmBtn"/);
  assert.match(wrap, /id="wtCloseRoomCancelBtn"/);
});

test('Menu ⋯: clique no botão abre e fecha o popover e sincroniza aria-expanded', () => {
  const h = loadMenuHarness();
  assert.equal(h.isOpen(), false);

  const ev = h.click(h.dom.moreMenuBtn);
  assert.equal(ev.stopped, true, 'o clique no ⋯ não deve chegar ao document (senão fecharia na hora)');
  assert.equal(h.isOpen(), true);
  assert.equal(h.dom.moreMenuBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(h.calls.showFsHud, 1, 'abrir o menu mantém o HUD de tela cheia visível');

  h.click(h.dom.moreMenuBtn);
  assert.equal(h.isOpen(), false);
  assert.equal(h.dom.moreMenuBtn.getAttribute('aria-expanded'), 'false');
});

test('Menu ⋯: clique fora fecha; clique dentro do menu não fecha', () => {
  const h = loadMenuHarness();
  h.click(h.dom.moreMenuBtn);
  assert.equal(h.isOpen(), true);

  h.click(h.dom.closeRoomConfirmRow);
  assert.equal(h.isOpen(), true, 'clique dentro do wrap não fecha');

  const schedBefore = h.calls.schedule;
  h.click(h.dom.outside);
  assert.equal(h.isOpen(), false);
  assert.equal(h.dom.moreMenuBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(h.calls.schedule > schedBefore, 'fechar o menu reagenda o auto-hide do HUD');
});

test('Menu ⋯: reabrir o menu sempre esconde a confirmação de encerrar pendente', () => {
  const h = loadMenuHarness();
  h.click(h.dom.moreMenuBtn);
  h.click(h.dom.closeRoomBtn);
  assert.equal(h.confirmVisible(), true);

  h.click(h.dom.moreMenuBtn); // fecha
  h.click(h.dom.moreMenuBtn); // reabre
  assert.equal(h.isOpen(), true);
  assert.equal(h.confirmVisible(), false);

  h.click(h.dom.closeRoomBtn);
  h.click(h.dom.outside);
  assert.equal(h.confirmVisible(), false, 'fechar por clique fora também descarta a confirmação');
});

test('Menu ⋯: Adicionar/Trocar fecha o menu e abre a barra de troca de vídeo', () => {
  const h = loadMenuHarness();
  h.click(h.dom.moreMenuBtn);
  h.click(h.dom.changeVideoToggleBtn);
  assert.equal(h.isOpen(), false);
  assert.equal(h.dom.changeVideoBar.classList.contains('hidden'), false);
});

test('Menu ⋯: Encerrar sala pede confirmação inline e não envia close_room no primeiro clique', async () => {
  const h = loadMenuHarness();
  h.click(h.dom.moreMenuBtn);
  const ev = h.click(h.dom.closeRoomBtn);
  await h.flush();
  assert.equal(ev.stopped, true);
  assert.equal(h.confirmVisible(), true);
  assert.equal(h.isOpen(), true);
  assert.deepEqual(h.calls.sendRoomCommand, []);
});

test('Menu ⋯: Cancelar esconde a confirmação sem encerrar e sem fechar o menu', async () => {
  const h = loadMenuHarness();
  h.click(h.dom.moreMenuBtn);
  h.click(h.dom.closeRoomBtn);
  h.click(h.dom.closeRoomCancelBtn);
  await h.flush();
  assert.equal(h.confirmVisible(), false);
  assert.equal(h.isOpen(), true);
  assert.deepEqual(h.calls.sendRoomCommand, []);
  assert.equal(h.calls.finalize, 0);
});

test('Menu ⋯: Confirmar envia close_room uma vez, fecha o menu e finaliza a UI da sala', async () => {
  const h = loadMenuHarness();
  h.click(h.dom.moreMenuBtn);
  h.click(h.dom.closeRoomBtn);
  h.click(h.dom.closeRoomConfirmBtn);
  await h.flush();

  assert.equal(h.calls.sendRoomCommand.length, 1);
  assert.equal(h.calls.sendRoomCommand[0].type, 'close_room');
  assert.equal(h.calls.sendRoomCommand[0].disabledDuringCall, true, 'botão fica desabilitado durante a requisição');
  assert.equal(h.calls.finalize, 1);
  assert.equal(h.isOpen(), false);
  assert.equal(h.confirmVisible(), false);
  assert.equal(h.dom.closeRoomBtn.disabled, false, 'botão é reabilitado no finally');
  assert.equal(h.dom.closeRoomBtn.textContent, '⛔ Encerrar sala');
});

test('Menu ⋯: resposta { closed: true } também conta como sala encerrada', async () => {
  const h = loadMenuHarness({ closeResult: { closed: true } });
  await h.context.__executeCloseRoom();
  assert.equal(h.calls.finalize, 1);
  assert.deepEqual(h.calls.playerError, []);
});

test('Menu ⋯: falha do servidor ao encerrar mostra erro e não finaliza a sala', async () => {
  const h = loadMenuHarness({ closeResult: { ok: false, error: 'room_locked' } });
  h.click(h.dom.moreMenuBtn);
  h.click(h.dom.closeRoomBtn);
  h.click(h.dom.closeRoomConfirmBtn);
  await h.flush();

  assert.equal(h.calls.finalize, 0);
  assert.deepEqual(h.calls.badge, [{ mode: 'error', text: 'room_locked' }]);
  assert.equal(h.calls.playerError.length, 1);
  assert.equal(h.calls.playerError[0].title, 'Não foi possível encerrar a sala no servidor');
  assert.equal(h.dom.closeRoomBtn.disabled, false);
});

test('Menu ⋯: convidado (não anfitrião) não consegue abrir a confirmação nem encerrar', async () => {
  const h = loadMenuHarness({ isHost: false });
  h.click(h.dom.moreMenuBtn);
  h.click(h.dom.closeRoomBtn);
  assert.equal(h.confirmVisible(), false);
  await h.context.__executeCloseRoom();
  assert.deepEqual(h.calls.sendRoomCommand, []);
});

test('Menu ⋯: sala já encerrada ou sem id não reenvia close_room', async () => {
  const closed = loadMenuHarness();
  closed.context.roomClosedPermanently = true;
  await closed.context.__executeCloseRoom();
  assert.deepEqual(closed.calls.sendRoomCommand, []);

  const noRoom = loadMenuHarness({ roomId: null });
  await noRoom.context.__executeCloseRoom();
  assert.deepEqual(noRoom.calls.sendRoomCommand, []);
});

// ---------------------------------------------------------------------------
// Cooldown de 5s entre seeks duros
// ---------------------------------------------------------------------------

const HARD_SEEK_COOLDOWN_MS = readNumericConst('HARD_SEEK_COOLDOWN_MS');
const SYNC_HARD_SEEK_SEC = readNumericConst('SYNC_HARD_SEEK_SEC');

/**
 * Executa o loop de drift real (startSyncLoops + pickSmoothCorrectionRate) com relógio controlado.
 * Retorna `tick(actualSec, { atMs })`, que roda uma iteração do intervalo de correção de drift.
 */
function loadDriftHarness({ rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2], hasSetRate = true, expectedSec = 100 } = {}) {
  // Todas as constantes numéricas de topo (SYNC_*, *_MS...), para o loop real enxergar as que usar.
  const constsSrc = [...WT_SRC.matchAll(/^  const ([A-Z][A-Z0-9_]+) = ([\d.]+);/gm)]
    .map(([, name, value]) => `const ${name} = ${value};`)
    .join('\n');
  const startSyncLoopsSrc = extractBlock(WT_SRC, 'function startSyncLoops() {');
  const pickRateSrc = extractBlock(WT_SRC, 'function pickSmoothCorrectionRate(');
  const resetRateSrc = extractBlock(WT_SRC, 'function resetPlaybackRateToBase() {');
  const fineRateSrc = WT_SRC.includes('function supportsFineRateCorrection()')
    ? extractBlock(WT_SRC, 'function supportsFineRateCorrection() {')
    : '';

  const log = [];
  let nowMs = 1_000_000;
  let playbackState = 'playing';
  let currentRate = 1;
  let actual = expectedSec;
  const adapter = {
    ready: true,
    capabilities: { sync: true },
    getPlaybackState: () => playbackState,
    getCurrentTime: () => actual,
    isPlayingAdHeuristic: () => false,
    getAvailablePlaybackRates: () => rates,
    getPlaybackRate: () => currentRate,
    seek: (sec) => { log.push({ op: 'seek', sec, at: nowMs }); actual = sec; },
    play: () => { log.push({ op: 'play', at: nowMs }); playbackState = 'playing'; }
  };
  if (hasSetRate) adapter.setPlaybackRate = (r) => { log.push({ op: 'rate', rate: r, at: nowMs }); currentRate = r; };

  const intervals = [];
  const FakeDate = class extends Date {
    static now() { return nowMs; }
  };
  const context = vm.createContext({
    Date: FakeDate,
    Math,
    Number,
    adapter,
    roomState: { closed: false, playback: { status: 'playing', playbackRate: 1 } },
    roomClosedPermanently: false,
    sessionState: 'PLAYING',
    pendingLocalPauseUntil: 0,
    enforcePausedUntil: 0,
    nativeSeekPendingUntil: 0,
    isSeekingSlider: false,
    remoteGuardUntil: 0,
    driftTimer: null,
    uiTickTimer: null,
    hostSyncTimer: null,
    clockRecalTimer: null,
    heartbeatTimer: null,
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
    isUnderRemoteGuard: () => false,
    observeYouTubeSeek: () => false,
    setRemoteGuard: (ms) => { log.push({ op: 'guard', ms, at: nowMs }); },
    computeServerExpectedSec: () => expectedSec,
    updateRealSyncIndicator: () => {},
    updateDebugSnapshot: () => {}
  });

  vm.runInContext(
    [
      constsSrc,
      'let lastHardSeekAt = 0;',
      'let isNudgingPlaybackRate = false;',
      resetRateSrc,
      fineRateSrc,
      pickRateSrc,
      startSyncLoopsSrc,
      'startSyncLoops();',
      'globalThis.__getLastHardSeekAt = () => lastHardSeekAt;',
      'globalThis.__isNudging = () => isNudgingPlaybackRate;'
    ].join('\n'),
    context,
    { filename: 'watch-together.drift-slice.js' }
  );
  const driftTick = intervals[0];
  assert.equal(typeof driftTick, 'function', 'startSyncLoops deveria registrar o intervalo de drift primeiro');

  return {
    log,
    context,
    expectedSec,
    tick(actualSec, { atMs } = {}) {
      if (atMs !== undefined) nowMs = atMs;
      actual = actualSec;
      log.length = 0;
      driftTick();
      return log.slice();
    },
    now: () => nowMs,
    setPlaybackState: (s) => { playbackState = s; },
    get rate() { return currentRate; }
  };
}

test('Cooldown: parâmetros do handoff (hard seek > 2,0s, cooldown 5000ms) batem com o código', () => {
  assert.equal(HARD_SEEK_COOLDOWN_MS, 5000);
  assert.equal(SYNC_HARD_SEEK_SEC, 2.0);
});

test('Cooldown: drift > 2s faz seek duro para o tempo esperado e aplica remoteGuard', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  const ops = h.tick(h.expectedSec + 3);
  const seeks = ops.filter((o) => o.op === 'seek');
  assert.equal(seeks.length, 1);
  assert.equal(seeks[0].sec, h.expectedSec);
  assert.ok(ops.some((o) => o.op === 'guard' && o.ms === 1200));
  assert.equal(h.context.__getLastHardSeekAt(), t0);
});

test('Cooldown: drift exatamente em 2,0s não dispara seek duro (limiar é estritamente maior)', () => {
  const h = loadDriftHarness();
  const ops = h.tick(h.expectedSec + SYNC_HARD_SEEK_SEC);
  assert.equal(ops.filter((o) => o.op === 'seek').length, 0);
});

test('Cooldown: segundo drift > 2s dentro de 5s não faz novo seek, só ajusta a velocidade', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  h.tick(h.expectedSec - 3); // atrasado 3s -> seek duro
  for (const dt of [400, 2000, HARD_SEEK_COOLDOWN_MS - 1]) {
    const ops = h.tick(h.expectedSec - 3, { atMs: t0 + dt });
    assert.equal(ops.filter((o) => o.op === 'seek').length, 0, `não deveria haver seek em +${dt}ms`);
    const rateOps = ops.filter((o) => o.op === 'rate');
    assert.equal(rateOps.length, 1, `deveria ajustar velocidade em +${dt}ms`);
    assert.ok(rateOps[0].rate > 1, 'atrasado -> acelera');
    assert.equal(h.context.__isNudging(), true);
    assert.equal(h.context.__getLastHardSeekAt(), t0, 'cooldown não é renovado por ticks bloqueados');
  }
});

test('Cooldown: adiantado dentro do cooldown desacelera em vez de fazer seek', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  h.tick(h.expectedSec + 4);
  const ops = h.tick(h.expectedSec + 4, { atMs: t0 + 1000 });
  assert.equal(ops.filter((o) => o.op === 'seek').length, 0);
  const rateOps = ops.filter((o) => o.op === 'rate');
  assert.equal(rateOps.length, 1);
  assert.ok(rateOps[0].rate < 1, 'adiantado -> desacelera');
});

test('Cooldown: após exatamente 5000ms um novo seek duro é permitido e reinicia o cooldown', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  h.tick(h.expectedSec + 3);
  const ops = h.tick(h.expectedSec + 3, { atMs: t0 + HARD_SEEK_COOLDOWN_MS });
  assert.equal(ops.filter((o) => o.op === 'seek').length, 1);
  assert.equal(h.context.__getLastHardSeekAt(), t0 + HARD_SEEK_COOLDOWN_MS);

  const blocked = h.tick(h.expectedSec + 3, { atMs: t0 + HARD_SEEK_COOLDOWN_MS + 100 });
  assert.equal(blocked.filter((o) => o.op === 'seek').length, 0, 'novo ciclo de cooldown começa no último seek');
});

test('Cooldown: drift persistente gera no máximo 1 seek a cada 5s (sem loop de buffering)', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  let seeks = 0;
  // 20s de ticks a cada 400ms (DRIFT_CHECK_INTERVAL_MS), sempre 3s atrasado
  for (let t = 0; t <= 20000; t += 400) {
    seeks += h.tick(h.expectedSec - 3, { atMs: t0 + t }).filter((o) => o.op === 'seek').length;
  }
  // seeks em 0, 5200 (primeiro múltiplo de 400 >= 5000), 10400, 15600 => 4
  assert.equal(seeks, 4);
});

test('Cooldown: seek duro reseta a velocidade para a base antes de saltar', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  h.tick(h.expectedSec - 3);
  h.tick(h.expectedSec - 3, { atMs: t0 + 1000 }); // nudge acelera
  assert.ok(h.rate > 1);
  const ops = h.tick(h.expectedSec - 3, { atMs: t0 + HARD_SEEK_COOLDOWN_MS });
  const rateIdx = ops.findIndex((o) => o.op === 'rate' && o.rate === 1);
  const seekIdx = ops.findIndex((o) => o.op === 'seek');
  assert.ok(rateIdx !== -1 && seekIdx !== -1 && rateIdx < seekIdx, 'reset de rate antes do seek');
  assert.equal(h.context.__isNudging(), false);
});

test('Cooldown: player sem setPlaybackRate fica parado no cooldown (nem seek nem rate)', () => {
  const h = loadDriftHarness({ hasSetRate: false });
  const t0 = h.now();
  assert.equal(h.tick(h.expectedSec + 3).filter((o) => o.op === 'seek').length, 1);
  const ops = h.tick(h.expectedSec + 3, { atMs: t0 + 1000 });
  assert.deepEqual(ops, []);
});

test('Cooldown: drift durante buffering é ignorado e não consome o cooldown', () => {
  const h = loadDriftHarness();
  const t0 = h.now();
  h.setPlaybackState('buffering');
  assert.deepEqual(h.tick(h.expectedSec + 5), []);
  assert.equal(h.context.__getLastHardSeekAt(), 0);
  h.setPlaybackState('playing');
  const ops = h.tick(h.expectedSec + 5, { atMs: t0 + 400 });
  assert.equal(ops.filter((o) => o.op === 'seek').length, 1);
});
