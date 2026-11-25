# Relatório de Testes e Evidências Visuais — Painel Admin ↔ Google Drive (`docs/TEST_REPORT_ADMIN_UI.md`)

**Data:** 2026-11-25  
**Agente:** Antigravity  
**Branch:** `antigravity/feat-admin-drive-ux`  
**Suíte E2E:** `tests/e2e/admin-drive.spec.mjs` + regressão `tests/e2e/cinema-room.spec.mjs` (`AC8 & AC9`)

---

## 1. Descrição Visual — Antes vs. Depois (Capturas de Tela)

1. **Antes (Produção anterior ao PR):**
   - **Catálogo e Painel Admin legado:** Sem faixa de diagnóstico de escrita do Google Drive no topo; exclusão disparava `confirm()`/`alert()` nativo sem escolha entre lixeira recuperável (30 dias) e exclusão definitiva; sem aba `"Removidos"` nem opção `"Desfazer"`; sem seleção múltipla nem filtro `"Com problema de áudio"`; formulário de edição não diferenciava `"Salvo no catálogo ✔"` de `"Salvo no Drive ✔ / ⏳ / ⚠"`, não possuía upload local validado de capa com pré-visualização nem checkbox explícito `"Renomear o arquivo no Drive"`; e o cliente consultava `/api/drive/sync-status` a cada 60 s (reativando reconciliações em segundo plano).
2. **Depois — Topo do Painel Admin e Formulário de Capa (`after-admin-panel-local.png` / `after-admin-panel-worker-test.png`):**
   - Exibe no topo a faixa `#adminDriveStatusBanner` com mensagem calma e clara (`"Somente leitura ⚠️: configurar conta de serviço (veja docs/ADMIN_DRIVE.md)"` ou `"Drive: escrita liberada ✅"`), link clicável para `docs/ADMIN_DRIVE.md` e botão `"↻ Verificar Drive"`.
   - No card da esquerda, destaca `"🔒 Sincronização Manual Controlada — filmes excluídos não voltam ao atualizar a página"`.
   - No card da direita, apresenta as 3 abas de capa (`"🔗 Colar URL"`, `"📤 Enviar imagem"`, `"🎯 Escolher do TMDB / Cenas"`) com miniatura 2:3 de pré-visualização imediata antes de salvar.
3. **Depois — Modal de Exclusão Segura vs. Definitiva (`after-delete-modal.png`):**
   - Abre `#adminDeleteConfirmModal` com a opção padrão selecionada `"Enviar para a lixeira (Padrão seguro) — Remove do Cine Pompeia e envia o arquivo para a lixeira do Google Drive (recuperável por 30 dias)."` (com aviso claro quando o servidor está em modo somente leitura), campo opcional de motivo e caixa vermelha separada `"Excluir definitivamente do Drive"`, cujo botão permanece desabilitado até o administrador digitar exatamente o título do filme.
4. **Depois — Edição com Status Separados Catálogo vs. Drive (`after-edit-cover-badges.png`):**
   - Mostra o checkbox `"Renomear o arquivo no Drive"` desmarcado por padrão e duas pílulas independentes após salvar: `"Salvo no catálogo ✔"` (verde) e `"Salvo no Drive ⚠️ (somente leitura)"` / `"Salvo no Drive ✔"`, sem fechar o painel abruptamente.

---

## 2. Matriz de Verificação nos 3 Ambientes (2 Rodadas Consecutivas por Ambiente)

| Ambiente | Rodada 1 | Rodada 2 | Escopo Validado |
| --- | --- | --- | --- |
| **1. `localhost` (`PORT=3200`, Node isolado com `CINE_CATALOG_FILE`)** | ✅ `4/4 PASS` (`26,3 s`) | ✅ `4/4 PASS` (`27,0 s`) + `AC8/AC9 PASS` (`3,9 s`) | Zero sync no load/reload; faixa Drive (`read_write`, `read_only`, erro `403` traduzido sem vazar token); exclusão segura vs definitiva (título exato), filme **não retorna após `page.reload()`**, toast 10 s `"Desfazer"`, aba `"Removidos"` e restauração; 4 emblemas de áudio + filtro `"Com problema de áudio"` + seleção em massa otimista sem piscar + falha `502` simulada com rollback e `"Tentar de novo"`; edição com 3 modos de capa + validação MIME/tamanho + pílulas separadas Catálogo/Drive; upload retomável (`308`/`200`) e substituição preservando título e capa. |
| **2. `worker-test` (`PORT=8789`, Cloudflare `workerd` + Durable Object isolado)** | ✅ `4/4 PASS` (`25,5 s`) | ✅ `4/4 PASS` (`25,1 s`) | Mesma bateria completa de escrita/leitura contra `src/worker.js` e `WatchTogetherRoomDO` local isolado (`GET /api/drive/removed`, `DELETE /api/drive/movies/:id`, `POST /api/drive/movies/:id/restore`, CAS transacional e zero retorno após reload). |
| **3. Produção (`vercel-prod` & `cf-prod`, estritamente somente leitura)** | ⏳ Pós-merge | ⏳ Pós-merge | Zero requisições `sync-folder`/`reconcile`/`sync-status` no carregamento e reload, integridade do catálogo (`totalMovies` idêntico antes e depois) e abertura limpa do modal administrativo sem executar nenhuma escrita/exclusão/sync na pasta oficial. |

## 3. Revalidação da revisão cruzada

O Codex repetiu lint, build e a suíte Node, com 73 testes aprovados. A suíte administrativa passou duas vezes no Node isolado (`3320`) e duas vezes no `workerd` (`8876`), com 4 testes por rodada. Os casos adicionais verificam o bloqueio da exclusão definitiva em lote e sem capacidade explícita, a restauração que permanece pendente em HTTP 202, a recuperação do card e do destaque e a confirmação do progresso por `Range` antes de reenviar dados.

O upload e a substituição foram exercitados com respostas simuladas. A validação com o Google Drive real depende da pasta isolada descrita em [OWNER_ACTIONS.md](OWNER_ACTIONS.md).
