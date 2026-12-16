# Regularidade dos intervalos entre quadros e resposta aos comandos durante o carregamento de blocos vetoriais

No mapa de uma área urbana, o tempo de interrupção mais longo da atualização da tela durante o deslocamento foi reduzido de 80 milissegundos para 40 milissegundos, com a mediana de 9 tentativas. A redução foi de 80 milissegundos para 40 milissegundos no zoom para fora e de 120 milissegundos para 40 milissegundos na rotação. O tempo até que todos os blocos aparecessem após a rotação também diminuiu em cerca de 100 milissegundos.

Por outro lado, o momento em que novos blocos se tornam visíveis em qualquer operação atrasou em cerca de 20 milissegundos. Nenhuma melhoria consistente foi observada na resposta ao realizar um deslocamento novamente durante o carregamento.

## Mapas e operações comparados

[As três melhorias anteriores](mvt-rendering-performance.md) corrigiram o problema em que a detalhamento dos edifícios variava nas laterais de um mapa inclinado. Desta vez, comparamos a versão corrigida `dab4c17` com a `531a00c` de `feature/mvt-frame-pacing`. O processamento para alinhar o detalhamento nas laterais está presente em ambas.

No ambiente Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti, com resolução de 800×600 pixels, desativando relevo e antialiasing, e exibindo edifícios em plano. O cache HTTP do navegador foi desativado, e blocos vetoriais reais (MVT) foram obtidos via HTTP de um servidor na rede local.

Em cada teste, abrimos um novo mapa e esperamos o evento `idle`, que indica que o carregamento e a renderização se estabilizaram no ponto inicial. A vista começa em 136,8815° L e 35,167° N, a 4.200 m de altitude, com inclinação de 25° e orientação de 0°. Para reduzir o zoom, elevamos a câmera a 16.800 m. Para deslocar o mapa, alteramos a longitude em 0,08° para leste. Para girar, ajustamos a orientação para 90°.

- Para as operações normais, a interpolação da vista é de 180 milissegundos e o fade dos blocos é de 300 milissegundos, medindo cada uma das 9 tentativas.
- Para as operações adicionais, a interpolação é desativada e 90% da quantidade de deslocamento é instruída primeiro. Quando a vista muda e a primeira renderização confirma o carregamento de novos blocos de mapa em andamento, 10% restantes são instruídos. Cada uma das 6 tentativas.
- O número de novos blocos de mapa efetivamente exibidos no destino do deslocamento foi de 30 ao zoom out, 14 ao deslocamento e 10 à rotação, tanto antes quanto após a modificação. Nas operações normais, foi possível obter o tempo de exibição de cada quadro em todas as 54 tentativas.

## Até que o mapa do destino se torne visível

A unidade da tabela é milissegundos. A exibição inicial é medida até o estado `idle` do ponto de início, e as operações adicionais são medidas desde a segunda instrução até que a perspectiva desejada se torne visível. O início do movimento, a chegada da perspectiva e o primeiro bloco novo representam o tempo desde cada mudança até que ela seja visível pela primeira vez na tela, a partir de instruções normais.

«Todos os blocos» mede o tempo até que todas as imagens da vista final apareçam no destino. Durante a transição, contam as imagens com opacidade acima de 0. «Exibição concluída» mede o tempo até que apareça o quadro que emite `idle` após o fim das transições e da preparação dos rótulos. O maior intervalo é a diferença máxima entre os instantes de exibição de dois quadros consecutivos em cada teste.

### Mediana

| Operação | Condições | Visualização inicial | Início do movimento | Chegada ao destino | Primeiro bloco novo | Todos os blocos | Exibição concluída | Maior intervalo | Ação adicional |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | Antes da alteração | 1534.0 | 58.8 | 299.3 | 178.8 | 618.8 | 859.1 | 80.0 | 34.0 |
| Redução do zoom | Após a alteração | 1270.2 | 58.7 | 238.7 | 198.8 | 618.6 | 898.6 | 40.0 | 41.5 |
| Deslocamento | Antes da alteração | 1467.6 | 39.1 | 278.7 | 199.0 | 518.7 | 778.7 | 80.0 | 30.5 |
| Deslocamento | Após a alteração | 1278.2 | 38.9 | 238.8 | 219.0 | 498.7 | 778.7 | 40.0 | 50.6 |
| Rotação | Antes da alteração | 1433.3 | 39.0 | 299.0 | 198.7 | 598.7 | 819.0 | 120.0 | 34.3 |
| Rotação | Após a alteração | 1261.7 | 38.7 | 238.5 | 219.2 | 498.5 | 778.6 | 40.0 | 36.2 |

