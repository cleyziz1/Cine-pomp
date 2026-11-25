# Auditoria Rápida da Interface Admin & Sincronização com Google Drive (`docs/ADMIN_UI_AUDIT.md`)

**Data:** 2026-11-25  
**Escopo:** Front-end ativo em produção (`public/index.html`, `public/app.js`, `public/style.css`, `public/theme-redesign.css`) — SPA JS puro (`v1`).

---

## 1. Mapeamento dos Fluxos Administrativos Atuais em `public/app.js`

| Operação | Localização em `public/app.js` | Endpoint Atual | Problemas Identificados |
| --- | --- | --- | --- |
| **Exclusão na lista do gerenciador** | `renderManagerMoviesList` (`L3389–3413`) | `DELETE /api/drive/movies/:id` | Sem modal de confirmação claro, sem escolha entre lixeira do Drive e exclusão definitiva (com confirmação de título), usa `alert()`, recarrega toda a grade (`renderCatalogFromMoviesList`), não exibe estado no Drive nem toast de 10 s com `"Desfazer"`. |
| **Exclusão no modal de detalhes** | `deleteDriveMovieBtn` (`L3830–3855`) | `DELETE /api/drive/movies/:id` | Usa `confirm()` nativo simples, sem opção de lixeira vs exclusão definitiva, sem lápide/aba `"Removidos"` e sem desfazer. |
| **Edição / Adição de filme** | `populateSingleMovieFormForEdit` (`L2756–2775`) & `addSingleMovieForm` (`L3644–3706`) | `PUT /api/drive/movies/:id` / `POST /api/drive/movies` | Não separa `"Salvo no catálogo ✔"` de `"Salvo no Drive ✔ / ⏳ / ⚠"`, fecha o modal abruptamente, não tem upload de imagem nem pré-visualização validada no formulário, nem checkbox `"Renomear o arquivo no Drive"` (desmarcado por padrão). |
| **Sincronização manual de pasta** | `syncFolderForm` (`L3491–3562`) | `POST /api/drive/sync-folder` (com fallback `scanDriveFolderClientSide` via proxies externos `allorigins`/`corsproxy`) | O fallback cliente via proxies públicos terceiros reimportava itens sem respeitar lápides do servidor; deve ser removido para que a sincronização seja exclusivamente autenticada no servidor por ação explícita do admin. |
| **Reconciliação manual** | `reconcileDriveBtn` (`L3564–3607`) | `POST /api/drive/reconcile` | Disparado apenas por clique do admin (correto), mas usava mensagens cruas de erro. |
| **Abertura do painel Admin + Polling de 60 s** | `openDriveManager` (`L3234`) & `setInterval(..., 60000)` (`L3253–3276`) | `GET /api/drive/sync-status` | **CAUSA DO RETORNO DE FILMES EXCLUÍDOS:** no Worker (`src/worker.js:2174–2179`), `GET /api/drive/sync-status` dispara `reconcileDriveFolderWorker(..., { trigger: 'status_poll' })` sempre que `lastCompletedMs` tem mais de 60 s! Como `public/app.js` chamava `/api/drive/sync-status` automaticamente a cada 60 s para todos os visitantes visíveis **e** ao abrir o modal Admin, o Worker reescaneava a pasta pública do Drive sem lápide persistente e o filme excluído voltava ao atualizar a página. |
| **Carregamento do catálogo** | `loadDriveStreamingCatalog` (`L2323–2378`) | `GET /api/drive/catalog` | Apenas leitura (`GET`), sem disparar `sync-folder`/`reconcile`, mas misturava backup antigo de `localStorage` quando offline. |

---

## 2. Ações Imediatas Executadas no Front-end

1. **Remoção total de sincronização automática no carregamento/polling:**
   - Removido o `setInterval` de 60 s que consultava `/api/drive/sync-status` em segundo plano (`L3253–3276`) e removida a chamada automática a `/api/drive/sync-status` em `openDriveManager()` (`L3234`), além da remoção do fallback `scanDriveFolderClientSide` por proxies terceiros.
   - Em conjunto com o PR #33 (`0186259` — lápides por ID e remoção do auto-sync em `GET /api/drive/catalog` e `GET /drive_catalog.json`), nenhuma leitura (`GET`) dispara sincronização; `sync-folder` e `reconcile` ocorrem **exclusivamente** quando o administrador clica nos respectivos botões.
2. **Novos Componentes Admin (Tarefas 1 a 8) com Detecção de Feature:**
   - **Tarefa 1:** Faixa superior de estado do Drive (`#adminDriveStatusBanner`) via `GET /api/admin/drive/status` (`"Drive: escrita liberada ✅"`, `"Somente leitura ⚠️: configurar conta de serviço (veja docs/ADMIN_DRIVE.md)"` ou erro claro em português com link para o runbook).
   - **Tarefa 2:** Modal dedicado de exclusão (`#adminDeleteConfirmModal`) com padrão seguro na lixeira (`"Remove do Cine Pompeia e envia o arquivo para a lixeira do Google Drive (recuperável por 30 dias)."`), e seção vermelha separada `"Excluir definitivamente do Drive"` bloqueada até digitar exatamente o título do filme.
   - **Tarefa 3:** Caixas de seleção por filme, `"Selecionar visíveis"`, barra fixa `#adminBulkActionBar` com `"Excluir selecionados"`, atualização otimista sem piscar o catálogo inteiro, reversão em caso de recusa e status por item (`"✔ Enviado para a lixeira"`, `"↪ Movido para _Removidos"`, `"⏳ Tentando de novo"`, `"⚠ Falhou: <motivo>"` + botão `"Tentar de novo"`).
   - **Tarefa 4:** Aba `"Removidos"` com lápides (data, motivo, estado no Drive e botão `"Restaurar"`) + toast de 10 s `"Filme excluído. Desfazer"` após cada exclusão.
   - **Tarefa 5:** Edição com indicadores separados (`"Salvo no catálogo ✔"` e `"Salvo no Drive ✔ / ⏳ / ⚠"`), 3 caminhos de capa (upload de imagem validado por MIME e tamanho `≤ 5 MB`, URL colada, ou escolha entre candidatos/cenas do TMDB), pré-visualização antes de salvar e checkbox `"Renomear o arquivo no Drive"` desmarcado por padrão.
   - **Tarefa 6:** Selos de apoio à decisão (`"Sem áudio compatível"`, `"Áudio em inglês"`, `"Idioma não identificado"`, `"Possível áudio cortado"`) combinados ao filtro `"Com problema de áudio"` e à seleção em massa.
   - **Tarefa 7:** Fluxo `"Enviar filme"` e `"Substituir arquivo"` com detecção de feature para sessão retomável do Google Drive (`POST /api/admin/drive/uploads/session`), barra de progresso, pausar/retomar, tentar de novo e substituição mantendo título/capa.
   - **Tarefa 8:** Tradução amigável de todos os códigos/erros para português claro, sem jamais expor tokens, chaves ou IDs sensíveis.
