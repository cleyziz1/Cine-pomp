# Testes de ambientes

O PR mantém a bateria em vermelho quando o contrato esperado ainda falha. Nunca habilite auto-merge sem as rodadas de pré-merge em loopback, Worker de teste e preview Vercel.

## Localhost

Use a worktree Codex e porta 3100. Configure `CINE_DISABLE_BACKGROUND_SYNC=1` e `PORT=3100` antes de `npm start`. A configuração evita sincronização automática e mantém o Socket.IO. Use uma cópia limpa dos arquivos versionados quando rodar build e unitários, pois o build gera `public/env-config.js`.

```sh
npm ci
npm run lint
npm run build:vercel
npm test
npm run test:env -- --target=local
npm run test:cinema -- --target=local
npm run test:stream -- --target=local --readers=20
npm run test:browser
```

A suíte local da CI instala Chrome por Playwright e roda o smoke. Quando existir a configuração/suíte do Antigravity, também roda os testes do agente. Node usa salas `TESTE-` e omite todas da listagem pública. Os scripts e os testes novos preservam Watch Together.

## Worker temporário

Use Wrangler autenticado na conta correta. Gere um nome único para a rodada, como `cine-pomp-t-codex-pr29`. O script compõe uma configuração descartável apenas com assets e Durable Objects locais ao Worker. Ele omite crons, rotas e vínculos externos de produção. `E2E_ALLOWED_ORIGINS` pode listar origens exatas adicionais.

```sh
node scripts/deploy-test-worker.mjs --dry-run --name=cine-pomp-t-codex-pr29
node scripts/deploy-test-worker.mjs --deploy --name=cine-pomp-t-codex-pr29
npm run test:env -- --target=cf-test --base=https://cine-pomp-t-codex-pr29.<conta>.workers.dev
npm run test:cinema -- --target=cf-test --base=https://cine-pomp-t-codex-pr29.<conta>.workers.dev
npm run test:stream -- --target=cf-test --base=https://cine-pomp-t-codex-pr29.<conta>.workers.dev --readers=20
node scripts/deploy-test-worker.mjs --delete --name=cine-pomp-t-codex-pr29
```

Apague apenas o nome temporário usado na própria rodada. Se Wrangler não estiver autenticado, rode `node scripts/deploy-test-worker.mjs --dev --port=8789` e configure `E2E_SIMULATE=1` com `E2E_BASE_URL=http://127.0.0.1:8789`. A simulação usa um namespace local e aparece separadamente no relatório.

Quando Workers Builds publicar um preview exclusivo da branch Codex, confirme o SHA e o alias pelos logs da Cloudflare. Execute os mesmos scripts com `--target=cf-test --branch-preview --base=<alias-do-preview>`. O modo aceita somente aliases de branches Codex nesta conta e identifica a origem no relatório. O preview da integração Git é administrado pela Cloudflare.

## Preview da Vercel

Primeiro gere uma cópia do SHA commitado com `node scripts/prepare-vercel-preview.mjs --api=https://cine-pomp-t-codex-pr29.<conta>.workers.dev`. O script grava os dois rewrites em uma cópia temporária, que pode ser enviada por `vercel deploy --cwd <directory> --build-env CLOUDFLARE_BACKEND_URL=<backend>` sem promoção. A proteção Vercel pode usar `VERCEL_AUTOMATION_BYPASS_SECRET` apenas na origem do preview. O verificador compara o `X-Cine-Test-Worker` recebido pelos rewrites com a resposta direta. Previews Git sem a configuração isolada falham no build em vez de cair no Worker de produção.

Rode `npm run test:env -- --target=vercel-preview --base=<preview> --api=<worker-temporário>`. O probe de Socket.IO replica o caminho que a SPA chama. Para uma versão futura com WebSocket de cinema configure `E2E_CINEMA_WS_PATH` e `E2E_WS_URL` conforme a rota publicada. A verificação do Worker e do Vercel é manual antes do merge.

## Depois do merge

Acompanhe as integrações do Git para o SHA e rode os dois alvos de produção, com duas rodadas. O script lê o catálogo estático para evitar que a consulta dispare reconciliação. A capacidade e carga de 20 conexões ficam nos ambientes isolados. A ferramenta de streaming rejeita mais de três leitores em produção. Registre na matriz de [testes](TEST_REPORT_ENV.md) e na issue de coordenação.
