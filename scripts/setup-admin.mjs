#!/usr/bin/env node
// ============================================================================
// CINE POMPEIA — GERADOR LOCAL DE CREDENCIAIS ADMIN (.env ignorado pelo Git)
// Uso: npm run setup:admin (ou node scripts/setup-admin.mjs --rotate)
// Gera ADMIN_PASSWORD (>= 28 chars) e ADMIN_TOKEN_SECRET (64 hex) no .env local
// sem imprimir nenhum valor sensível no terminal ou em logs.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const ENV_PATH = path.join(ROOT, '.env');
const EXAMPLE_PATH = path.join(ROOT, '.env.example');
const forceRotate = process.argv.includes('--rotate');

function generateStrongPassword(length = 28) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#%^&*-_=+';
  const all = upper + lower + digits + symbols;
  const picks = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)]
  ];
  while (picks.length < length) {
    picks.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = picks.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = picks[i];
    picks[i] = picks[j];
    picks[j] = tmp;
  }
  return picks.join('');
}

function upsertEnvVar(lines, key, newValue, shouldOverwrite) {
  const regex = new RegExp(`^\\s*${key}\\s*=(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(regex);
    if (match) {
      const existing = match[1].trim();
      if (existing && !shouldOverwrite) {
        return { updated: false };
      }
      lines[i] = `${key}=${newValue}`;
      return { updated: true };
    }
  }
  lines.push(`${key}=${newValue}`);
  return { updated: true };
}

let rawContent = '';
if (fs.existsSync(ENV_PATH)) {
  rawContent = fs.readFileSync(ENV_PATH, 'utf8');
} else if (fs.existsSync(EXAMPLE_PATH)) {
  rawContent = fs.readFileSync(EXAMPLE_PATH, 'utf8');
}

const lines = rawContent ? rawContent.split(/\r?\n/) : [];
const pwResult = upsertEnvVar(lines, 'ADMIN_PASSWORD', generateStrongPassword(28), forceRotate);
const secResult = upsertEnvVar(lines, 'ADMIN_TOKEN_SECRET', crypto.randomBytes(32).toString('hex'), forceRotate);

const finalText = lines.join('\n').replace(/\n*$/, '\n');
fs.writeFileSync(ENV_PATH, finalText, { encoding: 'utf8', mode: 0o600 });

const changedKeys = [];
if (pwResult.updated) changedKeys.push('ADMIN_PASSWORD');
if (secResult.updated) changedKeys.push('ADMIN_TOKEN_SECRET');

if (changedKeys.length > 0) {
  console.log(`[setup:admin] Variáveis gravadas em .env (ignorado pelo Git): ${changedKeys.join(', ')}.`);
} else {
  console.log('[setup:admin] ADMIN_PASSWORD e ADMIN_TOKEN_SECRET já estavam preenchidas em .env (use --rotate para regenerar).');
}
