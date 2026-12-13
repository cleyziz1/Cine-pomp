#!/usr/bin/env node
/**
 * CINE POMPEIA — VERIFICAÇÃO PÓS-DEPLOY E ALINHAMENTO DE CONTRATO (LOCALHOST / VERCEL / CLOUDFLARE)
 * Detecta divergência de versão entre front-end e back-end, respostas 404 vazias/HTML em /api/*,
 * ausência do Portal de Entrada ou falha na criação/sincronização real de salas.
 *
 * Uso:
 *   node scripts/verify-deploy-sync.mjs --target http://localhost:3000
 *   node scripts/verify-deploy-sync.mjs --target https://cine-pomp.cz-santosf.workers.dev
 *   node scripts/verify-deploy-sync.mjs --target https://cine-pomp.vercel.app
 */

const args = process.argv.slice(2);
const targetIdx = args.indexOf('--target');
const targetArg = targetIdx !== -1 && args[targetIdx + 1] ? args[targetIdx + 1] : '';
const strictMode = args.includes('--strict');
const readOnly = args.includes('--read-only');

const defaultTargets = targetArg
  ? [{ name: 'Target', baseUrl: targetArg.replace(/\/+$/, '') }]
  : [
      { name: 'Localhost', baseUrl: 'http://localhost:3000' },
      { name: 'Vercel Production', baseUrl: 'https://cine-pomp.vercel.app' },
      { name: 'Cloudflare Production', baseUrl: 'https://cine-pomp.cz-santosf.workers.dev' }
    ];

async function safeJson(res) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  let json = null;
  if (text.trim().length > 0 && !ct.includes('text/html')) {
    try {
      json = JSON.parse(text);
    } catch (_) {}
  }
  return { status: res.status, contentType: ct, bodyLen: text.length, json, rawPreview: text.slice(0, 120) };
}

async function inspectTarget(name, baseUrl) {
  const report = {
    name,
    baseUrl,
    checkedAt: new Date().toISOString(),
    checks: {},
    compatible: false,
    issues: []
  };

  try {
    // 1. Portal HTML na raiz (/)
    const rootRes = await fetch(`${baseUrl}/`, { cache: 'no-store' });
    const rootHtml = await rootRes.text();
    const hasPortal = rootHtml.includes('id="entryPortalView"') && rootHtml.includes('O que vamos assistir hoje?');
    report.checks.portalRoot = { status: rootRes.status, hasPortal, bytes: rootHtml.length };
    if (!hasPortal) report.issues.push('Portal de 2 cartões (entryPortalView) ausente em GET /');

    // 2. Rotas SPA (/filmes e /assistir-junto)
    for (const spaPath of ['/filmes', '/assistir-junto']) {
      const r = await fetch(`${baseUrl}${spaPath}`, { cache: 'no-store' });
      const html = await r.text();
      const ok = r.status === 200 && html.includes('id="entryPortalView"');
      report.checks[`spa:${spaPath}`] = { status: r.status, ok };
      if (!ok) report.issues.push(`Rota SPA ${spaPath} não serviu index.html atualizado (HTTP ${r.status})`);
    }

    // 3. /api/health & capabilities
    const healthRes = await safeJson(await fetch(`${baseUrl}/api/health`, { cache: 'no-store' }));
    const caps = (healthRes.json && healthRes.json.capabilities) || {};
    report.checks.health = {
      status: healthRes.status,
      apiVersion: (healthRes.json && healthRes.json.apiVersion) || 'legacy',
      watchTogetherCapable: Boolean(caps.watchTogether),
      entryPortalCapable: Boolean(caps.entryPortal)
    };
    if (!caps.watchTogether) {
      report.issues.push('Back-end publicado ainda não expõe capability watchTogether em /api/health');
    }

    // 4. Contrato JSON 404 (nunca retornar 404 vazio ou HTML em /api/*)
    const notFoundRes = await safeJson(
      await fetch(`${baseUrl}/api/nonexistent-contract-probe`, { method: readOnly ? 'GET' : 'POST' })
    );
    const json404Ok =
      notFoundRes.status === 404 &&
      notFoundRes.contentType.includes('application/json') &&
      notFoundRes.json &&
      notFoundRes.json.ok === false;
    report.checks.apiJson404Contract = {
      status: notFoundRes.status,
      contentType: notFoundRes.contentType || 'none',
      bodyLen: notFoundRes.bodyLen,
      ok: json404Ok
    };
    if (!json404Ok) {
      report.issues.push(
        `Contrato /api/* 404 violado (status=${notFoundRes.status}, ct=${notFoundRes.contentType || 'none'}, len=${notFoundRes.bodyLen})`
      );
    }

    if (readOnly) {
      report.compatible = report.issues.length === 0;
      return report;
    }

    // 5. Teste real de criação, entrada, comandos e encerramento de sala
    const createRes = await safeJson(
      await fetch(`${baseUrl}/api/watch-together/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
          hostName: 'PostDeployBot'
        })
      })
    );
    const createdOk = Boolean(
      createRes.status === 201 && createRes.json && createRes.json.ok && createRes.json.roomId
    );
    report.checks.roomCreation = {
      status: createRes.status,
      contentType: createRes.contentType || 'none',
      ok: createdOk,
      roomId: createRes.json && createRes.json.roomId ? createRes.json.roomId : null
    };

    if (!createdOk) {
      report.issues.push(
        `Falha ao criar sala em POST /api/watch-together/rooms (HTTP ${createRes.status}, ct=${createRes.contentType || 'none'}, len=${createRes.bodyLen})`
      );
    } else {
      const { roomId, participantId, participantToken } = createRes.json;
      const joinRes = await safeJson(
        await fetch(`${baseUrl}/api/watch-together/rooms/${encodeURIComponent(roomId)}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'PostDeployGuest' })
        })
      );
      const playRes = await safeJson(
        await fetch(`${baseUrl}/api/watch-together/rooms/${encodeURIComponent(roomId)}/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ participantId, participantToken, action: 'play', currentTime: 15, durationSec: 600 })
        })
      );
      const closeRes = await safeJson(
        await fetch(`${baseUrl}/api/watch-together/rooms/${encodeURIComponent(roomId)}/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ participantId, participantToken, action: 'close_room' })
        })
      );
      const lifecycleOk = Boolean(
        joinRes.status === 200 &&
          joinRes.json &&
          joinRes.json.state &&
          joinRes.json.state.participantCount === 2 &&
          playRes.status === 200 &&
          playRes.json &&
          playRes.json.state &&
          playRes.json.state.playback.status === 'playing' &&
          closeRes.status === 200 &&
          closeRes.json &&
          closeRes.json.state &&
          closeRes.json.state.closed === true
      );
      report.checks.roomLifecycle = {
        ok: lifecycleOk,
        joinStatus: joinRes.status,
        playStatus: playRes.status,
        closeStatus: closeRes.status
      };
      if (!lifecycleOk) {
        report.issues.push('Ciclo de vida da sala (join/play/close) falhou na verificação pós-deploy');
      }
    }

    report.compatible = report.issues.length === 0;
  } catch (err) {
    report.issues.push(`Erro de conexão: ${err.message}`);
  }

  return report;
}

const results = [];
for (const t of defaultTargets) {
  results.push(await inspectTarget(t.name, t.baseUrl));
}

console.log(JSON.stringify(results, null, 2));

if (strictMode && results.some((r) => !r.compatible)) {
  process.exit(1);
}
