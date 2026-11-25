# Auditoria de Capas, Notas e Painel de Identificação (`docs/COVERS_UI_AUDIT.md`)

**Data:** 2026-11-25  
**Agente:** Antigravity  
**Base auditada:** `origin/main` (`151b4f6`) + reprodução somente leitura em `https://cine-pomp.vercel.app`

---

## 1. Diagnóstico no Código Front-end (`public/poster-renderer.js`, `public/app.js`, `public/index.html`)

### 1.1. Origem e Ordem Anterior de Tentativa de Capas
1. Em `public/app.js:2605–2613` (`createPosterCardHtml`), o cliente injetava forçadamente um caminho sintético `posterFallbackUrl = "/media_cache/<driveFileId>/poster_fallback.jpg"` em todo filme, mesmo quando esse derivado nunca havia sido gerado ou publicado.
2. Em `public/poster-renderer.js:23–43` (`buildPosterChain`), a ordem tentada era:
   `movie.poster → movie.posterUrl → movie.posterLocal → movie.posterFallbackUrl → movie.thumbnail → /assets/poster-placeholder.svg`
   - **Problema 1 (ordem invertida):** `posterLocal` vinha *depois* de `poster`/`posterUrl`, e `backdrop` recortado **não fazia parte** da cadeia de fallback do card.
   - **Problema 2 (duplo disparo no `onerror`):** `public/poster-renderer.js:122` registrava `onerror="window.handlePosterFallback(this)"` inline **e** `public/app.js:2654–2656` registrava simultaneamente `posterImg.addEventListener('error', () => window.handlePosterFallback(posterImg))`. Assim, cada erro HTTP/decodificação disparava `handlePosterFallback` **duas vezes seguidas** para a mesma falha, saltando etapas intermediárias da cadeia.
   - **Problema 3 (placeholder genérico "Capa indisponível"):** ao esgotar a cadeia, `imgEl.src` caía em `/assets/poster-placeholder.svg`, cujo SVG estático (`public/assets/poster-placeholder.svg:26`) renderiza literalmente `"Capa indisponível"` sem título nem ano do filme, deixando todos os cards novos visualmente idênticos.
   - **Problema 4 (prioridade de carregamento):** os 8 primeiros cards recebiam `loading="eager"` mas **sem** `fetchpriority="high"`.

### 1.2. Origem da Nota `"8.0"` Inventada
1. Quando o servidor cadastra um filme recém-descoberto sem correspondência confirmada no TMDB (`identificationStatus: "pending"`, `posterSource: "ffmpeg_frame_fallback"`, `tmdbId: null`), grava `rating: "8.0"`.
2. No front-end, `public/app.js` exibia a estrela em três pontos (`createPosterCardHtml` `L2611`, `renderCatalogFromMoviesList` `L2288` / `syncHeroBannerWithActiveCatalog` `L3977`, e `openMovieDetailModal` `L5139`) testando apenas `Number(item.rating) > 0`, aceitando cegamente o `"8.0"` sintético de fichas não identificadas.
3. Além disso, `public/index.html` trazia textos iniciais fixos `⭐ 8.5` / `★ 8.5` em `#detailRatingBadge` (`L551`) e `#heroRating` (`L741`).

### 1.3. Por que a Auditoria do Admin Mostrava "Tudo OK"
1. Na lista administrativa (`public/app.js:4618`), `hasRealPoster` verificava apenas `!String(m.poster).includes('poster-placeholder')`. Como os filmes novos tinham `m.poster = "/media_cache/<id>/poster_fallback.jpg"`, recebiam selo verde **`Capa OK`** mesmo com a imagem falhando no navegador.
2. Em `loadAdminMoviesHealth` (`public/app.js:2985–3008`), campos ausentes caíam em `|| 'OK'` (`seekAudioStatus || 'OK'`, `durationStatus || 'OK'`), pintando itens não verificados como saudáveis.

---

## 2. Reprodução em Produção (`https://cine-pomp.vercel.app/api/drive/catalog`)

