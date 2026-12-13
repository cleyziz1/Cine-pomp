import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/watch-together.css', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/watch-together.js', import.meta.url), 'utf8');

test('player clássico em tela cheia não mostra a segunda barra de progresso', () => {
  assert.match(css, /\.wt-classic-yt:fullscreen \.wt-timeline-row[\s\S]*?display: none !important/);
  assert.match(css, /\.wt-classic-yt:-webkit-full-screen \.wt-timeline-row/);
});

test('YouTube tem menu de qualidade próprio, fora do wt-live-only', () => {
  assert.match(html, /id="wtYtQualityWrap" class="wt-more-menu-wrap hidden"/);
  assert.doesNotMatch(html, /id="wtYtQualityWrap"[^>]*wt-live-only/);
  assert.match(html, /id="wtYtQualityBtn"/);
  assert.match(html, /id="wtYtQualityMenu"/);
});

test('qualidade do YouTube vem do tamanho do iframe (caixa escalada), padrão 1080p', () => {
  assert.match(js, /const YT_AUTO_TARGET_HEIGHT = 1080;/);
  assert.match(js, /scaleBox\.className = 'wt-yt-scale-box'/);
  assert.match(js, /box\.style\.transform = k === 1 \? 'none' : `scale\(\$\{1 \/ k\}\)`/);
  assert.match(js, /onPlaybackQualityChange:/);
  assert.match(css, /\.wt-player-mount > \.wt-yt-scale-box \{[\s\S]*?transform-origin: 0 0/);
});

test('avisa quando o YouTube fica preso em qualidade baixa salva no navegador', () => {
  assert.match(js, /function checkYtQualityStuck\(\)/);
  assert.match(js, /setInterval\(checkYtQualityStuck, 5000\)/);
  assert.match(js, /tocando \$\{active\}/);
});
