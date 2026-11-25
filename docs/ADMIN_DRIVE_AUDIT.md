# Auditoria Admin e Google Drive · 2026-11-25

Base analisada `20401e6`.

| Ponto | Node | Cloudflare Worker |
| --- | --- | --- |
| Exclusão administrativa | Registrava `removed_by_admin`, sem conferir o histórico antes de incluir arquivos em `syncDriveFolderById`. | DELETE filtrava `cat.movies` e enviava o snapshot inteiro. Não registrava a exclusão administrativa. |
| Escrita no Drive | PUT e DELETE gravavam o catálogo local. Requisições Google lidavam com leitura e registro de canal de notificações. | PUT e DELETE gravavam estado do app no Durable Object. Não operavam upload, edição, lixeira ou movimentação no Drive. |
| Estado após reinício | A leitura preferia o JSON raiz ao fallback temporário e não filtrava exclusões administrativas na carga. As escritas não eram atômicas nem confirmavam persistência. | `__CATALOG_STATE__` era mesclado com `public/drive_catalog.json` por ID de catálogo. Ausência no DO deixava a semente repor o registro e um catálogo vazio caía na semente. O histórico enviado ao DO era truncado para 100. |
| GET e sincronização | O GET do catálogo é leitura. As sincronizações vêm do scheduler, webhook ou rotas administrativas. | O GET disparava cold start, refresh ou revalidação em segundo plano. O cron e a rota administrativa também chamavam a sincronização. Esta revisão do Worker ainda não expõe a rota de webhook do Node. |
| Corrida | A descoberta e o enriquecimento aguardam operações externas. A sincronização inseria o resultado antigo após esses awaits. O reconcile substituía a coleção a partir da iteração anterior. | Snapshots de diferentes isolates podiam ser gravados em sequência no DO sem comparar suas versões. |

O frontend analisado chama os POSTs explícitos de sincronização e reconciliação nos controles administrativos. A leitura do catálogo podia ativar sincronização mesmo sem esses POSTs, pelo comportamento do Worker.

Exclusões antigas feitas somente no Worker não podem ser inferidas pela ausência na lista. Reimportar um histórico confiável ou excluir novamente gera o estado verificável. Exclusões administrativas legadas já registradas no Node podem ser migradas pelo ID.
