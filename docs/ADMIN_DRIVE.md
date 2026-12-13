# Operação do catálogo e Google Drive

## Fase 1

Excluir pelo painel retira o filme do catálogo e registra seu ID do Drive. As sincronizações automáticas e a semente ignoram esse ID. O mesmo nome em um novo arquivo continua elegível. O arquivo excluído continua no Google Drive nesta fase.

- Consulte `GET /api/drive/removed` com uma sessão administrativa.
- Restaure com `POST /api/drive/movies/<id>/restore` ou faça uma nova adição explícita por link. O histórico administrativo exposto omite os snapshots, que ficam no armazenamento do servidor.
- No Node, o JSON primário e o fallback mantêm uma revisão. O processo publica a cópia de leitura separadamente. Para testes, `CINE_CATALOG_FILE` recebe o caminho de um catálogo descartável.
- No Worker, o Durable Object rejeita uma escrita com revisão antiga. Repita a operação em um 409. Em 503, verifique o binding e o estado do Worker antes de tentar novamente.
- A leitura da SPA, inclusive `refresh=1`, não é uma operação de sincronização. Use o botão administrativo que chama o POST. A verificação em produção deve ficar em leitura.

Não use a pasta oficial durante validações que alteram o Drive. O preparo da pasta de teste e do secret está em [OWNER_ACTIONS.md](OWNER_ACTIONS.md).

## Envio e remoção de filmes pelo painel (sem abrir o Drive)

A aba **☁️ Enviar / Substituir Arquivo** do painel administrativo envia o vídeo direto para a pasta do catálogo no Google Drive e já cadastra o filme (título, ano, capa e gêneros pelo TMDB). O navegador manda os bytes direto ao Google em blocos de 32 MB, com pausar/retomar; o servidor só abre a sessão retomável (`POST /api/admin/drive/uploads/session`) e, no fim, confere o arquivo e registra o filme (`POST /api/admin/drive/uploads/complete`). Substituir um arquivo mantém título, capa e ID do filme e manda o arquivo antigo para a lixeira do Drive.

Excluir um filme pelo painel, com o Drive conectado, retira o filme do site e manda o vídeo para a lixeira do Drive (recuperável por 30 dias). A aba **Removidos** restaura os dois.

### Configuração única (dono do projeto)

Contas de serviço não têm espaço no Drive pessoal, então o envio usa a conta Google dona da pasta, conectada por OAuth:

1. No [Google Cloud Console](https://console.cloud.google.com/), no mesmo projeto da chave `GOOGLE_DRIVE_API_KEY`, ative a **Google Drive API**.
2. Em **APIs e serviços → Tela de consentimento OAuth**, escolha *Externo*, preencha nome e e-mail e clique em **Publicar app** (status *Em produção*). Em modo *Teste* o Google invalida a conexão a cada 7 dias. O aviso de "app não verificado" é esperado; clique em *Avançado → Acessar*.
3. Em **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo *Aplicativo da Web*, com o URI de redirecionamento autorizado:
   `https://cine-pomp.cz-santosf.workers.dev/api/drive/oauth/callback`
   (para o servidor Node local, acrescente `http://localhost:3000/api/drive/oauth/callback`).
4. No painel da Cloudflare, em **Workers → cine-pomp → Settings → Variables and Secrets**, adicione como *Secret* `GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET` com os valores do passo 3. No Node, use o `.env`.
5. Abra o site, entre no painel administrativo e clique em **🔗 Conectar Google Drive**. Escolha a conta dona da pasta e permita o acesso ao Drive.

O token permanente fica no armazenamento privado do Worker (Durable Object, chave `drive_oauth`) ou em `<catálogo>.drive-oauth.json` no Node, nunca no catálogo público. **Desconectar** no painel apaga esse token. Um `GOOGLE_OAUTH_REFRESH_TOKEN` definido no ambiente tem prioridade sobre o salvo pelo painel, e a conta OAuth tem prioridade sobre `GOOGLE_SERVICE_ACCOUNT_JSON`.
