#!/usr/bin/env node
// ============================================================================
// CINE POMPEIA — PRÉ-VOO DE SEGREDOS CLOUDFLARE WORKER (preflight-secrets.mjs)
// Falha o deploy antes da publicação se ADMIN_PASSWORD ou ADMIN_TOKEN_SECRET
// não estiverem provisionados como secrets no Worker alvo. Nunca lê/imprime valores.
// ============================================================================

import { execFileSync } from 'node:child_process';

const REQUIRED_SECRETS = ['ADMIN_PASSWORD', 'ADMIN_TOKEN_SECRET'];
const RECOMMENDED_SECRETS = ['TMDB_READ_ACCESS_TOKEN', 'TMDB_API_KEY'];

function parseArgs(argv) {
  let workerName = '';
  let envName = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--name' || arg === '-n') && argv[i + 1]) {
      workerName = argv[++i];
    } else if (arg.startsWith('--name=')) {
      workerName = arg.slice(7);
    } else if ((arg === '--env' || arg === '-e') && argv[i + 1]) {
      envName = argv[++i];
    } else if (arg.startsWith('--env=')) {
      envName = arg.slice(6);
    }
  }
  return { workerName, envName };
}

function fetchSecretNames({ workerName, envName }) {
  if (process.env.WRANGLER_SECRET_LIST_JSON) {
    const parsed = JSON.parse(process.env.WRANGLER_SECRET_LIST_JSON);
    if (!Array.isArray(parsed)) {
      throw new Error('WRANGLER_SECRET_LIST_JSON deve ser um array JSON.');
    }
    return parsed
      .map((entry) => (typeof entry === 'string' ? entry : entry && entry.name))
      .filter(Boolean);
  }

  const wranglerArgs = ['wrangler', 'secret', 'list', '--format', 'json'];
  if (workerName) wranglerArgs.push('--name', workerName);
  if (envName) wranglerArgs.push('--env', envName);

  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const stdout = execFileSync(npxBin, wranglerArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const parsed = JSON.parse(stdout.trim() || '[]');
  if (!Array.isArray(parsed)) {
    throw new Error('Saída inesperada de wrangler secret list.');
  }
  return parsed.map((s) => s && s.name).filter(Boolean);
}

function main() {
  const { workerName, envName } = parseArgs(process.argv.slice(2));
  const targetLabel = workerName || (envName ? `cine-pomp (env: ${envName})` : 'cine-pomp (production)');

  let presentNames;
  try {
    presentNames = fetchSecretNames({ workerName, envName });
  } catch (err) {
    console.error(`[PREFLIGHT FAIL] Não foi possível listar os secrets do Worker "${targetLabel}".`);
    console.error('Verifique a autenticação do Wrangler (`npx wrangler login` ou `CLOUDFLARE_API_TOKEN`).');
    if (err && err.message) console.error(`Detalhe: ${err.message.split('\n')[0]}`);
    process.exit(1);
  }

  const presentSet = new Set(presentNames);
  const missingRequired = REQUIRED_SECRETS.filter((name) => !presentSet.has(name));
  const hasAnyTmdb = RECOMMENDED_SECRETS.some((name) => presentSet.has(name));

  if (missingRequired.length > 0) {
    console.error(
      `[PREFLIGHT FAIL] Deploy bloqueado para "${targetLabel}": faltam secrets obrigatórios: ${missingRequired.join(', ')}.`
    );
    console.error('Provisione antes do deploy com:');
    for (const secretName of missingRequired) {
      const flag = workerName ? ` --name ${workerName}` : envName ? ` --env ${envName}` : '';
      console.error(`  npx wrangler secret put ${secretName}${flag}`);
    }
    process.exit(1);
  }

  console.log(
    `[PREFLIGHT OK] Secrets obrigatórios confirmados em "${targetLabel}": ${REQUIRED_SECRETS.join(', ')}.`
  );
  if (!hasAnyTmdb) {
    console.warn(
      `[PREFLIGHT WARN] Nenhuma chave TMDB (${RECOMMENDED_SECRETS.join(' ou ')}) listada como secret em "${targetLabel}".`
    );
  }
}

main();