Consulta somente leitura realizada em `2026-11-25T20:47Z` sobre os **38 filmes** publicados em produção:
- **12 de 38 filmes** são fichas recém-sincronizadas (`identificationStatus: "pending"`, `posterSource: "ffmpeg_frame_fallback"`, `rating: "8.0"`) cujo `poster` aponta para `/media_cache/<driveFileId>/poster_fallback.jpg`. Como esses arquivos não existem nos assets estáticos do Worker e `wrangler.jsonc` usa `"not_found_handling": "single-page-application"`, o servidor responde **`HTTP 200` com `Content-Type: text/html`** (HTML da SPA em vez de JPEG), disparando `onerror` no `<img>` e caindo em `"Capa indisponível"` com estrela `⭐ 8.0`.
- **26 de 38 filmes** têm `posterSource: "tmdb_pt_br"` apontando para `https://image.tmdb.org/t/p/w500/...` e respondem **`HTTP 200` com `Content-Type: image/jpeg`**.

### Tabela Completa por Filme em Produção (URL Pedida e Status HTTP)

| # | Filme (Ano) | Nota Atual | Origem (`posterSource`) | URL Principal Pedida pelo Card | Status e Tipo |
| --- | --- | --- | --- | --- | --- |
| 1 | F1 O Filme (2025) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1_rr0l7kQOl5SXB4gqC1h7_9P0ipf0ppg/poster_fallback.jpg` | `200 text/html` ❌ |
| 2 | Carros 2 JohnL (2011) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1jS2wCZNRC1UGKGp8wnr071tvCy9sEyXv/poster_fallback.jpg` | `200 text/html` ❌ |
| 3 | A Odisseia (2026) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1o3tzrBwMda8JTn6GlO18KiEeVXry2uTq/poster_fallback.jpg` | `200 text/html` ❌ |
| 4 | Pinóquio (2024) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1xXQ0H3hGp6AebnCnYzqI8f2_V5z8_ELk/poster_fallback.jpg` | `200 text/html` ❌ |
| 5 | Transformers O Inicio (2024) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1CRYwyIIbYagl2OoLmnDXCpF3o-HwNPRG/poster_fallback.jpg` | `200 text/html` ❌ |
| 6 | O Corcunda de Notre Dame (1996) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1r8uNx15lwZ4QP8-nibkn1MOnOR0syWGX/poster_fallback.jpg` | `200 text/html` ❌ |
| 7 | Looney Tunes O Filme O Dia Que a Terra Explodiu (2024) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1EtEmnPhtYIDIF3oAa01MsCDDOmv55LhD/poster_fallback.jpg` | `200 text/html` ❌ |
| 8 | Gigantes de Aço (2011) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1v6qrwr5LE0u5bf0eeroUD2NclaiwwOFT/poster_fallback.jpg` | `200 text/html` ❌ |
| 9 | Carros 3 - (Series Zoiudo) (2024) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/15N-F1ool-2pV6IqH711n5x89Q9-gPi3Y/poster_fallback.jpg` | `200 text/html` ❌ |
| 10 | Batman Morte em Família (2020) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1EYU-cIO4zuxZoauMyRd9SRNQ5m91k0LP/poster_fallback.jpg` | `200 text/html` ❌ |
| 11 | Batman A Queda do Morcego - Parte 1 (2026) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1AFR28O89wGrpGclM2SdFh-2m02311VyV/poster_fallback.jpg` | `200 text/html` ❌ |
| 12 | Bambi (1942) | `8.0` (inventada) | `ffmpeg_frame_fallback` | `/media_cache/1eFFQ50pMvpRYlZpGLabdreQQsEJYgbeO/poster_fallback.jpg` | `200 text/html` ❌ |
| 13 | O Espetacular Homem-Aranha (2012) | `7.0` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/fSbqPbqXa7ePo8bcnZYN9AHv6zA.jpg` | `200 image/jpeg` ✔ |
| 14 | Moana: Um Mar de Aventuras (2016) | `7.6` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/4JeejGugONWpJkbnvL12hVoYEDa.jpg` | `200 image/jpeg` ✔ |
| 15 | Homem-Aranha 2 (2004) | `7.5` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/olxpyq9kJAZ2NU1siLshhhXEPR7.jpg` | `200 image/jpeg` ✔ |
| 16 | O Espetacular Homem-Aranha 2: A Ameaça de Electro (2014) | `6.6` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/c3e9e18SSlvFd1cQaGmUj5tqL5P.jpg` | `200 image/jpeg` ✔ |
| 17 | Homem-Aranha 3 (2007) | `6.4` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/qFmwhVUoUSXjkKRmca5yGDEXBIj.jpg` | `200 image/jpeg` ✔ |
| 18 | Homem-Aranha: Longe de Casa (2019) | `7.4` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/4q2NNj4S5dG2RLF9CpXsej7yXl.jpg` | `200 image/jpeg` ✔ |
| 19 | Homem-Aranha: Sem Volta Para Casa (2021) | `8.0` (TMDB) | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/fVzXp3NwovUlLe7fvoRynCmBPNc.jpg` | `200 image/jpeg` ✔ |
| 20 | Homem-Aranha: Um Novo Dia (2026) | `8.5` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/x0nvYzQpyJc5pdT9lMnkMuYAg0O.jpg` | `200 image/jpeg` ✔ |
| 21 | O Resgate do Soldado Ryan (1998) | `8.2` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/hMLxNLCXRDd62acfCBn6mIyW1HU.jpg` | `200 image/jpeg` ✔ |
| 22 | Harry Potter e o Prisioneiro de Azkaban (2004) | `8.0` (TMDB) | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/1HdMUghqlgOIvbsU9ZtO40IPRzl.jpg` | `200 image/jpeg` ✔ |
| 23 | Procurando Nemo (2003) | `7.8` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/djbivExXSZb0sTO8uYaaQC5vMRM.jpg` | `200 image/jpeg` ✔ |
| 24 | Chicago P.D.: Distrito 21 (2014) | `8.4` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/3k9YHHlENlcIT8g2BqeXsaDI2Hh.jpg` | `200 image/jpeg` ✔ |
| 25 | Lilo & Stitch (2025) | `7.8` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/ottRXMCQ9jPB318syTcfIdtJWIE.jpg` | `200 image/jpeg` ✔ |
| 26 | A Princesa e o Sapo (2009) | `7.2` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/z21DCxiT2h0AnZsqp8VjFdHJw0N.jpg` | `200 image/jpeg` ✔ |
| 27 | Barbie: Escola de Princesas (2011) | `7.6` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/3jNK0WP5qDewsdJQl88qFy3Xu8v.jpg` | `200 image/jpeg` ✔ |
| 28 | Uma Sexta-Feira Mais Louca Ainda (2025) | `6.8` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/zAeOSpIY5FfaF4RhuZgUWyWF0VH.jpg` | `200 image/jpeg` ✔ |
| 29 | Velozes & Furiosos 7 (2015) | `7.2` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/spydMyyD81HjGJVwZvjajkrWW1h.jpg` | `200 image/jpeg` ✔ |
| 30 | Bird Box (2018) | `6.8` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/kTHDVXVTT62gJY9WfZnaXdmtvZE.jpg` | `200 image/jpeg` ✔ |
| 31 | Por Água Abaixo (2006) | `6.3` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/w6ODQ3TOsBtI1gDRYfQ4nucA1Qj.jpg` | `200 image/jpeg` ✔ |
| 32 | Capitão América Guerra Civil (2016) | `7.5` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/dsvUR5aEVSkB1Sro7nT6Khqik71.jpg` | `200 image/jpeg` ✔ |
| 33 | Coração Selvagem (2026) | `7.3` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/n4PJa4xVo4SjIsBvTA0yGMKjTBh.jpg` | `200 image/jpeg` ✔ |
| 34 | Hot Wheels AcceleRacers 1: Ignição (2005) | `8.1` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg` | `200 image/jpeg` ✔ |
| 35 | Hot Wheels AcceleRacers 2: A Velocidade do Silêncio (2005) | `8.2` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg` | `200 image/jpeg` ✔ |
| 36 | Hot Wheels AcceleRacers 3: Ponto de Ruptura (2005) | `8.3` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg` | `200 image/jpeg` ✔ |
| 37 | Hot Wheels AcceleRacers 4: A Corrida Final (2005) | `8.5` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg` | `200 image/jpeg` ✔ |
| 38 | Barbie: A Princesa e a Pop Star (2012) | `7.4` | `tmdb_pt_br` | `https://image.tmdb.org/t/p/w500/dMxSConpq47TFVTV6tcBTNIVvZp.jpg` | `200 image/jpeg` ✔ |
