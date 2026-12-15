# Medição da renderização de blocos vetoriais e do movimento da câmera

Comparamos o desempenho antes e depois de 3 alterações em um mapa com 28 blocos vetoriais (MVT). A maior diferença ocorreu na rotação. A mediana do tempo de CPU para renderizar um quadro caiu de 7,3 ms para 4,3 ms. Em todas as operações, a mediana do intervalo entre o pedido de mudança de vista e o fim do envio dos comandos de renderização foi de cerca de 20 ms. No zoom e no deslocamento, alguns quadros tiveram esperas mais longas.

## Zoom, deslocamento e rotação

Medimos cada operação em 48 quadros por vez. O valor à esquerda na tabela é a mediana (P50) e o valor à direita é o percentil 95 (P95). Observando o P95, podemos ver quanto tempo esperar nos quadros que levam mais tempo. Realizamos 5 medições em cada etapa, mostrando a mediana para cada P50 e P95. Todas as unidades estão em milissegundos.

O tempo de CPU aqui refere-se ao tempo decorrido desde o início da renderização até o envio completo das instruções de renderização para o navegador.

| Etapa | Zoom P50 / P95 | Deslocamento P50 / P95 | Rotação P50 / P95 |
| --- | ---: | ---: | ---: |
| Antes da alteração | 5.1 / 8.0 | 4.6 / 7.4 | 7.3 / 8.4 |
| 1ª vez | 4.2 / 7.7 | 4.0 / 7.1 | 7.2 / 7.7 |
| 2ª vez | 4.2 / 7.8 | 4.0 / 7.1 | 7.2 / 8.0 |
| 3ª vez | 4.0 / 6.7 | 4.0 / 4.4 | 4.3 / 5.1 |

A tabela a seguir mostra o tempo desde o momento em que o aplicativo chama `setView` até o envio completo das instruções de renderização do mesmo quadro. Inclui o tempo de espera até que o navegador comece a renderizar, mas não inclui o tempo de processamento de entrada de mouse ou toque, nem o tempo até que a GPU termine a renderização e a imagem seja exibida na tela.

| Etapa | Zoom P50 / P95 | Deslocamento P50 / P95 | Rotação P50 / P95 |
| --- | ---: | ---: | ---: |
| Antes da alteração | 20.0 / 23.8 | 19.9 / 25.5 | 19.9 / 27.6 |
| 1ª vez | 19.9 / 28.6 | 20.0 / 41.5 | 19.8 / 26.8 |
| 2ª vez | 20.1 / 28.0 | 19.8 / 27.6 | 19.9 / 39.4 |
| 3ª vez | 20.2 / 35.7 | 20.2 / 39.9 | 20.1 / 25.2 |

## Exibição inicial dos blocos de mapa

Mensuramos o tempo desde o momento em que uma camada foi adicionada ao mapa até os três momentos seguintes.

- A cor do pixel central muda da cor da superfície terrestre.
- No intervalo de 64×64 pixels centrais, mais de 90% do contorno da imagem final coincidem.
- A renderização estabiliza e o evento `idle` é disparado.

Todos são medianos de 5 tentativas, incluindo o tempo de leitura dos pixels. O lado direito é o tempo de decodificação de 28 blocos de mapa separadamente da renderização do mapa no navegador. Para cada tentativa, calculamos o mediano de 3 tentativas excluindo a primeira, e depois o mediano de 5 tentativas.

| Etapa | Pixel central | Contorno central | `idle` | Apenas decodificação |
| --- | ---: | ---: | ---: | ---: |
| Antes da alteração | 259.2 | 511.7 | 787.6 | 96.0 |
| 1ª vez | 249.3 | 511.7 | 822.7 | 82.8 |
| 2ª vez | 274.2 | 488.1 | 773.6 | 84.4 |
| 3ª vez | 291.3 | 482.1 | 774.6 | 77.0 |

O tempo até que o contorno central se complete diminui em 29,6 milissegundos, enquanto o tempo até que o pixel central mude aumenta em 32,1 milissegundos. Os resultados variam dependendo do momento medido durante o carregamento inicial.

## Resultados ao alterar a ordem de medição

Com A como o estado antes da alteração e B como a terceira execução, iniciamos o navegador na sequência A·B·B·A·B·A·A·B, medindo três vezes por inicialização. A tabela apresenta as medianas de 12 execuções para o estado antes da alteração e para a terceira execução. Agrupamos as duas inicializações consecutivas e comparamos as execuções na mesma ordem após a inicialização.

| Operação | Tempo de CPU P50 (antes da alteração → terceira execução) | Tempo de CPU P95 | P50 incluindo tempo de espera | P95 incluindo tempo de espera |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 5.0 → 4.2 | 8.20 → 6.75 | 20.10 → 20.00 | 34.85 → 36.05 |
| Deslocamento | 4.7 → 4.0 | 7.45 → 4.45 | 20.05 → 19.90 | 37.35 → 40.45 |
| Rotação | 7.5 → 4.3 | 8.40 → 4.90 | 19.90 → 19.95 | 41.10 → 40.75 |

Em todas as operações, o P50 e o P95 do tempo de CPU diminuíram em todos os 12 conjuntos. O P95, incluindo o tempo de espera, apresentou variações significativas entre as tentativas, sendo reduzido em 4 dos 12 conjuntos para o deslocamento. A redução no tempo de CPU não implica necessariamente uma redução direta no tempo de espera da operação.

