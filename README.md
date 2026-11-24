# 🍿 CINE POMPEIA — Cinema Virtual Privado & Streaming via Google Drive

Plataforma privada de cinema virtual sincronizado com reprodução de vídeos armazenados no **Google Drive**. O servidor Node aceita até **20 amigos**, com poltronas `A1–D5` e Socket.IO. O frontend hospedado ainda usa o caminho PeerJS na sala de filmes.

## ✨ Recursos

- **☁️ Streaming Conectado ao Google Drive:**
  - **Sincronizador de Pasta Inteira:** Cole o link de uma pasta pública do seu Google Drive (`https://drive.google.com/drive/folders/...`) para importar automaticamente todos os vídeos da pasta com capa, fundo widescreen, nota, ano e sinopse preenchidos automaticamente.
  - **Adição Individual de Filmes:** Adicione links individuais do Google Drive com preenchimento automático de pôster.
  - **Proxy de Stream para Arquivos Grandes (`/api/gdrive/stream/:fileId`):** Contorna a tela de aviso de antivírus do Google Drive para arquivos de múltiplos gigabytes e oferece suporte a `Range Requests (HTTP 206)` para avançar/voltar na timeline instantaneamente.
- **⚡ Sincronia em Tempo Real (WebSockets):**
  - Quando o Anfitrião (`👑`) aperta **Play**, **Pause** ou altera o tempo do filme (`-10s`, `+10s`, barra de progresso), o servidor envia o estado de reprodução aos participantes.
  - **🎬 Claquete 3-2-1-PLAY** com sinal sonoro e visual sincronizado.
  - **💡 Modo Luzes Apagadas**, **Chat em Tempo Real** e **Reações Flutuantes** saindo da poltrona de cada amigo.

## 🚀 Como Executar

1. Instale as dependências:
   ```bash
   npm install
   ```
2. Copie o arquivo `.env.example` para `.env` (opcionalmente informe sua `TMDB_API_KEY` para busca automática de pôsteres):
   ```bash
   cp .env.example .env
   ```
3. Inicie o servidor:
   ```bash
   npm start
   ```
4. Acesse em `http://localhost:3000`.
