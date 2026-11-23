# Recuperação do painel de filmes

O domínio da Vercel encaminha `/api/auth/*` e `/api/admin/*` ao Worker `cine-pomp`. A senha deve existir como Secret no Worker de produção. Um HTTP 503 em `POST /api/auth/login` indica que a administração está desabilitada por ausência de configuração. Um HTTP 401 indica que o Worker recebeu uma senha inválida. O preview Cloudflare mantém o painel desabilitado.

## Redefinir o acesso

1. Entre na conta Cloudflare que administra o Worker `cine-pomp` com uma identidade autorizada a gerenciar seus segredos. Verifique a conta, o Worker e o ambiente de produção no painel antes de continuar.
2. Obtenha aprovação específica para a alteração em produção. Gere uma senha forte em um gerenciador e configure `ADMIN_PASSWORD` como Secret na seção de variáveis e segredos do Worker. Se houver `ADMIN_TOKEN_SECRET` separado e a redefinição também precisar revogar sessões, gire esse Secret no mesmo procedimento autorizado. A troca de senha por si só revoga sessões quando a chave é derivada da senha.
3. A alteração de secrets pode criar e publicar uma versão do Worker. Registre a versão, confirme que não há publicação Git concorrente e verifique o deployment ativo. Use o procedimento de versões da Cloudflare quando for necessário preparar a mudança sem ativá-la imediatamente.
4. No domínio público, abra Filmes, entre no painel com a nova senha e confira se a lista administrativa carrega. Saia e confirme que a rota administrativa volta a responder 403 sem sessão.

A autenticação e a autorização do operador na Cloudflare são o mecanismo de verificação de identidade para a recuperação. Guarde a nova senha no gerenciador autorizado da equipe. [Documentação de segredos da Cloudflare](https://developers.cloudflare.com/workers/configuration/secrets/)
