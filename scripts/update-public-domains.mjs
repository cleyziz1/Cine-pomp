#!/usr/bin/env node
/**
 * Streaming 5.0 — Automação Segura de Alteração de Endereços Públicos (Vercel & Cloudflare)
 *
 * IMPORTANTE:
 * - Por padrão roda em modo --dry-run (NÃO altera nenhum arquivo nem endereço em produção).
 * - NÃO exclui repositórios, NÃO altera nomes em produção sem autorização explícita.
 * - Só modifica arquivos locais do repositório quando executado com --apply e nomes aprovados.
 *
 * Uso:
 *   node scripts/update-public-domains.mjs --dry-run
 *   node scripts/update-public-domains.mjs --dry-run --vercel-project <novo-projeto> --cf-worker <novo-worker> [--cf-subdomain <novo-subdominio.workers.dev>]
 *   node scripts/update-public-domains.mjs --apply --vercel-project <novo-projeto> --cf-worker <novo-worker> [--cf-subdomain <novo-subdominio.workers.dev>]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const CURRENT = {
  vercelProject: 'cine-pomp',
  vercelProjectId: 'prj_6vCAy0hVCR8veXgGPweSULSRAiaV',
  vercelTeamId: 'team_ET6lWQwX6OGrDNmL6SW6yoZG',
  vercelHost: 'cine-pomp.vercel.app',
  cfWorkerProd: 'cine-pomp',
  cfWorkerStaging: 'cine-pomp-staging',
  cfSubdomain: 'cz-santosf.workers.dev'
};

const TARGET_FILES = [
  'vercel.json',
  'wrangler.jsonc',
  'scripts/prepare-vercel.js',
  'scripts/verify-deploy-sync.mjs',
  'scripts/verify-multienv.mjs',
  '.github/workflows/ci-hybrid.yml',
  'src/worker.js'
];

function parseArgs(argv) {
  const opts = {
    apply: false,
    dryRun: true,
    vercelProject: '',
    cfWorker: '',
    cfSubdomain: CURRENT.cfSubdomain,
    json: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') {
      opts.apply = true;
      opts.dryRun = false;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
      opts.apply = false;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--vercel-project' && argv[i + 1]) {
      opts.vercelProject = String(argv[++i]).trim().toLowerCase();
    } else if (a === '--cf-worker' && argv[i + 1]) {
      opts.cfWorker = String(argv[++i]).trim().toLowerCase();
    } else if (a === '--cf-subdomain' && argv[i + 1]) {
      opts.cfSubdomain = String(argv[++i]).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
      if (opts.cfSubdomain && !opts.cfSubdomain.endsWith('.workers.dev')) {
        opts.cfSubdomain = `${opts.cfSubdomain}.workers.dev`;
      }
    }
  }
  return opts;
}

function isValidSlug(slug) {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(String(slug || ''));
}

function isValidWorkersSubdomain(sub) {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.workers\.dev$/.test(String(sub || ''));
}

function auditCurrentReferences() {
  const findings = [];
  const patterns = [
    CURRENT.vercelHost,
    `${CURRENT.cfWorkerProd}.${CURRENT.cfSubdomain}`,
    `${CURRENT.cfWorkerStaging}.${CURRENT.cfSubdomain}`,
    `"name": "${CURRENT.cfWorkerProd}"`,
    `"name": "${CURRENT.cfWorkerStaging}"`,
    `${CURRENT.cfWorkerProd}.workers.dev`
  ];

  for (const rel of TARGET_FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const matches = [];
    lines.forEach((line, idx) => {
      if (patterns.some((p) => line.includes(p))) {
        matches.push({ line: idx + 1, text: line.trim() });
      }
    });
    if (matches.length > 0) {
      findings.push({ file: rel, count: matches.length, matches });
    }
  }
  return findings;
}

function buildReplacementPairs(opts) {
  const newVercelProject = opts.vercelProject || '<NOVO-PROJETO-VERCEL>';
  const newCfWorker = opts.cfWorker || '<NOVO-WORKER-CLOUDFLARE>';
  const newCfSubdomain = opts.cfSubdomain || CURRENT.cfSubdomain;

  const oldProdCf = `${CURRENT.cfWorkerProd}.${CURRENT.cfSubdomain}`;
  const newProdCf = `${newCfWorker}.${newCfSubdomain}`;
  const oldStagingCf = `${CURRENT.cfWorkerStaging}.${CURRENT.cfSubdomain}`;
  const newStagingCf = `${newCfWorker}-staging.${newCfSubdomain}`;
  const oldVercelHost = CURRENT.vercelHost;
  const newVercelHost = `${newVercelProject}.vercel.app`;

  return {
    meta: {
      oldVercelHost,
      newVercelHost,
      oldProdCf,
      newProdCf,
      oldStagingCf,
      newStagingCf,
      subdomainChanged: newCfSubdomain !== CURRENT.cfSubdomain
    },
    pairs: [
      [oldStagingCf, newStagingCf],
      [oldProdCf, newProdCf],
      [oldVercelHost, newVercelHost],
      [`"name": "${CURRENT.cfWorkerStaging}"`, `"name": "${newCfWorker}-staging"`],
      [`"name": "${CURRENT.cfWorkerProd}"`, `"name": "${newCfWorker}"`],
      [`https://${CURRENT.cfWorkerProd}.workers.dev`, `https://${newProdCf}`]
    ]
  };
}

function computeFileUpdates(pairs) {
  const planned = [];
  for (const rel of TARGET_FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const original = fs.readFileSync(abs, 'utf8');
    let updated = original;
    let replacements = 0;
    for (const [from, to] of pairs) {
      if (from === to) continue;
      const parts = updated.split(from);
      if (parts.length > 1) {
        replacements += parts.length - 1;
        updated = parts.join(to);
      }
    }
    if (replacements > 0) {
      planned.push({ file: rel, abs, replacements, original, updated });
    }
  }
  return planned;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const audit = auditCurrentReferences();

  if (opts.apply) {
    if (!isValidSlug(opts.vercelProject)) {
      console.error('❌ --apply exige --vercel-project com slug válido (ex: meu-cinema).');
      process.exit(1);
    }
    if (!isValidSlug(opts.cfWorker)) {
      console.error('❌ --apply exige --cf-worker com slug válido (ex: meu-cinema-api).');
      process.exit(1);
    }
    if (!isValidWorkersSubdomain(opts.cfSubdomain)) {
      console.error('❌ --cf-subdomain inválido. Use formato <subdominio>.workers.dev.');
      process.exit(1);
    }
  } else {
    if (opts.vercelProject && !isValidSlug(opts.vercelProject)) {
      console.error('❌ --vercel-project inválido. Use apenas letras minúsculas, números e hífens.');
      process.exit(1);
    }
    if (opts.cfWorker && !isValidSlug(opts.cfWorker)) {
      console.error('❌ --cf-worker inválido. Use apenas letras minúsculas, números e hífens.');
      process.exit(1);
    }
    if (opts.cfSubdomain && !isValidWorkersSubdomain(opts.cfSubdomain)) {
      console.error('❌ --cf-subdomain inválido. Use formato <subdominio>.workers.dev.');
      process.exit(1);
    }
  }

  const plan = buildReplacementPairs(opts);
  const updates = computeFileUpdates(plan.pairs);

  if (opts.apply) {
    for (const item of updates) {
      fs.writeFileSync(item.abs, item.updated, 'utf8');
    }
  }

  const report = {
    mode: opts.apply ? 'APPLY' : 'DRY_RUN',
    current: {
      vercel: `https://${CURRENT.vercelHost}`,
      cloudflareProd: `https://${CURRENT.cfWorkerProd}.${CURRENT.cfSubdomain}`,
      cloudflareStaging: `https://${CURRENT.cfWorkerStaging}.${CURRENT.cfSubdomain}`,
      vercelProjectId: CURRENT.vercelProjectId
    },
    target: {
      vercel: `https://${plan.meta.newVercelHost}`,
      cloudflareProd: `https://${plan.meta.newProdCf}`,
      cloudflareStaging: `https://${plan.meta.newStagingCf}`,
      cloudflareSubdomainChanged: plan.meta.subdomainChanged
    },
    auditedReferences: audit.map((a) => ({ file: a.file, count: a.count })),
    fileUpdates: updates.map((u) => ({ file: u.file, replacements: u.replacements, applied: opts.apply })),
    impacts: [
      'Vercel: renomear o projeto muda a URL *.vercel.app (e atualiza CORS/CSP se necessário). O histórico Git e variáveis de ambiente permanecem intactos.',
      plan.meta.subdomainChanged
        ? 'ATENÇÃO CLOUDFLARE (ALTO IMPACTO): alterar o subdomínio *.workers.dev da conta altera a URL de TODOS os Workers da conta Cloudflare, não apenas deste projeto.'
        : 'Cloudflare: renomear apenas o nome do Worker em wrangler.jsonc cria um novo endpoint <novo-worker>.cz-santosf.workers.dev sem afetar outros Workers da conta (mas mantém o subdomínio da conta no domínio).',
      'Após aplicar, será necessário atualizar ALLOWED_ORIGINS / CLOUDFLARE_BACKEND_URL nas variáveis da Vercel e Cloudflare e executar npm run verify:deploy.'
    ],
    remoteCommandsAfterApproval: [
      `# 1. Renomear projeto na Vercel (CLI ou API oficial — preserva env vars e histórico):`,
      `#    vercel project rename ${opts.vercelProject || '<NOVO-PROJETO-VERCEL>'}`,
      `#    ou PATCH https://api.vercel.com/v9/projects/${CURRENT.vercelProjectId}?teamId=${CURRENT.vercelTeamId} com {"name":"${opts.vercelProject || '<NOVO-PROJETO-VERCEL>'}"}`,
      `# 2. Atualizar variável CLOUDFLARE_BACKEND_URL na Vercel para https://${plan.meta.newProdCf}`,
      `# 3. Se desejar trocar também o subdomínio Cloudflare (*.workers.dev): Cloudflare Dashboard -> Workers & Pages -> Overview -> Change workers.dev subdomain (ATENÇÃO: afeta todos os Workers da conta!)`,
      `# 4. Deploy Cloudflare Worker (staging e depois production após aprovação):`,
      `#    npx wrangler deploy --env staging`,
      `#    npx wrangler deploy`,
      `# 5. Validar sincronização final:`,
      `#    node scripts/verify-deploy-sync.mjs --target https://${plan.meta.newVercelHost} --strict`,
      `#    node scripts/verify-deploy-sync.mjs --target https://${plan.meta.newProdCf} --strict`
    ]
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\n🌐 Streaming 5.0 — Automação de Endereços Públicos [${report.mode}]`);
  console.log('='.repeat(72));
  console.log(`Atual Vercel:             ${report.current.vercel}`);
  console.log(`Atual Cloudflare Prod:    ${report.current.cloudflareProd}`);
  console.log(`Atual Cloudflare Staging: ${report.current.cloudflareStaging}`);
  console.log('-'.repeat(72));
  console.log(`Alvo Vercel:              ${report.target.vercel}`);
  console.log(`Alvo Cloudflare Prod:     ${report.target.cloudflareProd}`);
  console.log(`Alvo Cloudflare Staging:  ${report.target.cloudflareStaging}`);
  console.log('-'.repeat(72));
  console.log(`Arquivos auditados com referências (${audit.length}):`);
  for (const a of audit) {
    console.log(`  - ${a.file} (${a.count} ocorrência(s))`);
  }
  console.log('-'.repeat(72));
  console.log(opts.apply ? '✅ Alterações aplicadas localmente:' : '🧪 Simulação (--dry-run) — nenhum arquivo foi modificado:');
  for (const u of report.fileUpdates) {
    console.log(`  - ${u.file}: ${u.replacements} substituição(ões)`);
  }
  console.log('-'.repeat(72));
  console.log('⚠️ Impactos e cuidados:');
  for (const imp of report.impacts) {
    console.log(`  • ${imp}`);
  }
  console.log('-'.repeat(72));
  console.log('📋 Comandos remotos oficiais (executar somente após aprovação):');
  for (const cmd of report.remoteCommandsAfterApproval) {
    console.log(`  ${cmd}`);
  }
  console.log('');
}

main();