Os objetivos provisórios para o deslocamento foram atendidos: o início do movimento e o intervalo máximo ficaram dentro de 50 milissegundos, todos os blocos de mapa dentro de 700 milissegundos e a conclusão da exibição dentro de 1.000 milissegundos. A operação adicional ultrapassou o objetivo de 50 milissegundos em 0,6 milissegundos. Comparado ao momento em que as melhorias da vez anterior começaram [a partir do ponto anterior](mvt-rendering-performance.md), o intervalo máximo do deslocamento reduziu de 200 milissegundos para 40 milissegundos e o tempo de conclusão da exibição diminuiu de 1.399,4 milissegundos para 778,7 milissegundos.

### Resultados das tentativas lentas

O 95º percentil (P95) de cada indicador. Os valores são ordenados do menor para o maior e a posição é determinada arredondando para cima 95% do número de tentativas. Desta vez, com 9 tentativas para cada operação normal e 6 tentativas para cada operação adicional, ambos os casos resultam no mesmo valor máximo.

| Operação | Condições | Início do movimento | Chegada ao destino | Primeiro bloco novo | Todos os blocos | Exibição concluída | Maior intervalo | Ação adicional |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | Antes da alteração | 59.3 | 339.2 | 218.5 | 638.8 | 898.5 | 80.0 | 38.2 |
| Redução do zoom | Após a alteração | 59.2 | 259.2 | 238.7 | 738.7 | 1018.7 | 40.0 | 43.5 |
| Deslocamento | Antes da alteração | 59.0 | 318.6 | 218.6 | 578.8 | 819.1 | 80.0 | 41.1 |
| Deslocamento | Após a alteração | 58.7 | 278.7 | 258.7 | 619.0 | 899.0 | 40.0 | 53.0 |
| Rotação | Antes da alteração | 59.0 | 399.0 | 279.0 | 639.0 | 859.0 | 160.0 | 64.4 |
| Rotação | Após a alteração | 39.2 | 239.2 | 278.8 | 539.2 | 819.2 | 40.0 | 56.4 |

Embora a mediana do tempo até que todos os blocos de mapa se encaixem ao fazer zoom out seja quase a mesma, o tempo de exibição completa atrasou 39,5 milissegundos na mediana e 120,2 milissegundos no máximo. O deslocamento também teve um aumento de 79,9 milissegundos no valor máximo de exibição completa.

Continuando com as medições após a alteração, foram realizadas 3 tentativas normais de operação com a mesma `18f2482` do mapa antes da alteração. Os intervalos máximos foram de 80 milissegundos para zoom out, 60 milissegundos para deslocamento e 120 milissegundos para rotação. Todos são medianas.

## Processamento quando a atualização da tela é interrompida

### Renderização de blocos e atualização da tela

[Programa de medição](../../globe-map/tests/manual/mvt-transition.ts) agora também registra o intervalo de envio de comandos de renderização de 2 quadros com o maior intervalo de exibição. Subtraindo o intervalo de envio do intervalo de exibição, é possível determinar quanto o tempo de espera até que a tela seja atualizada após o envio aumentou em comparação com o quadro anterior. Em tentativas com horários de exibição ausentes, essa diferença não é somada.

Ao registrar separadamente o deslocamento anterior com mais detalhes, constatou-se que, mesmo com um intervalo de envio de 26,8 milissegundos, a atualização da tela atrasou 80 milissegundos. Nesse intervalo, o processamento do Web Worker responsável por desenhar os blocos de mapa ocupou cerca de 43 milissegundos do thread de GPU do navegador. Na rotação, o tempo máximo foi de aproximadamente 63 milissegundos. Ao remover as linhas de contorno dos edifícios em um ambiente de diagnóstico, a soma do tempo utilizado pelo thread de GPU para o processamento do Worker durante a rotação caiu de 351 milissegundos para 175 milissegundos. Mapas normais mantêm as linhas de contorno dos edifícios.