O pixel central passou de 258,35 milissegundos para 254,15 milissegundos, o contorno central de 513,3 milissegundos para 506,9 milissegundos e o `idle` de 789,7 milissegundos para 785,5 milissegundos. Tanto o pixel central quanto o contorno apresentaram redução em 6 dos 12 conjuntos. As melhorias na visualização inicial não são consistentes. A decodificação isolada reduziu de 103,55 milissegundos para 91,75 milissegundos.

## O que foi verificado em cada rodada e as alterações realizadas

### Primeira etapa — calcular em lote a posição e a orientação dos nomes das ruas

Ao variar repetidamente a orientação de 0,1° a 1,6° e medir o tempo por tarefa, a disposição dos rótulos levou 5,2 ms por quadro. Para determinar a orientação dos nomes das estradas, o número de chamadas individuais de JavaScript para WebAssembly foi de 1.957 na mediana. A seleção das formas a exibir levou em média 0,39 ms, e a seleção dos blocos de mapa solicitados levou em média 0,24 ms.

Também consideramos a revisão da seleção de formas e blocos de mapa, e inicialmente calculamos a orientação dos nomes das ruas junto com a posição dos rótulos. As chamadas individuais caíram para 0, e a disposição dos rótulos foi reduzida para 1,6 milissegundos. As medições por tarefa incluem o tempo necessário para registrar as chamadas. Nas tabelas por operação, este registro está desativado.

### Segunda etapa — reduzir as alocações de memória ao ler os blocos

Ao analisar o processamento de CPU durante a decodificação no Node.js, a criação do `BinaryReader` para leitura ocupava 17.93% da amostra, a extração de sequências de bytes 7.17% e a enumeração de campos 6.18%. Portanto, lemos uma camada com um único `BinaryReader` e eliminamos o processamento de extração de sequências de bytes para cada feição ou lista de coordenadas. Ao ler cada campo, verificamos o fim dos dados e tratamos os dados truncados como erros, conforme o comportamento anterior.

Medindo 28 blocos de mapa 45 vezes no Node.js, a mediana diminuiu de 70.35 milissegundos para 52.60 milissegundos. A decodificação no navegador passou de 82.8 milissegundos na primeira vez para 84.4 milissegundos na segunda vez, e não é possível concluir que o navegador ficou mais rápido apenas com essa alteração.

### Terceira etapa — reduzir a ordenação de rótulos e o processamento das coordenadas das vias

Ao ampliar a amplitude de rotação para investigar, verificamos que, a cada quadro, aproximadamente 7.586 rótulos eram reordenados em média. O tempo gasto na reordenação foi de cerca de 1,43 milissegundos, enquanto a cópia de posições e orientações levou aproximadamente 0,5 milissegundos. Separamos os rótulos por bloco de mapa com base na prioridade e reutilizamos coordenadas e vetores que indicam a direção perpendicular à superfície do globo terrestre, mesmo quando a ordem dos blocos muda. Rótulos com a mesma prioridade mantêm a ordem tradicional. A memória é consumida para armazenar os dados reutilizados.

Neste ponto, a mediana do tempo de CPU para rotação diminuiu de 7,2 milissegundos para 4,4 milissegundos. Havia outra carga restante na inicialização, pois havia 9.996 listas de coordenadas preparadas para colocar os nomes das estradas em posições fixas. Fizemos para criar apenas na primeira vez que é usado o ajuste para posicionar os nomes de acordo com as estradas na tela (`placement: 'visible'`). Na primeira renderização ao alternar para esta configuração, o tempo para criar as listas de coordenadas é gasto.

## Condições de medição e método de reprodução

O ambiente de medição é Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti. A tela tem 800×600 pixels, os prédios são renderizados em plano, e o relevo e o antialiasing estão desativados. Para evitar a influência da rede, todos os blocos de mapa usam os mesmos dados de registro `tokyo-bay.mvt`. A distribuição real das ruas e nomes de lugares difere da cidade real.

A altitude inicial é de 4.200 metros e a inclinação é de 25 graus. O zoom altera a altitude em ±10%, o deslocamento altera a longitude em ±0.002 graus e a rotação altera a orientação em ±12 graus. A interpolação da perspectiva está desligada e aguarda-se a renderização a cada quadro. Para cada operação, os primeiros 16 quadros são excluídos e os próximos 48 quadros são agregados.

A comparação foi feita com 49 tentativas, incluindo as 5 medidas realizadas no meio da terceira tentativa. As imagens quando o mapa está estacionário são todas idênticas. O mediano do número de candidatos de rótulos quando girado em pequena escala é de 2.132 itens e o mediano do número de renderizações é de 58 itens, sendo o mesmo em todas as tentativas.

Utilizamos Node.js 24.15.0 e um Chromium capaz de exibir interfaces. No diretório raiz da árvore de trabalho com os pacotes de dependência instalados, execute o seguinte comando.

```sh
MVT_TRIALS=5 MVT_RUN=sample node globe-map/tests/manual/measure-mvt.ts fixture city globe-map
```

O [programa de medição](../../globe-map/tests/manual/measure-mvt.ts) opera o navegador via Playwright MCP, salvando `trials.json` e capturas estáticas de cada execução em `artifacts/mvt-perf/<commit-id>-city-fixture-sample/`. Ao especificar o diretório `globe-map` da árvore de trabalho a ser comparada como último argumento, o mesmo programa pode medir outro commit.

| Etapa | Ramificação | Código alvo da medição |
| --- | --- | --- |
| Antes da alteração | `main` | `61455c9` |
| 1ª vez | `feature/render-performance-1` | `6f3e1df` |
| 2ª vez | `feature/render-performance-2` | `4ad6515` |
| 3ª vez | `feature/render-performance-3` | `f667c52` |
