(() => {
  if ('serviceWorker' in navigator && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === 'function') {
    navigator.serviceWorker
      .getRegistrations()
      .then((rs) => {
        rs.forEach((r) => r.unregister().catch(() => {}));
      })
      .catch(() => {});
  }
  if (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function') {
    caches
      .keys()
      .then((ks) => {
        ks.forEach((k) => caches.delete(k).catch(() => {}));
      })
      .catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
  });

  // Inicializa Socket.io com fallback seguro para ambientes Serverless (Vercel / GitHub Pages / Netlify)
  let socket = null;
  let useServerlessP2P = false;
  try {
    if (typeof window.io === 'function') {
      socket = window.io({
        reconnectionAttempts: 2,
        timeout: 1500
      });
    } else {
      useServerlessP2P = true;
    }
  } catch (_) {
    useServerlessP2P = true;
  }

  // Estado local
  let mySocketId = 'user_' + Math.random().toString(36).slice(2, 9);
  let roomState = null;
  let selectedAvatar = '🍿';
  let currentCategory = 'all';
  let currentHeroMovie = null;
  let selectedDetailMovie = null;
  let allDriveMovies = [];
  let hlsInstance = null;
  let isApplyingRemoteSync = false;
  let lastLoadedMediaSignature = '';
  let sessionClockInterval = null;
  let searchDebounceTimer = null;

  // Estado PeerJS (Para funcionar em tempo real mesmo na Vercel / GitHub Pages sem servidor WebSocket)
  let peerInstance = null;
  let isP2PHost = false;
  let hostConnections = new Map(); // peerId -> DataConnection
  let guestConnToHost = null;

  const DEFAULT_LOCAL_MOVIES = [
    {
      id: 'drive_1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU',
      title: 'Homem-Aranha: Um Novo Dia',
      year: '2026',
      rating: '8.5',
      category: 'Ficção & Fantasia',
      featured: true,
      driveFileId: '1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU',
      rawUrl: 'https://drive.google.com/file/d/1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU/view',
      streamUrl: '/api/gdrive/stream/1jHPPYUSl1HEI0KmmBxxWgXogep1jAssU',
      poster: 'https://image.tmdb.org/t/p/w500/x0nvYzQpyJc5pdT9lMnkMuYAg0O.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/subj7knTn4DeS6KS7qI66EQKe9i.jpg',
      overview:
        'É um novo dia para Peter Parker. Combatendo o crime em tempo integral como Homem-Aranha em um mundo que não se lembra mais dele e lidando com a pressão de ver seus antigos amigos seguirem em frente sem sua presença.',
      addedAt: 1794176579000
    },
    {
      id: 'drive_1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ',
      title: 'O Resgate do Soldado Ryan',
      year: '1998',
      rating: '8.2',
      category: 'Lançamentos & Destaques',
      featured: true,
      driveFileId: '1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ',
      rawUrl: 'https://drive.google.com/file/d/1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ/view',
      streamUrl: '/api/gdrive/stream/1NamT9cBP-X-sklL8NZKuZYRiC3FFXzNJ',
      poster: 'https://image.tmdb.org/t/p/w500/hMLxNLCXRDd62acfCBn6mIyW1HU.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/rW2xRFlJRbTnBJlQTSjQmjevIwb.jpg',
      overview:
        'Ao desembarcar na Normandia, no dia 6 de junho de 1944, o capitão Miller recebe a missão de comandar um grupo do segundo batalhão para o resgate do soldado James Ryan.',
      addedAt: 1794176577505
    },
    {
      id: 'drive_1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri',
      title: 'Carros',
      year: '2006',
      rating: '7.0',
      category: 'Animação & Família',
      featured: true,
      driveFileId: '1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri',
      rawUrl: 'https://drive.google.com/file/d/1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri/view',
      streamUrl: '/api/gdrive/stream/1f2Q4WoYpS-0A7Xwgyb881DRAOvmg7Gri',
      poster: 'https://image.tmdb.org/t/p/w500/A7nssMRIPauZhEVf2dzwsf4EALO.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/sd4xN5xi8tKRPrJOWwNiZEile7f.jpg',
      overview:
        'Ao viajar para a Califórnia para a disputa da corrida final da Copa Pistão, o famoso Relâmpago McQueen acaba preso em Radiator Springs e descobre o verdadeiro significado de amizade.',
      addedAt: 1794176577200
    },
    {
      id: 'drive_1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi',
      title: 'Carros 2',
      year: '2011',
      rating: '6.2',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi',
      rawUrl: 'https://drive.google.com/file/d/1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi/view',
      streamUrl: '/api/gdrive/stream/1LMNLyic4K4EPQhVJPPmgBkOdk6c3Vgqi',
      poster: 'https://image.tmdb.org/t/p/w500/fIKaabvE40T39nOIngcZPcPJeYe.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/robYRZk9LxJTwD7GlZCginji5k.jpg',
      overview:
        'O astro das corridas, Relâmpago McQueen, e o carro-guincho, Mate, viajam para disputar o primeiro Grand Prix Mundial, que irá revelar o carro mais veloz do planeta.',
      addedAt: 1794176577100
    },
    {
      id: 'drive_134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH',
      title: 'Toy Story 5',
      year: '2026',
      rating: '8.3',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH',
      rawUrl: 'https://drive.google.com/file/d/134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH/view',
      streamUrl: '/api/gdrive/stream/134ZasWjMLyOFSHBcVtxNXvS_ZshNHLgH',
      poster: 'https://image.tmdb.org/t/p/w500/jTN1hdfP88Km63waezqIN1uUqT3.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/qjTqY5coNiz6sVtPng40IzltsoN.jpg',
      overview:
        'O trabalho de Buzz, Woody, Jessie e do resto da gangue fica exponencialmente mais difícil quando eles enfrentam uma nova ameaça à diversão: a tecnologia.',
      addedAt: 1794174767601
    },
    {
      id: 'drive_17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq',
      title: 'Harry Potter e o Prisioneiro de Azkaban',
      year: '2004',
      rating: '8.0',
      category: 'Ficção & Fantasia',
      featured: true,
      driveFileId: '17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq',
      rawUrl: 'https://drive.google.com/file/d/17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq/view',
      streamUrl: '/api/gdrive/stream/17CjmCYWUpjB8XlwobdKI7fCTE8Va-wpq',
      poster: 'https://image.tmdb.org/t/p/w500/1HdMUghqlgOIvbsU9ZtO40IPRzl.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/htmYEfH7TQgzsXHCnNXxmoYKQtL.jpg',
      overview:
        'É o início do terceiro ano na escola de magia e bruxaria de Hogwarts. Harry, Ron e Hermione têm muito o que aprender, mas Sirius Black escapou de Azkaban.',
      addedAt: 1794174767433
    },
    {
      id: 'drive_1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z',
      title: 'Procurando Nemo',
      year: '2003',
      rating: '7.8',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z',
      rawUrl: 'https://drive.google.com/file/d/1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z/view',
      streamUrl: '/api/gdrive/stream/1FxU_dp2EAkrYdvg1pBXqb-kILHoUnQ5Z',
      poster: 'https://image.tmdb.org/t/p/w500/djbivExXSZb0sTO8uYaaQC5vMRM.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/eCynaAOgYYiw5yN5lBwz3IxqvaW.jpg',
      overview:
        'Nemo, um jovem peixe-palhaço aventureiro, é levado da Grande Barreira de Corais para um aquário. Cabe ao seu pai Marlin e à simpática Dory atravessar o oceano para resgatá-lo.',
      addedAt: 1794173573099
    },
    {
      id: 'drive_1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e',
      title: 'Chicago P.D.: Distrito 21',
      year: '2014',
      rating: '8.4',
      category: 'Séries & Episódios',
      featured: false,
      driveFileId: '1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e',
      rawUrl: 'https://drive.google.com/file/d/1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e/view',
      streamUrl: '/api/gdrive/stream/1TkM-Ch8w6lBDyc3DdJL1rZmdLyBwBd3e',
      poster: 'https://image.tmdb.org/t/p/w500/3k9YHHlENlcIT8g2BqeXsaDI2Hh.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/18KSsDgcGQds7yOMC6MVRTbVJwt.jpg',
      overview:
        'O Distrito 21 do Departamento de Polícia de Chicago é composto pelos policiais uniformizados e pela Unidade de Inteligência que combate o crime organizado.',
      addedAt: 1794173572919
    },
    {
      id: 'drive_1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm',
      title: 'Lilo & Stitch',
      year: '2025',
      rating: '7.8',
      category: 'Animação & Família',
      featured: true,
      driveFileId: '1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm',
      rawUrl: 'https://drive.google.com/file/d/1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm/view',
      streamUrl: '/api/gdrive/stream/1WVL9lFYRRomMsvAibEukp1jrj7VX6CHm',
      poster: 'https://image.tmdb.org/t/p/w500/ottRXMCQ9jPB318syTcfIdtJWIE.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/AcxbOWUbwtIEDisfuhNGHQNfnMK.jpg',
      overview:
        'Stitch, um experimento alienígena, cai no Havaí e é adotado pela jovem Lilo, aprendendo o significado de Ohana (família).',
      addedAt: 1794173572650
    },
    {
      id: 'drive_1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn',
      title: 'A Princesa e o Sapo',
      year: '2009',
      rating: '7.2',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn',
      rawUrl: 'https://drive.google.com/file/d/1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn/view',
      streamUrl: '/api/gdrive/stream/1RFhTNE1ygeKhGa8w5ysN3Vo6UexRXYnn',
      poster: 'https://image.tmdb.org/t/p/w500/z21DCxiT2h0AnZsqp8VjFdHJw0N.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/z21DCxiT2h0AnZsqp8VjFdHJw0N.jpg',
      overview:
        'Trabalhadora e ambiciosa, Tiana sonha em abrir seu próprio restaurante em Nova Orleans, mas tudo muda quando ela conhece o príncipe Naveen transformado em sapo.',
      addedAt: 1794173572491
    },
    {
      id: 'drive_19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN',
      title: 'Barbie: A Princesa e a Pop Star',
      year: '2012',
      rating: '7.4',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN',
      rawUrl: 'https://drive.google.com/file/d/19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN/view',
      streamUrl: '/api/gdrive/stream/19pYQK72iWgHojbZeAJ5cjfmexFoyu4DN',
      poster: 'https://image.tmdb.org/t/p/w500/dMxSConpq47TFVTV6tcBTNIVvZp.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/kCQKdkfNc7Smox53QRalBO3Doe0.jpg',
      overview:
        'A princesa Tori e sua pop star favorita Keira descobrem que têm muito em comum e usam sua magia para trocar de lugar!',
      addedAt: 1794173572331
    },
    {
      id: 'drive_1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2',
      title: 'Barbie: Escola de Princesas',
      year: '2011',
      rating: '7.6',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2',
      rawUrl: 'https://drive.google.com/file/d/1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2/view',
      streamUrl: '/api/gdrive/stream/1WMuYuKP2UCWOrIdeN8twMuBD6DxRC5Y2',
      poster: 'https://image.tmdb.org/t/p/w500/3jNK0WP5qDewsdJQl88qFy3Xu8v.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/jXD8EoKLyiQzfjWc125hrAzcJ07.jpg',
      overview:
        'Blair Willows é sorteada para frequentar a exclusiva Escola de Princesas e descobre um segredo real que pode mudar todo o reino.',
      addedAt: 1794173572169
    },
    {
      id: 'drive_1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_',
      title: 'Uma Sexta-Feira Mais Louca Ainda',
      year: '2025',
      rating: '6.8',
      category: 'Comédia',
      featured: false,
      driveFileId: '1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_',
      rawUrl: 'https://drive.google.com/file/d/1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_/view',
      streamUrl: '/api/gdrive/stream/1vlQOZLfXBkACbwSg4N1x68yzfKZXA8X_',
      poster: 'https://image.tmdb.org/t/p/w500/zAeOSpIY5FfaF4RhuZgUWyWF0VH.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/yQy9Y3p5INwkfTuHSnzYnz4MCV3.jpg',
      overview:
        'Anos depois de Tess e Anna passarem por uma crise de identidade, um novo feitiço faz a família inteira trocar de corpo novamente.',
      addedAt: 1794173249678
    },
    {
      id: 'drive_1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT',
      title: 'Máquina de Guerra',
      year: '2026',
      rating: '7.5',
      category: 'Ação & Aventura',
      featured: true,
      driveFileId: '1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT',
      rawUrl: 'https://drive.google.com/file/d/1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT/view',
      streamUrl: '/api/gdrive/stream/1R9PXGjplmt9f2kCQsQv1DzPpZJe7i3BT',
      poster: 'https://image.tmdb.org/t/p/w500/48h40o6Q97hZaqH0g7bOiXOrImX.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/6yeVcxFR0j08vlv2OlL6zbewm4D.jpg',
      overview:
        'Em sua última missão de treinamento, um engenheiro de combate precisa liderar sua equipe de elite em uma luta pela sobrevivência contra uma máquina mortal.',
      addedAt: 1794173249512
    },
    {
      id: 'drive_11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka',
      title: 'Velozes & Furiosos 7',
      year: '2015',
      rating: '7.2',
      category: 'Ação & Aventura',
      featured: true,
      driveFileId: '11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka',
      rawUrl: 'https://drive.google.com/file/d/11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka/view',
      streamUrl: '/api/gdrive/stream/11PUCi0OoEV2hsP5iZW3E-0IPt5bKL6Ka',
      poster: 'https://image.tmdb.org/t/p/w500/spydMyyD81HjGJVwZvjajkrWW1h.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/ehzI1mVcnHqB58NqPyQwpMqcVoz.jpg',
      overview:
        'Deckard Shaw busca vingança contra Dominic Toretto e sua família. Dom, Brian e toda a equipe se reúnem para mais uma missão impossível.',
      addedAt: 1794172838591
    },
    {
      id: 'drive_1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk',
      title: 'Bird Box',
      year: '2018',
      rating: '6.8',
      category: 'Terror & Suspense',
      featured: true,
      driveFileId: '1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk',
      rawUrl: 'https://drive.google.com/file/d/1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk/view',
      streamUrl: '/api/gdrive/stream/1sOZ4eAXNWvLH8xy76Y5PZqSvcYm9APAk',
      poster: 'https://image.tmdb.org/t/p/w500/kTHDVXVTT62gJY9WfZnaXdmtvZE.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/pDKFL1zcHzEpmz4MJA5JJnRbJeD.jpg',
      overview:
        'Uma misteriosa presença dizima grande parte da sociedade. Cinco anos depois, Malorie e seus dois filhos saem de olhos vendados pelo rio em busca de um abrigo seguro.',
      addedAt: 1794172838434
    },
    {
      id: 'drive_10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ',
      title: 'Por Água Abaixo',
      year: '2006',
      rating: '6.3',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ',
      rawUrl: 'https://drive.google.com/file/d/10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ/view',
      streamUrl: '/api/gdrive/stream/10DYzJO7xYqUwVqyaXGtB7mtmDUf_4TlQ',
      poster: 'https://image.tmdb.org/t/p/w500/w6ODQ3TOsBtI1gDRYfQ4nucA1Qj.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/7xQk3HdCvkNmk3gblDGn9fVnbsT.jpg',
      overview:
        'Roddy St. James, um mimado ratinho de estimação, entra literalmente pelo cano e vai parar em uma agitada cidade subterrânea.',
      addedAt: 1794171659286
    },
    {
      id: 'drive_1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      title: 'Capitão América: Guerra Civil',
      year: '2016',
      rating: '7.5',
      category: 'Ação & Aventura',
      featured: true,
      driveFileId: '1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      rawUrl: 'https://drive.google.com/file/d/1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN/view',
      streamUrl: '/api/gdrive/stream/1XOa5GObpQn2urVO8EeTl2o7omZCTpwXN',
      poster: 'https://image.tmdb.org/t/p/w500/dsvUR5aEVSkB1Sro7nT6Khqik71.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/7FWlcZq3r6525LWOcvO9kNWurN1.jpg',
      overview:
        'Depois do ataque de Ultron, os governos mundiais decidem controlar os Vingadores, colocando o Capitão América em rota de colisão com o Homem de Ferro.',
      addedAt: 1794171659115
    },
    {
      id: 'drive_1UPS01K81aZYh6sofmAUkwBjFYN7D09RH',
      title: 'Coração Selvagem',
      year: '2026',
      rating: '7.3',
      category: 'Ação & Aventura',
      featured: false,
      driveFileId: '1UPS01K81aZYh6sofmAUkwBjFYN7D09RH',
      rawUrl: 'https://drive.google.com/file/d/1UPS01K81aZYh6sofmAUkwBjFYN7D09RH/view',
      streamUrl: '/api/gdrive/stream/1UPS01K81aZYh6sofmAUkwBjFYN7D09RH',
      poster: 'https://image.tmdb.org/t/p/w500/n4PJa4xVo4SjIsBvTA0yGMKjTBh.jpg',
      backdrop: 'https://image.tmdb.org/t/p/original/kpqsljPQtWqPKJBTAEtoXtQZ9Ko.jpg',
      overview:
        'Um ex-soldado ferido e seu cão de guerra aposentado lutam para sobreviver na região selvagem do Alasca após um acidente aéreo.',
      addedAt: 1794170087996
    },
    {
      id: 'drive_1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV',
      title: 'Hot Wheels AcceleRacers 1: Ignição',
      year: '2005',
      rating: '8.1',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV',
      rawUrl: 'https://drive.google.com/file/d/1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV/view',
      streamUrl: '/api/gdrive/stream/1iZOHBAZExihvaMAlTSkcqsxYZRqkqULV',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'O Dr. Tezla convoca os melhores pilotos das equipes Teku e Metal Maniacs para encarar os Reinos de Corrida contra os Racing Drones (4K Remastered).',
      addedAt: 1794169458458
    },
    {
      id: 'drive_1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6',
      title: 'Hot Wheels AcceleRacers 2: A Velocidade do Silêncio',
      year: '2005',
      rating: '8.2',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6',
      rawUrl: 'https://drive.google.com/file/d/1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6/view',
      streamUrl: '/api/gdrive/stream/1yZDOGrt0uDuxJMV49tKtWZLp08WPMmm6',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'Os pilotos Teku e Metal Maniacs enfrentam o Reino da Água e o Reino da Metrópole enquanto os misteriosos Silencerz entram na disputa (4K Remastered).',
      addedAt: 1794169458321
    },
    {
      id: 'drive_1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP',
      title: 'Hot Wheels AcceleRacers 3: Ponto de Ruptura',
      year: '2005',
      rating: '8.3',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP',
      rawUrl: 'https://drive.google.com/file/d/1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP/view',
      streamUrl: '/api/gdrive/stream/1JtQCKY79dzXi4VnicZp-3w3i_j7lKaJP',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'A disputa pelos AcceleChargers se intensifica entre os humanos, os Racing Drones e os Silencerz (4K Remastered).',
      addedAt: 1794169458183
    },
    {
      id: 'drive_1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr',
      title: 'Hot Wheels AcceleRacers 4: A Corrida Final',
      year: '2005',
      rating: '8.5',
      category: 'Animação & Família',
      featured: false,
      driveFileId: '1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr',
      rawUrl: 'https://drive.google.com/file/d/1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr/view',
      streamUrl: '/api/gdrive/stream/1ITsZwQ8Bmk35OQRtdpWSz8bKjk-w_Krr',
      poster: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w500/h5ekLNgBiSvKBdoC8l0rWiNK3Tg.jpg',
      overview:
        'Vert Wheeler enfrenta Gelorum na Corrida Cósmica definitiva enquanto os Teku e Metal Maniacs invadem o quartel-general dos Drones (4K Remastered).',
      addedAt: 1794169458037
    }
  ];

  // Elementos DOM Gerais
  const lobbyModal = document.getElementById('lobbyModal');
  const joinForm = document.getElementById('joinForm');
  const userNameInput = document.getElementById('userNameInput');
  const roomIdInput = document.getElementById('roomIdInput');
  const roomPasswordInput = document.getElementById('roomPasswordInput');
  const lobbyError = document.getElementById('lobbyError');
  const avatarPicker = document.getElementById('avatarPicker');
  const activeRoomsSection = document.getElementById('activeRoomsSection');
  const activeRoomsList = document.getElementById('activeRoomsList');

  const logoHomeBtn = document.getElementById('logoHomeBtn');
  const navCatalogBtn = document.getElementById('navCatalogBtn');
  const navCinemaRoomBtn = document.getElementById('navCinemaRoomBtn');
  const navMovieShort = document.getElementById('navMovieShort');
  const streamingHomeView = document.getElementById('streamingHomeView');
  const cinemaRoomView = document.getElementById('cinemaRoomView');

  const globalSearchInput = document.getElementById('globalSearchInput');
  const globalSearchClearBtn = document.getElementById('globalSearchClearBtn');
  const searchResultsSection = document.getElementById('searchResultsSection');
  const searchResultsTitle = document.getElementById('searchResultsTitle');
  const searchResultsGrid = document.getElementById('searchResultsGrid');
  const backToHomeRowsBtn = document.getElementById('backToHomeRowsBtn');

  // Vitrine Streaming do Google Drive
  const heroBanner = document.getElementById('heroBanner');
  const heroRating = document.getElementById('heroRating');
  const heroYear = document.getElementById('heroYear');
  const heroTitle = document.getElementById('heroTitle');
  const heroOverview = document.getElementById('heroOverview');
  const heroWatchNowBtn = document.getElementById('heroWatchNowBtn');
  const heroManageDriveBtn = document.getElementById('heroManageDriveBtn');
  const streamingRowsContainer = document.getElementById('streamingRowsContainer');

  // Autenticação e Controle de Acesso (RBAC: Admin vs Usuário Comum)
  const adminAuthBtn = document.getElementById('adminAuthBtn');
  const adminLoginModal = document.getElementById('adminLoginModal');
  const closeAdminLoginBtn = document.getElementById('closeAdminLoginBtn');
  const adminLoginForm = document.getElementById('adminLoginForm');
  const adminPasswordInput = document.getElementById('adminPasswordInput');
  const adminLoginError = document.getElementById('adminLoginError');

  // Modal de Gerenciamento do Google Drive (Exclusivo Admin)
  const driveManagerModal = document.getElementById('driveManagerModal');
  const openDriveManagerBtn = document.getElementById('openDriveManagerBtn');
  const openDriveFromRoomBtn = document.getElementById('openDriveFromRoomBtn');
  const closeDriveManagerBtn = document.getElementById('closeDriveManagerBtn');
  const syncFolderForm = document.getElementById('syncFolderForm');
  const driveFolderUrlInput = document.getElementById('driveFolderUrlInput');
  const driveFolderCategorySelect = document.getElementById('driveFolderCategorySelect');
  const syncFolderSubmitBtn = document.getElementById('syncFolderSubmitBtn');
  const reconcileDriveBtn = document.getElementById('reconcileDriveBtn');
  const syncFolderStatus = document.getElementById('syncFolderStatus');
  const autoSyncStatusBadge = document.getElementById('autoSyncStatusBadge');

  const addSingleMovieForm = document.getElementById('addSingleMovieForm');
  const singleMovieIdInput = document.getElementById('singleMovieIdInput');
  const singleMovieFormHeading = document.getElementById('singleMovieFormHeading');
  const singleMovieTitle = document.getElementById('singleMovieTitle');
  const autoFillMetaBtn = document.getElementById('autoFillMetaBtn');
  const singleMovieUrl = document.getElementById('singleMovieUrl');
  const singleMovieCategory = document.getElementById('singleMovieCategory');
  const singleMovieYear = document.getElementById('singleMovieYear');
  const singleMoviePoster = document.getElementById('singleMoviePoster');
  const singleMovieBackdrop = document.getElementById('singleMovieBackdrop');
  const singleMovieOverview = document.getElementById('singleMovieOverview');
  const saveSingleMovieBtn = document.getElementById('saveSingleMovieBtn');
  const cancelEditMovieBtn = document.getElementById('cancelEditMovieBtn');
  const managerMoviesCount = document.getElementById('managerMoviesCount');
  const managerMoviesList = document.getElementById('managerMoviesList');

  // Modal de Detalhes do Filme
  const movieDetailModal = document.getElementById('movieDetailModal');
  const closeDetailModal = document.getElementById('closeDetailModal');
  const detailBackdrop = document.getElementById('detailBackdrop');
  const detailCategoryBadge = document.getElementById('detailCategoryBadge');
  const detailRatingBadge = document.getElementById('detailRatingBadge');
  const detailYearBadge = document.getElementById('detailYearBadge');
  const detailTitle = document.getElementById('detailTitle');
  const detailOverview = document.getElementById('detailOverview');
  const playDriveMovieNowBtn = document.getElementById('playDriveMovieNowBtn');
  const editDriveMovieBtn = document.getElementById('editDriveMovieBtn');
  const deleteDriveMovieBtn = document.getElementById('deleteDriveMovieBtn');

  // Sala de Cinema e Player Nativo Cine Pompeia
  const roomNameDisplay = document.getElementById('roomNameDisplay');
  const seatCountBadge = document.getElementById('seatCountBadge');
  const copyInviteBtn = document.getElementById('copyInviteBtn');
  const toggleLightsBtn = document.getElementById('toggleLightsBtn');
  const toggleControlModeBtn = document.getElementById('toggleControlModeBtn');
  const toggleChatToolbarBtn = document.getElementById('toggleChatToolbarBtn');
  const collapseChatBtn = document.getElementById('collapseChatBtn');
  const floatingOpenChatBtn = document.getElementById('floatingOpenChatBtn');
  const chatUnreadBadge = document.getElementById('chatUnreadBadge');
  const playerChatToggleBtn = document.getElementById('playerChatToggleBtn');
  const chatSidebar = document.getElementById('chatSidebar');

  const lightsOverlay = document.getElementById('lightsOverlay');
  const clapperSyncBtn = document.getElementById('clapperSyncBtn');
  const useNativeStreamBtn = document.getElementById('useNativeStreamBtn');
  const useDrivePreviewBtn = document.getElementById('useDrivePreviewBtn');

  const screenWrapper = document.getElementById('screenWrapper');
  const playerBackToCatalogBtn = document.getElementById('playerBackToCatalogBtn');
  const drivePreviewIframe = document.getElementById('drivePreviewIframe');
  const cineNativePlayerContainer = document.getElementById('cineNativePlayerContainer');
  const nativeVideo = document.getElementById('nativeVideo');
  const compatSidecarAudio = document.getElementById('compatSidecarAudio');
  const adminMoviesHealthList = document.getElementById('adminMoviesHealthList');
  const healthSummaryBadge = document.getElementById('healthSummaryBadge');
  const refreshMoviesHealthBtn = document.getElementById('refreshMoviesHealthBtn');
  const playerPosterOverlay = document.getElementById('playerPosterOverlay');
  const playerPosterBackdrop = document.getElementById('playerPosterBackdrop');
  const playerPosterTitle = document.getElementById('playerPosterTitle');
  const playerPosterSubtitle = document.getElementById('playerPosterSubtitle');
  const nativeLoadingBadge = document.getElementById('nativeLoadingBadge');
  const nativeErrorBanner = document.getElementById('nativeErrorBanner');
  const nativeErrorText = document.getElementById('nativeErrorText');
  const nativeErrorRetryBtn = document.getElementById('nativeErrorRetryBtn');
  const nativeAudioDiagBanner = document.getElementById('nativeAudioDiagBanner');
  const nativeAudioDiagTitle = document.getElementById('nativeAudioDiagTitle');
  const nativeAudioDiagDesc = document.getElementById('nativeAudioDiagDesc');
  const switchCompatibleAudioBtn = document.getElementById('switchCompatibleAudioBtn');
  const dismissAudioDiagBtn = document.getElementById('dismissAudioDiagBtn');
  const audioTrackSection = document.getElementById('audioTrackSection');
  const audioCodecBadgeInfo = document.getElementById('audioCodecBadgeInfo');
  const audioTracksListContainer = document.getElementById('audioTracksListContainer');
  const embeddedSubtitlesSection = document.getElementById('embeddedSubtitlesSection');
  const embeddedSubtitlesContainer = document.getElementById('embeddedSubtitlesContainer');
  const subtitleFileInput = document.getElementById('subtitleFileInput');
  const subtitleClearBtn = document.getElementById('subtitleClearBtn');
  const nativeSourcesDrawer = document.getElementById('nativeSourcesDrawer');
  const closeSourcesDrawerBtn = document.getElementById('closeSourcesDrawerBtn');
  const nativeCenterPlayBtn = document.getElementById('nativeCenterPlayBtn');
  const cineCustomControls = document.getElementById('cineCustomControls');
  const cineSeekWrapper = document.getElementById('cineSeekWrapper');
  const seekPreviewTooltip = document.getElementById('seekPreviewTooltip');
  const seekPreviewImg = document.getElementById('seekPreviewImg');
  const seekPreviewPlaceholder = document.getElementById('seekPreviewPlaceholder');
  const seekPreviewStatusText = document.getElementById('seekPreviewStatusText');
  const seekPreviewTime = document.getElementById('seekPreviewTime');
  const nativeBufferBar = document.getElementById('nativeBufferBar');
  const nativeProgressFill = document.getElementById('nativeProgressFill');
  const nativeSeekBar = document.getElementById('nativeSeekBar');
  const nativePlayPauseBtn = document.getElementById('nativePlayPauseBtn');
  const nativeRewindBtn = document.getElementById('nativeRewindBtn');
  const nativeForwardBtn = document.getElementById('nativeForwardBtn');
  const nativeMuteBtn = document.getElementById('nativeMuteBtn');
  const nativeVolumeBar = document.getElementById('nativeVolumeBar');
  const nativeTimeLabel = document.getElementById('nativeTimeLabel');
  const nativeSettingsGearBtn = document.getElementById('nativeSettingsGearBtn');
  const nativeCastSyncBtn = document.getElementById('nativeCastSyncBtn');
  const nativeFullscreenBtn = document.getElementById('nativeFullscreenBtn');
  const screenReactionsLayer = document.getElementById('screenReactionsLayer');

  const syncModeIndicator = document.getElementById('syncModeIndicator');
  const syncTimerDisplay = document.getElementById('syncTimerDisplay');
  const resyncMeBtn = document.getElementById('resyncMeBtn');

  const seatRowA = document.getElementById('seatRowA');
  const seatRowB = document.getElementById('seatRowB');

  const currentMoviePoster = document.getElementById('currentMoviePoster');
  const currentMovieIds = document.getElementById('currentMovieIds');
  const currentMovieHeading = document.getElementById('currentMovieHeading');
  const currentMovieOverview = document.getElementById('currentMovieOverview');

  const onlineFriendsCount = document.getElementById('onlineFriendsCount');
  const chatMessages = document.getElementById('chatMessages');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');

  const clapperOverlay = document.getElementById('clapperOverlay');
  const clapperCount = document.getElementById('clapperCount');
  const clapperSub = document.getElementById('clapperSub');

  // ==========================================
  // FASE 1 — SISTEMA RBAC (ADMINISTRADOR vs USUÁRIO COMUM)
  // ==========================================
  let currentUserRole = 'user'; // Nunca confia em estado local sem validar no backend
  let adminToken = localStorage.getItem('cine_pompeia_admin_token') || '';

  function getAdminAuthHeaders(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (adminToken) {
      headers.Authorization = `Bearer ${adminToken}`;
    }
    return headers;
  }

  function isAdminUser() {
    return currentUserRole === 'admin' && Boolean(adminToken);
  }

  function updateAdminUiVisibility() {
    const adminActive = isAdminUser();
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.classList.toggle('hidden', !adminActive);
    });
    if (!adminActive && driveManagerModal) {
      driveManagerModal.classList.add('hidden');
    }
    if (adminAuthBtn) {
      adminAuthBtn.textContent = adminActive ? '👑 Admin Ativo (Sair)' : '🔐 Admin';
      adminAuthBtn.classList.toggle('btn-gold', adminActive);
      adminAuthBtn.classList.toggle('btn-secondary', !adminActive);
    }
  }

  async function verifyAdminSessionWithBackend() {
    if (!adminToken) {
      currentUserRole = 'user';
      updateAdminUiVisibility();
      return false;
    }
    try {
      const res = await fetch('/api/auth/me', {
        headers: getAdminAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.authenticated && data.role === 'admin') {
          currentUserRole = 'admin';
          updateAdminUiVisibility();
          return true;
        }
      }
    } catch (_) {}
    adminToken = '';
    currentUserRole = 'user';
    localStorage.removeItem('cine_pompeia_admin_token');
    updateAdminUiVisibility();
    return false;
  }

  if (adminAuthBtn) {
    adminAuthBtn.addEventListener('click', async () => {
      if (isAdminUser()) {
        if (confirm('Deseja sair do modo Administrador e voltar para Usuário Comum?')) {
          try {
            await fetch('/api/auth/logout', {
              method: 'POST',
              headers: getAdminAuthHeaders()
            });
          } catch (_) {}
          adminToken = '';
          currentUserRole = 'user';
          localStorage.removeItem('cine_pompeia_admin_token');
          updateAdminUiVisibility();
          renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
        }
      } else if (adminLoginModal) {
        adminLoginError.classList.add('hidden');
        adminPasswordInput.value = '';
        adminLoginModal.classList.remove('hidden');
        adminPasswordInput.focus();
      }
    });
  }

  if (closeAdminLoginBtn) {
    closeAdminLoginBtn.addEventListener('click', () => adminLoginModal.classList.add('hidden'));
  }

  if (adminLoginForm) {
    adminLoginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      adminLoginError.classList.add('hidden');
      const password = adminPasswordInput.value.trim();
      if (!password) return;

      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password })
        });
        const data = await res.json();
        if (!res.ok || !data.token) {
          adminLoginError.textContent = (data && data.error) || 'Senha de administrador incorreta.';
          adminLoginError.classList.remove('hidden');
          return;
        }
        adminToken = data.token;
        currentUserRole = 'admin';
        localStorage.setItem('cine_pompeia_admin_token', adminToken);
        adminLoginModal.classList.add('hidden');
        adminPasswordInput.value = '';
        updateAdminUiVisibility();
        renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
      } catch (err) {
        adminLoginError.textContent = 'Erro ao validar credenciais no servidor: ' + err.message;
        adminLoginError.classList.remove('hidden');
      }
    });
  }

  // ==========================================
  // FASE 2 — CHAT LATERAL RETRÁTIL (PERSISTENTE E SEM REouvir/REINICIAR O PLAYER)
  // ==========================================
  let isChatCollapsed = localStorage.getItem('cine_pompeia_chat_collapsed') === 'true';
  let unreadChatCount = 0;

  function applyChatCollapsedState(collapsed) {
    isChatCollapsed = Boolean(collapsed);
    try {
      localStorage.setItem('cine_pompeia_chat_collapsed', isChatCollapsed ? 'true' : 'false');
    } catch (_) {}

    if (cinemaRoomView) {
      cinemaRoomView.classList.toggle('chat-collapsed', isChatCollapsed);
    }
    if (toggleChatToolbarBtn) {
      toggleChatToolbarBtn.textContent = isChatCollapsed ? '💬 Mostrar Chat' : '💬 Ocultar Chat';
      toggleChatToolbarBtn.setAttribute('aria-expanded', isChatCollapsed ? 'false' : 'true');
    }
    if (floatingOpenChatBtn) {
      floatingOpenChatBtn.classList.toggle('hidden', !isChatCollapsed);
      floatingOpenChatBtn.setAttribute('aria-expanded', isChatCollapsed ? 'false' : 'true');
    }
    if (playerChatToggleBtn) {
      playerChatToggleBtn.title = isChatCollapsed ? 'Mostrar Chat Lateral' : 'Ocultar Chat Lateral';
      playerChatToggleBtn.style.opacity = isChatCollapsed ? '0.55' : '1';
    }
    if (!isChatCollapsed) {
      unreadChatCount = 0;
      if (chatUnreadBadge) {
        chatUnreadBadge.textContent = '0';
        chatUnreadBadge.classList.add('hidden');
      }
    }
  }

  function toggleChatSidebar() {
    applyChatCollapsedState(!isChatCollapsed);
  }

  if (toggleChatToolbarBtn) toggleChatToolbarBtn.addEventListener('click', toggleChatSidebar);
  if (collapseChatBtn) collapseChatBtn.addEventListener('click', () => applyChatCollapsedState(true));
  if (floatingOpenChatBtn) floatingOpenChatBtn.addEventListener('click', () => applyChatCollapsedState(false));
  if (playerChatToggleBtn) playerChatToggleBtn.addEventListener('click', toggleChatSidebar);

  // Atalho de teclado 'c' para recolher/abrir chat (quando não estiver digitando em um input)
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'c' || e.key === 'C') {
      if (cinemaRoomView && !cinemaRoomView.classList.contains('hidden')) {
        toggleChatSidebar();
      }
    }
  });

  applyChatCollapsedState(isChatCollapsed);
  verifyAdminSessionWithBackend();

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function extractDriveFileId(input) {
    const str = String(input || '').trim();
    if (!str) return null;
    if (/^[a-zA-Z0-9_-]{25,55}$/.test(str)) return str;
    const m1 = str.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (m1 && m1[1]) return m1[1];
    const m2 = str.match(/\/gdrive\/stream\/([a-zA-Z0-9_-]+)/);
    if (m2 && m2[1]) return m2[1];
    const m3 = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (m3 && m3[1]) return m3[1];
    return null;
  }

  function extractDriveFolderId(input) {
    const str = String(input || '').trim();
    if (!str) return null;
    if (/^[a-zA-Z0-9_-]{25,55}$/.test(str)) return str;
    const matchFolder = str.match(/\/folders\/([a-zA-Z0-9_-]+)/);
    if (matchFolder && matchFolder[1]) return matchFolder[1];
    const matchIdParam = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (matchIdParam && matchIdParam[1]) return matchIdParam[1];
    return null;
  }

  function parseMovieFilenameClient(filename) {
    let clean = String(filename || '')
      .replace(/&amp;/gi, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/gi, '"')
      .replace(/\.(mp4|mkv|webm|avi|mov|m4v)$/i, '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[._]/g, ' ')
      .replace(/^\s*\d{1,3}\s*[-.]\s*/, '');

    const yearMatch = clean.match(/\b(19\d{2}|20\d{2})\b/);
    const year = yearMatch ? yearMatch[1] : '';

    clean = clean
      .replace(
        /\b(open\s*matte|imax|remastered|1080p|720p|2160p|4k|blu-?ray|web-?dl|webrip|hdrip|x264|x265|h264|h265|hevc|aac|ac3|dual|dublado|legendado|pt-?br|5\.1|brshares)\b.*/i,
        ''
      )
      .replace(/\(\s*(19\d{2}|20\d{2})\s*\)/g, '')
      .replace(/\([^)]*\)/g, '')
      .replace(/\b(19\d{2}|20\d{2})\b/g, '')
      .replace(/[-–—]+\s*$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      title: clean || filename,
      year: year || new Date().getFullYear().toString()
    };
  }

  function isCloudHost() {
    const h = window.location.hostname;
    return h !== 'localhost' && h !== '127.0.0.1';
  }

  function getOptimalPlayerType() {
    // Sempre usa o Player Nativo CINE POMPEIA por padrão!
    return 'native';
  }

  function loadLocalMoviesBackup() {
    const merged = new Map();
    for (const m of DEFAULT_LOCAL_MOVIES) {
      merged.set(m.id, m);
    }
    try {
      const saved = localStorage.getItem('cine_pompeia_drive_movies_v2');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          for (const m of parsed) {
            if (m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2') {
              merged.set(m.id, m);
            }
          }
        }
      }
    } catch (_) {}
    return Array.from(merged.values());
  }

  function saveLocalMoviesBackup(movies) {
    try {
      localStorage.setItem('cine_pompeia_drive_movies_v2', JSON.stringify(movies));
    } catch (_) {}
  }

  const entryPortalView = document.getElementById('entryPortalView');
  const navPortalBtn = document.getElementById('navPortalBtn');
  const navWatchTogetherBtn = document.getElementById('navWatchTogetherBtn');
  const portalCardMovies = document.getElementById('portalCardMovies');
  const portalCardWatchTogether = document.getElementById('portalCardWatchTogether');
  const roomPillEl = document.querySelector('.room-pill');

  let hasLoadedMoviesCatalog = false;
  let hasAutoJoinedDefaultRoom = false;

  function ensureMoviesCatalogLoaded() {
    if (hasLoadedMoviesCatalog) return;
    hasLoadedMoviesCatalog = true;
    loadDriveStreamingCatalog('all', '');
    loadActiveRooms();
  }

  function getSavedSeatForRoom(roomId) {
    try {
      const val = sessionStorage.getItem(`cine_pompeia_seat_${roomId}`);
      const num = val !== null ? Number(val) : -1;
      return Number.isInteger(num) && num >= 0 && num < 12 ? num : -1;
    } catch (_) {
      return -1;
    }
  }

  function saveSeatForRoom(roomId, seatIndex) {
    if (!roomId || !Number.isInteger(Number(seatIndex))) return;
    try {
      sessionStorage.setItem(`cine_pompeia_seat_${roomId}`, String(seatIndex));
    } catch (_) {}
  }

  let roomBroadcastChannel = null;
  function ensureRoomBroadcastChannel(roomId) {
    if (!roomId || typeof BroadcastChannel !== 'function') return;
    const channelName = `cine_pompeia_room_${roomId}`;
    if (roomBroadcastChannel && roomBroadcastChannel.name === channelName) return;
    if (roomBroadcastChannel) {
      try { roomBroadcastChannel.close(); } catch (_) {}
    }
    roomBroadcastChannel = new BroadcastChannel(channelName);
    roomBroadcastChannel.onmessage = (ev) => {
      const msg = ev && ev.data;
      if (!msg || msg.originId === mySocketId) return;
      if (msg.event === 'seat_reaction' && msg.data) {
        handleIncomingRoomEvent('seat_reaction', msg.data);
      } else if (msg.event === 'select_seat' && isP2PHost && msg.senderId) {
        handleP2PActionAsHost(msg.senderId, 'select_seat', msg.data || {});
      } else if (msg.event === 'room_state' && msg.data && !isP2PHost) {
        applyRoomState(msg.data);
      }
    };
  }

  function ensureDefaultCinemaSession(initialMedia = null) {
    if (roomState || hasAutoJoinedDefaultRoom) return;
    hasAutoJoinedDefaultRoom = true;
    const defaultName = (localStorage.getItem('cine_pompeia_name') || 'Visitante').trim() || 'Visitante';
    const defaultRoom = (roomIdInput && roomIdInput.value.trim().toUpperCase()) || 'SALA-POMPEIA';
    const preferredSeat = getSavedSeatForRoom(defaultRoom);
    ensureRoomBroadcastChannel(defaultRoom);

    if (socket && socket.connected && !useServerlessP2P) {
      let handled = false;
      const fallbackTimer = setTimeout(() => {
        if (!handled) {
          handled = true;
          startServerlessP2PRoom(defaultRoom, defaultName, selectedAvatar, false, initialMedia);
        }
      }, 900);
      socket.emit(
        'join_room',
        { roomId: defaultRoom, roomName: defaultRoom, password: '', userName: defaultName, avatar: selectedAvatar, preferredSeat },
        (response) => {
          if (handled) return;
          handled = true;
          clearTimeout(fallbackTimer);
          if (response && response.success) {
            mySocketId = response.mySocketId;
            applyRoomState(response.room);
            if (initialMedia) {
              sendRoomAction('change_media', initialMedia);
            }
          } else {
            startServerlessP2PRoom(defaultRoom, defaultName, selectedAvatar, false, initialMedia);
          }
        }
      );
    } else {
      startServerlessP2PRoom(defaultRoom, defaultName, selectedAvatar, false, initialMedia);
    }
  }

  function stopMoviePlaybackQuietly() {
    try {
      if (!nativeVideo.paused) nativeVideo.pause();
      if (compatSidecarAudio && !compatSidecarAudio.paused) compatSidecarAudio.pause();
    } catch (_) {}
    if (drivePreviewIframe && drivePreviewIframe.src !== 'about:blank') {
      drivePreviewIframe.src = 'about:blank';
    }
    lastLoadedMediaSignature = '';
  }

  function updateBrowserRoute(targetPath, pushUrl = true) {
    if (!pushUrl) return;
    const currentFull = `${window.location.pathname}${window.location.search}`;
    if (currentFull === targetPath) return;
    try {
      window.history.pushState({ path: targetPath }, '', targetPath);
    } catch (_) {}
  }

  function switchMainView(view, options = {}) {
    const pushUrl = options.pushUrl !== false;
    if (typeof stopActiveCardHoverPreview === 'function') {
      stopActiveCardHoverPreview();
    }

    if (view === 'portal') {
      stopMoviePlaybackQuietly();
      if (window.CineWatchTogether) {
        window.CineWatchTogether.leaveView();
      }
      document.body.classList.add('portal-active');
      document.body.classList.remove('experience-movies', 'experience-watch-together');
      document.title = 'Pompeia — O que vamos assistir hoje?';
      if (entryPortalView) entryPortalView.classList.remove('hidden');
      streamingHomeView.classList.add('hidden');
      cinemaRoomView.classList.add('hidden');
      if (lobbyModal) lobbyModal.classList.add('hidden');
      if (navPortalBtn) navPortalBtn.classList.add('active');
      navCatalogBtn.classList.remove('active');
      navCinemaRoomBtn.classList.remove('active');
      if (navWatchTogetherBtn) navWatchTogetherBtn.classList.remove('active');
      updateBrowserRoute('/', pushUrl);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    document.body.classList.remove('portal-active');
    if (entryPortalView) entryPortalView.classList.add('hidden');
    if (navPortalBtn) navPortalBtn.classList.remove('active');

    if (view === 'watch-together') {
      // Ao abrir "Assistir outros conteúdos", pausa qualquer filme próprio para evitar áudio duplo
      stopMoviePlaybackQuietly();
      document.body.classList.remove('experience-movies');
      document.body.classList.add('experience-watch-together');
      document.title = 'Pompeia — Assistir Outros Conteúdos';

      streamingHomeView.classList.add('hidden');
      cinemaRoomView.classList.add('hidden');
      navCatalogBtn.classList.remove('active');
      navCinemaRoomBtn.classList.remove('active');
      if (navWatchTogetherBtn) navWatchTogetherBtn.classList.add('active');
      if (lobbyModal && !lobbyModal.classList.contains('hidden')) {
        lobbyModal.classList.add('hidden');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (window.CineWatchTogether) {
        window.CineWatchTogether.enterView({ ...options, pushUrl });
      }
      return;
    }

    document.body.classList.remove('experience-watch-together');
    document.body.classList.add('experience-movies');
    document.title = 'Pompeia — Filmes';

    if (window.CineWatchTogether) {
      window.CineWatchTogether.leaveView();
    }
    if (navWatchTogetherBtn) navWatchTogetherBtn.classList.remove('active');

    ensureMoviesCatalogLoaded();

    const roomParam = new URLSearchParams(window.location.search).get('room');
    const filmesUrl = roomParam ? `/filmes?room=${encodeURIComponent(roomParam)}` : '/filmes';
    updateBrowserRoute(filmesUrl, pushUrl);

    if (view === 'cinema') {
      if (!roomState) ensureDefaultCinemaSession();
      streamingHomeView.classList.add('hidden');
      cinemaRoomView.classList.remove('hidden');
      navCinemaRoomBtn.classList.add('active');
      navCatalogBtn.classList.remove('active');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      // Ao voltar para a sala, re-sincroniza o player caso tenha sido parado ao sair
      if (roomState && !lastLoadedMediaSignature) {
        updatePlayerMedia(roomState.media, roomState.playback);
      }
    } else {
      // Ao sair da sala para o catálogo/página inicial de filmes, para imediatamente qualquer reprodução
      stopMoviePlaybackQuietly();

      cinemaRoomView.classList.add('hidden');
      streamingHomeView.classList.remove('hidden');
      navCatalogBtn.classList.add('active');
      navCinemaRoomBtn.classList.remove('active');

      // Se entrou por link de convite explícito (?room=...) sem ter feito login na sala, abre a bilheteria;
      // caso contrário, libera o catálogo imediatamente e conecta a sala padrão em segundo plano!
      if (options.showLobbyIfUnjoined && !mySocketId && lobbyModal) {
        lobbyModal.classList.remove('hidden');
      } else if (!mySocketId) {
        ensureDefaultCinemaSession();
      }
    }
  }

  const navigateToPortal = () => switchMainView('portal', { pushUrl: true });
  logoHomeBtn.addEventListener('click', navigateToPortal);
  logoHomeBtn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      navigateToPortal();
    }
  });
  if (navPortalBtn) navPortalBtn.addEventListener('click', navigateToPortal);
  const wtBackToPortalBtn = document.getElementById('wtBackToPortalBtn');
  if (wtBackToPortalBtn) wtBackToPortalBtn.addEventListener('click', navigateToPortal);
  navCatalogBtn.addEventListener('click', () => switchMainView('catalog', { pushUrl: true }));
  navCinemaRoomBtn.addEventListener('click', () => switchMainView('cinema', { pushUrl: true }));
  if (navWatchTogetherBtn) {
    navWatchTogetherBtn.addEventListener('click', () => switchMainView('watch-together', { pushUrl: true }));
  }
  playerBackToCatalogBtn.addEventListener('click', () => switchMainView('catalog', { pushUrl: true }));

  // Cartões interativos do Portal de Entrada (/) com feedback visual imediato e navegação SPA sem reload
  if (portalCardMovies) {
    portalCardMovies.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      portalCardMovies.classList.add('is-activating');
      setTimeout(() => {
        portalCardMovies.classList.remove('is-activating');
        switchMainView('catalog', { pushUrl: true });
      }, 90);
    });
  }

  if (portalCardWatchTogether) {
    portalCardWatchTogether.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      portalCardWatchTogether.classList.add('is-activating');
      setTimeout(() => {
        portalCardWatchTogether.classList.remove('is-activating');
        switchMainView('watch-together', { pushUrl: true });
      }, 90);
    });
  }

  // Permite abrir a Bilheteria (trocar sala/apelido/avatar) clicando na pílula da sala na barra superior
  if (roomPillEl && lobbyModal) {
    roomPillEl.style.cursor = 'pointer';
    roomPillEl.addEventListener('click', () => {
      loadActiveRooms();
      lobbyModal.classList.remove('hidden');
    });
  }

  // Roteador SPA unificado: /, /filmes, /assistir-junto, /assistir-junto/:roomId e aliases de convite (?room=, ?wt=)
  function syncViewFromCurrentUrl() {
    const pathname = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(window.location.search);
    const roomQuery = params.get('room');

    if (window.CineWatchTogether) {
      const wtInfo = window.CineWatchTogether.isWatchTogetherPath(pathname);
      if (wtInfo && wtInfo.isWatchTogetherRoute) {
        switchMainView('watch-together', { roomId: wtInfo.roomId, pushUrl: false });
        return true;
      }
    }

    if (pathname === '/filmes' || pathname.startsWith('/filmes/')) {
      switchMainView('catalog', { pushUrl: false, showLobbyIfUnjoined: Boolean(roomQuery) });
      return true;
    }

    // Preserva links de convite antigos (/?room=SALA1) sem forçar retorno ao portal!
    if (pathname === '/' && roomQuery) {
      switchMainView('catalog', { pushUrl: false, showLobbyIfUnjoined: true });
      return true;
    }

    // Rota raiz limpa (/) exibe o Portal de Seleção com as duas experiências
    switchMainView('portal', { pushUrl: false });
    return true;
  }

  window.addEventListener('popstate', () => {
    syncViewFromCurrentUrl();
  });

  // ==========================================
  // CAMADA DE COMUNICAÇÃO UNIFICADA (SOCKET.IO OU PEERJS WEBRTC P2P NA VERCEL/GITHUB PAGES)
  // ==========================================
  function sendRoomAction(event, payload) {
    if (!useServerlessP2P && socket && socket.connected) {
      socket.emit(event, payload);
      return;
    }
    // Modo Serverless P2P (Vercel / Cloudflare / GitHub Pages)
    if (!roomState) {
      ensureDefaultCinemaSession();
    }
    if (roomBroadcastChannel && roomState) {
      try {
        if (event === 'send_reaction') {
          const me = roomState.seats.find((s) => s && s.socketId === mySocketId);
          roomBroadcastChannel.postMessage({
            originId: mySocketId,
            event: 'seat_reaction',
            data: {
              socketId: mySocketId,
              userName: (me && me.name) || 'Visitante',
              seatIndex: me ? me.seatIndex : 0,
              emoji: (payload && payload.emoji) || '🍿'
            }
          });
        } else if (event === 'select_seat' && !isP2PHost) {
          roomBroadcastChannel.postMessage({ originId: mySocketId, senderId: mySocketId, event, data: payload });
        }
      } catch (_) {}
    }
    if (isP2PHost) {
      handleP2PActionAsHost(mySocketId, event, payload);
    } else if (guestConnToHost && guestConnToHost.open) {
      guestConnToHost.send({ senderId: mySocketId, event, payload });
    }
  }

  function broadcastFromP2PHost(event, data) {
    for (const conn of hostConnections.values()) {
      if (conn && conn.open) {
        try {
          conn.send({ event, data });
        } catch (_) {}
      }
    }
    // Aplica também no próprio Host
    handleIncomingRoomEvent(event, data);
  }

  function handleIncomingRoomEvent(event, data) {
    if (event === 'room_state') {
      applyRoomState(data);
    } else if (event === 'media_changed') {
      if (!roomState) return;
      roomState.media = data.media;
      roomState.playback = data.playback;
      updatePlayerMedia(data.media, data.playback);
      switchMainView('cinema');
    } else if (event === 'playback_sync') {
      if (!roomState) return;
      roomState.playback = {
        status: data.status,
        currentTime: data.currentTime,
        playbackRate: data.playbackRate,
        serverTimestamp: Date.now()
      };
      applyPlaybackToNativeVideo(roomState.playback);
    } else if (event === 'playback_heartbeat') {
      if (!roomState) return;
      roomState.playback = {
        status: data.status,
        currentTime: data.currentTime,
        playbackRate: data.playbackRate,
        serverTimestamp: data.serverTimestamp || Date.now()
      };
      const drift = Math.abs((nativeVideo.currentTime || 0) - data.currentTime);
      if (drift > 1.5 || (data.status === 'playing' && nativeVideo.paused)) {
        applyPlaybackToNativeVideo(roomState.playback);
      }
    } else if (event === 'clapperboard_countdown') {
      runClapperboardVisual(data);
    } else if (event === 'chat_message') {
      appendChatMessage(data);
    } else if (event === 'seat_reaction') {
      spawnFloatingReaction(data);
    } else if (event === 'catalog_synced') {
      if (Array.isArray(data.movies)) {
        allDriveMovies = data.movies;
        saveLocalMoviesBackup(allDriveMovies);
        renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
      }
    }
  }

  function handleP2PActionAsHost(senderId, event, payload) {
    if (!roomState) return;
    const canCtrl = roomState.hostSocketId === senderId || roomState.freeControl;
    const participant = roomState.seats.find((s) => s && s.socketId === senderId);

    if (event === 'select_seat') {
      const idx = Number(payload.seatIndex);
      if (idx >= 0 && idx < 12 && (!roomState.seats[idx] || roomState.seats[idx].socketId === senderId)) {
        const oldIdx = roomState.seats.findIndex((s) => s && s.socketId === senderId);
        if (oldIdx >= 0 && participant) {
          roomState.seats[oldIdx] = null;
          participant.seatIndex = idx;
          roomState.seats[idx] = participant;
          if (senderId === mySocketId) saveSeatForRoom(roomState.id, idx);
          const seatLabel = idx < 6 ? `A${idx + 1}` : `B${idx - 5}`;
          broadcastSystemChat(`${participant.avatar} ${participant.name} mudou para a poltrona ${seatLabel}.`);
          broadcastFromP2PHost('room_state', roomState);
          if (roomBroadcastChannel) {
            try {
              roomBroadcastChannel.postMessage({ originId: mySocketId, event: 'room_state', data: roomState });
            } catch (_) {}
          }
        }
      }
    } else if (event === 'change_media' && canCtrl) {
      roomState.media = { ...roomState.media, ...payload };
      roomState.playback = { status: 'paused', currentTime: 0, playbackRate: 1, serverTimestamp: Date.now() };
      if (participant && payload.title) {
        broadcastSystemChat(`🎬 ${participant.name} colocou no telão: "${roomState.media.title}"`);
      }
      broadcastFromP2PHost('media_changed', { media: roomState.media, playback: roomState.playback });
      broadcastFromP2PHost('room_state', roomState);
    } else if (event === 'playback_command' && canCtrl) {
      roomState.playback.status = payload.action === 'play' ? 'playing' : payload.action === 'pause' ? 'paused' : roomState.playback.status;
      if (typeof payload.currentTime === 'number') roomState.playback.currentTime = payload.currentTime;
      if (typeof payload.playbackRate === 'number') roomState.playback.playbackRate = payload.playbackRate;
      roomState.playback.serverTimestamp = Date.now();
      broadcastFromP2PHost('playback_sync', {
        action: payload.action,
        status: roomState.playback.status,
        currentTime: roomState.playback.currentTime,
        playbackRate: roomState.playback.playbackRate
      });
    } else if (event === 'trigger_clapperboard' && canCtrl) {
      roomState.playback = { status: 'playing', currentTime: payload.targetTime || 0, playbackRate: 1, serverTimestamp: Date.now() };
      broadcastFromP2PHost('clapperboard_countdown', {
        targetTime: payload.targetTime || 0,
        actorName: participant ? participant.name : 'Anfitrião'
      });
    } else if (event === 'toggle_room_setting' && roomState.hostSocketId === senderId) {
      if (payload.setting === 'lights') {
        roomState.lightsOff = !roomState.lightsOff;
        broadcastSystemChat(roomState.lightsOff ? '💡 As luzes foram apagadas.' : '💡 As luzes foram acesas.');
      } else if (payload.setting === 'freeControl') {
        roomState.freeControl = !roomState.freeControl;
        broadcastSystemChat(roomState.freeControl ? '🎮 Controle livre ativado!' : '👑 Controle exclusivo do Anfitrião ativado.');
      }
      broadcastFromP2PHost('room_state', roomState);
    } else if (event === 'transfer_host' && roomState.hostSocketId === senderId) {
      roomState.hostSocketId = payload.targetSocketId;
      broadcastFromP2PHost('room_state', roomState);
    } else if (event === 'send_chat' && participant) {
      const seatLabel = participant.seatIndex < 6 ? `A${participant.seatIndex + 1}` : `B${participant.seatIndex - 5}`;
      const msg = {
        id: `${Date.now()}-${Math.random()}`,
        type: 'user',
        socketId: senderId,
        userName: participant.name,
        avatar: participant.avatar,
        seatLabel,
        text: String(payload.text || '').slice(0, 400),
        timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      };
      roomState.chatHistory.push(msg);
      broadcastFromP2PHost('chat_message', msg);
    } else if (event === 'send_reaction' && participant) {
      broadcastFromP2PHost('seat_reaction', {
        socketId: senderId,
        userName: participant.name,
        seatIndex: participant.seatIndex,
        emoji: payload.emoji || '🍿'
      });
    }
  }

  function broadcastSystemChat(text) {
    if (!roomState) return;
    const msg = {
      id: `${Date.now()}-${Math.random()}`,
      type: 'system',
      text,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    };
    roomState.chatHistory.push(msg);
    broadcastFromP2PHost('chat_message', msg);
  }

  function startServerlessP2PRoom(roomId, userName, avatar, updateUrl = true, initialMedia = null) {
    useServerlessP2P = true;
    ensureRoomBroadcastChannel(roomId);
    const firstMovie = initialMedia || allDriveMovies[0] || DEFAULT_LOCAL_MOVIES[0];
    const savedSeat = getSavedSeatForRoom(roomId);
    const initialSeatIndex = savedSeat >= 0 && savedSeat < 12 ? savedSeat : 0;
    const myParticipant = {
      socketId: mySocketId,
      name: userName,
      avatar,
      seatIndex: initialSeatIndex,
      joinedAt: Date.now()
    };

    const seats = Array(12).fill(null);
    seats[initialSeatIndex] = myParticipant;
    const initialSeatLabel = initialSeatIndex < 6 ? `A${initialSeatIndex + 1}` : `B${initialSeatIndex - 5}`;

    const initialRoom = {
      id: roomId,
      name: `Sessão ${roomId}`,
      hasPassword: false,
      hostSocketId: mySocketId,
      freeControl: false,
      lightsOff: false,
      seats,
      participantCount: 1,
      maxSeats: 12,
      media: {
        id: firstMovie.id,
        title: firstMovie.title,
        year: firstMovie.year || 'HD',
        category: firstMovie.category || 'Google Drive',
        poster: firstMovie.poster,
        backdrop: firstMovie.backdrop || firstMovie.poster,
        overview: firstMovie.overview,
        streamUrl: firstMovie.streamUrl,
        rawUrl: firstMovie.rawUrl,
        duration: firstMovie.duration || 0,
        recommendedCustomPlayerUrl: firstMovie.recommendedCustomPlayerUrl || firstMovie.streamUrl,
        requiresAudioFallbackOrRemux: Boolean(firstMovie.requiresAudioFallbackOrRemux),
        container: firstMovie.container || 'mp4',
        videoCodecs: firstMovie.videoCodecs || [],
        audioCodecs: firstMovie.audioCodecs || [],
        driveFileId: firstMovie.driveFileId || extractDriveFileId(firstMovie.rawUrl),
        playerType: firstMovie.playerType || getOptimalPlayerType(firstMovie.driveFileId || extractDriveFileId(firstMovie.rawUrl))
      },
      playback: {
        status: 'paused',
        currentTime: 0,
        playbackRate: 1,
        serverTimestamp: Date.now()
      },
      chatHistory: [
        {
          id: 'welcome_1',
          type: 'system',
          text: `${avatar} ${userName} abriu a sala ${roomId} e sentou na poltrona ${initialSeatLabel}.`,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
        }
      ]
    };

    // Fecha o modal imediatamente para o usuário nunca ficar preso!
    lobbyModal.classList.add('hidden');
    if (updateUrl) {
      const targetPath = window.location.pathname === '/' ? '/filmes' : window.location.pathname;
      const newUrl = `${targetPath}?room=${encodeURIComponent(roomId)}`;
      window.history.replaceState({}, '', newUrl);
    }
    isP2PHost = true;
    applyRoomState(initialRoom);

    // Conecta via PeerJS (WebRTC) para sincronizar com outros amigos que entrarem no mesmo link da Vercel/GitHub Pages!
    if (typeof window.Peer !== 'function') return;
    const hostPeerId = `cine-pompeia-v2-${roomId.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const peerOptions = {
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun2.l.google.com:19302' }
        ]
      }
    };

    try {
      const peer = new window.Peer(hostPeerId, peerOptions);
      peerInstance = peer;

      peer.on('open', () => {
        isP2PHost = true;
      });

      peer.on('connection', (conn) => {
        conn.on('data', (msg) => {
          if (!msg) return;
          if (msg.event === 'guest_hello') {
            const seatIdx = roomState.seats.findIndex((s) => s === null);
            if (seatIdx === -1) return;
            const guestPart = {
              socketId: msg.guestId,
              name: msg.userName || 'Convidado',
              avatar: msg.avatar || '🍿',
              seatIndex: seatIdx,
              joinedAt: Date.now()
            };
            roomState.seats[seatIdx] = guestPart;
            roomState.participantCount = roomState.seats.filter(Boolean).length;
            hostConnections.set(msg.guestId, conn);

            // Atualiza o playback com o tempo exato atual do Host antes de enviar para o amigo
            if (roomState.media && roomState.media.playerType !== 'drive_preview') {
              roomState.playback = {
                status: nativeVideo.paused ? 'paused' : 'playing',
                currentTime: nativeVideo.currentTime || 0,
                playbackRate: nativeVideo.playbackRate || 1,
                serverTimestamp: Date.now()
              };
            }

            const seatLabel = seatIdx < 6 ? `A${seatIdx + 1}` : `B${seatIdx - 5}`;
            broadcastSystemChat(`${guestPart.avatar} ${guestPart.name} entrou e sentou na poltrona ${seatLabel}.`);
            broadcastFromP2PHost('room_state', roomState);
            conn.send({ event: 'catalog_synced', data: { movies: allDriveMovies } });
          } else {
            handleP2PActionAsHost(msg.senderId || conn.peer, msg.event, msg.payload);
          }
        });

        conn.on('close', () => {
          for (const [gId, c] of hostConnections.entries()) {
            if (c === conn) {
              hostConnections.delete(gId);
              const sIdx = roomState.seats.findIndex((s) => s && s.socketId === gId);
              if (sIdx >= 0) {
                const leaver = roomState.seats[sIdx];
                roomState.seats[sIdx] = null;
                roomState.participantCount = roomState.seats.filter(Boolean).length;
                broadcastSystemChat(`${leaver.avatar} ${leaver.name} saiu da sala.`);
                broadcastFromP2PHost('room_state', roomState);
              }
            }
          }
        });
      });

      // Se o ID do Host já estiver em uso naquela sala, entra automaticamente como Convidado (Guest) da sala existente!
      peer.on('error', (err) => {
        if (err && err.type === 'unavailable-id') {
          isP2PHost = false;
          const guestPeer = new window.Peer(peerOptions);
          peerInstance = guestPeer;
          guestPeer.on('open', () => {
            const connectToHost = () => {
              const conn = guestPeer.connect(hostPeerId, { reliable: true });
              guestConnToHost = conn;
              let helloAcked = false;

              conn.on('open', () => {
                conn.send({
                  event: 'guest_hello',
                  guestId: mySocketId,
                  userName,
                  avatar
                });
              });
              conn.on('data', (packet) => {
                helloAcked = true;
                if (packet && packet.event) {
                  handleIncomingRoomEvent(packet.event, packet.data);
                }
              });

              setTimeout(() => {
                if (!helloAcked && !conn.open) {
                  connectToHost();
                }
              }, 3500);
            };

            connectToHost();
          });
        }
      });
    } catch (_) {}
  }

  // ==========================================
  // VITRINE STREAMING DO GOOGLE DRIVE (BACKEND + FALLBACK LOCALSTORAGE)
  // ==========================================
  function renderCatalogFromMoviesList(moviesList, category = 'all', query = '') {
    let filtered = [...moviesList].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

    if (category && category !== 'all') {
      filtered = filtered.filter((m) => (m.category || '').toLowerCase() === String(category).toLowerCase());
    }
    if (query) {
      const q = query.toLowerCase();
      filtered = filtered.filter(
        (m) =>
          (m.title || '').toLowerCase().includes(q) ||
          (m.category || '').toLowerCase().includes(q) ||
          (m.year || '').includes(q)
      );
    }

    renderManagerMoviesList(moviesList);

    if (query) {
      heroBanner.classList.add('hidden');
      streamingRowsContainer.classList.add('hidden');
      searchResultsSection.classList.remove('hidden');
      searchResultsTitle.textContent = `🔍 Resultados no seu Drive para "${query}"`;
      searchResultsGrid.innerHTML =
        filtered.length > 0
          ? filtered.map((m) => createPosterCardHtml(m)).join('')
          : '<p style="color:var(--text-muted);">Nenhum filme encontrado com esse nome no seu catálogo do Drive.</p>';
      bindPosterCardClicks(searchResultsGrid);
      return;
    }

    searchResultsSection.classList.add('hidden');
    heroBanner.classList.remove('hidden');
    streamingRowsContainer.classList.remove('hidden');

    const hero = filtered.find((m) => m.featured && m.backdrop) || filtered[0] || moviesList[0];
    if (hero) {
      currentHeroMovie = hero;
      const bgUrl = hero.backdrop || hero.poster;
      heroBanner.style.backgroundImage = `url('${bgUrl}')`;
      const hasValidHeroRating = hero.rating && !Number.isNaN(Number(hero.rating)) && Number(hero.rating) > 0;
      if (heroRating) {
        heroRating.textContent = hasValidHeroRating ? `⭐ ${hero.rating}` : '';
        heroRating.classList.toggle('hidden', !hasValidHeroRating);
      }
      heroYear.textContent = hero.year || 'HD';
      heroTitle.textContent = hero.title;
      heroOverview.textContent = hero.overview;
    }

    const rows = [];
    if (filtered.length > 0) {
      rows.push({
        id: 'recent_drive',
        title: '☁️ Adicionados Recentemente no Seu Google Drive',
        style: 'standard',
        items: filtered.slice(0, 10)
      });
    }

    const catMap = new Map();
    for (const m of filtered) {
      const c = m.category || 'Filmes no Google Drive';
      if (!catMap.has(c)) catMap.set(c, []);
      catMap.get(c).push(m);
    }
    for (const [cName, items] of catMap.entries()) {
      rows.push({ id: `cat_${cName}`, title: `🎬 ${cName}`, style: 'standard', items });
    }

    renderStreamingRows(rows);
  }

  let lastKnownCatalogReconciledAt = null;
  let lastKnownCatalogCount = -1;

  async function loadDriveStreamingCatalog(category = 'all', query = '') {
    currentCategory = category;
    let loadedFromServer = false;
    const mergedMap = new Map();

    try {
      const params = new URLSearchParams({ category: 'all', query: '' });
      const res = await fetch(`/api/drive/catalog?${params.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const rawText = await res.text();
        if (rawText) {
          const data = JSON.parse(rawText);
          if (data.lastReconciledAt) lastKnownCatalogReconciledAt = data.lastReconciledAt;
          if (Array.isArray(data.movies)) {
            loadedFromServer = true;
            lastKnownCatalogCount = data.movies.length;
            for (const m of data.movies) {
              if (m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2' && m.status !== 'unavailable') {
                mergedMap.set(m.id, m);
              }
            }
          }
        }
      }
    } catch (_) {}

    if (!loadedFromServer) {
      try {
        const staticRes = await fetch('/drive_catalog.json', { cache: 'no-store' });
        if (staticRes.ok) {
          const staticData = await staticRes.json();
          if (Array.isArray(staticData.movies)) {
            loadedFromServer = true;
            for (const m of staticData.movies) {
              if (m && m.id && m.status !== 'unavailable') {
                mergedMap.set(m.id, m);
              }
            }
          }
        }
      } catch (_) {}
    }

    if (!loadedFromServer) {
      const localSaved = loadLocalMoviesBackup();
      for (const m of localSaved) {
        if (m && m.id && m.status !== 'unavailable') {
          mergedMap.set(m.id, m);
        }
      }
    }

    allDriveMovies = Array.from(mergedMap.values());
    saveLocalMoviesBackup(allDriveMovies);
    renderCatalogFromMoviesList(allDriveMovies, category, query);
  }

  // ==========================================
  // STREAMING 3.0 — CONTROLADOR DE PRÉVIA REAL DE CENAS NO HOVER DOS CARDS
  // • Delay intencional (380ms), máximo 1 card ativo por vez, zero áudio, zero download do filme inteiro
  // • Usa exclusivamente quadros reais extraídos (/media_cache/<fileId>/sprite.jpg)
  // • Para automaticamente fora da viewport (IntersectionObserver) e respeita prefers-reduced-motion / saveData
  // ==========================================
  const CARD_HOVER_DELAY_MS = 380;
  const CARD_SCENE_STEP_MS = 1450;
  const cardSpriteCache = new Map(); // fileId -> 'loading' | 'error' | url
  let cardHoverIntentTimer = null;
  let cardSceneCycleTimer = null;
  let activePreviewCardEl = null;
  let hoveredCardEl = null;

  function isReducedMotionPreferred() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  function isSaveDataEnabled() {
    try {
      return Boolean(navigator.connection && navigator.connection.saveData);
    } catch (_) {
      return false;
    }
  }

  function stopActiveCardHoverPreview(specificCard = null) {
    if (cardHoverIntentTimer) {
      clearTimeout(cardHoverIntentTimer);
      cardHoverIntentTimer = null;
    }
    if (specificCard && activePreviewCardEl && activePreviewCardEl !== specificCard) {
      return;
    }
    if (cardSceneCycleTimer) {
      clearInterval(cardSceneCycleTimer);
      cardSceneCycleTimer = null;
    }
    if (activePreviewCardEl) {
      activePreviewCardEl.classList.remove('preview-active');
      const layer = activePreviewCardEl.querySelector('.card-scene-preview');
      if (layer) {
        layer.classList.remove('visible');
        layer.dataset.sceneFrame = '0';
      }
      activePreviewCardEl = null;
    }
  }

  const cardPreviewIntersectionObserver =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting && entry.target === activePreviewCardEl) {
                stopActiveCardHoverPreview(entry.target);
              }
            }
          },
          { threshold: 0.15 }
        )
      : null;

  function activateCardScenePreview(card) {
    if (!card || !card.isConnected) return;
    if (cinemaRoomView && !cinemaRoomView.classList.contains('hidden')) return;
    stopActiveCardHoverPreview();
    if (isSaveDataEnabled()) return;

    const fileId = card.dataset.fileId || '';
    const layer = card.querySelector('.card-scene-preview');
    if (!fileId || !layer) return;

    const spriteUrl = `/media_cache/${encodeURIComponent(fileId)}/sprite.jpg`;
    const cached = cardSpriteCache.get(fileId);
    if (cached === 'error') return;

    const startSceneCycle = (resolvedUrl) => {
      const stillFocusedOrHovered =
        card === hoveredCardEl || card.matches(':hover') || card.matches(':focus-within');
      if (!stillFocusedOrHovered) return;
      if (cinemaRoomView && !cinemaRoomView.classList.contains('hidden')) return;
      activePreviewCardEl = card;
      const positions = ['0% 0%', '100% 0%', '0% 100%', '100% 100%'];
      let frameIdx = 0;

      layer.style.backgroundImage = `url('${resolvedUrl}')`;
      layer.style.backgroundPosition = positions[0];
      layer.dataset.sceneFrame = '0';
      layer.classList.add('visible');
      card.classList.add('preview-active');

      // Respeita prefers-reduced-motion exibindo quadro real estático sem alternância/animação contínua
      if (isReducedMotionPreferred()) {
        return;
      }

      cardSceneCycleTimer = setInterval(() => {
        if (!card.isConnected || activePreviewCardEl !== card) {
          stopActiveCardHoverPreview(card);
          return;
        }
        frameIdx = (frameIdx + 1) % positions.length;
        layer.style.backgroundPosition = positions[frameIdx];
        layer.dataset.sceneFrame = String(frameIdx);
      }, CARD_SCENE_STEP_MS);
    };

    if (cached && cached !== 'loading') {
      startSceneCycle(cached);
      return;
    }

    cardSpriteCache.set(fileId, 'loading');
    const probeImg = new Image();
    probeImg.decoding = 'async';
    probeImg.onload = () => {
      if (probeImg.naturalWidth > 0 && probeImg.naturalHeight > 0) {
        cardSpriteCache.set(fileId, spriteUrl);
        startSceneCycle(spriteUrl);
      } else {
        cardSpriteCache.set(fileId, 'error');
      }
    };
    probeImg.onerror = () => {
      cardSpriteCache.set(fileId, 'error');
    };
    probeImg.src = spriteUrl;
  }

  function buildDefaultPompeiaPosterSvg(title) {
    const safeTitle = String(title || 'Pompeia')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .slice(0, 42);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="750" viewBox="0 0 500 750"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#11131d"/><stop offset="100%" stop-color="#1b1f32"/></linearGradient></defs><rect width="500" height="750" fill="url(#g)"/><rect x="24" y="24" width="452" height="702" rx="18" fill="none" stroke="rgba(229,169,60,0.32)" stroke-width="2"/><text x="250" y="340" text-anchor="middle" fill="#e5a93c" font-family="sans-serif" font-size="20" font-weight="700" letter-spacing="4">POMPEIA</text><text x="250" y="390" text-anchor="middle" fill="#f1f5f9" font-family="sans-serif" font-size="22" font-weight="600">${safeTitle}</text></svg>`;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }

  function createPosterCardHtml(item) {
    const fileId = item.driveFileId || extractDriveFileId(item.rawUrl || item.streamUrl || '') || '';
    const frameFallback =
      item.posterFallbackUrl ||
      (fileId ? `/media_cache/${encodeURIComponent(fileId)}/poster_fallback.jpg` : '');
    const posterHtml =
      typeof window.renderPoster === 'function'
        ? window.renderPoster({ ...item, posterFallbackUrl: frameFallback }, { title: item.title })
        : `<img src="${escapeHtml(item.poster || '/assets/poster-placeholder.svg')}" alt="${escapeHtml(item.title)}" loading="lazy" decoding="async" />`;
    const hasValidRating = item.rating && !Number.isNaN(Number(item.rating)) && Number(item.rating) > 0;
    const ratingBadgeHtml = hasValidRating
      ? `<span class="stream-card-rating">⭐ ${escapeHtml(String(item.rating))}</span>`
      : '';
    return `
      <article class="stream-card" data-id="${escapeHtml(item.id)}" data-file-id="${escapeHtml(fileId)}" tabindex="0" role="button" aria-label="${escapeHtml(item.title)} (${escapeHtml(item.year || 'HD')})">
        <div class="stream-card-poster">
          ${posterHtml}
          <div class="card-scene-preview" role="presentation" data-scene-frame="0">
            <span class="card-preview-badge">CENA REAL</span>
          </div>
          ${ratingBadgeHtml}
          <div class="stream-card-hover">
            <div class="card-hover-meta">
              <div class="card-hover-title">${escapeHtml(item.title)}</div>
              <div class="card-hover-sub">${escapeHtml(item.year || 'HD')} • ${escapeHtml(item.category || 'Filme')}</div>
            </div>
            <div class="card-hover-actions">
              <button type="button" class="card-quick-play-btn" data-action="play" aria-label="Assistir ${escapeHtml(item.title)} agora">▶ Assistir</button>
              <button type="button" class="card-quick-info-btn" data-action="details" aria-label="Detalhes de ${escapeHtml(item.title)}">Detalhes</button>
            </div>
          </div>
        </div>
        <div class="stream-card-info">
          <div class="stream-card-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
          <div class="stream-card-year" title="${escapeHtml(item.year || 'HD')} • ${escapeHtml(item.category || 'Filme')}">${escapeHtml(item.year || 'HD')} • ${escapeHtml(
      item.category || 'Filme'
    )}</div>
        </div>
      </article>
    `;
  }

  function bindPosterCardClicks(container) {
    container.querySelectorAll('.stream-card').forEach((card) => {
      if (cardPreviewIntersectionObserver) {
        cardPreviewIntersectionObserver.observe(card);
      }

      const scheduleHoverPreview = () => {
        hoveredCardEl = card;
        if (cardHoverIntentTimer) clearTimeout(cardHoverIntentTimer);
        cardHoverIntentTimer = setTimeout(() => {
          activateCardScenePreview(card);
        }, CARD_HOVER_DELAY_MS);
      };

      const cancelHoverPreview = () => {
        if (hoveredCardEl === card) hoveredCardEl = null;
        if (cardHoverIntentTimer) {
          clearTimeout(cardHoverIntentTimer);
          cardHoverIntentTimer = null;
        }
        stopActiveCardHoverPreview(card);
      };

      card.addEventListener('mouseenter', scheduleHoverPreview);
      card.addEventListener('pointerenter', scheduleHoverPreview);
      card.addEventListener('mouseleave', cancelHoverPreview);
      card.addEventListener('pointerleave', cancelHoverPreview);
      card.addEventListener('focusin', scheduleHoverPreview);
      card.addEventListener('focusout', (e) => {
        if (!card.contains(e.relatedTarget)) {
          cancelHoverPreview();
        }
      });

      const playBtn = card.querySelector('.card-quick-play-btn');
      if (playBtn) {
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          stopActiveCardHoverPreview();
          const found = allDriveMovies.find((m) => m.id === card.dataset.id);
          if (found) projectDriveMovieToRoom(found);
        });
      }

      const infoBtn = card.querySelector('.card-quick-info-btn');
      if (infoBtn) {
        infoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          stopActiveCardHoverPreview();
          const found = allDriveMovies.find((m) => m.id === card.dataset.id);
          if (found) openMovieDetailModal(found);
        });
      }

      const activateCard = (e) => {
        e.stopPropagation();
        stopActiveCardHoverPreview();
        const found = allDriveMovies.find((m) => m.id === card.dataset.id);
        if (found) openMovieDetailModal(found);
      };
      card.addEventListener('click', activateCard);
      card.addEventListener('keydown', (e) => {
        if (e.target !== card) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activateCard(e);
        }
      });
    });
  }

  function renderStreamingRows(rows) {
    stopActiveCardHoverPreview();
    if (!rows || rows.length === 0) {
      streamingRowsContainer.innerHTML = `
        <div style="text-align:center; padding: 3rem 1rem; background: var(--bg-panel); border-radius: 16px; border: 1px solid var(--border-color);">
          <h3 style="color: var(--gold); margin-bottom: 0.5rem;">☁️ Seu Catálogo do Google Drive está pronto para receber seus filmes!</h3>
          <p style="color: var(--text-muted); margin-bottom: 1.2rem;">Clique no botão abaixo para sincronizar uma pasta inteira do seu Google Drive ou adicionar vídeos individuais.</p>
          <button id="emptyStateAddBtn" class="btn-gold btn-large">☁️ Sincronizar Pasta ou Adicionar Filme do Drive</button>
        </div>
      `;
      const btn = document.getElementById('emptyStateAddBtn');
      if (btn) btn.addEventListener('click', () => driveManagerModal.classList.remove('hidden'));
      return;
    }

    // STREAMING 3.0: Removida toda numeração visual 1..10, preservando a ordenação dos filmes
    streamingRowsContainer.innerHTML = rows
      .filter((r) => Array.isArray(r.items) && r.items.length > 0)
      .map((row) => {
        const cardsHtml = row.items.map((item) => createPosterCardHtml(item)).join('');

        return `
          <div class="catalog-row">
            <div class="row-header">
              <h3 class="row-title">${escapeHtml(row.title)}</h3>
            </div>
            <div class="row-scroll-wrapper">
              <button class="row-arrow left" aria-label="Rolar para a esquerda">‹</button>
              <div class="row-track" tabindex="0" aria-label="${escapeHtml(row.title)}">${cardsHtml}</div>
              <button class="row-arrow right" aria-label="Rolar para a direita">›</button>
            </div>
          </div>
        `;
      })
      .join('');

    streamingRowsContainer.querySelectorAll('.row-scroll-wrapper').forEach((wrapper) => {
      const track = wrapper.querySelector('.row-track');
      const leftBtn = wrapper.querySelector('.row-arrow.left');
      const rightBtn = wrapper.querySelector('.row-arrow.right');

      const scrollStep = () => Math.max(380, Math.floor(track.clientWidth * 0.78));
      leftBtn.addEventListener('click', () => track.scrollBy({ left: -scrollStep(), behavior: 'smooth' }));
      rightBtn.addEventListener('click', () => track.scrollBy({ left: scrollStep(), behavior: 'smooth' }));
      track.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          track.scrollBy({ left: -240, behavior: 'smooth' });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          track.scrollBy({ left: 240, behavior: 'smooth' });
        }
      });
    });

    bindPosterCardClicks(streamingRowsContainer);
  }

  heroWatchNowBtn.addEventListener('click', () => {
    if (!currentHeroMovie) return;
    projectDriveMovieToRoom(currentHeroMovie);
  });

  const heroDetailsBtn = document.getElementById('heroDetailsBtn');
  if (heroDetailsBtn) {
    heroDetailsBtn.addEventListener('click', () => {
      if (!currentHeroMovie) return;
      openMovieDetailModal(currentHeroMovie);
    });
  }

  heroManageDriveBtn.addEventListener('click', () => {
    driveManagerModal.classList.remove('hidden');
  });

  document.querySelectorAll('.platform-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.platform-pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      loadDriveStreamingCatalog(pill.dataset.category, '');
    });
  });

  globalSearchInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimer);
    const q = globalSearchInput.value.trim();
    globalSearchClearBtn.classList.toggle('hidden', !q);
    searchDebounceTimer = setTimeout(() => {
      switchMainView('catalog');
      renderCatalogFromMoviesList(allDriveMovies, currentCategory, q);
    }, 200);
  });

  globalSearchClearBtn.addEventListener('click', () => {
    globalSearchInput.value = '';
    globalSearchClearBtn.classList.add('hidden');
    renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
  });

  backToHomeRowsBtn.addEventListener('click', () => {
    globalSearchInput.value = '';
    globalSearchClearBtn.classList.add('hidden');
    renderCatalogFromMoviesList(allDriveMovies, 'all', '');
  });

  // ==========================================
  // CENTRAL DE GERENCIAMENTO DO GOOGLE DRIVE (SOMENTE ADMIN)
  // ==========================================
  function resetSingleMovieForm() {
    if (singleMovieIdInput) singleMovieIdInput.value = '';
    if (singleMovieFormHeading) singleMovieFormHeading.textContent = '🎬 Ou Adicionar / Editar Filme Individual';
    if (cancelEditMovieBtn) cancelEditMovieBtn.classList.add('hidden');
    if (saveSingleMovieBtn) saveSingleMovieBtn.textContent = '➕ Salvar no Catálogo do Drive';
    singleMovieTitle.value = '';
    singleMovieUrl.value = '';
    singleMovieYear.value = '';
    singleMoviePoster.value = '';
    singleMovieBackdrop.value = '';
    singleMovieOverview.value = '';
  }

  function populateSingleMovieFormForEdit(movie) {
    if (!isAdminUser()) return;
    if (singleMovieIdInput) singleMovieIdInput.value = movie.id;
    if (singleMovieFormHeading) singleMovieFormHeading.textContent = `✏️ Editando: ${movie.title}`;
    if (cancelEditMovieBtn) cancelEditMovieBtn.classList.remove('hidden');
    if (saveSingleMovieBtn) saveSingleMovieBtn.textContent = '💾 Salvar Alterações do Filme';
    singleMovieTitle.value = movie.title || '';
    singleMovieUrl.value = movie.rawUrl || (movie.driveFileId ? `https://drive.google.com/file/d/${movie.driveFileId}/view` : movie.streamUrl || '');
    singleMovieCategory.value = movie.category || 'Auto';
    singleMovieYear.value = movie.year || '';
    singleMoviePoster.value = movie.poster || '';
    singleMovieBackdrop.value = movie.backdrop || '';
    singleMovieOverview.value = movie.overview || '';
    driveManagerModal.classList.remove('hidden');
    singleMovieTitle.focus();
  }

  if (cancelEditMovieBtn) {
    cancelEditMovieBtn.addEventListener('click', resetSingleMovieForm);
  }

  async function loadAdminMoviesHealth(forceRun = false) {
    if (!adminMoviesHealthList || !isAdminUser()) return;
    if (healthSummaryBadge) healthSummaryBadge.textContent = 'verificando...';
    const kpiContainer = document.getElementById('audiovisualAuditKpis');
    adminMoviesHealthList.innerHTML =
      '<p style="font-size:0.78rem; color:var(--text-muted);">Analisando integridade audiovisual dos filmes...</p>';
    try {
      const [resHealth, resAudit] = await Promise.all([
        fetch('/api/admin/movies-health', { headers: getAdminAuthHeaders() }),
        fetch(forceRun ? '/api/admin/audiovisual-audit/run' : '/api/admin/audiovisual-audit', {
          method: forceRun ? 'POST' : 'GET',
          headers: getAdminAuthHeaders()
        }).catch(() => null)
      ]);
      if (!resHealth.ok) throw new Error('Falha ao carregar saúde');
      const data = await resHealth.json();
      const auditData = resAudit && resAudit.ok ? await resAudit.json() : null;
      const s = data.summary || {};
      const as = (auditData && auditData.summary) || null;
      const q = (auditData && auditData.queue) || null;

      if (healthSummaryBadge) {
        healthSummaryBadge.textContent = as
          ? `${as.approved || 0}/${as.totalAudited || s.total || 0} Aprovados • ${as.attention || 0} Atenção • ${as.seekAudioFailures || 0} Falha pós-seek • ${as.fixAvailable || 0} Correção Disponível`
          : `${s.ready || 0}/${s.total || 0} Prontos • ${s.partial || 0} Parciais • ${s.error || 0} Erros`;
      }

      if (kpiContainer && as) {
        const lastTime = as.lastAuditAt ? new Date(as.lastAuditAt).toLocaleTimeString('pt-BR') : '-';
        const nextTime = as.nextScheduledAuditAt ? new Date(as.nextScheduledAuditAt).toLocaleTimeString('pt-BR') : '-';
        kpiContainer.innerHTML = `
          <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
            <div style="color:var(--text-muted);">Cadastrados / Auditados</div>
            <strong style="color:#fff;">${as.totalRegistered || 0} / ${as.totalAudited || 0}</strong>
          </div>
          <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
            <div style="color:var(--text-muted);">Aprovados / Atenção</div>
            <strong style="color:#4ade80;">${as.approved || 0}</strong> / <strong style="color:#fbbf24;">${as.attention || 0}</strong>
          </div>
          <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
            <div style="color:var(--text-muted);">Correção / Críticos</div>
            <strong style="color:#60a5fa;">${as.fixAvailable || 0}</strong> / <strong style="color:#f87171;">${as.criticalError || 0}</strong>
          </div>
          <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
            <div style="color:var(--text-muted);">Falha de áudio após seek</div>
            <strong style="color:${(as.seekAudioFailures || 0) > 0 ? '#fb923c' : '#4ade80'};">${as.seekAudioFailures || 0}</strong>
          </div>
          <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
            <div style="color:var(--text-muted);">Fila Idempotente / DLQ</div>
            <strong style="color:#fff;">${q ? q.completedVersionsCount : 0} ok • ${q ? q.dlqCount : 0} dlq</strong>
          </div>
          <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
            <div style="color:var(--text-muted);">Última / Próxima (Cron 15m)</div>
            <strong style="color:#fff;">${escapeHtml(lastTime)} → ${escapeHtml(nextTime)}</strong>
          </div>
        `;
      }

      const auditByFileId = new Map();
      if (auditData && Array.isArray(auditData.items)) {
        for (const it of auditData.items) auditByFileId.set(it.fileId, it);
      }

      const list = Array.isArray(data.movies) ? data.movies : [];
      adminMoviesHealthList.innerHTML = list
        .map((m) => {
          const aItem = auditByFileId.get(m.driveFileId);
          const statusLabel = (aItem && aItem.overallStatus) || m.overallStatus;
          const seekAudioLabel = (aItem && aItem.seekAudioStatus) || 'OK';
          const hasSeekFail = Boolean(aItem && aItem.seekAudioFailure);
          const badgeColor =
            statusLabel === 'Aprovado' || statusLabel === 'Pronto'
              ? '#4ade80'
              : statusLabel === 'Erro crítico' || statusLabel === 'Erro'
              ? '#f87171'
              : statusLabel === 'Correção disponível'
              ? '#60a5fa'
              : '#fbbf24';
          return `
            <div class="addon-row-item" style="flex-direction:column; align-items:stretch; gap:4px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <strong style="font-size:0.8rem;">${escapeHtml(m.title)} (${escapeHtml(m.year || 'HD')})</strong>
                <span style="font-size:0.72rem; font-weight:700; color:${badgeColor};">${escapeHtml(statusLabel)}</span>
              </div>
              <div style="font-size:0.7rem; color:var(--text-muted); display:flex; flex-wrap:wrap; gap:8px;">
                <span>📦 ${escapeHtml((m.container || 'mp4').toUpperCase())} (${m.fileSizeMB || 0} MB)</span>
                <span>🎞️ ${escapeHtml(m.videoCodec || 'H.264')}</span>
                <span>🔊 ${escapeHtml((aItem && aItem.audioStatus) || `${m.audioCodec || 'AAC'} [${m.compatibleMode || 'native'}]`)}</span>
                <span style="${hasSeekFail ? 'color:#fb923c;font-weight:700;' : ''}">⏩ Áudio pós-seek: ${escapeHtml(seekAudioLabel)}</span>
                <span>⏱️ ${escapeHtml((aItem && aItem.durationStatus) || 'OK')}</span>
                <span>🖼️ Preview: ${escapeHtml((aItem && aItem.previewStatus) || (m.thumbnailsGenerated ? 'OK' : 'Pendente'))}</span>
              </div>
            </div>
          `;
        })
        .join('');
    } catch (_) {
      if (healthSummaryBadge) healthSummaryBadge.textContent = 'indisponível';
      adminMoviesHealthList.innerHTML =
        '<p style="font-size:0.78rem; color:#fca5a5;">Não foi possível consultar a integridade audiovisual.</p>';
    }
  }

  if (refreshMoviesHealthBtn) {
    refreshMoviesHealthBtn.addEventListener('click', () => loadAdminMoviesHealth(false));
  }
  const runAudiovisualAuditBtn = document.getElementById('runAudiovisualAuditBtn');
  if (runAudiovisualAuditBtn) {
    runAudiovisualAuditBtn.addEventListener('click', () => loadAdminMoviesHealth(true));
  }

  // ============================================================================
  // POMPEIA2GETHER — PAINEL ADMIN: IDENTIFICAÇÃO DE FILMES (TMDB + LOTE + REVISÃO)
  // ============================================================================
  const runBatchIdentifyBtn = document.getElementById('runBatchIdentifyBtn');
  const refreshMovieIdentBtn = document.getElementById('refreshMovieIdentBtn');
  const movieIdentSummaryBadge = document.getElementById('movieIdentSummaryBadge');
  const movieIdentLastSyncText = document.getElementById('movieIdentLastSyncText');
  const batchIdentifyProgress = document.getElementById('batchIdentifyProgress');
  const movieIdentKpis = document.getElementById('movieIdentKpis');
  const movieIdentList = document.getElementById('movieIdentList');
  const identificationHistoryList = document.getElementById('identificationHistoryList');
  const tmdbPickerModal = document.getElementById('tmdbPickerModal');
  const closeTmdbPickerBtn = document.getElementById('closeTmdbPickerBtn');
  const tmdbPickerTitle = document.getElementById('tmdbPickerTitle');
  const tmdbPickerSubtitle = document.getElementById('tmdbPickerSubtitle');
  const tmdbPickerSearchForm = document.getElementById('tmdbPickerSearchForm');
  const tmdbPickerQueryInput = document.getElementById('tmdbPickerQueryInput');
  const tmdbPickerYearInput = document.getElementById('tmdbPickerYearInput');
  const tmdbPickerResults = document.getElementById('tmdbPickerResults');
  const tmdbManualPosterInput = document.getElementById('tmdbManualPosterInput');
  const saveManualPosterBtn = document.getElementById('saveManualPosterBtn');

  let currentIdentSummary = null;
  let currentIdentFilter = 'all';
  let activePickerMovieId = null;
  let batchPollTimer = null;

  function formatIdentStatusBadge(status) {
    if (status === 'auto_matched') return { label: 'Reconhecido', color: '#4ade80' };
    if (status === 'manual_locked') return { label: 'Travado (Manual)', color: '#60a5fa' };
    if (status === 'ambiguous') return { label: 'Duvidoso', color: '#fbbf24' };
    if (status === 'error') return { label: 'Erro', color: '#f87171' };
    return { label: 'Aguardando', color: '#94a3b8' };
  }

  function renderMovieIdentList() {
    if (!movieIdentList || !currentIdentSummary) return;
    const all = Array.isArray(currentIdentSummary.items) ? currentIdentSummary.items : [];
    const filtered = all.filter((m) => {
      if (currentIdentFilter === 'ambiguous') return m.identificationStatus === 'ambiguous';
      if (currentIdentFilter === 'missing') return m.missingCover;
      if (currentIdentFilter === 'error') return m.identificationStatus === 'error';
      if (currentIdentFilter === 'locked') return m.manualOverride || m.posterLocked;
      return true;
    });

    if (filtered.length === 0) {
      movieIdentList.innerHTML = '<p style="font-size:0.78rem; color:var(--text-muted);">Nenhum filme neste filtro.</p>';
      return;
    }

    movieIdentList.innerHTML = filtered
      .map((m) => {
        const badge = formatIdentStatusBadge(m.identificationStatus);
        const confPct = m.matchConfidence ? `${Math.round(m.matchConfidence * 100)}%` : '-';
        const candsCount = Array.isArray(m.matchCandidates) ? m.matchCandidates.length : 0;
        return `
          <div class="addon-row-item" style="flex-direction:column; align-items:stretch; gap:6px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
              <div>
                <strong style="font-size:0.8rem; color:#fff;">${escapeHtml(m.title)} ${m.year ? `(${escapeHtml(m.year)})` : ''}</strong>
                <div style="font-size:0.68rem; color:var(--text-muted);">${escapeHtml(m.fileName || m.id)}</div>
              </div>
              <span style="font-size:0.72rem; font-weight:700; color:${badge.color};">${escapeHtml(badge.label)} • ${confPct}</span>
            </div>
            ${m.identificationError ? `<div style="font-size:0.7rem; color:#fca5a5;">⚠️ ${escapeHtml(m.identificationError)}</div>` : ''}
            <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
              <button type="button" class="btn-secondary btn-sm ident-action-btn" data-ident-action="identify" data-movie-id="${escapeHtml(m.id)}">🔍 Identificar</button>
              <button type="button" class="btn-secondary btn-sm ident-action-btn" data-ident-action="picker" data-movie-id="${escapeHtml(m.id)}">🎯 Escolher (${candsCount})</button>
              <button type="button" class="btn-secondary btn-sm ident-action-btn" data-ident-action="toggle-lock" data-movie-id="${escapeHtml(m.id)}">${m.posterLocked ? '🔓 Destravar' : '🔒 Travar Capa'}</button>
            </div>
          </div>
        `;
      })
      .join('');

    movieIdentList.querySelectorAll('.ident-action-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.identAction;
        const movieId = btn.dataset.movieId;
        if (!movieId) return;
        if (action === 'identify') {
          btn.disabled = true;
          btn.textContent = '⏳...';
          try {
            await fetch(`/api/admin/movie-identification/identify/${encodeURIComponent(movieId)}`, {
              method: 'POST',
              headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ force: true })
            });
            await loadMovieIdentificationSummary();
            await loadDriveStreamingCatalog(currentCategory, '');
          } finally {
            btn.disabled = false;
          }
        } else if (action === 'picker') {
          const item = (currentIdentSummary.items || []).find((x) => x.id === movieId);
          if (item) openTmdbPickerModal(item);
        } else if (action === 'toggle-lock') {
          const item = (currentIdentSummary.items || []).find((x) => x.id === movieId);
          if (!item) return;
          const payload = item.posterLocked
            ? { unlockOnly: true }
            : { poster: item.poster, title: item.title, manualOverride: true, posterLocked: true };
          await fetch(`/api/admin/movie-identification/select/${encodeURIComponent(movieId)}`, {
            method: 'POST',
            headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(payload)
          });
          await loadMovieIdentificationSummary();
        }
      });
    });
  }

  function renderTmdbPickerCandidates(candidates, movieId) {
    if (!tmdbPickerResults) return;
    if (!Array.isArray(candidates) || candidates.length === 0) {
      tmdbPickerResults.innerHTML = '<p style="font-size:0.78rem; color:var(--text-muted);">Nenhuma correspondência encontrada. Tente outro termo acima ou cole a URL da capa manualmente abaixo.</p>';
      return;
    }
    tmdbPickerResults.innerHTML = candidates
      .map((c, idx) => {
        const confPct = c.confidence ? `${Math.round(c.confidence * 100)}%` : '-';
        return `
          <div class="addon-row-item" style="justify-content:space-between; align-items:center; gap:0.65rem;">
            <div style="display:flex; gap:0.6rem; align-items:center; min-width:0;">
              ${c.poster ? `<img src="${escapeHtml(c.poster)}" alt="${escapeHtml(c.title)}" style="width:42px; height:63px; object-fit:cover; border-radius:6px; flex-shrink:0;" />` : ''}
              <div style="min-width:0;">
                <strong style="font-size:0.82rem; color:#fff;">${escapeHtml(c.title)} ${c.year ? `(${escapeHtml(c.year)})` : ''}</strong>
                <div style="font-size:0.7rem; color:var(--text-muted);">${escapeHtml(c.originalTitle || '')} • Confiança: ${confPct}</div>
                <div style="font-size:0.7rem; color:#cbd5e1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:340px;">${escapeHtml(c.overview || '')}</div>
              </div>
            </div>
            <button type="button" class="btn-gold btn-sm pick-tmdb-cand-btn" data-cand-idx="${idx}">Selecionar</button>
          </div>
        `;
      })
      .join('');

    tmdbPickerResults.querySelectorAll('.pick-tmdb-cand-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cand = candidates[Number(btn.dataset.candIdx)];
        if (!cand || !movieId) return;
        btn.disabled = true;
        btn.textContent = 'Salvando...';
        await fetch(`/api/admin/movie-identification/select/${encodeURIComponent(movieId)}`, {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ...cand, manualOverride: true, posterLocked: true })
        });
        if (tmdbPickerModal) tmdbPickerModal.classList.add('hidden');
        await loadMovieIdentificationSummary();
        await loadDriveStreamingCatalog(currentCategory, '');
      });
    });
  }

  function openTmdbPickerModal(item) {
    if (!tmdbPickerModal) return;
    activePickerMovieId = item.id;
    if (tmdbPickerTitle) tmdbPickerTitle.textContent = `Correspondência: ${item.title}`;
    if (tmdbPickerSubtitle) tmdbPickerSubtitle.textContent = item.fileName || item.id;
    if (tmdbPickerQueryInput) tmdbPickerQueryInput.value = item.title || '';
    if (tmdbPickerYearInput) tmdbPickerYearInput.value = item.year || '';
    if (tmdbManualPosterInput) tmdbManualPosterInput.value = item.poster || '';
    renderTmdbPickerCandidates(item.matchCandidates || [], item.id);
    tmdbPickerModal.classList.remove('hidden');
  }

  if (closeTmdbPickerBtn && tmdbPickerModal) {
    closeTmdbPickerBtn.addEventListener('click', () => tmdbPickerModal.classList.add('hidden'));
  }

  if (tmdbPickerSearchForm) {
    tmdbPickerSearchForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activePickerMovieId) return;
      const q = (tmdbPickerQueryInput && tmdbPickerQueryInput.value.trim()) || '';
      const y = (tmdbPickerYearInput && tmdbPickerYearInput.value.trim()) || '';
      if (!q) return;
      tmdbPickerResults.innerHTML = '<p style="font-size:0.78rem; color:var(--text-muted);">Consultando TMDB...</p>';
      const params = new URLSearchParams({ query: q });
      if (y) params.set('year', y);
      const res = await fetch(`/api/admin/movie-identification/search?${params.toString()}`, {
        headers: getAdminAuthHeaders()
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        tmdbPickerResults.innerHTML = `<p style="font-size:0.78rem; color:#fca5a5;">${escapeHtml(data.error || 'Erro ao pesquisar TMDB.')}</p>`;
        return;
      }
      renderTmdbPickerCandidates(data.candidates || [], activePickerMovieId);
    });
  }

  if (saveManualPosterBtn) {
    saveManualPosterBtn.addEventListener('click', async () => {
      if (!activePickerMovieId) return;
      const posterUrl = (tmdbManualPosterInput && tmdbManualPosterInput.value.trim()) || '';
      if (!posterUrl) {
        alert('Informe uma URL de imagem válida.');
        return;
      }
      await fetch(`/api/admin/movie-identification/select/${encodeURIComponent(activePickerMovieId)}`, {
        method: 'POST',
        headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          poster: posterUrl,
          metadataSource: 'manual_custom',
          posterSource: 'manual_custom',
          manualOverride: true,
          posterLocked: true
        })
      });
      if (tmdbPickerModal) tmdbPickerModal.classList.add('hidden');
      await loadMovieIdentificationSummary();
      await loadDriveStreamingCatalog(currentCategory, '');
    });
  }

  document.querySelectorAll('.ident-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentIdentFilter = btn.dataset.identFilter || 'all';
      document.querySelectorAll('.ident-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderMovieIdentList();
    });
  });

  function updateBatchProgressUi(job) {
    if (!batchIdentifyProgress) return;
    if (!job) {
      batchIdentifyProgress.classList.add('hidden');
      return;
    }
    batchIdentifyProgress.classList.remove('hidden');
    const pct = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 100;
    const statusLabel = job.status === 'running' ? '⏳ Processando em segundo plano' : '✅ Lote concluído';
    batchIdentifyProgress.textContent = `${statusLabel}: ${job.processed}/${job.total} (${pct}%) • Reconhecidos: ${job.autoMatched} • Duvidosos: ${job.ambiguous} • Pendentes: ${job.pending} • Erros: ${job.errors}`;
  }

  async function loadMovieIdentificationSummary() {
    if (!movieIdentKpis || !isAdminUser()) return;
    try {
      const res = await fetch('/api/admin/movie-identification/summary', { headers: getAdminAuthHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      currentIdentSummary = data;

      if (movieIdentSummaryBadge) {
        movieIdentSummaryBadge.textContent = `${data.validCovers || 0}/${data.total || 0} capas válidas • ${data.ambiguous || 0} duvidosos`;
      }
      if (movieIdentLastSyncText) {
        movieIdentLastSyncText.textContent = `Última sincronização: ${data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('pt-BR') : 'Nunca executada'}`;
      }

      const pendingCount = (data.pending || 0) + (data.needsProcessing || 0);
      movieIdentKpis.innerHTML = `
        <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
          <div style="color:var(--text-muted);">Total / Reconhecidos</div>
          <strong style="color:#fff;">${data.total || 0} / <span style="color:#4ade80;">${data.autoMatched || 0}</span></strong>
        </div>
        <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
          <div style="color:var(--text-muted);">Capas Válidas / Sem Capa</div>
          <strong style="color:#4ade80;">${data.validCovers || 0}</strong> / <strong style="color:${(data.missingCover || 0) > 0 ? '#fbbf24' : '#94a3b8'};">${data.missingCover || 0}</strong>
        </div>
        <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
          <div style="color:var(--text-muted);">Duvidosos / Aguardando</div>
          <strong style="color:#fbbf24;">${data.ambiguous || 0}</strong> / <strong style="color:#cbd5e1;">${pendingCount}</strong>
        </div>
        <div style="background:var(--surface-2, #18181f); padding:6px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.07);">
          <div style="color:var(--text-muted);">Erros / Travados</div>
          <strong style="color:${(data.errors || 0) > 0 ? '#f87171' : '#4ade80'};">${data.errors || 0}</strong> / <strong style="color:#60a5fa;">${data.manualLocked || 0}</strong>
        </div>
      `;

      updateBatchProgressUi(data.activeJob);
      renderMovieIdentList();

      if (identificationHistoryList) {
        const hist = Array.isArray(data.history) ? data.history : [];
        identificationHistoryList.innerHTML = hist.length
          ? hist.map((h) => `<div class="addon-row-item" style="font-size:0.72rem;"><span>${escapeHtml(new Date(h.startedAt).toLocaleString('pt-BR'))} • ${escapeHtml(h.reason)}</span><span>${h.autoMatched}/${h.total} ok • ${h.errors} erros</span></div>`).join('')
          : '<p style="font-size:0.74rem; color:var(--text-muted);">Nenhum lote executado ainda nesta sessão.</p>';
      }

      if (data.activeJob && data.activeJob.status === 'running' && !batchPollTimer) {
        batchPollTimer = setInterval(async () => {
          const stRes = await fetch('/api/admin/movie-identification/status', { headers: getAdminAuthHeaders() }).catch(() => null);
          const st = stRes && stRes.ok ? await stRes.json() : null;
          if (st && st.activeJob) {
            updateBatchProgressUi(st.activeJob);
            if (st.activeJob.status !== 'running') {
              clearInterval(batchPollTimer);
              batchPollTimer = null;
              await loadMovieIdentificationSummary();
              await loadDriveStreamingCatalog(currentCategory, '');
            }
          }
        }, 1500);
      }
    } catch (_) {}
  }

  if (refreshMovieIdentBtn) {
    refreshMovieIdentBtn.addEventListener('click', () => loadMovieIdentificationSummary());
  }

  if (runBatchIdentifyBtn) {
    runBatchIdentifyBtn.addEventListener('click', async () => {
      if (!isAdminUser()) return;
      runBatchIdentifyBtn.disabled = true;
      runBatchIdentifyBtn.textContent = '⏳ Iniciando lote...';
      try {
        const res = await fetch('/api/admin/movie-identification/run-batch', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ checkBrokenImages: false })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(data.error || 'Não foi possível iniciar atualização em lote.');
          return;
        }
        updateBatchProgressUi(data.activeJob || data.job);
        await loadMovieIdentificationSummary();
        await loadDriveStreamingCatalog(currentCategory, '');
      } finally {
        runBatchIdentifyBtn.disabled = false;
        runBatchIdentifyBtn.textContent = 'Atualizar capas de todos os filmes';
      }
    });
  }

  function openDriveManager() {
    if (!isAdminUser()) {
      if (adminLoginModal) adminLoginModal.classList.remove('hidden');
      return;
    }
    if (syncFolderStatus) syncFolderStatus.classList.add('hidden');
    resetSingleMovieForm();
    renderManagerMoviesList(allDriveMovies);
    driveManagerModal.classList.remove('hidden');
    loadMovieIdentificationSummary();
    loadAdminMoviesHealth();
    fetch('/api/drive/sync-status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        if (st && autoSyncStatusBadge) {
          const folderCode = st.officialFolderId || '185iFV7I5x107sxJDTVbSxA9F0pY3GtTr';
          const count =
            typeof st.totalMovies === 'number'
              ? st.totalMovies
              : typeof st.catalogCount === 'number'
              ? st.catalogCount
              : allDriveMovies.length;
          const syncSrc = (st.lastAutoSync && st.lastAutoSync.source) || 'drive';
          autoSyncStatusBadge.innerHTML = `
            <span>⚡ <strong>Sincronização Automática Ativa</strong> (${count} filmes • origem: ${escapeHtml(syncSrc)})</span>
            <code style="font-size:0.7rem; background:rgba(0,0,0,0.35); padding:2px 6px; border-radius:4px; color:#a7f3d0;">${escapeHtml(folderCode)}</code>
          `;
        }
      })
      .catch(() => {});
  }

  // Revalidação automática leve do catálogo a cada 60s quando a aba está visível (sem interromper reprodução na sala)
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    fetch('/api/drive/sync-status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        if (!st) return;
        const remoteCount = typeof st.totalMovies === 'number' ? st.totalMovies : st.catalogCount;
        const remoteReconciled = st.lastReconciledAt || (st.lastAutoSync && st.lastAutoSync.lastCompletedAt) || null;
        const countChanged = typeof remoteCount === 'number' && lastKnownCatalogCount >= 0 && remoteCount !== lastKnownCatalogCount;
        const timeChanged =
          remoteReconciled &&
          lastKnownCatalogReconciledAt &&
          remoteReconciled !== lastKnownCatalogReconciledAt &&
          st.lastAutoSync &&
          ((st.lastAutoSync.addedCount || 0) > 0 ||
            (st.lastAutoSync.removedCount || 0) > 0 ||
            (st.lastAutoSync.renamedCount || 0) > 0);
        if (countChanged || timeChanged) {
          const q = typeof catalogSearchInput !== 'undefined' && catalogSearchInput ? catalogSearchInput.value : '';
          loadDriveStreamingCatalog(currentCategory || 'all', q || '');
        }
      })
      .catch(() => {});
  }, 60000);

  openDriveManagerBtn.addEventListener('click', openDriveManager);
  openDriveFromRoomBtn.addEventListener('click', openDriveManager);
  closeDriveManagerBtn.addEventListener('click', () => driveManagerModal.classList.add('hidden'));

  function renderManagerMoviesList(movies) {
    managerMoviesCount.textContent = String(movies.length);
    if (movies.length === 0) {
      managerMoviesList.innerHTML =
        '<p style="font-size:0.8rem; color:var(--text-muted);">Nenhum filme cadastrado ainda.</p>';
      return;
    }

    const adminControls = isAdminUser();
    managerMoviesList.innerHTML = movies
      .map((m) => {
        const hasRealPoster = Boolean(m.poster && !String(m.poster).includes('placehold.co') && !String(m.poster).includes('poster-placeholder'));
        const posterBadge = hasRealPoster
          ? '<span class="admin-badge ok">Capa OK</span>'
          : '<span class="admin-badge warn">Fallback</span>';
        const tracks = Array.isArray(m.audioTracks) ? m.audioTracks : [];
        const tracksSummary =
          tracks.length > 0
            ? tracks
                .map((t, idx) => {
                  const lang = t.language || 'und';
                  const conf = t.languageConfidence || t.languageEvidence || 'unknown';
                  const compat = t.browserSupported === false ? 'incompatível' : 'OK';
                  return `#${idx + 1} ${lang} (${conf}, ${compat})`;
                })
                .join(' • ')
            : 'Áudio: verificar no player';
        const defaultTrackSelect =
          adminControls && tracks.length > 0
            ? `<select class="admin-default-track-select" data-movie-id="${escapeHtml(m.id)}" aria-label="Faixa padrão de ${escapeHtml(m.title)}">
                ${tracks
                  .map(
                    (t, idx) =>
                      `<option value="${idx}"${Number(m.defaultAudioTrack) === idx ? ' selected' : ''}>Padrão: ${escapeHtml(formatAudioTrackDisplayLabel(t, idx))}</option>`
                  )
                  .join('')}
              </select>`
            : '';
        const thumbHtml =
          typeof window.renderPoster === 'function'
            ? `<div style="width:34px;flex-shrink:0;border-radius:4px;overflow:hidden;">${window.renderPoster(m, { title: m.title })}</div>`
            : `<img src="${escapeHtml(m.poster || '/assets/poster-placeholder.svg')}" alt="" style="width:34px;height:51px;object-fit:cover;border-radius:4px;" />`;

        return `
        <div class="addon-row-item">
          <div style="display:flex; align-items:center; gap:0.65rem; min-width:0;">
            ${thumbHtml}
            <div style="min-width:0;">
              <strong>${escapeHtml(m.title)} (${escapeHtml(m.year || 'HD')})</strong>
              <div style="font-size:0.72rem; color:var(--text-muted);">${escapeHtml(m.category)}</div>
              <div class="admin-audio-meta">
                ${posterBadge}
                <span class="admin-badge" title="${escapeHtml(tracksSummary)}">${escapeHtml(tracksSummary.slice(0, 64))}</span>
                ${defaultTrackSelect}
              </div>
            </div>
          </div>
          <div style="display:flex; gap:0.4rem; flex-shrink:0;">
            <button type="button" class="btn-blue-pill btn-xs play-mgr-btn" data-id="${escapeHtml(m.id)}">▶ Projetar</button>
            ${
              adminControls
                ? `<button type="button" class="btn-secondary btn-xs edit-mgr-btn" data-id="${escapeHtml(m.id)}" title="Editar Filme">✏️</button>
                   <button type="button" class="btn-secondary btn-xs del-mgr-btn" data-id="${escapeHtml(m.id)}" style="color:#fca5a5;" title="Excluir Filme">🗑️</button>`
                : ''
            }
          </div>
        </div>
      `;
      })
      .join('');

    managerMoviesList.querySelectorAll('.admin-default-track-select').forEach((sel) => {
      sel.addEventListener('change', async () => {
        if (!isAdminUser()) return;
        const movieId = sel.dataset.movieId;
        const trackIdx = Number(sel.value);
        try {
          const res = await fetch(`/api/admin/movies/${encodeURIComponent(movieId)}/audio-default`, {
            method: 'PATCH',
            headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ defaultAudioTrack: trackIdx })
          });
          if (!res.ok) {
            showAudioDiagBanner('Endpoint /api/admin/movies/:id/audio-default ainda não disponível no servidor (registrado em docs/FRONTEND_REQUESTS.md).', false);
          }
        } catch (_) {}
      });
    });

    managerMoviesList.querySelectorAll('.play-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const movie = allDriveMovies.find((x) => x.id === btn.dataset.id);
        if (movie) {
          driveManagerModal.classList.add('hidden');
          projectDriveMovieToRoom(movie);
        }
      });
    });

    managerMoviesList.querySelectorAll('.edit-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!isAdminUser()) return;
        const movie = allDriveMovies.find((x) => x.id === btn.dataset.id);
        if (movie) populateSingleMovieFormForEdit(movie);
      });
    });

    managerMoviesList.querySelectorAll('.del-mgr-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!isAdminUser()) {
          alert('Acesso negado: apenas administradores podem excluir filmes.');
          return;
        }
        const idToRemove = btn.dataset.id;
        try {
          const res = await fetch(`/api/drive/movies/${encodeURIComponent(idToRemove)}`, {
            method: 'DELETE',
            headers: getAdminAuthHeaders()
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            alert(errData.error || 'Acesso negado ao excluir filme.');
            return;
          }
          allDriveMovies = allDriveMovies.filter((m) => m.id !== idToRemove);
          saveLocalMoviesBackup(allDriveMovies);
          renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
        } catch (err) {
          alert('Erro ao excluir filme: ' + err.message);
        }
      });
    });
  }

  async function scanDriveFolderClientSide(folderUrl, defaultCategory) {
    const folderId = extractDriveFolderId(folderUrl);
    if (!folderId) {
      throw new Error('Link de pasta inválido. Use um link de pasta compartilhada do Google Drive.');
    }

    const targetUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
    const proxyUrls = [
      `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
      `https://corsproxy.io/?${encodeURIComponent(targetUrl)}`
    ];

    let html = '';
    for (const pUrl of proxyUrls) {
      try {
        const r = await fetch(pUrl);
        if (r.ok) {
          const text = await r.text();
          if (text && text.includes('flip-entry')) {
            html = text;
            break;
          }
        }
      } catch (_) {}
    }

    if (!html) {
      throw new Error(
        'Não foi possível ler a pasta pública. Verifique se ela está compartilhada como "Qualquer pessoa com o link".'
      );
    }

    const entryRegex = /id="entry-([a-zA-Z0-9_-]+)"[\s\S]*?<div class="flip-entry-title">([^<]+)<\/div>/g;
    const discoveredFiles = [];
    let match;
    while ((match = entryRegex.exec(html)) !== null) {
      const fileId = match[1];
      const fileName = match[2].trim();
      if (!/\.(jpg|jpeg|png|gif|srt|vtt|txt|nfo|pdf|zip|rar)$/i.test(fileName)) {
        discoveredFiles.push({ fileId, fileName });
      }
    }

    let addedCount = 0;
    for (const file of discoveredFiles) {
      if (allDriveMovies.some((m) => m.driveFileId === file.fileId)) continue;
      const parsed = parseMovieFilenameClient(file.fileName);
      const newMovie = {
        id: `drive_${file.fileId}`,
        title: parsed.title,
        year: parsed.year,
        rating: '8.5',
        category: defaultCategory !== 'Auto' ? defaultCategory : 'Filmes do Google Drive',
        featured: addedCount === 0,
        driveFileId: file.fileId,
        rawUrl: `https://drive.google.com/file/d/${file.fileId}/view`,
        streamUrl: `/api/videos/${file.fileId}/stream`,
        poster: `https://placehold.co/500x750/151828/f5c518?text=${encodeURIComponent(parsed.title)}`,
        backdrop: '',
        overview: `Arquivo sincronizado da sua pasta do Google Drive (${file.fileName}).`,
        addedAt: Date.now()
      };
      allDriveMovies.unshift(newMovie);
      addedCount += 1;
    }

    saveLocalMoviesBackup(allDriveMovies);
    return {
      success: true,
      discoveredCount: discoveredFiles.length,
      addedCount,
      movies: allDriveMovies
    };
  }

  syncFolderForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdminUser()) {
      alert('Acesso negado: apenas administradores podem sincronizar pastas.');
      return;
    }
    const folderUrl = driveFolderUrlInput.value.trim();
    if (!folderUrl) return;

    syncFolderStatus.classList.remove('hidden');
    syncFolderStatus.style.background = 'rgba(82, 123, 255, 0.16)';
    syncFolderStatus.style.color = '#93b4ff';
    syncFolderStatus.textContent = '⏳ Escaneando pasta do Google Drive, reconciliando exclusões e buscando capas...';
    syncFolderSubmitBtn.disabled = true;

    try {
      let data = null;
      let statusHttp = 0;
      try {
        const res = await fetch('/api/drive/sync-folder', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            folderUrl,
            defaultCategory: driveFolderCategorySelect.value
          })
        });
        statusHttp = res.status;
        const rawText = await res.text();
        if (rawText && rawText.trim().startsWith('{')) {
          data = JSON.parse(rawText);
        }
      } catch (_) {}

      if (statusHttp === 401 || statusHttp === 403) {
        syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
        syncFolderStatus.style.color = '#fca5a5';
        syncFolderStatus.textContent = (data && data.error) || 'Acesso negado: faça login como Administrador.';
        return;
      }

      if (!data || (!data.success && !data.error)) {
        data = await scanDriveFolderClientSide(folderUrl, driveFolderCategorySelect.value);
      }

      if (data.error) {
        syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
        syncFolderStatus.style.color = '#fca5a5';
        syncFolderStatus.textContent = data.error;
      } else {
        if (Array.isArray(data.movies)) {
          allDriveMovies = data.movies.filter((m) => m && m.id && m.id !== 'demo_1' && m.id !== 'demo_2');
          saveLocalMoviesBackup(allDriveMovies);
        }
        const removedMsg = data.removedCount ? `, ${data.removedCount} removido(s)` : '';
        syncFolderStatus.style.background = 'rgba(16, 185, 129, 0.2)';
        syncFolderStatus.style.color = '#34d399';
        syncFolderStatus.textContent = `✅ Pasta sincronizada! ${data.discoveredCount} vídeo(s) na pasta (${data.addedCount || 0} novo(s)${removedMsg})!`;
        driveFolderUrlInput.value = '';
        renderCatalogFromMoviesList(allDriveMovies, 'all', '');
        if (isP2PHost) {
          broadcastFromP2PHost('catalog_synced', { movies: allDriveMovies });
        }
      }
    } catch (err) {
      syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
      syncFolderStatus.style.color = '#fca5a5';
      syncFolderStatus.textContent = 'Erro ao escanear pasta: ' + err.message;
    } finally {
      syncFolderSubmitBtn.disabled = false;
    }
  });

  if (reconcileDriveBtn) {
    reconcileDriveBtn.addEventListener('click', async () => {
      if (!isAdminUser()) {
        alert('Acesso negado: apenas administradores podem reconciliar o catálogo.');
        return;
      }
      syncFolderStatus.classList.remove('hidden');
      syncFolderStatus.style.background = 'rgba(82, 123, 255, 0.16)';
      syncFolderStatus.style.color = '#93b4ff';
      syncFolderStatus.textContent = '🧹 Verificando arquivos excluídos ou sem permissão no Google Drive...';
      reconcileDriveBtn.disabled = true;

      try {
        const res = await fetch('/api/drive/reconcile', {
          method: 'POST',
          headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            folderUrl: driveFolderUrlInput.value.trim() || undefined
          })
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
          syncFolderStatus.style.color = '#fca5a5';
          syncFolderStatus.textContent = data.error || 'Falha temporária ao reconciliar com o Google Drive. Catálogo preservado.';
        } else {
          if (Array.isArray(data.movies)) {
            allDriveMovies = data.movies;
            saveLocalMoviesBackup(allDriveMovies);
            renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
          }
          syncFolderStatus.style.background = 'rgba(16, 185, 129, 0.2)';
          syncFolderStatus.style.color = '#34d399';
          syncFolderStatus.textContent = `✅ Reconciliação concluída! ${data.removedCount || 0} filme(s) indisponível(is) removido(s), ${data.addedCount || 0} novo(s) adicionado(s). Total: ${allDriveMovies.length} filmes.`;
        }
      } catch (err) {
        syncFolderStatus.style.background = 'rgba(239, 68, 68, 0.2)';
        syncFolderStatus.style.color = '#fca5a5';
        syncFolderStatus.textContent = 'Erro de rede ao reconciliar: ' + err.message;
      } finally {
        reconcileDriveBtn.disabled = false;
      }
    });
  }

  // Busca de capa direto no cliente ou via backend
  async function fetchClientMovieMeta(title) {
    try {
      const res = await fetch(`/api/drive/autofill?title=${encodeURIComponent(title)}`);
      if (res.ok) return await res.json();
    } catch (_) {}
    return null;
  }

  autoFillMetaBtn.addEventListener('click', async () => {
    const title = singleMovieTitle.value.trim();
    if (!title) {
      alert('Digite primeiro o nome do filme para puxar a capa e a sinopse!');
      singleMovieTitle.focus();
      return;
    }

    const prevText = autoFillMetaBtn.textContent;
    autoFillMetaBtn.textContent = '⏳ Buscando...';
    const data = await fetchClientMovieMeta(title);
    if (data) {
      if (data.title) singleMovieTitle.value = data.title;
      if (data.year) singleMovieYear.value = data.year;
      if (data.poster) singleMoviePoster.value = data.poster;
      if (data.backdrop) singleMovieBackdrop.value = data.backdrop;
      if (data.overview) singleMovieOverview.value = data.overview;
      if (data.category) singleMovieCategory.value = data.category;
      autoFillMetaBtn.textContent = '✅ Capa Preenchida!';
    } else {
      autoFillMetaBtn.textContent = '⚠️ Preencha manual';
    }
    setTimeout(() => {
      autoFillMetaBtn.textContent = prevText;
    }, 2000);
  });

  addSingleMovieForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdminUser()) {
      alert('Acesso negado: apenas administradores podem adicionar ou editar filmes.');
      return;
    }
    const editingId = singleMovieIdInput ? singleMovieIdInput.value.trim() : '';
    const title = singleMovieTitle.value.trim();
    const rawUrl = singleMovieUrl.value.trim();
    if (!title || !rawUrl) return;

    try {
      const endpoint = editingId
        ? `/api/drive/movies/${encodeURIComponent(editingId)}`
        : '/api/drive/movies';
      const method = editingId ? 'PUT' : 'POST';

      const res = await fetch(endpoint, {
        method,
        headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          title,
          rawUrl,
          category: singleMovieCategory.value,
          year: singleMovieYear.value.trim(),
          poster: singleMoviePoster.value.trim(),
          backdrop: singleMovieBackdrop.value.trim(),
          overview: singleMovieOverview.value.trim(),
          autoFetchCover: !editingId
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Erro ao salvar filme no catálogo.');
        return;
      }

      const savedMovie = data.movie;
      if (savedMovie) {
        const existingIdx = allDriveMovies.findIndex((m) => m.id === savedMovie.id);
        if (existingIdx >= 0) {
          allDriveMovies[existingIdx] = savedMovie;
        } else {
          allDriveMovies.unshift(savedMovie);
        }
        saveLocalMoviesBackup(allDriveMovies);
        renderCatalogFromMoviesList(allDriveMovies, 'all', '');

        if (isP2PHost) {
          broadcastFromP2PHost('catalog_synced', { movies: allDriveMovies });
        }

        resetSingleMovieForm();
        driveManagerModal.classList.add('hidden');
        if (!editingId) {
          projectDriveMovieToRoom(savedMovie);
        }
      }
    } catch (err) {
      alert('Erro ao salvar filme: ' + err.message);
    }
  });

  // ==========================================
  // MODAL DE DETALHES E PROJEÇÃO NA SALA
  // ==========================================
  function openMovieDetailModal(movie) {
    selectedDetailMovie = movie;
    const bg =
      typeof window.resolveBackdropUrl === 'function'
        ? window.resolveBackdropUrl(movie)
        : movie.backdrop || movie.poster || '/assets/poster-placeholder.svg';
    detailBackdrop.style.backgroundImage = `url('${bg}')`;
    detailCategoryBadge.textContent = movie.category || 'GOOGLE DRIVE HD';
    const hasValidDetailRating = movie.rating && !Number.isNaN(Number(movie.rating)) && Number(movie.rating) > 0;
    if (detailRatingBadge) {
      detailRatingBadge.textContent = hasValidDetailRating ? `⭐ ${movie.rating}` : '';
      detailRatingBadge.classList.toggle('hidden', !hasValidDetailRating);
    }
    detailYearBadge.textContent = movie.year || 'HD';
    detailTitle.textContent = movie.title;
    detailOverview.textContent = movie.overview || '';

    const detailRichMeta = document.getElementById('detailRichMeta');
    if (detailRichMeta) {
      const pills = [];
      if (Array.isArray(movie.genres) && movie.genres.length > 0) {
        pills.push(`🎭 ${movie.genres.slice(0, 3).join(', ')}`);
      }
      const mins = Number(movie.runtimeMinutes || 0) || (Number(movie.duration || 0) > 60 ? Math.round(Number(movie.duration) / 60) : 0);
      if (mins > 0) {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        pills.push(`⏱️ ${h > 0 ? `${h}h ${m}min` : `${m}min`}`);
      }
      if (movie.originalLanguage) {
        pills.push(`🌐 Idioma: ${String(movie.originalLanguage).toUpperCase()}`);
      }
      if (movie.originalTitle && movie.originalTitle !== movie.title) {
        pills.push(`🎬 Original: ${movie.originalTitle}`);
      }
      if (pills.length > 0) {
        detailRichMeta.innerHTML = pills.map((p) => `<span class="detail-rich-pill">${escapeHtml(p)}</span>`).join('');
        detailRichMeta.classList.remove('hidden');
      } else {
        detailRichMeta.innerHTML = '';
        detailRichMeta.classList.add('hidden');
      }
    }
    const downloadDriveMovieBtn = document.getElementById('downloadDriveMovieBtn');
    if (downloadDriveMovieBtn) {
      const dlFileId = movie.driveFileId || extractDriveFileId(movie.rawUrl || movie.streamUrl);
      if (dlFileId) {
        downloadDriveMovieBtn.href = `/api/videos/${encodeURIComponent(dlFileId)}/download`;
        downloadDriveMovieBtn.classList.remove('hidden');
      } else {
        downloadDriveMovieBtn.classList.add('hidden');
      }
    }
    updateAdminUiVisibility();
    movieDetailModal.classList.remove('hidden');
  }

  closeDetailModal.addEventListener('click', () => movieDetailModal.classList.add('hidden'));

  function projectDriveMovieToRoom(movie) {
    if (roomState && !iCanControl()) {
      alert('Apenas o Anfitrião (👑) pode trocar o filme em cartaz na sala.');
      return;
    }

    const driveFileId = movie.driveFileId || extractDriveFileId(movie.rawUrl || movie.streamUrl);
    const mediaPayload = {
      id: movie.id,
      title: movie.title,
      year: movie.year || 'HD',
      category: movie.category || 'Google Drive',
      poster: movie.poster,
      backdrop: movie.backdrop || movie.poster,
      overview: movie.overview,
      mediaUrl: movie.mediaUrl || null,
      streamUrl: movie.streamUrl,
      rawUrl: movie.rawUrl,
      driveFileId,
      defaultAudioTrack: Number.isInteger(movie.defaultAudioTrack) ? movie.defaultAudioTrack : null,
      duration: movie.duration || 0,
      recommendedCustomPlayerUrl: movie.recommendedCustomPlayerUrl || movie.streamUrl,
      requiresAudioFallbackOrRemux: Boolean(movie.requiresAudioFallbackOrRemux),
      container: movie.container || 'mp4',
      videoCodecs: movie.videoCodecs || [],
      audioCodecs: movie.audioCodecs || [],
      playerType: getOptimalPlayerType(driveFileId)
    };
    const initialPlayback = {
      status: 'playing',
      currentTime: 0,
      playbackRate: 1,
      serverTimestamp: Date.now()
    };

    if (!roomState) {
      ensureDefaultCinemaSession(mediaPayload);
    }
    if (roomState) {
      roomState.media = mediaPayload;
      roomState.playback = initialPlayback;
    }

    sendRoomAction('change_media', mediaPayload);

    movieDetailModal.classList.add('hidden');
    switchMainView('cinema');
    updatePlayerMedia(mediaPayload, initialPlayback);
  }

  playDriveMovieNowBtn.addEventListener('click', () => {
    if (!selectedDetailMovie) return;
    projectDriveMovieToRoom(selectedDetailMovie);
  });

  if (editDriveMovieBtn) {
    editDriveMovieBtn.addEventListener('click', () => {
      if (!selectedDetailMovie || !isAdminUser()) return;
      movieDetailModal.classList.add('hidden');
      populateSingleMovieFormForEdit(selectedDetailMovie);
    });
  }

  deleteDriveMovieBtn.addEventListener('click', async () => {
    if (!selectedDetailMovie) return;
    if (!isAdminUser()) {
      alert('Acesso negado: apenas administradores podem excluir filmes.');
      return;
    }
    if (!confirm(`Remover "${selectedDetailMovie.title}" do catálogo?`)) return;
    const idToRemove = selectedDetailMovie.id;
    try {
      const res = await fetch(`/api/drive/movies/${encodeURIComponent(idToRemove)}`, {
        method: 'DELETE',
        headers: getAdminAuthHeaders()
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        alert(errData.error || 'Não foi possível excluir o filme.');
        return;
      }
      allDriveMovies = allDriveMovies.filter((m) => m.id !== idToRemove);
      saveLocalMoviesBackup(allDriveMovies);
      renderCatalogFromMoviesList(allDriveMovies, currentCategory, '');
      movieDetailModal.classList.add('hidden');
    } catch (err) {
      alert('Erro ao excluir filme: ' + err.message);
    }
  });

  // ==========================================
  // FASE 1, 2 & 5 — PLAYER PERSONALIZADO CINE POMPEIA:
  // • Máquina de Estados Real de 9 Estados (idle, loading, buffering, playing, paused, seeking, processing, error, ended)
  // • Áudio AAC-LC Estéreo Direto no Player (FFprobe + HLS VOD / MP4 Preparado, SEM abrir player do Drive)
  // • Auto-Hide de Controles e Cursor após 3s de Inatividade
  // • Preview de Cenas 16:9 na Barra de Reprodução (Com Cache, Quantização e Guard de Buffering)
  // ==========================================
  let currentDiagnostics = null;
  let activeAudioTrackIndex = 0;
  let activeCustomStreamUrl = '';
  let audioDecodeCheckTimer = null;
  let activeMediaAbortController = null;
  let playerState = 'idle'; // 'idle' | 'loading' | 'buffering' | 'playing' | 'paused' | 'seeking' | 'processing' | 'error' | 'ended'
  const clientDiagnosticsCache = new Map(); // fileId -> diag
  const clientThumbMetaCache = new Map(); // fileId -> meta
  const clientThumbFrameCache = new Map(); // `${fileId}:${snapped}` -> objectUrl | 'loading' | 'error'
  const clientSpriteImageCache = new Map(); // fileId -> HTMLImageElement | 'loading' | 'error'

  let compatSidecarAudioActive = false;
  let compatSidecarFileId = '';
  let compatSidecarTrackIdx = 0;
  let compatSidecarOffsetSec = 0;
  let compatSidecarHls = null;
  let compatSidecarCurrentUrl = '';
  let compatSidecarLastHardSeekAt = 0;
  let compatSidecarWaiting = false;
  let compatSidecarWaitingSince = 0;
  let compatSidecarRecoveryAttempts = 0;
  let compatSidecarSeekGen = 0;
  let compatSidecarPostSeekTimer = null;
  let compatSidecarFallbackToNative = false;
  let userAudioMuted = false;
  let userAudioVolume = 1;

  // Telemetria estruturada de áudio/vídeo para auditoria em produção e localhost (Streaming 3.0)
  const cineAudioTelemetry = {
    events: [],
    seekAudits: [],
    hardSeeks: 0,
    recoveries: 0,
    log(source, type, detail = {}) {
      this.events.push({
        ts: Date.now(),
        source,
        type,
        vTime: Number((nativeVideo && nativeVideo.currentTime) || 0).toFixed(2),
        aTime: Number((compatSidecarAudio && compatSidecarAudio.currentTime) || 0).toFixed(2),
        ...detail
      });
      if (this.events.length > 200) this.events.shift();
    },
    recordSeekAudit(entry) {
      this.seekAudits.push({ ts: Date.now(), ...entry });
      if (this.seekAudits.length > 50) this.seekAudits.shift();
    }
  };
  window.__cineAudioTelemetry = cineAudioTelemetry;

  function destroyCompatSidecarHls() {
    if (compatSidecarHls) {
      try {
        compatSidecarHls.destroy();
      } catch (_) {}
      compatSidecarHls = null;
    }
  }

  function applyAudioMuteAndVolumeUi() {
    const effectivelyMuted = userAudioMuted || userAudioVolume === 0;
    if (nativeMuteBtn) nativeMuteBtn.textContent = effectivelyMuted ? '🔇' : '🔊';
    if (nativeVolumeBar) nativeVolumeBar.value = String(effectivelyMuted ? 0 : userAudioVolume);
    if (compatSidecarAudioActive && compatSidecarAudio && !compatSidecarFallbackToNative) {
      // Muta o <video> internamente para evitar áudio duplo em MKV Dual-Audio (ex.: EN no <video> + PT-BR no <audio>)
      if (!nativeVideo.muted) nativeVideo.muted = true;
      compatSidecarAudio.muted = effectivelyMuted;
      compatSidecarAudio.volume = userAudioVolume;
    } else {
      nativeVideo.muted = effectivelyMuted;
      nativeVideo.volume = userAudioVolume;
      if (compatSidecarAudio) {
        compatSidecarAudio.muted = true;
      }
    }
  }

  function stopCompatSidecarAudio() {
    compatSidecarSeekGen++;
    if (compatSidecarPostSeekTimer) {
      clearTimeout(compatSidecarPostSeekTimer);
      compatSidecarPostSeekTimer = null;
    }
    compatSidecarAudioActive = false;
    compatSidecarFileId = '';
    compatSidecarOffsetSec = 0;
    compatSidecarCurrentUrl = '';
    compatSidecarWaiting = false;
    compatSidecarWaitingSince = 0;
    compatSidecarRecoveryAttempts = 0;
    compatSidecarFallbackToNative = false;
    destroyCompatSidecarHls();
    if (compatSidecarAudio) {
      try {
        compatSidecarAudio.pause();
        compatSidecarAudio.removeAttribute('src');
        compatSidecarAudio.load();
      } catch (_) {}
    }
    applyAudioMuteAndVolumeUi();
  }

  function isLiveTranscodedSidecarStream() {
    return Boolean(
      !compatSidecarHls &&
        (compatSidecarCurrentUrl.includes('/audio-stream.m4a') ||
          (compatSidecarAudio && !Number.isFinite(compatSidecarAudio.duration)))
    );
  }

  function reloadLiveSidecarAtPosition(seekSec) {
    if (!compatSidecarAudio || !compatSidecarFileId) return;
    const clampedSec = Math.max(0, Math.floor(seekSec));
    compatSidecarOffsetSec = clampedSec;
    compatSidecarWaiting = false;
    compatSidecarWaitingSince = 0;
    compatSidecarLastHardSeekAt = Date.now();
    const dynUrl = `/api/videos/${encodeURIComponent(compatSidecarFileId)}/audio-stream.m4a?track=${compatSidecarTrackIdx}&start=${clampedSec}`;
    compatSidecarCurrentUrl = dynUrl;
    cineAudioTelemetry.hardSeeks++;
    cineAudioTelemetry.log('sidecar_live', 'reloadAtSeek', { seekSec: clampedSec });
    compatSidecarAudio.src = dynUrl;
    compatSidecarAudio.load();
    if (!nativeVideo.paused && !nativeVideo.ended) {
      compatSidecarAudio.play().catch(() => {});
    }
  }

  function schedulePostSeekAudioVerification(targetVideoTime, retryCount = 0) {
    if (compatSidecarPostSeekTimer) {
      clearTimeout(compatSidecarPostSeekTimer);
      compatSidecarPostSeekTimer = null;
    }
    const gen = ++compatSidecarSeekGen;
    compatSidecarPostSeekTimer = setTimeout(() => {
      if (gen !== compatSidecarSeekGen) return;
      if (!nativeVideo || nativeVideo.paused || nativeVideo.ended) return;

      const vTime = Number(nativeVideo.currentTime || 0);
      const aTime = Number((compatSidecarAudio && compatSidecarAudio.currentTime) || 0);
      const effectiveAudioTime = compatSidecarOffsetSec + aTime;

      if (!compatSidecarAudioActive || compatSidecarFallbackToNative) {
        // Verifica integridade do áudio nativo após seek
        const nativeOk = !nativeVideo.paused && (userAudioMuted || !nativeVideo.muted);
        cineAudioTelemetry.recordSeekAudit({
          targetSec: Number(targetVideoTime.toFixed(2)),
          videoTime: Number(vTime.toFixed(2)),
          audioTime: Number(vTime.toFixed(2)),
          mode: compatSidecarFallbackToNative ? 'dual_native_aac_fallback' : 'native',
          recovered: false,
          ok: nativeOk
        });
        return;
      }

      const drift = Math.abs(vTime - effectiveAudioTime);
      const needsRecovery =
        compatSidecarAudio.paused ||
        compatSidecarAudio.readyState < 2 ||
        (Number.isFinite(drift) && drift > 1.25);

      if (!needsRecovery) {
        cineAudioTelemetry.recordSeekAudit({
          targetSec: Number(targetVideoTime.toFixed(2)),
          videoTime: Number(vTime.toFixed(2)),
          audioTime: Number(effectiveAudioTime.toFixed(2)),
          mode: compatSidecarHls ? 'sidecar_hls' : 'sidecar_m4a',
          recovered: retryCount > 0,
          ok: true
        });
        return;
      }

      if (retryCount >= 3) {
        cineAudioTelemetry.log('sidecar', 'postSeekRecoveryExhausted', {
          vTime: Number(vTime.toFixed(2)),
          aTime: Number(effectiveAudioTime.toFixed(2)),
          paused: compatSidecarAudio.paused,
          readyState: compatSidecarAudio.readyState
        });
        cineAudioTelemetry.recordSeekAudit({
          targetSec: Number(targetVideoTime.toFixed(2)),
          videoTime: Number(vTime.toFixed(2)),
          audioTime: Number(effectiveAudioTime.toFixed(2)),
          mode: compatSidecarHls ? 'sidecar_hls' : 'sidecar_m4a',
          recovered: false,
          ok: false
        });
        return;
      }

      // Recuperação controlada sem alterar volume do usuário e sem recarregar o vídeo
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
      compatSidecarRecoveryAttempts++;
      cineAudioTelemetry.recoveries++;
      cineAudioTelemetry.log('sidecar', 'postSeekWatchdogRecover', {
        retryCount: retryCount + 1,
        vTime: Number(vTime.toFixed(2)),
        aTime: Number(effectiveAudioTime.toFixed(2)),
        paused: compatSidecarAudio.paused,
        readyState: compatSidecarAudio.readyState
      });

      const targetAudioTime = Math.max(0, vTime - compatSidecarOffsetSec);
      if (isLiveTranscodedSidecarStream() && drift > 2.5) {
        reloadLiveSidecarAtPosition(vTime);
      } else {
        try {
          if (compatSidecarHls) {
            if (retryCount === 1) {
              compatSidecarHls.recoverMediaError();
            }
            compatSidecarHls.startLoad(targetAudioTime);
          }
          if (compatSidecarAudio.readyState >= 1) {
            compatSidecarAudio.currentTime = targetAudioTime;
          }
          applyAudioMuteAndVolumeUi();
          compatSidecarAudio.play().catch(() => {});
        } catch (_) {}
      }

      schedulePostSeekAudioVerification(vTime, retryCount + 1);
    }, retryCount === 0 ? 1200 : 1500);
  }

  function syncCompatSidecarAudio(forceSeek = false) {
    if (!compatSidecarAudioActive || !compatSidecarAudio) return;

    const baseRate = nativeVideo.playbackRate || 1;
    const videoTime = nativeVideo.currentTime || 0;
    const targetAudioTime = Math.max(0, videoTime - compatSidecarOffsetSec);
    const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const isLiveStream = isLiveTranscodedSidecarStream();
    const maxDur = Number.isFinite(compatSidecarAudio.duration) ? compatSidecarAudio.duration : 0;

    // STREAMING 3.0 (BUG #4): Em MKV Dual-Audio em produção (sidecar PT-BR de 90s + faixa EN AAC 100% nativa),
    // se avançar além do limite do sidecar estático, comuta suavemente para a faixa AAC nativa 100% em vez de silenciar!
    const isDualWithNativeFallback = Boolean(currentDiagnostics && currentDiagnostics.isEbmlRemappableDual);
    if (!compatSidecarHls && !isLiveStream && maxDur > 5) {
      if (targetAudioTime >= maxDur - 0.5) {
        if (isLocalhost) {
          if (Date.now() - compatSidecarLastHardSeekAt > 800) {
            reloadLiveSidecarAtPosition(videoTime);
          }
          return;
        }
        if (isDualWithNativeFallback) {
          if (!compatSidecarFallbackToNative) {
            compatSidecarFallbackToNative = true;
            cineAudioTelemetry.log('sidecar', 'fallback_native_aac', {
              videoTime: Number(videoTime.toFixed(2)),
              maxDur: Number(maxDur.toFixed(2))
            });
          }
          if (!compatSidecarAudio.paused) {
            try {
              compatSidecarAudio.pause();
            } catch (_) {}
          }
          applyAudioMuteAndVolumeUi();
          return;
        }
        if (!compatSidecarAudio.paused) compatSidecarAudio.pause();
        applyAudioMuteAndVolumeUi();
        return;
      } else if (compatSidecarFallbackToNative && targetAudioTime < maxDur - 1.0) {
        // Usuário voltou para dentro da faixa PT-BR: reativa sidecar suavemente
        compatSidecarFallbackToNative = false;
        cineAudioTelemetry.log('sidecar', 'restore_sidecar_from_native', {
          videoTime: Number(videoTime.toFixed(2))
        });
      }
    }

    applyAudioMuteAndVolumeUi();

    if (nativeVideo.paused || nativeVideo.ended || nativeVideo.readyState < 2) {
      compatSidecarAudio.playbackRate = baseRate;
      if (!compatSidecarAudio.paused) {
        try {
          compatSidecarAudio.pause();
        } catch (_) {}
      }
      if (forceSeek && Number.isFinite(targetAudioTime) && !isLiveStream) {
        const limitDur = Number.isFinite(compatSidecarAudio.duration) ? compatSidecarAudio.duration : Infinity;
        if (targetAudioTime < limitDur) {
          try {
            if (compatSidecarAudio.readyState >= 1) {
              compatSidecarAudio.currentTime = targetAudioTime;
            }
            if (compatSidecarHls && compatSidecarAudio.readyState < 3) {
              compatSidecarHls.startLoad(targetAudioTime);
            }
            compatSidecarLastHardSeekAt = Date.now();
          } catch (_) {}
        }
      }
      return;
    }

    // STREAMING 3.0 (BUG #3): Para stream FFmpeg ao vivo no localhost (/audio-stream.m4a),
    // duration é Infinity — seek exige recarregar a URL com ?start=<seg>
    if (isLiveStream) {
      const audioTime = compatSidecarAudio.currentTime || 0;
      const liveDrift = Math.abs(targetAudioTime - audioTime);
      const now = Date.now();
      if ((forceSeek && liveDrift > 1.5 && now - compatSidecarLastHardSeekAt > 600) || (liveDrift > 3.5 && now - compatSidecarLastHardSeekAt > 1800)) {
        reloadLiveSidecarAtPosition(videoTime);
        return;
      }
      if (compatSidecarAudio.paused) {
        compatSidecarAudio.play().catch(() => {});
      }
      return;
    }

    // STREAMING 3.0 (BUG #1): Nunca deixar compatSidecarWaiting travar permanentemente!
    // Auto-libera se o buffer já avançou (readyState >= 2) ou após 1500ms em espera.
    if (compatSidecarWaiting && (compatSidecarAudio.readyState >= 2 || Date.now() - compatSidecarWaitingSince > 1500)) {
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
    }

    const skipDriftCorrection = !forceSeek && compatSidecarWaiting;

    if (!skipDriftCorrection && compatSidecarAudio.readyState >= 1) {
      const audioTime = compatSidecarAudio.currentTime || 0;
      const drift = targetAudioTime - audioTime; // > 0: áudio atrasado; < 0: áudio adiantado
      const absDrift = Math.abs(drift);
      const now = Date.now();

      if (forceSeek || (absDrift > 0.5 && now - compatSidecarLastHardSeekAt > 1200)) {
        try {
          compatSidecarAudio.playbackRate = baseRate;
          compatSidecarAudio.currentTime = targetAudioTime;
          // STREAMING 3.0 (BUG #2): Força o hls.js a buscar imediatamente o segmento da nova posição após seek
          if (compatSidecarHls && compatSidecarAudio.readyState < 3) {
            compatSidecarHls.startLoad(targetAudioTime);
          }
          compatSidecarLastHardSeekAt = now;
          cineAudioTelemetry.hardSeeks++;
          cineAudioTelemetry.log('sidecar', 'hardSeek', { drift: Number(drift.toFixed(3)), forceSeek });
        } catch (_) {}
      } else if (absDrift > 0.12) {
        // Correção suave via playbackRate (±2%) sem limpar o buffer de áudio
        const nudge = drift > 0 ? 1.02 : 0.98;
        compatSidecarAudio.playbackRate = Number((baseRate * nudge).toFixed(3));
      } else if (compatSidecarAudio.playbackRate !== baseRate) {
        compatSidecarAudio.playbackRate = baseRate;
      }
    } else if (forceSeek && compatSidecarHls) {
      try {
        compatSidecarHls.startLoad(targetAudioTime);
      } catch (_) {}
    }

    // Garante retomada do áudio mesmo se um evento `waiting` anterior ocorreu durante pausa no seek
    if (compatSidecarAudio.paused) {
      compatSidecarAudio.play().catch(() => {});
    }
  }

  function loadSidecarAudioSource(targetUrl) {
    if (!compatSidecarAudio || !targetUrl) return;
    if (compatSidecarCurrentUrl === targetUrl) return;

    destroyCompatSidecarHls();
    compatSidecarCurrentUrl = targetUrl;
    compatSidecarWaiting = false;
    compatSidecarWaitingSince = 0;
    compatSidecarRecoveryAttempts = 0;
    compatSidecarFallbackToNative = false;

    const isHls = targetUrl.includes('.m3u8');
    if (isHls && window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        backBufferLength: 60,
        startPosition: Math.max(0, nativeVideo.currentTime || 0)
      });
      compatSidecarHls = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(compatSidecarAudio);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        cineAudioTelemetry.log('sidecar_hls', 'manifest_parsed', { targetUrl });
        syncCompatSidecarAudio(true);
      });
      hls.on(window.Hls.Events.ERROR, (_ev, data) => {
        cineAudioTelemetry.log('sidecar_hls', 'error', { type: data.type, details: data.details, fatal: data.fatal });
        if (!data || !data.fatal) return;
        if (compatSidecarRecoveryAttempts >= 3) return;
        compatSidecarRecoveryAttempts++;
        cineAudioTelemetry.recoveries++;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad(Math.max(0, nativeVideo.currentTime || 0));
        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        }
      });
    } else {
      compatSidecarAudio.src = targetUrl;
      compatSidecarAudio.load();
    }
  }

  if (compatSidecarAudio) {
    compatSidecarAudio.addEventListener('waiting', () => {
      compatSidecarWaiting = true;
      compatSidecarWaitingSince = Date.now();
      cineAudioTelemetry.log('sidecar', 'waiting');
    });
    compatSidecarAudio.addEventListener('stalled', () => {
      cineAudioTelemetry.log('sidecar', 'stalled');
      if (compatSidecarHls && compatSidecarRecoveryAttempts < 3) {
        compatSidecarRecoveryAttempts++;
        cineAudioTelemetry.recoveries++;
        try {
          compatSidecarHls.startLoad(Math.max(0, nativeVideo.currentTime || 0));
        } catch (_) {}
      }
    });
    const resumeSidecarIfVideoPlaying = () => {
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
      if (compatSidecarAudioActive && !compatSidecarFallbackToNative && !nativeVideo.paused && !nativeVideo.ended && compatSidecarAudio.paused) {
        compatSidecarAudio.play().catch(() => {});
      }
    };
    compatSidecarAudio.addEventListener('loadeddata', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('canplay', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('canplaythrough', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('seeked', resumeSidecarIfVideoPlaying);
    compatSidecarAudio.addEventListener('playing', () => {
      compatSidecarWaiting = false;
      compatSidecarWaitingSince = 0;
      cineAudioTelemetry.log('sidecar', 'playing');
    });
    compatSidecarAudio.addEventListener('error', () => {
      const code = compatSidecarAudio.error ? compatSidecarAudio.error.code : 0;
      cineAudioTelemetry.log('sidecar', 'error', { code });
    });
  }

  function normalizeAudioLangCode(lang = '', labelOrTitle = '') {
    const raw = String(lang || '').trim().toLowerCase().replace(/_/g, '-');
    const text = String(labelOrTitle || '').toLowerCase();

    if (raw === 'pt-br' || raw === 'pob' || raw === 'pt-brasil') return 'pt-BR';
    if (raw === 'pt' || raw === 'por') {
      if (/\b(pt-br|ptbr|brasil|brazil)\b/i.test(text)) return 'pt-BR';
      return 'pt';
    }
    if (raw === 'pt-pt') return 'pt-PT';
    if (raw === 'en' || raw === 'eng' || raw === 'en-us' || raw === 'en-gb') return 'en';
    if (raw === 'es' || raw === 'spa') return 'es';
    if (raw === 'ja' || raw === 'jpn') return 'ja';

    if (!raw || raw === 'und' || raw === 'unknown') {
      return 'und';
    }
    return raw;
  }

  function selectPreferredAudioTrackIndex(diagOrTracks = [], options = {}) {
    const isDiagObj = diagOrTracks && !Array.isArray(diagOrTracks) && typeof diagOrTracks === 'object';
    const tracks = isDiagObj
      ? (Array.isArray(diagOrTracks.audioTracks) ? diagOrTracks.audioTracks : [])
      : (Array.isArray(diagOrTracks) ? diagOrTracks : []);
    if (tracks.length === 0) return 0;

    const { savedTrackIndex = null, savedLanguage = null, preferredLang = 'pt-BR' } = options || {};

    if (
      savedTrackIndex !== null &&
      savedTrackIndex !== undefined &&
      Number.isInteger(Number(savedTrackIndex))
    ) {
      const idxNum = Number(savedTrackIndex);
      const matched = tracks.findIndex((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === idxNum);
      if (matched >= 0) {
        const cand = tracks[matched];
        const candLang = normalizeAudioLangCode(cand.language || cand.lang || '', cand.languageLabel || '');
        if (!savedLanguage || savedLanguage === 'und' || candLang === savedLanguage) {
          return Number.isInteger(cand.trackIndex) ? cand.trackIndex : matched;
        }
      }
    }

    if (isDiagObj && diagOrTracks.audioSelection && diagOrTracks.audioSelection.version === 1) {
      const backendPref = diagOrTracks.audioSelection.preferredAudioTrackIndex;
      if (Number.isInteger(backendPref) && tracks.some((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === backendPref)) {
        return backendPref;
      }
    }

    const normalized = tracks.map((t, idx) => {
      const ordinal = Number.isInteger(t.trackIndex) ? t.trackIndex : idx;
      const labelText = `${t.languageLabel || ''} ${t.rawTitle || ''} ${t.title || ''} ${t.label || ''}`;
      const deliveryMode = t.delivery && t.delivery.mode;
      const confidence = String(t.languageConfidence || t.languageEvidence || '').toLowerCase();
      return {
        ordinal,
        lang: normalizeAudioLangCode(t.language || t.lang || '', labelText),
        highConfidence: confidence === 'tag' || confidence === 'title' || confidence === 'confirmed',
        supported:
          deliveryMode === 'sidecar' ||
          deliveryMode === 'remux' ||
          (deliveryMode !== 'unavailable' && (t.browserSupported !== false || Boolean(t.sidecarAudioUrl || t.sidecarAudioHlsUrl || t.streamUrl)))
      };
    });

    // 1. pt-BR com alta confiança (tag/title)
    const ptBrConfident = normalized.find((t) => t.lang === 'pt-BR' && t.highConfidence && t.supported);
    if (ptBrConfident) return ptBrConfident.ordinal;

    // 2. defaultAudioTrack explícito do catálogo/API
    const catalogDefault = isDiagObj && Number.isInteger(Number(diagOrTracks.defaultAudioTrack))
      ? Number(diagOrTracks.defaultAudioTrack)
      : Number.isInteger(Number(options.defaultAudioTrack))
      ? Number(options.defaultAudioTrack)
      : null;
    if (catalogDefault !== null) {
      const defMatch = normalized.find((t) => t.ordinal === catalogDefault && t.supported);
      if (defMatch) return defMatch.ordinal;
    }

    const targetPref = normalizeAudioLangCode(preferredLang, '');
    if (targetPref && targetPref !== 'und') {
      const exactPref = normalized.find((t) => t.lang === targetPref && t.supported) || normalized.find((t) => t.lang === targetPref);
      if (exactPref) return exactPref.ordinal;
    }

    const ptBr = normalized.find((t) => t.lang === 'pt-BR' && t.supported) || normalized.find((t) => t.lang === 'pt-BR');
    if (ptBr) return ptBr.ordinal;

    const ptGeneric = normalized.find((t) => t.lang === 'pt' && t.supported) || normalized.find((t) => t.lang === 'pt');
    if (ptGeneric) return ptGeneric.ordinal;

    const firstSupported = normalized.find((t) => t.supported);
    return firstSupported ? firstSupported.ordinal : normalized[0].ordinal;
  }

  function formatAudioTrackDisplayLabel(track = {}, idx = 0) {
    const rawLang = String(track.language || track.lang || '').toLowerCase();
    const confidence = String(track.languageConfidence || track.languageEvidence || '').toLowerCase();
    const codec = (track.codec || 'AAC').toUpperCase();
    if (rawLang === 'und' || !rawLang || confidence === 'unknown') {
      return `🌐 Faixa ${idx + 1} (${codec}) — idioma não identificado`;
    }
    const resolvedLang = normalizeAudioLangCode(
      rawLang,
      `${track.languageLabel || ''} ${track.rawTitle || ''} ${track.title || ''}`
    );
    if (track.label && resolvedLang !== 'und') {
      return track.label;
    }
    const langLabels = {
      'pt-BR': '🇧🇷 Português (Brasil)',
      pt: '🇧🇷 Português',
      'pt-PT': '🇵🇹 Português (Portugal)',
      en: '🇺🇸 Inglês',
      es: '🇪🇸 Espanhol',
      ja: '🇯🇵 Japonês',
      und: `🌐 Faixa ${idx + 1} (${codec}) — idioma não identificado`
    };
    const baseLabel = langLabels[resolvedLang] || track.languageLabel || `🌐 ${resolvedLang.toUpperCase()}`;
    if (resolvedLang === 'und') return baseLabel;
    const suffix = track.browserSupported === false ? ` • ${codec} → AAC-LC Estéreo` : ` • ${codec}`;
    return `${baseLabel}${suffix}`;
  }

  function getSavedAudioTrackForMovie(fileId) {
    if (!fileId) return null;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_audio_pref_by_movie') || '{}');
      const entry = map[fileId];
      if (entry === undefined || entry === null) return null;
      if (typeof entry === 'object') return entry;
      return { trackIndex: Number(entry), language: null };
    } catch (_) {
      return null;
    }
  }

  function saveAudioTrackForMovie(fileId, trackIdx, trackObj) {
    if (!fileId) return;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_audio_pref_by_movie') || '{}');
      const lang = trackObj
        ? normalizeAudioLangCode(trackObj.language || '', `${trackObj.languageLabel || ''} ${trackObj.rawTitle || ''}`)
        : null;
      map[fileId] = { trackIndex: Number(trackIdx), language: lang };
      localStorage.setItem('cine_pompeia_audio_pref_by_movie', JSON.stringify(map));
      if (lang && lang !== 'und') {
        localStorage.setItem('cine_pompeia_audio_pref_lang', lang);
      }
    } catch (_) {}
  }

  function getPreferredAudioLang() {
    try {
      return localStorage.getItem('cine_pompeia_audio_pref_lang') || 'pt-BR';
    } catch (_) {
      return 'pt-BR';
    }
  }

  function applyNativeAudioTrackSelection(targetIdx, diag) {
    if (!nativeVideo || !nativeVideo.audioTracks || nativeVideo.audioTracks.length <= 1) return false;
    const tracksList = diag && Array.isArray(diag.audioTracks) ? diag.audioTracks : [];
    const trackMeta = tracksList.find((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === targetIdx) || tracksList[targetIdx];
    const targetLang = trackMeta
      ? normalizeAudioLangCode(trackMeta.language || '', `${trackMeta.languageLabel || ''} ${trackMeta.rawTitle || ''} ${trackMeta.title || ''}`)
      : '';

    // Nunca faz match posicional cego se o idioma não estiver confirmado
    if (!targetLang || targetLang === 'und') return false;

    let matchedNativeIdx = -1;
    for (let i = 0; i < nativeVideo.audioTracks.length; i += 1) {
      const nLang = normalizeAudioLangCode(nativeVideo.audioTracks[i].language || '', nativeVideo.audioTracks[i].label || '');
      if (nLang === targetLang) {
        matchedNativeIdx = i;
        break;
      }
    }
    if (matchedNativeIdx === -1 && targetLang === 'pt-BR') {
      for (let i = 0; i < nativeVideo.audioTracks.length; i += 1) {
        const nLang = normalizeAudioLangCode(nativeVideo.audioTracks[i].language || '', nativeVideo.audioTracks[i].label || '');
        if (nLang === 'pt') {
          matchedNativeIdx = i;
          break;
        }
      }
    }
    if (matchedNativeIdx >= 0) {
      for (let i = 0; i < nativeVideo.audioTracks.length; i += 1) {
        nativeVideo.audioTracks[i].enabled = i === matchedNativeIdx;
      }
      return true;
    }
    return false;
  }

  function attachCompatSidecarAudio(fileId, trackIdx = 0, diag = null) {
    if (!compatSidecarAudio || !fileId) return false;
    const isTrack0 = trackIdx === 0;
    const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const tracksList = diag && Array.isArray(diag.audioTracks) ? diag.audioTracks : [];
    const selectedMeta = tracksList.find((t, i) => (Number.isInteger(t.trackIndex) ? t.trackIndex : i) === trackIdx) || tracksList[trackIdx];
    const delivery = selectedMeta && selectedMeta.delivery ? selectedMeta.delivery : null;

    let targetUrl = null;
    if (delivery && delivery.mode === 'sidecar' && delivery.url) {
      targetUrl = delivery.url;
    } else if (delivery && delivery.mode === 'remux' && delivery.url && isLocalhost) {
      targetUrl = delivery.url;
    } else {
      const trackSpecificHls = selectedMeta && selectedMeta.sidecarAudioHlsUrl ? selectedMeta.sidecarAudioHlsUrl : null;
      const trackSpecificM4a = selectedMeta && selectedMeta.sidecarAudioUrl ? selectedMeta.sidecarAudioUrl : null;
      const legacyUrl = diag && diag.legacyAudioDelivery && diag.legacyAudioDelivery.url ? diag.legacyAudioDelivery.url : null;
      const hasFullHls = Boolean(trackSpecificHls || (isTrack0 && (legacyUrl || (diag && diag.sidecarAudioHlsUrl))));
      const hasCompleteStaticM4a = Boolean(trackSpecificM4a || (isTrack0 && diag && diag.hasSidecarAudio0 && diag.sidecarAudioComplete !== false));
      const hasAnyStaticM4a = Boolean(trackSpecificM4a || (isTrack0 && diag && diag.hasSidecarAudio0));

      if (hasFullHls) {
        targetUrl = trackSpecificHls || legacyUrl || diag.sidecarAudioHlsUrl;
      } else if (isLocalhost && !hasCompleteStaticM4a) {
        targetUrl = `/api/videos/${encodeURIComponent(fileId)}/audio-stream.m4a?track=${trackIdx}`;
      } else if (hasAnyStaticM4a) {
        targetUrl = trackSpecificM4a || diag.sidecarAudioUrl || `/media_cache/${encodeURIComponent(fileId)}/audio_0.m4a`;
      } else if (isLocalhost) {
        targetUrl = `/api/videos/${encodeURIComponent(fileId)}/audio-stream.m4a?track=${trackIdx}`;
      } else if (legacyUrl && selectedMeta && selectedMeta.browserSupported === false) {
        targetUrl = legacyUrl;
      }
    }

    if (!targetUrl) {
      showAudioDiagBanner(
        '⚠️ Esta faixa não possui sidecar HLS verificado em produção e este navegador não expõe troca nativa de faixas neste container.'
      );
      return false;
    }

    // Não mutar o áudio nativo antes de confirmar que o sidecar carregou (loadeddata/canplay/MANIFEST_PARSED)
    compatSidecarAudioActive = false;
    compatSidecarFileId = fileId;
    compatSidecarTrackIdx = trackIdx;
    compatSidecarOffsetSec = 0;

    const confirmSidecarReady = () => {
      if (compatSidecarCurrentUrl !== targetUrl) return;
      compatSidecarAudioActive = true;
      compatSidecarFallbackToNative = false;
      syncCompatSidecarAudio(true);
      if (syncModeIndicator) {
        syncModeIndicator.textContent = targetUrl.includes('.m3u8')
          ? '🔊 Player Personalizado Ativo (Áudio AAC-LC Estéreo Completo HLS • WebSocket/P2P)'
          : '🔊 Player Personalizado Ativo (Áudio AAC-LC Estéreo Sincronizado • WebSocket/P2P)';
      }
    };

    const restoreNativeOnSidecarFail = () => {
      if (compatSidecarCurrentUrl !== targetUrl) return;
      compatSidecarAudioActive = false;
      compatSidecarFallbackToNative = true;
      applyAudioMuteAndVolumeUi();
      showAudioDiagBanner('⚠️ Falha ao carregar faixa sidecar; mantendo áudio nativo do player.');
    };

    compatSidecarAudio.addEventListener('canplay', confirmSidecarReady, { once: true });
    compatSidecarAudio.addEventListener('error', restoreNativeOnSidecarFail, { once: true });

    loadSidecarAudioSource(targetUrl);
    return true;
  }

  function getEffectiveDuration() {
    if (nativeVideo.duration && Number.isFinite(nativeVideo.duration) && nativeVideo.duration > 0) {
      return nativeVideo.duration;
    }
    if (currentDiagnostics && Number(currentDiagnostics.duration) > 0) {
      return Number(currentDiagnostics.duration);
    }
    if (roomState && roomState.media && Number(roomState.media.duration) > 0) {
      return Number(roomState.media.duration);
    }
    return 0;
  }

  function updatePosterPlaceholderOverlay(show, subtitleText = '') {
    if (!playerPosterOverlay) return;
    if (!show) {
      playerPosterOverlay.classList.add('hidden');
      return;
    }
    const media = roomState && roomState.media ? roomState.media : null;
    if (playerPosterBackdrop && media) {
      const bg = media.backdrop || media.poster || '';
      playerPosterBackdrop.style.backgroundImage = bg ? `url('${bg}')` : 'none';
    }
    if (playerPosterTitle) {
      playerPosterTitle.textContent = media && media.title ? media.title : 'Preparando sessão...';
    }
    if (playerPosterSubtitle && subtitleText) {
      playerPosterSubtitle.textContent = subtitleText.replace(/^⏳\s*/, '');
    }
    playerPosterOverlay.classList.remove('hidden');
  }

  function setPlayerState(nextState, message = '') {
    playerState = nextState;
    if (cineNativePlayerContainer) {
      cineNativePlayerContainer.dataset.playerState = nextState;
    }

    if (nextState === 'loading' || nextState === 'processing') {
      const badgeLabel =
        message ||
        (nextState === 'processing'
          ? '⏳ Preparando áudio compatível AAC-LC...'
          : '⏳ Carregando vídeo...');
      if (nativeLoadingBadge) {
        nativeLoadingBadge.textContent = badgeLabel;
        nativeLoadingBadge.classList.remove('hidden');
      }
      if (nativeErrorBanner) nativeErrorBanner.classList.add('hidden');
      const noFrameReadyYet = nativeVideo.readyState < 2 && (nativeVideo.currentTime || 0) < 0.2;
      updatePosterPlaceholderOverlay(noFrameReadyYet, badgeLabel);
      return;
    }

    if (nextState === 'buffering' || nextState === 'seeking') {
      const badgeLabel =
        message || (nextState === 'seeking' ? '⏳ Buscando cena...' : '⏳ Buffering...');
      if (nativeLoadingBadge) {
        nativeLoadingBadge.textContent = badgeLabel;
        nativeLoadingBadge.classList.remove('hidden');
      }
      updatePosterPlaceholderOverlay(false);
      return;
    }

    if (nextState === 'error') {
      if (nativeLoadingBadge) nativeLoadingBadge.classList.add('hidden');
      updatePosterPlaceholderOverlay(false);
      if (nativeErrorBanner) {
        if (nativeErrorText) {
          nativeErrorText.textContent =
            message || 'Não foi possível reproduzir este vídeo no Player Personalizado.';
        } else {
          nativeErrorBanner.textContent =
            message || 'Não foi possível reproduzir este vídeo no Player Personalizado.';
        }
        nativeErrorBanner.classList.remove('hidden');
      }
      return;
    }

    // Estados estáveis: 'playing', 'paused', 'ended', 'idle'
    if (nativeLoadingBadge) nativeLoadingBadge.classList.add('hidden');
    if (nativeErrorBanner) nativeErrorBanner.classList.add('hidden');
    updatePosterPlaceholderOverlay(false);
  }

  function setNativeLoading(isLoading, label = '⏳ Carregando vídeo...') {
    if (isLoading) {
      const targetState = label.includes('Preparando') ? 'processing' : label.includes('Buffering') ? 'buffering' : 'loading';
      setPlayerState(targetState, label);
    } else if (playerState === 'loading' || playerState === 'buffering' || playerState === 'processing' || playerState === 'seeking') {
      setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
    }
  }

  function setNativeError(message) {
    if (!message) {
      if (nativeErrorBanner) nativeErrorBanner.classList.add('hidden');
      if (playerState === 'error') {
        setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
      }
    } else {
      setPlayerState('error', message);
    }
  }

  if (nativeErrorRetryBtn) {
    nativeErrorRetryBtn.addEventListener('click', () => {
      if (!roomState || !roomState.media) return;
      lastLoadedMediaSignature = '';
      activeCustomStreamUrl = '';
      updatePlayerMedia(roomState.media, roomState.playback);
    });
  }

  function hideAudioDiagBanner() {
    if (nativeAudioDiagBanner) nativeAudioDiagBanner.classList.add('hidden');
  }

  let activeMediaFallbackUrls = [];
  let activeMediaFallbackIndex = 0;
  let stalledRecoveryCount = 0;
  let lastStallEventMs = 0;

  function showPlaybackRecoveryBanner(reasonText) {
    const hasAltTracks = Boolean(
      currentDiagnostics &&
        Array.isArray(currentDiagnostics.audioTracks) &&
        currentDiagnostics.audioTracks.length > 1
    );
    const altTrackBtnHtml = hasAltTracks
      ? ' <button type="button" class="btn-secondary btn-xs" data-recovery-action="next-track" style="margin-left:8px;">Tentar outra faixa</button>'
      : '';
    const reloadBtnHtml =
      ' <button type="button" class="btn-secondary btn-xs" data-recovery-action="reload" style="margin-left:6px;">Recarregar</button>';
    showAudioDiagBanner(
      `⚠️ ${escapeHtml(reasonText)}${altTrackBtnHtml}${reloadBtnHtml}`,
      false
    );
    if (nativeAudioDiagDesc) {
      const nextTrackBtn = nativeAudioDiagDesc.querySelector('[data-recovery-action="next-track"]');
      if (nextTrackBtn) {
        nextTrackBtn.addEventListener('click', () => {
          const tracks = (currentDiagnostics && currentDiagnostics.audioTracks) || [];
          if (tracks.length > 1 && roomState && roomState.media) {
            const nextIdx = (activeAudioTrackIndex + 1) % tracks.length;
            const fId =
              roomState.media.driveFileId ||
              extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl);
            if (fId) {
              activeAudioTrackIndex = nextIdx;
              saveAudioTrackForMovie(fId, nextIdx, tracks[nextIdx]);
              activateCompatibleCustomAudio(fId, nextIdx, true);
              renderAudioTrackOptions(currentDiagnostics, fId);
            }
          }
        });
      }
      const reloadBtn = nativeAudioDiagDesc.querySelector('[data-recovery-action="reload"]');
      if (reloadBtn) {
        reloadBtn.addEventListener('click', () => {
          hideAudioDiagBanner();
          stalledRecoveryCount = 0;
          if (roomState && roomState.media) {
            lastLoadedMediaSignature = '';
            activeCustomStreamUrl = '';
            updatePlayerMedia(roomState.media, roomState.playback);
          }
        });
      }
    }
  }

  function showAudioDiagBanner(messageHtml, showFallbackBtn = true) {
    if (!nativeAudioDiagBanner || !nativeAudioDiagDesc) return;
    nativeAudioDiagDesc.innerHTML = messageHtml;
    if (switchCompatibleAudioBtn) {
      switchCompatibleAudioBtn.classList.toggle('hidden', !showFallbackBtn);
    }
    nativeAudioDiagBanner.classList.remove('hidden');
  }

  if (dismissAudioDiagBtn) {
    dismissAudioDiagBtn.addEventListener('click', hideAudioDiagBanner);
  }

  function loadUrlIntoCustomPlayer(url, playbackState, preserveCurrentTime = false) {
    if (!url) return;
    activeCustomStreamUrl = url;
    const savedTime = preserveCurrentTime ? (nativeVideo.currentTime || 0) : Number(playbackState && playbackState.currentTime) || 0;
    const shouldPlay = preserveCurrentTime
      ? !nativeVideo.paused
      : Boolean(playbackState && playbackState.status === 'playing');
    const targetRate = preserveCurrentTime
      ? (nativeVideo.playbackRate || 1)
      : Number(playbackState && playbackState.playbackRate) || 1;

    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch (_) {}
      hlsInstance = null;
    }

    const isHls = url.includes('.m3u8');
    if (isHls && window.Hls && window.Hls.isSupported()) {
      setNativeLoading(true, '⏳ Preparando áudio AAC-LC Estéreo no Player Personalizado...');
      hlsInstance = new window.Hls({
        enableWorker: true,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        startPosition: savedTime > 0 ? savedTime : -1
      });
      hlsInstance.loadSource(url);
      hlsInstance.attachMedia(nativeVideo);
      hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
        setNativeLoading(false);
        setNativeError('');
        if (nativeVideo.volume === 0) {
          nativeVideo.volume = 1;
          nativeVolumeBar.value = '1';
        }
        applyPlaybackToNativeVideo({
          status: shouldPlay ? 'playing' : 'paused',
          currentTime: savedTime,
          playbackRate: targetRate
        });
      });
      hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
        if (data && data.fatal) {
          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
            hlsInstance.startLoad();
          } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
            hlsInstance.recoverMediaError();
          } else {
            setNativeLoading(false);
            setNativeError('Erro ao carregar stream HLS no Player Personalizado.');
          }
        }
      });
      return;
    }

    setNativeLoading(true, '⏳ Carregando mídia no Player Personalizado...');
    nativeVideo.src = url;
    nativeVideo.load();
    nativeVideo.addEventListener(
      'loadedmetadata',
      () => {
        setNativeLoading(false);
        setNativeError('');
        if (nativeVideo.volume === 0) {
          nativeVideo.volume = 1;
          nativeVolumeBar.value = '1';
        }
        applyPlaybackToNativeVideo({
          status: shouldPlay ? 'playing' : 'paused',
          currentTime: savedTime,
          playbackRate: targetRate
        });
      },
      { once: true }
    );
  }

  function activateCompatibleCustomAudio(fileId, trackIdx = 0, preserveTime = true) {
    if (!fileId) return;
    activeAudioTrackIndex = trackIdx;
    hideAudioDiagBanner();

    // Se o vídeo principal já está carregando/reproduzindo H.264 (/api/videos/:id/stream),
    // ativa o áudio AAC-LC sincronizado via sidecar <audio> SEM recarregar/interromper o <video>!
    if (
      currentDiagnostics &&
      currentDiagnostics.browserVideoSupported !== false &&
      currentDiagnostics.container !== 'avi' &&
      (currentDiagnostics.hasSidecarAudio0 || currentDiagnostics.requiresSidecarAudio || trackIdx > 0)
    ) {
      attachCompatSidecarAudio(fileId, trackIdx, currentDiagnostics);
      return;
    }

    let targetUrl = `/api/videos/${encodeURIComponent(fileId)}/stream`;
    if (
      currentDiagnostics &&
      currentDiagnostics.hasCompatMp4 &&
      currentDiagnostics.compatMp4Url
    ) {
      targetUrl = currentDiagnostics.compatMp4Url;
    } else if (
      currentDiagnostics &&
      Array.isArray(currentDiagnostics.audioTracks) &&
      currentDiagnostics.audioTracks[trackIdx] &&
      currentDiagnostics.audioTracks[trackIdx].streamUrl
    ) {
      targetUrl = currentDiagnostics.audioTracks[trackIdx].streamUrl;
    }

    if (activeCustomStreamUrl === targetUrl && !nativeVideo.error) {
      return;
    }

    loadUrlIntoCustomPlayer(
      targetUrl,
      roomState ? roomState.playback : { status: 'paused', currentTime: 0, playbackRate: 1 },
      preserveTime
    );

    if (syncModeIndicator) {
      syncModeIndicator.textContent =
        '🔊 Player Personalizado Ativo (Áudio AAC-LC Estéreo Compatível • Sincronia WebSocket/P2P)';
    }
  }

  if (switchCompatibleAudioBtn) {
    switchCompatibleAudioBtn.addEventListener('click', () => {
      if (!roomState || !roomState.media) return;
      const fileId =
        roomState.media.driveFileId ||
        extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl);
      if (!fileId) return;
      // FASE 1: NUNCA redireciona para o Google Drive! Ativa o stream HLS/MP4 com áudio AAC-LC Estéreo direto no Player Personalizado!
      activateCompatibleCustomAudio(fileId, activeAudioTrackIndex, true);
    });
  }

  function renderEmbeddedSubtitleOptions(diag, fileId) {
    if (!embeddedSubtitlesSection || !embeddedSubtitlesContainer) return;
    const subTracks = diag && Array.isArray(diag.subtitleTracks) ? diag.subtitleTracks : [];
    if (subTracks.length === 0) {
      embeddedSubtitlesSection.classList.add('hidden');
      embeddedSubtitlesContainer.innerHTML = '';
      return;
    }

    embeddedSubtitlesSection.classList.remove('hidden');
    embeddedSubtitlesContainer.innerHTML = subTracks
      .map(
        (s) => `
        <button type="button" class="stremio-stream-item" data-vtt-url="${escapeHtml(s.vttUrl)}" data-vtt-label="${escapeHtml(s.label)}" style="text-align:left; border:1px solid rgba(255,255,255,0.1); border-radius:6px; padding:6px 10px; background:rgba(255,255,255,0.04); color:#fff; cursor:pointer;">
          <span class="stremio-stream-title">💬 ${escapeHtml(s.label)}</span>
        </button>
      `
      )
      .join('');

    embeddedSubtitlesContainer.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vttUrl = btn.dataset.vttUrl;
        const label = btn.dataset.vttLabel || 'Legenda';
        if (vttUrl) {
          attachSubtitleVttUrl(vttUrl, label);
          embeddedSubtitlesContainer.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          if (nativeSourcesDrawer) nativeSourcesDrawer.classList.add('hidden');
        }
      });
    });
  }

  function renderAudioTrackOptions(diag, fileId) {
    if (!audioTrackSection || !audioTracksListContainer) return;
    if (audioCodecBadgeInfo && diag) {
      const containerStr = (diag.container || 'mp4').toUpperCase();
      const videoStr = (diag.videoCodecs || []).join(', ') || 'H.264';
      const audioStr = (diag.audioCodecs || []).join(', ') || 'AAC Estéreo';
      const compatTag = diag.requiresAudioFallbackOrRemux ? ' → Convertido p/ AAC-LC Estéreo' : ' (Nativo)';
      audioCodecBadgeInfo.textContent = `${containerStr} • Vídeo: ${videoStr} • Áudio: ${audioStr}${compatTag}`;
    }

    const tracks = [];
    const diagFileName = (diag && diag.fileName) || (roomState && roomState.media && roomState.media.fileName) || '';
    if (diag && Array.isArray(diag.audioTracks) && diag.audioTracks.length > 0) {
      diag.audioTracks.forEach((t, idx) => {
        const ordinal = Number.isInteger(t.trackIndex) ? t.trackIndex : idx;
        tracks.push({
          index: ordinal,
          rawTrack: t,
          label: formatAudioTrackDisplayLabel(t, idx),
          enabled: ordinal === activeAudioTrackIndex,
          mode: (t.delivery && t.delivery.mode) || 'hls_or_compat',
          streamUrl: (t.delivery && t.delivery.url) || t.streamUrl
        });
      });
    } else if (diag && Array.isArray(diag.languages) && diag.languages.length > 0) {
      diag.languages.forEach((lang, idx) => {
        const langCode = typeof lang === 'string' ? lang : lang.code || lang.language || 'und';
        const displayLabel = formatAudioTrackDisplayLabel(
          { language: langCode, languageLabel: typeof lang === 'object' ? lang.label : '', codec: (diag.audioCodecs && diag.audioCodecs[0]) || 'AAC' },
          idx,
          diagFileName
        );
        tracks.push({
          index: idx,
          rawTrack: { language: langCode },
          label: displayLabel,
          enabled: idx === activeAudioTrackIndex,
          mode: 'hls_or_compat'
        });
      });
    }

    if (tracks.length === 0) {
      audioTrackSection.classList.add('hidden');
      return;
    }

    const browserSupportsNativeTrackSwitch = Boolean(nativeVideo && nativeVideo.audioTracks && nativeVideo.audioTracks.length > 1);
    audioTrackSection.classList.remove('hidden');
    audioTracksListContainer.innerHTML = tracks
      .map(
        (t) => `
        <button type="button" class="stremio-stream-item ${t.enabled ? 'active' : ''}" data-track-idx="${t.index}" style="text-align:left; border:1px solid rgba(255,255,255,0.1); border-radius:6px; padding:6px 10px; background:rgba(255,255,255,0.04); color:#fff; cursor:pointer;">
          <span class="stremio-stream-title">${escapeHtml(t.label)}</span>
          ${t.enabled ? '<span class="stremio-pt-badge">ATIVO</span>' : ''}
        </button>
      `
      )
      .join('');

    audioTracksListContainer.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.trackIdx) || 0;
        activeAudioTrackIndex = idx;
        const selectedTrackObj = tracks[idx] ? tracks[idx].rawTrack : null;
        saveAudioTrackForMovie(fileId, idx, selectedTrackObj);

        if (
          browserSupportsNativeTrackSwitch &&
          diag &&
          !diag.requiresAudioFallbackOrRemux &&
          !diag.requiresSidecarAudio
        ) {
          applyNativeAudioTrackSelection(idx, diag);
        } else if (fileId) {
          activateCompatibleCustomAudio(fileId, idx, true);
        }

        renderAudioTrackOptions(diag, fileId);
        if (nativeSourcesDrawer) nativeSourcesDrawer.classList.add('hidden');
      });
    });
  }

  async function probeAndApplyAudioDiagnostics(fileId, initialPlayback, abortSignal) {
    hideAudioDiagBanner();
    activeAudioTrackIndex = 0;
    if (!fileId) return;

    try {
      let diag = clientDiagnosticsCache.get(fileId);
      if (!diag) {
        const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/diagnostics`, {
          signal: abortSignal
        });
        if (!res.ok) return;
        diag = await res.json();
        clientDiagnosticsCache.set(fileId, diag);
      }
      if (abortSignal && abortSignal.aborted) return;
      currentDiagnostics = diag;

      const savedPref = getSavedAudioTrackForMovie(fileId);
      const catalogDefaultTrack =
        roomState && roomState.media && Number.isInteger(roomState.media.defaultAudioTrack)
          ? roomState.media.defaultAudioTrack
          : null;
      activeAudioTrackIndex = selectPreferredAudioTrackIndex(diag, {
        savedTrackIndex: savedPref ? savedPref.trackIndex : null,
        savedLanguage: savedPref ? savedPref.language : null,
        preferredLang: getPreferredAudioLang(),
        defaultAudioTrack: catalogDefaultTrack
      });

      renderAudioTrackOptions(diag, fileId);
      renderEmbeddedSubtitleOptions(diag, fileId);
      updateCustomPlayerUi();

      // Verifica se todas as faixas de áudio são incompatíveis e não há fallback HLS/compat/sidecar disponível
      const audioTrackList = Array.isArray(diag.audioTracks) ? diag.audioTracks : [];
      const allTracksUnsupported =
        audioTrackList.length > 0 &&
        audioTrackList.every((t) => t && t.browserSupported === false);
      const hasAnyCompatFallback = Boolean(
        diag.recommendedCustomPlayerUrl ||
          diag.hasCompatMp4 ||
          diag.hasSidecarAudio0 ||
          diag.requiresSidecarAudio ||
          audioTrackList.some((t) => t && (t.streamUrl || (t.delivery && t.delivery.url)))
      );
      if (allTracksUnsupported && !hasAnyCompatFallback) {
        showAudioDiagBanner(
          '🔇 <strong>Este filme não tem áudio compatível com seu navegador.</strong> Tente outro navegador ou aguarde a transcodificação AAC.',
          false
        );
      }

      if (!diag.requiresSidecarAudio && !diag.requiresAudioFallbackOrRemux) {
        if (!applyNativeAudioTrackSelection(activeAudioTrackIndex, diag)) {
          nativeVideo.addEventListener(
            'loadedmetadata',
            () => {
              if (!abortSignal || !abortSignal.aborted) {
                applyNativeAudioTrackSelection(activeAudioTrackIndex, diag);
              }
            },
            { once: true }
          );
        }
      }

      // FASE 1 & FASE 6: Quando o arquivo possui áudio AC-3 5.1 / E-AC-3 / DTS:
      // 1) Se for H.264 com sidecar AAC-LC (/media_cache/<id>/audio_0.m4a), ativa o áudio sidecar SEM recarregar o <video>!
      // 2) Se for container AVI com compat.mp4 pronto, comuta o <video> para /media_cache/<id>/compat.mp4.
      if (diag.requiresSidecarAudio && diag.browserVideoSupported !== false) {
        attachCompatSidecarAudio(fileId, activeAudioTrackIndex, diag);
      } else if (diag.requiresAudioFallbackOrRemux && diag.recommendedCustomPlayerUrl) {
        if (activeCustomStreamUrl !== diag.recommendedCustomPlayerUrl) {
          const hasStarted = (nativeVideo.currentTime || 0) > 0.5;
          loadUrlIntoCustomPlayer(diag.recommendedCustomPlayerUrl, initialPlayback, hasStarted);
          if (syncModeIndicator) {
            syncModeIndicator.textContent =
              '🔊 Player Personalizado Ativo (Áudio AAC-LC Estéreo Compatível • Sincronia WebSocket/P2P)';
          }
        }
      }
    } catch (_) {}
  }

  function switchPlayerRenderer() {
    // FASE 1: Mantém 100% da reprodução no Player Personalizado (#cineNativePlayerContainer), nunca abrindo o iframe do Google Drive
    if (drivePreviewIframe) {
      drivePreviewIframe.src = 'about:blank';
      drivePreviewIframe.classList.add('hidden');
    }
    if (cineNativePlayerContainer) {
      cineNativePlayerContainer.classList.remove('hidden');
    }
    if (syncModeIndicator) {
      syncModeIndicator.textContent = '⚡ Sincronia Automática WebSocket/P2P Ativa';
    }
  }

  if (useNativeStreamBtn) {
    useNativeStreamBtn.addEventListener('click', () => {
      if (!iCanControl()) return;
      sendRoomAction('change_media', { playerType: 'native' });
    });
  }

  if (useDrivePreviewBtn) {
    useDrivePreviewBtn.addEventListener('click', () => {
      if (!roomState || !roomState.media) return;
      const fileId =
        roomState.media.driveFileId ||
        extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl);
      if (fileId) {
        activateCompatibleCustomAudio(fileId, activeAudioTrackIndex, true);
      }
    });
  }

  let activeSubtitleUrl = null;

  function clearNativeSubtitles() {
    nativeVideo.querySelectorAll('track').forEach((t) => t.remove());
    if (activeSubtitleUrl) {
      try {
        URL.revokeObjectURL(activeSubtitleUrl);
      } catch (_) {}
      activeSubtitleUrl = null;
    }
    if (subtitleClearBtn) subtitleClearBtn.classList.add('hidden');
  }

  function attachSubtitleVttUrl(vttUrl, label = 'Português (WebVTT)') {
    clearNativeSubtitles();
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = label;
    track.srclang = 'pt';
    track.src = vttUrl;
    track.default = true;
    nativeVideo.appendChild(track);
    if (nativeVideo.textTracks && nativeVideo.textTracks[0]) {
      nativeVideo.textTracks[0].mode = 'showing';
    }
    if (subtitleClearBtn) subtitleClearBtn.classList.remove('hidden');
  }

  function saveResumePosition(movieId, timeSec) {
    if (!movieId || !Number.isFinite(timeSec) || timeSec < 5) return;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_resume_times') || '{}');
      map[movieId] = Math.floor(timeSec);
      localStorage.setItem('cine_pompeia_resume_times', JSON.stringify(map));
    } catch (_) {}
  }

  function getResumePosition(movieId) {
    if (!movieId) return 0;
    try {
      const map = JSON.parse(localStorage.getItem('cine_pompeia_resume_times') || '{}');
      return Number(map[movieId]) || 0;
    } catch (_) {
      return 0;
    }
  }

  function updatePlayerMedia(media, playback) {
    const signature = JSON.stringify({
      streamUrl: media.streamUrl,
      driveFileId: media.driveFileId
    });

    if (signature === lastLoadedMediaSignature) return;
    lastLoadedMediaSignature = signature;

    // FASE 2: Cancela qualquer requisição de diagnóstico pendente do filme anterior (AbortController)
    if (activeMediaAbortController) {
      try {
        activeMediaAbortController.abort();
      } catch (_) {}
    }
    activeMediaAbortController = new AbortController();
    const abortSignal = activeMediaAbortController.signal;

    setNativeError('');
    hideAudioDiagBanner();
    stopCompatSidecarAudio();
    if (audioDecodeCheckTimer) {
      clearTimeout(audioDecodeCheckTimer);
      audioDecodeCheckTimer = null;
    }

    const fileId = media.driveFileId || extractDriveFileId(media.rawUrl || media.streamUrl);
    switchPlayerRenderer('native');

    const url = media.mediaUrl || media.streamUrl || (fileId ? `/api/videos/${encodeURIComponent(fileId)}/stream` : '');
    if (!url) return;

    const effectivePlayback = { ...(playback || {}) };
    const isMkvMedia =
      String(media.container || '').toLowerCase() === 'mkv' ||
      /\.mkv($|\?)/i.test(String(media.fileName || media.rawUrl || ''));
    if (
      !isMkvMedia &&
      (!effectivePlayback.currentTime || effectivePlayback.currentTime === 0) &&
      roomState &&
      roomState.participantCount <= 1
    ) {
      const savedPos = getResumePosition(media.id);
      if (savedPos > 5) {
        effectivePlayback.currentTime = savedPos;
      }
    }

    if (media.subtitleUrl) {
      attachSubtitleVttUrl(media.subtitleUrl, media.subtitleLabel || 'Legenda');
    } else {
      clearNativeSubtitles();
    }

    // Cadeia de fallback ordenada: mediaUrl (R2/CDN) → recommendedCustomPlayerUrl → streamUrl → /api/videos/:id/stream
    const cachedDiag = fileId ? clientDiagnosticsCache.get(fileId) : null;
    const rawCandidates = [
      media.mediaUrl,
      cachedDiag && cachedDiag.recommendedCustomPlayerUrl,
      media.recommendedCustomPlayerUrl,
      media.streamUrl,
      fileId ? `/api/videos/${encodeURIComponent(fileId)}/stream` : null
    ].filter((u) => typeof u === 'string' && u.trim().length > 0);
    activeMediaFallbackUrls = Array.from(new Set(rawCandidates));
    activeMediaFallbackIndex = 0;
    stalledRecoveryCount = 0;
    lastStallEventMs = 0;

    const preResolvedUrl = activeMediaFallbackUrls[0] || url;
    const preRequiresCompat =
      (cachedDiag && cachedDiag.requiresAudioFallbackOrRemux) ||
      Boolean(media.requiresAudioFallbackOrRemux);

    if (cachedDiag) {
      currentDiagnostics = cachedDiag;
      renderAudioTrackOptions(cachedDiag, fileId);
      renderEmbeddedSubtitleOptions(cachedDiag, fileId);
    } else if (media.duration || media.recommendedCustomPlayerUrl) {
      currentDiagnostics = {
        fileId,
        duration: Number(media.duration) || 0,
        container: media.container || 'mp4',
        videoCodecs: media.videoCodecs || [],
        audioCodecs: media.audioCodecs || [],
        browserAudioSupported: !preRequiresCompat,
        hasSidecarAudio0: Boolean(media.hasSidecarAudio0),
        sidecarAudioHlsUrl: media.sidecarAudioHlsUrl || null,
        sidecarAudioUrl: media.sidecarAudioUrl || null,
        sidecarAudioDurationSec: Number(media.sidecarAudioDurationSec || 0),
        sidecarAudioComplete: media.sidecarAudioComplete !== false,
        isEbmlRemappableDual: Boolean(media.isEbmlRemappableDual),
        requiresSidecarAudio: Boolean(media.requiresSidecarAudio),
        requiresAudioFallbackOrRemux: preRequiresCompat,
        recommendedCustomPlayerUrl: preResolvedUrl
      };
    } else {
      currentDiagnostics = null;
    }

    updateCustomPlayerUi();
    loadUrlIntoCustomPlayer(preResolvedUrl, effectivePlayback, false);
    if (preRequiresCompat && syncModeIndicator) {
      syncModeIndicator.textContent =
        '🔊 Player Personalizado Ativo (Áudio AAC-LC Estéreo Compatível • Sincronia WebSocket/P2P)';
    }

    if (fileId) {
      probeAndApplyAudioDiagnostics(fileId, effectivePlayback, abortSignal);
      preloadThumbnailMetaForVideo(fileId);
    }
  }

  function updateCustomPlayerUi() {
    const isPaused = nativeVideo.paused;
    nativePlayPauseBtn.textContent = isPaused ? '▶' : '⏸';
    nativeCenterPlayBtn.classList.toggle('playing', !isPaused);

    const cur = nativeVideo.currentTime || 0;
    const dur = getEffectiveDuration();
    let playedPct = 0;
    let bufferedPct = 0;
    if (dur > 0) {
      playedPct = Math.min(100, Math.max(0, (cur / dur) * 100));
      nativeSeekBar.value = String(playedPct);
      try {
        const buf = nativeVideo.buffered;
        if (buf && buf.length > 0) {
          let bufEnd = 0;
          for (let i = 0; i < buf.length; i++) {
            const s = buf.start(i);
            const e = buf.end(i);
            if (cur >= s - 1 && cur <= e + 1) {
              bufEnd = Math.max(bufEnd, e);
            } else if (e > bufEnd && s <= cur + 15) {
              bufEnd = Math.max(bufEnd, e);
            }
          }
          if (bufEnd === 0) bufEnd = buf.end(buf.length - 1);
          bufferedPct = Math.min(100, Math.max(playedPct, (bufEnd / dur) * 100));
        }
      } catch (_) {}
    }
    if (nativeProgressFill) nativeProgressFill.style.width = `${playedPct.toFixed(2)}%`;
    if (nativeBufferBar) nativeBufferBar.style.width = `${bufferedPct.toFixed(2)}%`;
    nativeTimeLabel.textContent = `${formatSeconds(cur)} / ${formatSeconds(dur)}`;
  }

  function showUnmuteSyncBanner() {
    let banner = document.getElementById('unmuteSyncBanner');
    if (!banner) {
      banner = document.createElement('button');
      banner.id = 'unmuteSyncBanner';
      banner.type = 'button';
      banner.textContent = '🔇 Clique aqui para ativar o som (Sincronizado)';
      banner.style.cssText =
        'position:absolute;top:16px;left:50%;transform:translateX(-50%);z-index:40;background:rgba(229,9,20,0.94);color:#fff;border:1px solid rgba(255,255,255,0.3);padding:10px 18px;border-radius:999px;font-weight:700;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,0.6);';
      banner.addEventListener('click', () => {
        userAudioMuted = false;
        applyAudioMuteAndVolumeUi();
        nativeVideo.play().catch(() => {});
        if (compatSidecarAudioActive && compatSidecarAudio) {
          compatSidecarAudio.play().catch(() => {});
        }
        banner.remove();
      });
      screenWrapper.appendChild(banner);
    }
  }

  function applyPlaybackToNativeVideo(playback) {
    if (!playback) return;
    isApplyingRemoteSync = true;

    let targetTime = Number(playback.currentTime) || 0;
    if (playback.status === 'playing' && playback.serverTimestamp) {
      const lagSec = Math.max(0, (Date.now() - playback.serverTimestamp) / 1000);
      if (lagSec < 10) targetTime += lagSec * (playback.playbackRate || 1);
    }

    if (Math.abs((nativeVideo.currentTime || 0) - targetTime) > 1.2) {
      try {
        nativeVideo.currentTime = targetTime;
      } catch (_) {}
    }

    if (playback.playbackRate && nativeVideo.playbackRate !== playback.playbackRate) {
      nativeVideo.playbackRate = playback.playbackRate;
    }

    if (playback.status === 'playing') {
      nativeVideo.play().catch(() => {
        nativeVideo.muted = true;
        nativeMuteBtn.textContent = '🔇';
        nativeVideo.play().then(showUnmuteSyncBanner).catch(() => {});
      });
    } else {
      nativeVideo.pause();
    }

    updateCustomPlayerUi();
    setTimeout(() => {
      isApplyingRemoteSync = false;
    }, 250);
  }

  function toggleNativePlayPause() {
    if (!iCanControl()) {
      alert('Apenas o Anfitrião (👑) pode pausar ou iniciar o filme.');
      return;
    }
    if (nativeVideo.paused) {
      nativeVideo.play().catch(() => {});
    } else {
      nativeVideo.pause();
    }
  }

  nativeCenterPlayBtn.addEventListener('click', toggleNativePlayPause);
  nativePlayPauseBtn.addEventListener('click', toggleNativePlayPause);
  nativeVideo.addEventListener('click', toggleNativePlayPause);

  nativeRewindBtn.addEventListener('click', () => {
    if (!iCanControl()) return;
    nativeVideo.currentTime = Math.max(0, nativeVideo.currentTime - 10);
  });

  nativeForwardBtn.addEventListener('click', () => {
    if (!iCanControl()) return;
    const dur = getEffectiveDuration() || 99999;
    nativeVideo.currentTime = Math.min(dur, nativeVideo.currentTime + 10);
  });

  nativeSeekBar.addEventListener('input', () => {
    if (!iCanControl()) return;
    const dur = getEffectiveDuration();
    if (dur && Number.isFinite(dur) && dur > 0) {
      nativeVideo.currentTime = (Number(nativeSeekBar.value) / 100) * dur;
    }
  });

  nativeMuteBtn.addEventListener('click', () => {
    userAudioMuted = !userAudioMuted;
    if (!userAudioMuted && userAudioVolume === 0) userAudioVolume = 1;
    applyAudioMuteAndVolumeUi();
  });

  nativeVolumeBar.addEventListener('input', () => {
    userAudioVolume = Number(nativeVolumeBar.value);
    userAudioMuted = userAudioVolume === 0;
    applyAudioMuteAndVolumeUi();
  });

  nativeSettingsGearBtn.addEventListener('click', () => {
    nativeSourcesDrawer.classList.toggle('hidden');
    showPlayerControlsAndScheduleHide();
  });

  closeSourcesDrawerBtn.addEventListener('click', () => {
    nativeSourcesDrawer.classList.add('hidden');
    showPlayerControlsAndScheduleHide();
  });

  document.querySelectorAll('.speed-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      if (!iCanControl()) return;
      const rate = Number(opt.dataset.speed) || 1;
      nativeVideo.playbackRate = rate;
      nativeSourcesDrawer.classList.add('hidden');
      sendRoomAction('playback_command', {
        action: 'seek',
        currentTime: nativeVideo.currentTime,
        playbackRate: rate
      });
    });
  });

  nativeCastSyncBtn.addEventListener('click', () => {
    if (!iCanControl()) return;
    sendRoomAction('trigger_clapperboard', { targetTime: nativeVideo.currentTime || 0 });
  });

  nativeFullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      screenWrapper.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  });

  // ==========================================
  // FASE 2 — OCULTAR AUTOMATICAMENTE OS CONTROLES DO PLAYER E O CURSOR (3 SEGUNDOS)
  // ==========================================
  const PLAYER_CONTROLS_IDLE_MS = 3000;
  let controlsInactivityTimer = null;
  let isHoveringControlsOrMenu = false;
  let isDraggingSeekOrVolume = false;
  let rafMouseMovePending = false;

  function canAutoHidePlayerControls() {
    if (!nativeVideo || nativeVideo.paused || nativeVideo.ended) return false;
    if (nativeSourcesDrawer && !nativeSourcesDrawer.classList.contains('hidden')) return false;
    if (isHoveringControlsOrMenu || isDraggingSeekOrVolume) return false;
    return true;
  }

  function showPlayerControlsAndScheduleHide() {
    if (screenWrapper) {
      screenWrapper.classList.remove('controls-hidden');
    }
    if (controlsInactivityTimer) {
      clearTimeout(controlsInactivityTimer);
      controlsInactivityTimer = null;
    }
    if (canAutoHidePlayerControls()) {
      controlsInactivityTimer = setTimeout(() => {
        if (canAutoHidePlayerControls() && screenWrapper) {
          screenWrapper.classList.add('controls-hidden');
          hideSeekPreviewTooltip();
        }
      }, PLAYER_CONTROLS_IDLE_MS);
    }
  }

  if (screenWrapper) {
    const onPointerActivity = () => {
      if (rafMouseMovePending) return;
      rafMouseMovePending = true;
      requestAnimationFrame(() => {
        rafMouseMovePending = false;
        showPlayerControlsAndScheduleHide();
      });
    };

    screenWrapper.addEventListener('mousemove', onPointerActivity, { passive: true });
    screenWrapper.addEventListener('pointermove', onPointerActivity, { passive: true });
    screenWrapper.addEventListener('pointerdown', showPlayerControlsAndScheduleHide, { passive: true });
    screenWrapper.addEventListener('touchstart', showPlayerControlsAndScheduleHide, { passive: true });
    screenWrapper.addEventListener('keydown', showPlayerControlsAndScheduleHide);
    screenWrapper.addEventListener('focusin', showPlayerControlsAndScheduleHide);
    screenWrapper.addEventListener('mouseleave', () => {
      if (canAutoHidePlayerControls()) {
        if (controlsInactivityTimer) clearTimeout(controlsInactivityTimer);
        controlsInactivityTimer = setTimeout(() => {
          if (canAutoHidePlayerControls()) {
            screenWrapper.classList.add('controls-hidden');
          }
        }, 800);
      }
    });
  }

  [cineCustomControls, nativeSourcesDrawer, playerBackToCatalogBtn, floatingOpenChatBtn].forEach((el) => {
    if (!el) return;
    el.addEventListener('mouseenter', () => {
      isHoveringControlsOrMenu = true;
      showPlayerControlsAndScheduleHide();
    });
    el.addEventListener('mouseleave', () => {
      isHoveringControlsOrMenu = false;
      showPlayerControlsAndScheduleHide();
    });
  });

  [nativeSeekBar, nativeVolumeBar].forEach((slider) => {
    if (!slider) return;
    slider.addEventListener('pointerdown', () => {
      isDraggingSeekOrVolume = true;
      showPlayerControlsAndScheduleHide();
    });
  });

  window.addEventListener('pointerup', () => {
    if (isDraggingSeekOrVolume) {
      isDraggingSeekOrVolume = false;
      showPlayerControlsAndScheduleHide();
      hideSeekPreviewTooltip();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (cinemaRoomView && !cinemaRoomView.classList.contains('hidden')) {
      showPlayerControlsAndScheduleHide();
    }
  });

  // ==========================================
  // FASE 3 — PREVIEW DE CENAS 16:9 NA BARRA DE REPRODUÇÃO (SEEKBAR)
  // ==========================================
  let thumbFetchDebounceTimer = null;
  let lastPreviewSnappedSec = -1;
  let lastPreviewFileId = '';

  function preloadSpriteImageForFile(fileId, spriteUrl) {
    if (!fileId || !spriteUrl || clientSpriteImageCache.has(fileId)) return;
    clientSpriteImageCache.set(fileId, 'loading');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      clientSpriteImageCache.set(fileId, img);
    };
    img.onerror = () => {
      clientSpriteImageCache.set(fileId, 'error');
    };
    img.src = spriteUrl;
  }

  async function preloadThumbnailMetaForVideo(fileId) {
    if (!fileId) return;
    const existing = clientThumbMetaCache.get(fileId);
    if (existing) {
      if (existing.spriteUrl) preloadSpriteImageForFile(fileId, existing.spriteUrl);
      return;
    }
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/thumbnails/meta`);
      if (res.ok) {
        const meta = await res.json();
        clientThumbMetaCache.set(fileId, meta);
        if (meta && meta.spriteUrl) {
          preloadSpriteImageForFile(fileId, meta.spriteUrl);
        }
      }
    } catch (_) {}
  }

  function hideSeekPreviewTooltip() {
    if (seekPreviewTooltip) {
      seekPreviewTooltip.classList.add('hidden');
      seekPreviewTooltip.setAttribute('aria-hidden', 'true');
    }
    if (thumbFetchDebounceTimer) {
      clearTimeout(thumbFetchDebounceTimer);
      thumbFetchDebounceTimer = null;
    }
  }

  function renderSpriteTileForTimestamp(fileId, targetSec, meta) {
    const img = clientSpriteImageCache.get(fileId);
    if (!img || img === 'loading' || img === 'error' || !img.naturalWidth) return null;
    const tiles = Array.isArray(meta && meta.tiles) ? meta.tiles : [];
    const cols = Number(meta && meta.cols) || 2;
    const rows = Number(meta && meta.rows) || 2;
    const tileW = Number(meta && meta.width) || Math.floor(img.naturalWidth / cols) || 160;
    const tileH = Number(meta && meta.height) || Math.floor(img.naturalHeight / rows) || 90;

    let tile = null;
    let chosenIdx = 0;
    if (tiles.length > 0) {
      for (let i = 0; i < tiles.length; i++) {
        if (Math.abs((tiles[i].t || 0) - targetSec) < Math.abs(((tile && tile.t) || 0) - targetSec) || !tile) {
          tile = tiles[i];
          chosenIdx = typeof tiles[i].tileIndex === 'number' ? tiles[i].tileIndex : i;
        }
      }
    } else {
      const dur = Math.max(1, Number(meta && meta.duration) || getEffectiveDuration() || 1);
      const total = cols * rows;
      chosenIdx = Math.min(total - 1, Math.max(0, Math.floor((targetSec / dur) * total)));
      const approxT = Math.round(((chosenIdx + 0.5) / total) * dur);
      tile = { tileIndex: chosenIdx, t: approxT, x: (chosenIdx % cols) * tileW, y: Math.floor(chosenIdx / cols) * tileH, w: tileW, h: tileH };
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = tile.w || tileW;
      canvas.height = tile.h || tileH;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, tile.x || 0, tile.y || 0, tile.w || tileW, tile.h || tileH, 0, 0, canvas.width, canvas.height);
      const tileTime = typeof tile.t === 'number' ? tile.t : 0;
      return {
        dataUrl: canvas.toDataURL('image/jpeg', 0.85),
        tileIndex: chosenIdx,
        tileTime,
        deltaSec: Math.abs(tileTime - targetSec)
      };
    } catch (_) {
      return null;
    }
  }

  function requestSceneThumbnailFrame(fileId, targetSec, intervalSec) {
    if (!fileId || !seekPreviewImg || !seekPreviewPlaceholder) return;
    const step = intervalSec || (getEffectiveDuration() > 1800 ? 10 : 5);
    const snapped = Math.max(0, Math.floor(targetSec / step) * step);
    const cacheKey = `${fileId}:${snapped}`;

    if (lastPreviewFileId === fileId && lastPreviewSnappedSec === snapped) {
      return;
    }
    lastPreviewFileId = fileId;
    lastPreviewSnappedSec = snapped;

    // 1. Se já temos o frame exato em cache (extraído via FFmpeg ou sprite preciso), exibe imediatamente
    const cached = clientThumbFrameCache.get(cacheKey);
    if (cached && cached !== 'loading' && cached !== 'error') {
      seekPreviewImg.src = cached;
      seekPreviewImg.dataset.tileTimestamp = String(snapped);
      seekPreviewImg.classList.remove('hidden');
      seekPreviewPlaceholder.classList.add('hidden');
      return;
    }

    // 2. Exibe crop instantâneo (< 1ms) do sprite sheet (/media_cache/<fileId>/sprite.jpg)
    const meta = clientThumbMetaCache.get(fileId);
    if (meta && meta.spriteUrl && !clientSpriteImageCache.has(fileId)) {
      preloadSpriteImageForFile(fileId, meta.spriteUrl);
    }
    const spriteMatch = renderSpriteTileForTimestamp(fileId, targetSec, meta);
    if (spriteMatch && spriteMatch.dataUrl) {
      seekPreviewImg.src = spriteMatch.dataUrl;
      seekPreviewImg.dataset.tileIndex = String(spriteMatch.tileIndex);
      seekPreviewImg.dataset.tileTimestamp = String(spriteMatch.tileTime);
      seekPreviewImg.classList.remove('hidden');
      seekPreviewPlaceholder.classList.add('hidden');
      const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (spriteMatch.deltaSec <= 180 || !isLocal) {
        clientThumbFrameCache.set(cacheKey, spriteMatch.dataUrl);
        return;
      }
    }

    if (thumbFetchDebounceTimer) clearTimeout(thumbFetchDebounceTimer);
    // FASE 5: Nunca dispara geração de thumbnail enquanto o vídeo principal estiver carregando ou em buffering!
    if (playerState === 'loading' || playerState === 'buffering' || playerState === 'processing') {
      return;
    }
    thumbFetchDebounceTimer = setTimeout(async () => {
      if (clientThumbFrameCache.get(cacheKey) === 'loading') return;
      clientThumbFrameCache.set(cacheKey, 'loading');
      if (seekPreviewStatusText) seekPreviewStatusText.textContent = 'Carregando cena...';

      try {
        const res = await fetch(`/api/videos/${encodeURIComponent(fileId)}/thumbnails/frame?t=${snapped}`);
        if (!res.ok) throw new Error('Thumb unavailable');
        const blob = await res.blob();
        if (!blob || blob.size < 100) throw new Error('Empty thumb');
        const objectUrl = URL.createObjectURL(blob);
        clientThumbFrameCache.set(cacheKey, objectUrl);

        if (lastPreviewFileId === fileId && lastPreviewSnappedSec === snapped) {
          seekPreviewImg.src = objectUrl;
          seekPreviewImg.classList.remove('hidden');
          seekPreviewPlaceholder.classList.add('hidden');
        }
      } catch (_) {
        clientThumbFrameCache.set(cacheKey, 'error');
        if (lastPreviewFileId === fileId && lastPreviewSnappedSec === snapped) {
          seekPreviewImg.classList.add('hidden');
          seekPreviewPlaceholder.classList.remove('hidden');
          if (seekPreviewStatusText) seekPreviewStatusText.textContent = 'Prévia de tempo';
        }
      }
    }, 55);
  }

  function updateSeekPreviewFromEvent(clientX) {
    if (!cineSeekWrapper || !nativeSeekBar || !seekPreviewTooltip || !seekPreviewTime) return;
    const rect = nativeSeekBar.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;

    const rawX = clientX - rect.left;
    const ratio = Math.min(1, Math.max(0, rawX / rect.width));
    const dur = getEffectiveDuration();
    const targetSec = dur > 0 ? ratio * dur : 0;

    // Clamping horizontal para nunca ultrapassar as bordas laterais do player (metade de 168px = 84px + margem)
    const halfTooltip = 88;
    const minX = Math.min(halfTooltip, rect.width / 2);
    const maxX = Math.max(rect.width - halfTooltip, rect.width / 2);
    const clampedX = Math.min(maxX, Math.max(minX, rawX));

    seekPreviewTooltip.style.left = `${clampedX}px`;
    seekPreviewTime.textContent = formatSeconds(targetSec);
    seekPreviewTooltip.classList.remove('hidden');
    seekPreviewTooltip.setAttribute('aria-hidden', 'false');

    const fileId =
      roomState &&
      roomState.media &&
      (roomState.media.driveFileId || extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl));

    if (fileId && dur > 0) {
      const meta = clientThumbMetaCache.get(fileId);
      const intervalSec = meta && meta.intervalSeconds ? meta.intervalSeconds : dur > 1800 ? 10 : 5;
      requestSceneThumbnailFrame(fileId, targetSec, intervalSec);
    } else {
      if (seekPreviewImg) seekPreviewImg.classList.add('hidden');
      if (seekPreviewPlaceholder) seekPreviewPlaceholder.classList.remove('hidden');
      if (seekPreviewStatusText) seekPreviewStatusText.textContent = 'Prévia da cena';
    }
  }

  if (cineSeekWrapper && nativeSeekBar) {
    const onSeekHover = (e) => {
      const clientX = e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX;
      if (typeof clientX === 'number') {
        updateSeekPreviewFromEvent(clientX);
      }
    };
    cineSeekWrapper.addEventListener('mousemove', onSeekHover, { passive: true });
    cineSeekWrapper.addEventListener('pointermove', onSeekHover, { passive: true });
    cineSeekWrapper.addEventListener('touchmove', onSeekHover, { passive: true });
    cineSeekWrapper.addEventListener('mouseleave', () => {
      if (!isDraggingSeekOrVolume) {
        hideSeekPreviewTooltip();
      }
    });
  }

  if (subtitleFileInput) {
    subtitleFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      let text = await file.text();
      if (/\.srt$/i.test(file.name) && !text.trim().startsWith('WEBVTT')) {
        text =
          'WEBVTT\n\n' +
          text
            .replace(/\r+/g, '')
            .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      }
      const blob = new Blob([text], { type: 'text/vtt' });
      const blobUrl = URL.createObjectURL(blob);
      activeSubtitleUrl = blobUrl;
      attachSubtitleVttUrl(blobUrl, file.name);
      nativeSourcesDrawer.classList.add('hidden');
      subtitleFileInput.value = '';
    });
  }

  if (subtitleClearBtn) {
    subtitleClearBtn.addEventListener('click', () => {
      clearNativeSubtitles();
      nativeSourcesDrawer.classList.add('hidden');
    });
  }

  // ==========================================
  // FASE 1.3 & 1.5 — CONEXÃO DOS EVENTOS REAIS DO HTMLVideoElement À MÁQUINA DE ESTADOS
  // ==========================================
  nativeVideo.addEventListener('loadstart', () => {
    setPlayerState('loading', '⏳ Conectando ao vídeo...');
  });
  function recordStallOrWaitingEvent() {
    const now = Date.now();
    if (now - lastStallEventMs > 15000) {
      stalledRecoveryCount = 1;
    } else {
      stalledRecoveryCount += 1;
    }
    lastStallEventMs = now;
    if (stalledRecoveryCount >= 3) {
      showPlaybackRecoveryBanner('A reprodução está travando ou demorando para carregar.');
    }
  }

  nativeVideo.addEventListener('waiting', () => {
    if (!nativeVideo.paused && nativeVideo.readyState < 3) {
      setPlayerState('buffering', '⏳ Buffering...');
      recordStallOrWaitingEvent();
    }
  });
  nativeVideo.addEventListener('stalled', () => {
    if (!nativeVideo.paused && nativeVideo.readyState < 2) {
      setPlayerState('buffering', '⏳ Sincronizando buffer...');
      recordStallOrWaitingEvent();
    }
  });
  nativeVideo.addEventListener('loadedmetadata', () => {
    updateCustomPlayerUi();
    if (nativeVideo.paused) {
      setPlayerState('paused');
    }
  });
  nativeVideo.addEventListener('loadeddata', () => {
    updateCustomPlayerUi();
    setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
  });
  nativeVideo.addEventListener('progress', updateCustomPlayerUi);
  nativeVideo.addEventListener('durationchange', updateCustomPlayerUi);
  nativeVideo.addEventListener('canplay', () => {
    updateCustomPlayerUi();
    setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
  });
  nativeVideo.addEventListener('canplaythrough', () => {
    updateCustomPlayerUi();
    setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
  });
  nativeVideo.addEventListener('seeking', () => {
    setPlayerState('seeking', '⏳ Buscando cena...');
    syncCompatSidecarAudio(true);
  });
  nativeVideo.addEventListener('playing', () => {
    stalledRecoveryCount = 0;
    setPlayerState('playing');
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);

    // FASE 1 & FASE 6: Caso um vídeo tenha iniciado no stream bruto mas o navegador não esteja decodificando áudio (ex: AC-3 / DTS),
    // ativa automaticamente o áudio AAC-LC Estéreo sincronizado via sidecar <audio> DENTRO do Player Personalizado (sem recarregar o <video>)!
    if (audioDecodeCheckTimer) clearTimeout(audioDecodeCheckTimer);
    audioDecodeCheckTimer = setTimeout(() => {
      if (compatSidecarAudioActive || nativeVideo.paused || nativeVideo.muted || nativeVideo.currentTime < 1.2) return;
      if (currentDiagnostics && currentDiagnostics.browserAudioSupported && !currentDiagnostics.requiresAudioFallbackOrRemux) {
        return;
      }
      if (
        activeCustomStreamUrl &&
        (activeCustomStreamUrl.includes('/hls/') ||
          activeCustomStreamUrl.includes('/remux.mp4') ||
          activeCustomStreamUrl.includes('/compat.mp4') ||
          activeCustomStreamUrl.includes('compat=1'))
      ) {
        return;
      }
      const hasWebkitCounter = typeof nativeVideo.webkitAudioDecodedByteCount === 'number';
      const decodedAudioBytes = hasWebkitCounter ? nativeVideo.webkitAudioDecodedByteCount : -1;
      const mozNoAudio = typeof nativeVideo.mozHasAudio === 'boolean' && !nativeVideo.mozHasAudio;

      if ((hasWebkitCounter && decodedAudioBytes === 0) || mozNoAudio) {
        const fileId =
          roomState &&
          roomState.media &&
          (roomState.media.driveFileId || extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl));
        if (fileId) {
          attachCompatSidecarAudio(fileId, activeAudioTrackIndex, currentDiagnostics);
        }
      }
    }, 1800);
  });
  nativeVideo.addEventListener('volumechange', () => {
    if (!compatSidecarAudioActive) {
      userAudioMuted = nativeVideo.muted;
      userAudioVolume = nativeVideo.volume;
    }
    applyAudioMuteAndVolumeUi();
  });
  nativeVideo.addEventListener('ratechange', () => {
    syncCompatSidecarAudio(false);
  });
  nativeVideo.addEventListener('error', () => {
    const err = nativeVideo.error;
    const code = err ? err.code : 0;
    // Tenta próximo endpoint da cadeia de fallback (mediaUrl → recommended → streamUrl → /api/videos/:id/stream)
    if (activeMediaFallbackIndex + 1 < activeMediaFallbackUrls.length) {
      activeMediaFallbackIndex += 1;
      const nextFallbackUrl = activeMediaFallbackUrls[activeMediaFallbackIndex];
      if (nextFallbackUrl && nextFallbackUrl !== activeCustomStreamUrl) {
        loadUrlIntoCustomPlayer(
          nextFallbackUrl,
          roomState ? roomState.playback : { status: 'paused', currentTime: 0, playbackRate: 1 },
          true
        );
        return;
      }
    }
    const fileId =
      roomState &&
      roomState.media &&
      (roomState.media.driveFileId || extractDriveFileId(roomState.media.rawUrl || roomState.media.streamUrl));
    // Se ocorreu erro de decodificação (code 3/4) no stream bruto, tenta automaticamente o stream HLS H.264/AAC no Player Personalizado
    if (
      (code === 3 || code === 4) &&
      fileId &&
      (!activeCustomStreamUrl ||
        (!activeCustomStreamUrl.includes('/hls/') &&
          !activeCustomStreamUrl.includes('/remux.mp4') &&
          !activeCustomStreamUrl.includes('compat=1')))
    ) {
      activateCompatibleCustomAudio(fileId, activeAudioTrackIndex, true);
      return;
    }
    const messages = {
      1: 'Reprodução cancelada pelo usuário.',
      2: 'Erro de rede ao transmitir o vídeo do servidor/Google Drive.',
      3: 'Erro ao decodificar o vídeo neste navegador.',
      4: 'Formato ou origem de vídeo não suportada / arquivo inacessível. Verifique se está público no Drive.'
    };
    const errorMsg = messages[code] || 'Não foi possível reproduzir este vídeo no Player Personalizado.';
    setPlayerState('error', errorMsg);
    showPlaybackRecoveryBanner(errorMsg);
  });

  nativeVideo.addEventListener('timeupdate', () => {
    if (
      !nativeVideo.paused &&
      (playerState === 'loading' || playerState === 'buffering' || playerState === 'seeking' || playerState === 'processing')
    ) {
      setPlayerState('playing');
    }
    syncCompatSidecarAudio(false);
    updateCustomPlayerUi();
    if (roomState && roomState.media && roomState.media.id && !nativeVideo.paused) {
      if (Math.floor(nativeVideo.currentTime) % 5 === 0) {
        saveResumePosition(roomState.media.id, nativeVideo.currentTime);
      }
    }
  });
  nativeVideo.addEventListener('play', () => {
    updateCustomPlayerUi();
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);
    if (isApplyingRemoteSync || !iCanControl()) return;
    sendRoomAction('playback_command', {
      action: 'play',
      currentTime: nativeVideo.currentTime,
      playbackRate: nativeVideo.playbackRate
    });
  });

  nativeVideo.addEventListener('pause', () => {
    if (!nativeVideo.ended) {
      setPlayerState('paused');
    }
    updateCustomPlayerUi();
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);
    if (isApplyingRemoteSync || !iCanControl()) return;
    sendRoomAction('playback_command', {
      action: 'pause',
      currentTime: nativeVideo.currentTime,
      playbackRate: nativeVideo.playbackRate
    });
  });

  nativeVideo.addEventListener('ended', () => {
    setPlayerState('ended');
    updateCustomPlayerUi();
    showPlayerControlsAndScheduleHide();
    syncCompatSidecarAudio(false);
  });

  nativeVideo.addEventListener('seeked', () => {
    setPlayerState(nativeVideo.paused ? 'paused' : 'playing');
    updateCustomPlayerUi();
    syncCompatSidecarAudio(true);
    schedulePostSeekAudioVerification(nativeVideo.currentTime || 0, 0);
    if (isApplyingRemoteSync || !iCanControl()) return;
    sendRoomAction('playback_command', {
      action: 'seek',
      currentTime: nativeVideo.currentTime,
      playbackRate: nativeVideo.playbackRate
    });
  });

  // ==========================================
  // BILHETERIA (NUNCA TRAVA MESMO EM AMBIENTES SERVERLESS/VERCEL)
  // ==========================================
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('room')) {
    roomIdInput.value = urlParams.get('room').toUpperCase();
  }

  const savedName = localStorage.getItem('cine_pompeia_name');
  if (savedName) userNameInput.value = savedName;

  async function loadActiveRooms() {
    try {
      const res = await fetch('/api/rooms');
      if (!res.ok) return;
      const rooms = await res.json();
      if (Array.isArray(rooms) && rooms.length > 0) {
        activeRoomsSection.classList.remove('hidden');
        activeRoomsList.innerHTML = rooms
          .map(
            (r) => `
          <div class="active-room-item" data-room="${r.id}">
            <div>
              <strong>${r.hasPassword ? '🔒 ' : '🎟️ '}${r.id}</strong>
              <span style="color: var(--text-muted); margin-left: 6px;">• ${escapeHtml(r.currentMovie)}</span>
            </div>
            <span class="seat-count-badge">${r.participantCount}/${r.maxSeats} poltronas</span>
          </div>
        `
          )
          .join('');

        activeRoomsList.querySelectorAll('.active-room-item').forEach((el) => {
          el.addEventListener('click', () => {
            roomIdInput.value = el.dataset.room;
            userNameInput.focus();
          });
        });
      }
    } catch (_) {}
  }

  // Carregamento sob demanda do catálogo (disparado apenas ao entrar em /filmes ou convite ?room=)
  // Evita pré-carregamento pesado na tela inicial do Portal (/).

  avatarPicker.querySelectorAll('.avatar-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      avatarPicker.querySelectorAll('.avatar-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedAvatar = btn.dataset.avatar;
    });
  });

  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    lobbyError.classList.add('hidden');

    const userName = userNameInput.value.trim();
    const roomId = (roomIdInput.value.trim() || 'SALA-POMPEIA').toUpperCase();
    const password = roomPasswordInput.value;

    if (!userName) return;
    localStorage.setItem('cine_pompeia_name', userName);

    // Se Socket.io estiver conectado (Node.js local/VPS), tenta via Socket.io com fallback automático de 1s
    if (socket && socket.connected && !useServerlessP2P) {
      let handled = false;
      const fallbackTimer = setTimeout(() => {
        if (!handled) {
          handled = true;
          startServerlessP2PRoom(roomId, userName, selectedAvatar);
        }
      }, 1000);

      socket.emit(
        'join_room',
        { roomId, roomName: roomId, password, userName, avatar: selectedAvatar },
        (response) => {
          if (handled) return;
          handled = true;
          clearTimeout(fallbackTimer);

          if (response && response.error) {
            lobbyError.textContent = response.error;
            lobbyError.classList.remove('hidden');
            return;
          }
          if (response && response.success) {
            mySocketId = response.mySocketId;
            lobbyModal.classList.add('hidden');
            const newUrl = `${window.location.pathname}?room=${encodeURIComponent(response.room.id)}`;
            window.history.replaceState({}, '', newUrl);
            applyRoomState(response.room);
          } else {
            startServerlessP2PRoom(roomId, userName, selectedAvatar);
          }
        }
      );
    } else {
      // Na Vercel / GitHub Pages / Netlify, entra instantaneamente usando o motor WebRTC P2P!
      startServerlessP2PRoom(roomId, userName, selectedAvatar);
    }
  });

  function renderAuditoriumSeats(seats, hostSocketId) {
    const createSeatHtml = (seatData, index) => {
      const label = index < 6 ? `A${index + 1}` : `B${index - 5}`;
      const isOccupied = Boolean(seatData);
      const isMine = isOccupied && seatData.socketId === mySocketId;
      const isHost = isOccupied && seatData.socketId === hostSocketId;

      let stateClass = '';
      if (isMine) stateClass = 'mine';
      else if (isOccupied) stateClass = 'occupied';

      return `
        <button type="button" class="cinema-seat ${stateClass}" data-seat-index="${index}" aria-label="${
        isOccupied
          ? `Poltrona ${label}: ocupada por ${escapeHtml(seatData.name)}${isHost ? ' (Anfitrião)' : ''}`
          : `Sentar na Poltrona ${label}`
      }" title="${
        isOccupied
          ? `Poltrona ${label}: ${seatData.name}${isHost ? ' (Anfitrião)' : ''}`
          : `Sentar na Poltrona ${label}`
      }">
          <span class="seat-number-tag">${label}</span>
          ${isHost ? '<span class="seat-crown-tag" title="Anfitrião da Sala">👑</span>' : ''}
          ${
            isOccupied
              ? `
                <div class="seat-avatar">${seatData.avatar || '🍿'}</div>
                <div class="seat-user-name">${escapeHtml(seatData.name)}</div>
              `
              : `
                <div class="seat-avatar" style="opacity:0.25;">💺</div>
                <div class="seat-empty-label">Livre</div>
              `
          }
        </button>
      `;
    };

    seatRowA.innerHTML = seats.slice(0, 6).map((s, idx) => createSeatHtml(s, idx)).join('');
    seatRowB.innerHTML = seats.slice(6, 12).map((s, idx) => createSeatHtml(s, idx + 6)).join('');

    document.querySelectorAll('.cinema-seat').forEach((seatEl) => {
      seatEl.addEventListener('click', () => {
        const idx = Number(seatEl.dataset.seatIndex);
        const occupant = roomState && roomState.seats[idx];

        if (!occupant) {
          sendRoomAction('select_seat', { seatIndex: idx });
        } else if (
          occupant.socketId !== mySocketId &&
          roomState &&
          roomState.hostSocketId === mySocketId
        ) {
          if (confirm(`Deseja passar a coroa de Anfitrião (👑) para ${occupant.name}?`)) {
            sendRoomAction('transfer_host', { targetSocketId: occupant.socketId });
          }
        }
      });
    });
  }

  function iCanControl() {
    if (!roomState) return true;
    return roomState.hostSocketId === mySocketId || roomState.freeControl;
  }

  function applyRoomState(state) {
    roomState = state;

    roomNameDisplay.textContent = state.id;
    seatCountBadge.textContent = `${state.participantCount}/${state.maxSeats} poltronas`;
    onlineFriendsCount.textContent = `${state.participantCount} na sala`;

    navMovieShort.textContent = state.media.title;
    const fallbackRoomPoster = 'https://placehold.co/500x750/14141f/e50914?text=Cine+Pompeia';
    currentMoviePoster.onerror = () => {
      currentMoviePoster.onerror = null;
      currentMoviePoster.src = fallbackRoomPoster;
    };
    currentMoviePoster.src = state.media.poster || fallbackRoomPoster;
    currentMovieIds.textContent = `☁️ ${state.media.category || 'GOOGLE DRIVE HD'}`;
    currentMovieHeading.textContent = state.media.title;
    currentMovieOverview.textContent = state.media.overview || '';

    if (state.lightsOff) {
      lightsOverlay.classList.remove('hidden');
      toggleLightsBtn.textContent = '💡 Acender Luzes';
    } else {
      lightsOverlay.classList.add('hidden');
      toggleLightsBtn.textContent = '💡 Luzes';
    }

    toggleControlModeBtn.textContent = state.freeControl ? '🎮 Controle Livre' : '👑 Só Anfitrião';

    renderAuditoriumSeats(state.seats, state.hostSocketId);
    updatePlayerMedia(state.media, state.playback);

    if (chatMessages.children.length === 0 && Array.isArray(state.chatHistory) && state.chatHistory.length > 0) {
      const frag = document.createDocumentFragment();
      state.chatHistory.slice(-150).forEach((msg) => {
        frag.appendChild(createChatMessageNode(msg));
      });
      chatMessages.appendChild(frag);
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }
  }

  function formatSeconds(sec) {
    const total = Math.max(0, Math.floor(sec || 0));
    const hrs = Math.floor(total / 3600);
    const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const secs = String(total % 60).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mins}:${secs}` : `${mins}:${secs}`;
  }

  if (sessionClockInterval) clearInterval(sessionClockInterval);
  sessionClockInterval = setInterval(() => {
    const current = nativeVideo.currentTime || 0;
    syncTimerDisplay.textContent = `⏱️ Tempo do Filme: ${formatSeconds(current)}`;
  }, 500);

  setInterval(() => {
    if (roomState && roomState.hostSocketId === mySocketId && !nativeVideo.paused) {
      if (!useServerlessP2P && socket && socket.connected) {
        socket.emit('host_time_heartbeat', {
          currentTime: nativeVideo.currentTime,
          status: nativeVideo.paused ? 'paused' : 'playing'
        });
      } else if (isP2PHost) {
        broadcastFromP2PHost('playback_heartbeat', {
          currentTime: nativeVideo.currentTime,
          status: nativeVideo.paused ? 'paused' : 'playing',
          playbackRate: nativeVideo.playbackRate,
          serverTimestamp: Date.now()
        });
      }
    }
  }, 2000);

  if (socket) {
    socket.on('room_state', (state) => handleIncomingRoomEvent('room_state', state));
    socket.on('media_changed', (data) => handleIncomingRoomEvent('media_changed', data));
    socket.on('playback_sync', (data) => handleIncomingRoomEvent('playback_sync', data));
    socket.on('playback_heartbeat', (data) => handleIncomingRoomEvent('playback_heartbeat', data));
    socket.on('clapperboard_countdown', (data) => handleIncomingRoomEvent('clapperboard_countdown', data));
    socket.on('chat_message', (msg) => handleIncomingRoomEvent('chat_message', msg));
    socket.on('seat_reaction', (data) => handleIncomingRoomEvent('seat_reaction', data));
    socket.on('catalog_synced', (data) => handleIncomingRoomEvent('catalog_synced', data));
  }

  function playBeep(freq = 660, duration = 0.14) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.value = 0.12;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (_) {}
  }

  function runClapperboardVisual({ targetTime, actorName }) {
    switchMainView('cinema');
    clapperOverlay.classList.remove('hidden');
    clapperSub.textContent = `${actorName} acionou a Claquete! Iniciando juntos em...`;
    let count = 3;
    clapperCount.textContent = '3';
    playBeep(520, 0.15);

    const timer = setInterval(() => {
      count -= 1;
      if (count > 0) {
        clapperCount.textContent = String(count);
        playBeep(520, 0.15);
      } else if (count === 0) {
        clapperCount.textContent = '🎬 PLAY!';
        playBeep(880, 0.35);
        if (roomState) {
          roomState.playback = {
            status: 'playing',
            currentTime: targetTime || 0,
            playbackRate: 1,
            serverTimestamp: Date.now()
          };
          applyPlaybackToNativeVideo(roomState.playback);
        }
      } else {
        clearInterval(timer);
        clapperOverlay.classList.add('hidden');
      }
    }, 1000);
  }

  copyInviteBtn.addEventListener('click', () => {
    const host = (window.location.hostname || '').toLowerCase();
    const publicOrigin =
      host.endsWith('.vercel.app') && host !== 'cine-pomp.vercel.app' && host !== 'pompeia2gether.vercel.app'
        ? host.startsWith('pompeia2gether-')
          ? 'https://pompeia2gether.vercel.app'
          : 'https://cine-pomp.vercel.app'
        : window.location.origin;
    const inviteUrl = `${publicOrigin}${window.location.pathname}?room=${encodeURIComponent(
      roomState ? roomState.id : roomIdInput.value
    )}`;
    navigator.clipboard.writeText(inviteUrl).then(() => {
      const prev = copyInviteBtn.textContent;
      copyInviteBtn.textContent = '✅ Link Copiado!';
      setTimeout(() => {
        copyInviteBtn.textContent = prev;
      }, 2000);
    });
  });

  toggleLightsBtn.addEventListener('click', () => {
    if (roomState && roomState.hostSocketId === mySocketId) {
      sendRoomAction('toggle_room_setting', { setting: 'lights' });
    } else {
      lightsOverlay.classList.toggle('hidden');
    }
  });

  toggleControlModeBtn.addEventListener('click', () => {
    if (!roomState || roomState.hostSocketId !== mySocketId) {
      alert('Apenas o Anfitrião (👑) pode alterar o modo de controle da sala.');
      return;
    }
    sendRoomAction('toggle_room_setting', { setting: 'freeControl' });
  });

  clapperSyncBtn.addEventListener('click', () => {
    if (!iCanControl()) {
      alert('Peça ao Anfitrião (👑) para disparar a Claquete de Sincronia.');
      return;
    }
    sendRoomAction('trigger_clapperboard', { targetTime: nativeVideo.currentTime || 0 });
  });

  resyncMeBtn.addEventListener('click', () => {
    if (!roomState) return;
    applyPlaybackToNativeVideo(roomState.playback);
  });

  const MAX_CHAT_DOM_MESSAGES = 150;

  function createChatMessageNode(msg) {
    const div = document.createElement('div');
    if (msg.type === 'system') {
      div.className = 'chat-msg system';
      div.textContent = msg.text;
    } else {
      div.className = 'chat-msg';
      div.innerHTML = `
        <div class="chat-msg-header">
          <div>
            <span class="chat-author">${escapeHtml(msg.avatar)} ${escapeHtml(msg.userName)}</span>
            <span class="chat-seat-pill">Poltrona ${escapeHtml(msg.seatLabel)}</span>
          </div>
          <span class="chat-time">${escapeHtml(msg.timestamp)}</span>
        </div>
        <div>${escapeHtml(msg.text)}</div>
      `;
    }
    return div;
  }

  function appendChatMessage(msg) {
    if (!chatMessages) return;
    const isNearBottom =
      chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 140;
    const div = createChatMessageNode(msg);
    chatMessages.appendChild(div);
    while (chatMessages.children.length > MAX_CHAT_DOM_MESSAGES) {
      chatMessages.removeChild(chatMessages.firstElementChild);
    }
    if (isNearBottom || msg.socketId === mySocketId) {
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    if (isChatCollapsed && msg.type !== 'system') {
      unreadChatCount += 1;
      if (chatUnreadBadge) {
        chatUnreadBadge.textContent = String(unreadChatCount);
        chatUnreadBadge.classList.remove('hidden');
      }
    }
  }

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    sendRoomAction('send_chat', { text });
    chatInput.value = '';
  });

  let lastReactionSentAt = 0;
  const recentReactionTimestamps = [];

  document.querySelectorAll('.reaction-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const now = Date.now();
      if (now - lastReactionSentAt < 320) return;
      while (recentReactionTimestamps.length > 0 && now - recentReactionTimestamps[0] > 4000) {
        recentReactionTimestamps.shift();
      }
      if (recentReactionTimestamps.length >= 6) {
        return;
      }
      lastReactionSentAt = now;
      recentReactionTimestamps.push(now);

      if (!roomState) {
        ensureDefaultCinemaSession();
      }

      btn.classList.remove('is-reacting');
      void btn.offsetWidth;
      btn.classList.add('is-reacting');
      setTimeout(() => btn.classList.remove('is-reacting'), 260);

      try {
        sendRoomAction('send_reaction', { emoji: btn.dataset.emoji || '🍿' });
      } catch (_) {}
    });
  });

  window.addEventListener('pagehide', () => {
    try {
      if (roomBroadcastChannel) roomBroadcastChannel.close();
      if (socket && socket.connected) socket.disconnect();
    } catch (_) {}
  });

  function spawnFloatingReaction({ userName, seatIndex, emoji }) {
    const el = document.createElement('div');
    el.className = 'floating-reaction';
    const col = typeof seatIndex === 'number' ? seatIndex % 6 : Math.floor(Math.random() * 6);
    const leftPercent = 10 + col * 15 + (Math.random() * 6 - 3);
    el.style.left = `${leftPercent}%`;
    el.innerHTML = `${escapeHtml(emoji)}<span>${escapeHtml(userName)}</span>`;
    screenReactionsLayer.appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  // Inicialização de rota SPA após todas as declarações do módulo estarem prontas (evita TDZ)
  if (!syncViewFromCurrentUrl()) {
    document.addEventListener('DOMContentLoaded', () => {
      syncViewFromCurrentUrl();
    });
  }
})();
