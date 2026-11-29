#!/usr/bin/env node
/**
 * CINE POMPEIA — AUTOMAÇÃO SEGURA DE GIT (merge / pull / push / deploy)
 *
 * Todos os comandos exigem aprovação EXPLÍCITA do operador antes de executar.
 * Nunca executa operações destrutivas (--force, reset --hard, clean -f, branch -D)
 * sem uma segunda confirmação obrigatória.
 *
 * Uso:
 *   node scripts/safe-git.mjs <operacao> [args...] [--yes]
 *   node scripts/safe-git.mjs merge <branch-alvo> [--yes]
 *   node scripts/safe-git.mjs push [--yes]
 *   node scripts/safe-git.mjs pull [--yes]
 *   node scripts/safe-git.mjs deploy [--yes]
 *
 * Flags:
 *   --yes       Aprova automaticamente (útil em CI; NUNCA usar interativamente)
 *   --dry-run   Mostra o comando sem executar
 *
 * A operação "deploy" é um atalho para push + (opcional) verificação de deploy.
 */

import { execSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import process from 'node:process';

const [op, ...rest] = process.argv.slice(2);
const flags = rest.filter((a) => a.startsWith('--'));
const args = rest.filter((a) => !a.startsWith('--'));

const autoYes = flags.includes('--yes');
const dryRun = flags.includes('--dry-run');

const DESTRUCTIVE = ['--force', '-f', '--hard', 'clean', '-D', '--delete'];
const BANNER = '\n\[1;33m[CINE POMPEIA · GIT SEGURO]\[0m';

function ask(question, allowDefaultYes = false) {
  if (autoYes) return true;
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const hint = allowDefaultYes ? ' [Y/n]' : ' [y/N]';
    rl.question(`${question}${hint}: `, (answer) => {
      rl.close();
      const a = answer.trim().toLowerCase();
      if (allowDefaultYes) resolve(a === '' || a === 'y' || a === 'yes');
      else resolve(a === 'y' || a === 'yes');
    });
  });
}

function run(cmd, label) {
  console.log(`${BANNER}\n\[0;36m${label || cmd}\[0m\n`);
  if (dryRun) {
    console.log('(dry-run) não executado.');
    return;
  }
  execSync(cmd, { stdio: 'inherit', shell: true });
}

function checkDestructive(cmd) {
  const hasDestructive = DESTRUCTIVE.some((d) => cmd.includes(d));
  if (hasDestructive) {
    console.error(`${BANNER}\n\[1;31mCOMANDO DESTRUTIVO DETECTADO:\[0m ${cmd}\n`);
    console.error('Operações destrutivas exigem confirmação DUPLA. Abortando por segurança.\n');
    process.exit(1);
  }
}

function git(cmd) {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', shell: true }).trim();
  } catch {
    return '';
  }
}

async function main() {
  if (!op) {
    console.error(`Uso: node scripts/safe-git.mjs <merge|pull|push|deploy> [args...] [--yes|--dry-run]`);
    process.exit(1);
  }

  const branch = git('git branch --show-current');
  const status = git('git status --short');
  console.log(`${BANNER}`);
  console.log(`\[0mBranch atual: \[1m${branch}\[0m`);
  if (status) {
    console.log(`\[0mAlterações pendentes:\[0m\n${status}\n`);
  } else {
    console.log('Working tree limpo.\n');
  }

  switch (op) {
    case 'merge': {
      const target = args[0];
      if (!target) {
        console.error('Uso: node scripts/safe-git.mjs merge <branch-alvo>');
        process.exit(1);
      }
      const cmd = `git merge "${target}"`;
      checkDestructive(cmd);
      const ok = await ask(`\[1mMesclar "${target}" em "${branch}"?\[0m`);
      if (!ok) { console.log('Abortado.'); process.exit(1); }
      run(cmd, `git merge ${target}`);
      break;
    }
    case 'pull': {
      const remote = args[0] || 'origin';
      const cmd = `git pull "${remote}"`;
      checkDestructive(cmd);
      const ok = await ask(`\[1mPuxar de "${remote}" para "${branch}"?\[0m`);
      if (!ok) { console.log('Abortado.'); process.exit(1); }
      run(cmd, `git pull ${remote}`);
      break;
    }
    case 'push': {
      const remote = args[0] || 'origin';
      const cmd = `git push "${remote}" "${branch}"`;
      checkDestructive(cmd);
      const ok = await ask(`\[1mEnviar "${branch}" para "${remote}"?\[0m`);
      if (!ok) { console.log('Abortado.'); process.exit(1); }
      run(cmd, `git push ${remote} ${branch}`);
      break;
    }
    case 'deploy': {
      const remote = args[0] || 'origin';
      const commit = args[1];
      const checkDestructive2 = `git push "${remote}" "${branch}"`;
      checkDestructive(checkDestructive2);
      const ok = await ask(`\[1mFazer deploy (push) de "${branch}" para "${remote}"${commit ? ` após commit "${commit}"` : ''}?\[0m`);
      if (!ok) { console.log('Abortado.'); process.exit(1); }
      if (commit) run(`git commit -am "${commit}"`, `git commit -am "${commit}"`);
      run(`git push "${remote}" "${branch}"`, `git push ${remote} ${branch}`);
      console.log(`${BANNER}\nDeploy enviado. Lembre-se de verificar em Vercel/Cloudflare após o push.\n`);
      break;
    }
    default:
      console.error(`Operação desconhecida: "${op}". Use merge|pull|push|deploy.`);
      process.exit(1);
  }
}

main().catch((e) => {
  console.error('\[1;31mErro:\[0m', e.message);
  process.exit(1);
});
