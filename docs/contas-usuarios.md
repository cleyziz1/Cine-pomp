# Contas de usuário (login, cadastro e personagem)

- Tela de entrada em `public/account.js` + `public/account.css`. Sem conta, o site abre a tela "Entrar / Criar conta".
- Cadastro pede usuário, senha, nome de exibição e um dos 12 personagens originais (`public/assets/characters/<id>.webp` nos personagens ilustrados com fallback automático para `<id>.svg`).
- Logado, o nome e o emoji do personagem são gravados nas chaves que as salas já usam
  (`cp_user_name`, `cine_pompeia_name`, `cp_user_avatar`, `cp_identity_confirmed`), então Filmes, Outros conteúdos e Lives
  entram direto, inclusive por link de convite.
- API comum (`src/shared/user-accounts.mjs`): `POST /api/account/register`, `POST /api/account/login`,
  `GET|PATCH /api/account/me`, `POST /api/account/logout`, `GET /api/account/characters`.
  A sessão vai no cabeçalho `X-Cine-Session` (não usa `Authorization`, que é do admin).
- Senhas: PBKDF2-SHA256 (100 mil iterações, sal aleatório). Sessões: token aleatório de 32 bytes; o banco guarda só o SHA-256. Validade 180 dias.
- Banco no Worker: Cloudflare D1 `cine-pomp-users` (binding `USERS_DB` em `wrangler.jsonc`). As tabelas são criadas na primeira requisição.
  Sem o binding (staging/previews), a API responde 503 e a tela oferece "Continuar sem conta por enquanto".
- Servidor local (`server.js`): mesmo código, com arquivo `.cine-users.json` (ou `CINE_USERS_FILE`), fora do git.
- Trocar as imagens dos personagens: substituir os SVGs mantendo o mesmo `id` (ou mudar `characterImage` em `account.js`).
