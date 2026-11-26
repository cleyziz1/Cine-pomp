# Auditoria de categorias

Na base 4abf865, o Node usa “Filmes do Google Drive” nas reservas de metadados (~656, ~725), “Filmes no Google Drive” no agrupamento (~858) e defaultCategory Auto no sync (~1222). O Worker repete a reserva (~571, ~637), aceita a categoria de entrada na reconciliação (~1471, ~1585) e aplica rótulo substituto nas fileiras (~2148).

A SPA estável agrupa por category e também injeta rótulo de Drive quando o campo está vazio (public/app.js ~2306). A interface deve consumir as fileiras da API para manter o agrupamento único.
