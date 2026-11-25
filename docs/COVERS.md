# Capas buscadas na web

O Node e o Worker usam `src/shared/cover-finder.mjs`. Configure `COVER_SOURCES` como uma lista separada por vírgula. A ordem padrão efetiva é Wikipedia, DuckDuckGo, iTunes Brasil, Bing e Google Imagens. `google_cse` entra no início quando `GOOGLE_CSE_API_KEY` e `GOOGLE_CSE_ID` estão configurados. `tmdb` exige inclusão explícita na lista e credencial. As capas e os metadados existentes do TMDB são preservados.

O buscador só baixa imagens de hosts aprovados, valida endereços DNS e cada redirecionamento e exige um cabeçalho JPEG, PNG ou WebP válido. O Worker preserva o original de até 2 MiB. O Node grava em `public/posters/`, ignorado pelo Git. O Worker usa `CINE_POSTERS` se houver binding, com fallback para a tabela `covers` do Durable Object SQLite. A API serve pela origem do site com hash, cache imutável e ETag.

## Agente local no Windows

1. Instale as dependências do projeto com `npm ci`. Configure `ADMIN_PASSWORD` no `.env` local, fora do Git.
2. Em uma janela PowerShell, a partir da raiz do repositório, execute `npm run covers:agent -- --once --url http://127.0.0.1:3000`. Sem `--once`, o agente busca a cada cinco minutos.
3. No Agendador de Tarefas do Windows, configure o programa `npm.cmd`, os argumentos `run covers:agent -- --once` e o diretório de início como a raiz do repositório. Use uma recorrência de cinco minutos e selecione a opção de não iniciar outra instância se a anterior estiver em execução. Use o ambiente já autenticado do mantenedor.
4. Para medir sem gravar, execute `npm run covers:agent -- --dry-run --prod --report resultados-capas.json`. A opção usa o catálogo público como entrada e não autentica nem escreve no serviço.

## Validação e reparo autorizado

Configure o preview da Vercel com `scripts/create-isolated-preview-config.mjs` e valide o par com `scripts/verify-isolated-preview.mjs`. Use um Worker dedicado com estado e catálogo de teste, configuração administrativa exclusiva, `RELEASE_SHA` e `CINE_COVER_TEST_DATA=1`. Não use o catálogo oficial como fixture.

Depois de verificar a mesma revisão publicada, execute `npm run covers:agent -- --fill --prod`. A operação grava o snapshot local em `backups/`, então a API registra outro snapshot privado antes de agendar as fichas elegíveis. Confira `/api/admin/covers/status` e `/api/admin/covers/jobs`. Depois de o Worker processar a fila, `npm run covers:agent -- --once --prod` procura as fichas que terminaram em `not_found`. As travas e as capas TMDB ficam preservadas. Registre as contagens antes e depois em [COVERS_REPORT.md](COVERS_REPORT.md).
