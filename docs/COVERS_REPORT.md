# Relatório de busca automática de capas

Base `4abf865` da main. Os testes contra o catálogo oficial foram somente leitura.

A primeira consulta real encontrou 12 de 19 fichas com retrato de pelo menos 400 px. Após incluir CDNs identificados no diagnóstico, a segunda consulta encontrou 14 de 19, com DuckDuckGo como origem dos 14 acertos. Foram usados os nove exemplos da tarefa e mais dez fichas retornadas pelo catálogo. A terceira consulta encontrou 15 de 19, também pela DuckDuckGo. As falhas incluíram origens fora da lista permitida, imagens de 322 px e ausência de resultados utilizáveis. O resultado permanece abaixo da meta até nova aferição.

O Worker local validou o armazenamento SQLite com uma imagem encontrada pelo agente local. A fila do Worker encontrou bloqueio técnico nas consultas do ambiente de teste. Os testes automatizados cobrem seis formatos de resposta dos provedores, três formatos binários, bloqueio de endereço privado, circuito, backoff e preservação de capa durante edição concorrente.

A rodada de reparo em produção ainda não ocorreu. O relatório após publicação deve indicar contagens antes/depois e falhas por fonte. A aceitação com Vercel e Cloudflare isolados permanece obrigatória antes do merge.
