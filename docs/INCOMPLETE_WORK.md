# Trabalho incompleto

| Item | Decisão | Motivo |
| --- | --- | --- |
| PRs #37, #38, #40 e #41 | Preservar e integrar em ordem planejada. | Capas e trailers editam o mesmo Durable Object. |
| PRs #1, #2, #7, #11–14, #16, #18, #21, #23, #25, #27, #29 e #35 | Preservar branches e revisar antes de retomar. | Há diffs divergentes e checks não verdes. |
| /v2 e src/frontend/mocks/apiMocks.js | Manter no caminho experimental. | A SPA estável continua sendo a interface pública principal. |
| public/env-config.js versionado | Preservar mudanças locais e validar em cópia. | Build regenera o arquivo com timestamp. |
| Skips de E2E em produção | Manter. | Protegem dados, salas e limites de carga. |
| TODO, FIXME, stubs e WIP | Avaliar no escopo de cada retomada. | Alterações sem verificar os chamadores podem apagar trabalho útil. |
