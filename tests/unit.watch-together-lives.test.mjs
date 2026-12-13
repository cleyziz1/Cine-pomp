import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseAndValidateExternalUrl,
  verifyExternalMediaEmbed
} from '../src/shared/watch-together-providers.mjs';
import { buildNormalizedRoomMedia } from '../src/shared/watch-together-engine.mjs';

const noNetwork = async () => {
  throw new Error('network disabled in test');
};

test('Twitch: canal ao vivo, VOD e clipe viram mídia incorporável sem sync de seek', async () => {
  const cases = [
    ['https://www.twitch.tv/Gaules', 'live', 'gaules'],
    ['twitch.tv/casimiro', 'live', 'casimiro'],
    ['https://m.twitch.tv/alanzoka?ref=x', 'live', 'alanzoka'],
    ['https://player.twitch.tv/?channel=loud_coringa&parent=foo.com', 'live', 'loud_coringa'],
    ['https://www.twitch.tv/videos/2134567890', 'vod', '2134567890'],
    ['https://clips.twitch.tv/FunnyClipSlug-abc123', 'clip', 'FunnyClipSlug-abc123'],
    ['https://www.twitch.tv/gaules/clip/Abc-Def_1', 'clip', 'Abc-Def_1']
  ];
  for (const [url, kind, id] of cases) {
    const parsed = parseAndValidateExternalUrl(url);
    assert.equal(parsed.ok, true, url);
    assert.equal(parsed.provider, 'twitch', url);
    assert.equal(parsed.contentType, kind, url);
    assert.equal(parsed.videoId, id, url);
    assert.equal(parsed.capabilities.sync, false, url);
    const verified = await verifyExternalMediaEmbed(parsed, noNetwork);
    assert.equal(verified.ok, true, url);
    const media = buildNormalizedRoomMedia(verified.media);
    assert.equal(media.provider, 'twitch');
    assert.equal(media.contentType, kind);
    assert.equal(media.videoId, id);
  }
  assert.equal(parseAndValidateExternalUrl('https://www.twitch.tv/gaules').capabilities.live, true);
});

test('Twitch: páginas do site e nomes inválidos são recusados', () => {
  for (const url of ['https://www.twitch.tv/directory', 'https://www.twitch.tv/', 'https://www.twitch.tv/a<b']) {
    const parsed = parseAndValidateExternalUrl(url);
    assert.equal(parsed.ok, false, url);
  }
});

test('Kick: só canais ao vivo', async () => {
  const parsed = parseAndValidateExternalUrl('https://kick.com/Casimiro');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.provider, 'kick');
  assert.equal(parsed.videoId, 'casimiro');
  assert.equal(parsed.contentType, 'live');
  const verified = await verifyExternalMediaEmbed(parsed, noNetwork);
  assert.equal(verified.ok, true);
  assert.equal(verified.media.title, 'Live de casimiro no Kick');

  assert.equal(parseAndValidateExternalUrl('https://player.kick.com/xqc').videoId, 'xqc');
  assert.equal(parseAndValidateExternalUrl('https://kick.com/casimiro/videos/abc-123').ok, false);
  assert.equal(parseAndValidateExternalUrl('https://kick.com/categories').ok, false);
});

test('YouTube Live usa capacidades de live e não sincroniza seek; vídeos normais continuam com sync', async () => {
  const live = parseAndValidateExternalUrl('https://www.youtube.com/live/jfKfPfyJRdk?t=120');
  assert.equal(live.ok, true);
  assert.equal(live.contentType, 'live');
  assert.equal(live.startSeconds, 0);
  assert.equal(live.capabilities.sync, false);
  const verified = await verifyExternalMediaEmbed(live, noNetwork);
  assert.equal(verified.media.capabilities.live, true);

  const video = parseAndValidateExternalUrl('https://www.youtube.com/watch?v=jfKfPfyJRdk');
  assert.equal(video.capabilities.sync, true);
  const verifiedVideo = await verifyExternalMediaEmbed(video, noNetwork);
  assert.equal(verifiedVideo.media.capabilities.sync, true);
});

test('CSP do Vercel libera os players oficiais da Twitch e do Kick e a rota /lives', () => {
  const cfg = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  const csp = cfg.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  const frameSrc = csp.split(';').find((d) => d.trim().startsWith('frame-src'));
  for (const host of ['https://player.twitch.tv', 'https://clips.twitch.tv', 'https://player.kick.com']) {
    assert.ok(frameSrc.includes(host), host);
  }
  assert.ok(cfg.rewrites.some((r) => r.source === '/lives' && r.destination === '/index.html'));
});

test('Aba Lives existe ao lado de "Assistir outros conteúdos"', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const wt = html.indexOf('id="navWatchTogetherBtn"');
  const lives = html.indexOf('id="navLivesBtn"');
  assert.ok(wt > 0 && lives > wt);
});

test('Tela cheia não combina :fullscreen com :-webkit-full-screen (compatibilidade Firefox) e painel Twitch fica fora do playerShell', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const css = fs.readFileSync('public/watch-together.css', 'utf8');
  const js = fs.readFileSync('public/watch-together.js', 'utf8');

  // Nunca combinar :fullscreen e :-webkit-full-screen no mesmo bloco (Firefox descarta a regra inteira)
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = cssNoComments.split('{');
  for (let i = 0; i < blocks.length - 1; i += 1) {
    const selector = blocks[i].split('}').pop() || '';
    const hasStd = /:fullscreen\b/.test(selector);
    const hasWebkit = /:-webkit-full-screen\b/.test(selector);
    assert.equal(hasStd && hasWebkit, false, `Seletor combina :fullscreen e :-webkit-full-screen: ${selector.trim()}`);
  }
  assert.ok(css.includes('.wt-player-shell.wt-is-fullscreen'), 'CSS deve suportar classe .wt-is-fullscreen sincronizada por JS');

  // #wtTwitchAccountPanel deve ficar fora de #wtPlayerShell para nunca distorcer a tela cheia
  const shellStart = html.indexOf('<div id="wtPlayerShell"');
  const panelPos = html.indexOf('<section id="wtTwitchAccountPanel"');
  const limitationPos = html.indexOf('id="wtLimitationBanner"');
  assert.ok(shellStart > 0 && panelPos > shellStart && limitationPos > panelPos);
  const betweenShellAndPanel = html.slice(shellStart, panelPos);
  const opens = (betweenShellAndPanel.match(/<div\b/g) || []).length;
  const closes = (betweenShellAndPanel.match(/<\/div>/g) || []).length;
  assert.equal(opens, closes, `#wtPlayerShell deve estar fechado antes de #wtTwitchAccountPanel (opens=${opens}, closes=${closes})`);

  // Link da Twitch aponta para a live atual (não mais /login que redireciona usuário já logado)
  assert.equal(html.includes('href="https://www.twitch.tv/login"'), false);
  assert.ok(js.includes('function twitchDirectUrl('), 'JS deve montar URL direta da live na Twitch');
  assert.ok(js.includes("playerShell.classList.toggle('wt-is-fullscreen'"), 'JS deve sincronizar classe .wt-is-fullscreen');
  assert.ok(js.includes("document.addEventListener('mozfullscreenchange'"), 'JS deve ouvir mozfullscreenchange');
});