Portanto, quando o [limite do Worker](sources-and-layers.md) é de 3 ou mais, especificamos configurações de leitura reversa no Canvas usado para desenhar os blocos de mapa. O [willReadFrequently padrão do HTML](https://html.spec.whatwg.org/multipage/canvas.html) é uma instrução que sugere otimização ao navegador, mas a técnica de renderização real é escolhida pelo navegador. Após a alteração, registramos detalhadamente cada operação duas vezes, neste ambiente, o processamento de desenho do Worker não apareceu no mesmo thread de GPU.

Nesta prototipagem usando esta configuração com o número de Workers fixado em 2, o deslocamento mais longo teve uma mediana de 40 milissegundos, enquanto o tempo para carregar todos os blocos de mapa foi de 718,7 milissegundos. Portanto, definimos o limite máximo em 4 para 8 ou mais processadores lógicos relatados pelo navegador, e em 2 para outros casos. O limite de 8 foi escolhido para deixar margem para entrada e atualização da tela mesmo ao renderizar 4 quadros simultaneamente. A validade das fronteiras não foi verificada em CPUs diferentes.

A mediana do tempo acumulado das chamadas para transferir imagens ao WebGL passou de 0,4 para 46,0 ms ao reduzir o zoom, de 0,4 para 18,1 ms ao deslocar o mapa e de 0,1 para 10,9 ms ao girar. Ainda precisamos reduzir o custo da transferência e o tempo até receber a primeira imagem nova.

A mediana do volume recebido do servidor permaneceu igual antes e depois das alterações: 4,31 MB ao deslocar e 4,47 MB ao girar. A redução do zoom reduziu de 4,12 MB para 3,97 MB, e a mediana do número de casos com processamento interrompido caiu de 3 para 2. O número de blocos de mapa pai nunca utilizados após a conclusão é de mediana 0 para qualquer operação.

### Tempo e memória para desenhar as mesmas 6 camadas

Foram realizadas 10 medições simultâneas solicitando os mesmos 6 blocos de mapa de uma área urbana, até que as informações necessárias para a imagem e a seleção de feições estivessem disponíveis. A tabela apresenta o valor mediano da primeira medição e das 9 medições subsequentes. A memória foi monitorada no `/proc` do Linux a cada 80 milissegundos no processo de renderização, selecionando-se o processo com o maior valor máximo de memória anônima residente (RssAnon). 1 MiB equivale a 1.048.576 bytes.

| Limite do Worker | Inicial (milissegundos) | Após o início (milissegundos) | Máximo de memória residente (MiB) | Máximo de memória anônima (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 370.9 | 173.8 | 582.2 | 432.8 |
| 3 | 379.2 | 190.9 | 760.7 | 640.7 |
| 4 | 394.5 | 189.9 | 728.6 | 620.2 |

Com apenas 6 blocos, 2 Workers foram mais rápidos. Com 4, o pico de memória residente aumentou 146,4 MiB. Medimos um processo por configuração, incluindo o trabalho do navegador e excluindo a memória de GPU de outro processo. No mapa real, usar 4 Workers facilitou a atualização da tela durante a renderização dos novos blocos.

### Posicionamento de rótulos e imagens de texto

Durante o deslocamento, reutiliza-se candidatos de nomes de locais e estações filtrados por bloco de mapa, ao parar a vista, avalia-se todos os candidatos. Se a orientação após rotação e a altura do texto, juntamente com as margens, indicarem sobreposição com outro nome, a medição da largura do texto é omitida. Em exemplos com registro detalhado de rotação, foi possível reduzir o número de medições de largura de texto de 2.697 para 1.489, mantendo 605 dos 15.016 candidatos dentro da tela.

Quando são necessárias muitas imagens de texto após o deslocamento, utiliza-se imediatamente as imagens disponíveis e cria-se, no máximo, 32 novas imagens por quadro. Quando a vista ou o bloco de mapa muda, o trabalho pendente na posição antiga é descartado. O estado `idle` não é notificado até que a última imagem esteja completa.

Também tentamos esperar apenas o primeiro quadro estático durante o carregamento. Não adotamos essa abordagem porque a mediana de deslocamento adicional aumentou para 58,6 milissegundos e o arrasto contínuo chegou a 71,4 milissegundos.

## Entrada contínua e remensuração

Foram enviadas 40 entradas para o Chrome aberto com Playwright MCP, a cada 12 milissegundos. O zoom é feito com a roda, o deslocamento com arrasto e a rotação com o botão Shift pressionado enquanto se arrasta. Após 28 avanços, foram feitos 12 movimentos na direção oposta.

A coluna de entrada da tabela é o tempo entre o momento em que os eventos foram recebidos em cada um dos 3 ensaios e a exibição. Como o navegador agrupa múltiplas entradas, o número de eventos recebidos difere entre os ensaios. O retorno e a pequena rotação são a mediana da operação de voltar ao ponto original e da operação de alterar a orientação em apenas 0.05 graus a partir daí. Não houve novas solicitações durante a pequena rotação. A unidade é milissegundos.

| Operação | Condições | Mediana da entrada | P95 da entrada | Valor máximo da entrada | Retorno | Pequena rotação |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Antes da alteração | 75.3 | 113.2 | 143.2 | 117.5 | 90.4 |
| Zoom | Após a alteração | 74.3 | 114.3 | 132.2 | 127.7 | 89.1 |
| Deslocamento | Antes da alteração | 48.3 | 76.2 | 93.3 | 106.9 | 88.9 |
| Deslocamento | Após a alteração | 52.3 | 88.2 | 100.2 | 87.3 | 67.1 |
| Rotação | Antes da alteração | 84.3 | 137.2 | 149.2 | 98.7 | 69.9 |
| Rotação | Após a alteração | 48.2 | 71.2 | 96.2 | 76.7 | 57.9 |

Antes da alteração, depois da alteração, depois da alteração, antes da alteração: foram realizadas 6 ensaios de operações adicionais para cada condição e 4 ensaios de entradas consecutivas. A tabela a seguir mostra apenas a mediana das recontagens.

| Operação | Ação adicional, antes | Ação adicional, depois | Antes da entrada contínua | Depois da entrada contínua |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 36.4 | 41.1 | 97.8 | 74.2 |
| Deslocamento | 34.0 | 36.7 | 67.2 | 66.3 |
| Rotação | 30.0 | 37.5 | 87.3 | 67.3 |

A entrada contínua de rotação foi refletida mais rapidamente em ambas as comparações. O deslocamento adicional foi medido novamente e ficou abaixo de 50 milissegundos, mas não pode ser afirmado que ficou mais rápido que antes. A diferença na arrastagem contínua foi invertida pela comparação.

## Verificação de vídeo e seleção de feições

Gravei três operações separadamente da medição de tempo. Os quadros intermediários consistem em 9 zoom out, 9 deslocamentos e 8 rotações. Não foram detectadas exposições da superfície ou reaparecimentos da tela inicial. Ao deslocar muito, a área que usa o mapa mais grosseiro disponível até que novas imagens chegam aparece temporariamente quase monocromática.

Verificamos os edifícios tanto no canto inferior esquerdo (lado de Kiyosu) quanto no canto inferior direito (lado de Yada e Kachigawa) após o zoom out. A gravação após a conclusão da exibição foi reduzida para 80×60 pixels, e a diferença média absoluta de cada componente RGB, comparada com o estado anterior, foi de 0.85, 1.33 e 1.25, respectivamente, na faixa de 0 a 255. A gravação também sofre influência da compressão. Em outro teste de navegador, também verificamos os resultados de seleção de imagens de estrada, nomes de estrada e edifícios, comparando os casos sem Worker com os que usam dois ou quatro Workers.

## Reprodução

Executamos o [programa de medição](../../globe-map/tests/manual/measure-mvt.ts) na raiz da árvore de trabalho compilada. O destino de salvamento é `artifacts/mvt-perf/`. Separamos a medição padrão do registro detalhado.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts
MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180
MVT_TRIALS=1 MVT_DISPLAY_TRACE=1 MVT_RUN=trace node "$driver" transition city globe-map 300 180
MVT_TRIALS=10 MVT_RECORD=1 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 2 3 4
do
  MVT_TRIALS=10 MVT_WORKERS=$count MVT_RUN=tile-$count node "$driver" tile city globe-map
done
```
