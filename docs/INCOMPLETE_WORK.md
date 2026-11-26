# Trabalho incompleto

| Item | Decisão | Motivo |
| --- | --- | --- |
| PRs #37, #38, #40 e #41 | Preservar e integrar em ordem planejada. | Capas e trailers editam o mesmo Durable Object. |
| PRs #1, #2, #7, #11–14, #16, #18, #21, #23, #25, #27, #29 e #35 | Preservar branches e revisar antes de retomar. | Há diffs divergentes e checks não verdes. |
| /v2 e src/frontend/mocks/apiMocks.js | Manter no caminho experimental. | A SPA estável continua sendo a interface pública principal. |
| public/env-config.js versionado | Preservar mudanças locais e validar em cópia. | Build regenera o arquivo com timestamp. |
| Skips de E2E em produção | Manter. | Protegem dados, salas e limites de carga. |
| TODO, FIXME, stubs e WIP | Avaliar no escopo de cada retomada. | Alterações sem verificar os chamadores podem apagar trabalho útil. |

## Inventário em 26/11/2026

- Local: 50 branches e 31 worktrees no instante da checagem, incluindo as três worktrees desta entrega. Para obter a lista atual, use `git branch --list` e `git worktree list`.
- A busca `git log --all -i --grep='^WIP:'` não encontrou commits com esse prefixo nas refs locais. A busca delimitada de TODO, FIXME e XXX encontrou menções em auditorias e uma sinopse. Nenhuma alteração de código resultou desses marcadores.
- PRs #43, #45 e #46 do Antigravity já estão na main. O backend em #48 usa seus contratos e preserva os commits da interface.
- Os testes de navegador continuam fora do workflow CI atual. Mantenha as exclusões de escrita em produção e valide os cenários interativos nos ambientes isolados antes da publicação.
