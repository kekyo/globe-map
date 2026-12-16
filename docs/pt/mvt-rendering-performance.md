# Tempo de resposta e de exibição durante o carregamento de novos blocos vetoriais

Ao deslocar o mapa de uma área urbana para leste, o tempo até que o primeiro movimento seja visível diminuiu de 79 ms para 39 ms, e o tempo até que o mapa do destino esteja completo diminuiu de 1.399 ms para 779 ms. O tempo para refletir o deslocamento adicionado durante o carregamento também diminuiu de 190,4 ms para 30,5 ms. Todos são medianas neste ambiente.

Melhoramos o processamento de blocos vetoriais (MVT) em três etapas. A tabela a seguir mostra os resultados para deslocamento. A unidade é ms, a menos que especificado de outra forma.

| Indicador | No início | 1ª vez | 2ª vez | 3ª vez | Meta provisória | Resultado |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Até que o primeiro movimento seja visível | 78.9 | 78.8 | 59.0 | 39.1 | ≤ 50 | Alcançado |
| Resposta a uma nova ação durante o carregamento | 190.4 | 175.3 | 93.9 | 30.5 | ≤ 50 | Alcançado |
| Maior intervalo entre quadros | 200 | 260 | 180 | 80 | ≤ 50 | Não atingido |
| Até que todos os blocos de mapa estejam carregados | 1,179.4 | 1,059.2 | 738.4 | 518.7 | ≤ 700 | Alcançado |
| Até a conclusão da exibição | 1,399.4 | 1,279.4 | 998.8 | 778.7 | ≤ 1000 | Alcançado |

O intervalo de exibição mais longo foi determinado em cada tentativa como o tempo mais longo até a próxima atualização da tela. Comparando dois quadros em que esse intervalo ocorreu durante o terceiro deslocamento, o intervalo entre o envio de comandos de renderização foi de 22,2 milissegundos (mediana). Nesse intervalo, a decodificação e armazenamento dos blocos de mapa realizados no thread principal levaram 1,2 milissegundos, e a renderização dos blocos de mapa levou 0 milissegundos.

Por exemplo, na quarta tentativa, mesmo com um intervalo de envio de aproximadamente 24 milissegundos, o tempo de espera entre o envio e a exibição aumentou de 16 a 72 milissegundos, e o intervalo de exibição tornou-se de 80 milissegundos. A distribuição entre o processamento interno do navegador e o tempo de espera da GPU não foi verificada.

## Condições de comparação

[A investigação anterior sobre o carregamento de blocos de mapa](mvt-tile-transitions.md) foi reavaliada sob as mesmas condições. O ambiente de execução é Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti, 800×600 pixels. O relevo e o anti-aliasing estão desativados, e os edifícios são exibidos em plano. Blocos de mapa reais são obtidos via HTTP de um servidor na rede local, sem usar o cache HTTP do navegador, mas com o cache do mapa ativado.

Em cada teste, abrimos um novo mapa e esperamos o evento `idle`, que indica que o carregamento e a renderização se estabilizaram no ponto inicial. A vista começa em 136,8815° L e 35,167° N, a 4.200 m de altitude, com inclinação de 25° e orientação de 0°. Para reduzir o zoom, elevamos a câmera a 16.800 m. Para deslocar o mapa, alteramos a longitude em 0,08° para leste. Para girar, ajustamos a orientação para 90°.

- Normalmente, a interpolação da vista é de 180 milissegundos e o fade dos blocos é de 300 milissegundos, medindo cada operação em 9 tentativas.
- A operação de adição desativa a interpolação e instrui inicialmente 90% da quantidade de deslocamento. Na primeira renderização em que a perspectiva muda, solicitando novos blocos de mapa e verificando que estão sendo carregados, instrui os 10% restantes até que a perspectiva desejada seja exibida, medindo 6 tentativas para cada caso.
- O ponto de partida é o momento em que `setView` foi chamado. Utiliza-se o momento de exibição relatado pelo navegador, caso o momento não possa ser obtido, considera-se dados ausentes. As medições utilizando eventos de entrada reais são mostradas na parte posterior.

Um novo bloco de mapa é chamado assim quando não é solicitado no ponto de origem, mas usado no destino. Se todas as imagens necessárias para a visualização final a partir da perspectiva do destino forem adicionadas à renderização, é considerado "todos os blocos". Se um quadro que notifica `idle` após o término do fade e da disposição de rótulos for exibido, é considerado "visualização concluída". Durante o fade, contamos as imagens cuja opacidade ultrapassa 0.

| Etapa | Ramificação | Commit medido | Redução do tempo de conclusão do deslocamento (em relação ao anterior / em relação ao início) |
| --- | --- | --- | ---: |
| No início | `feature/mvt-tile-transitions` | `70bb06d` | — |
| 1ª vez | `feature/mvt-demand` | `77f5b4f` | 120.0 / 120.0 |
| 2ª vez | `feature/mvt-canvas` | `3fc4ac6` | 280.6 / 400.6 |
| 3ª vez | `feature/mvt-workers` | `dab4c17` | 220.1 / 620.7 |

## Resultados por operação

Na visualização inicial, medimos desde a abertura do mapa até o `idle` do ponto de origem. "Novo primeiro bloco" é o momento em que o primeiro novo bloco de mapa aparece na tela, "imagem concluída" é o momento em que a última nova imagem foi criada. Cada coluna mostra a mediana.

| Operação | Etapa | Visualização inicial | Início do movimento | Chegada ao destino | Primeiro bloco novo | Imagem concluída | Todos os blocos | Exibição concluída | Maior intervalo | Ação adicional |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | No início | 2,081.4 | 79.2 | 318.5 | 199.5 | 445.1 | 559.2 | 859.5 | 80 | 87.6 |
| | 1ª vez | 1,904.7 | 79.0 | 339.0 | 319.2 | 650.6 | 739.2 | 999.2 | 100 | 48.4 |
| | 2ª vez | 1,873.6 | 79.1 | 319.0 | 299.1 | 588.3 | 698.5 | 939.1 | 120 | 43.5 |
| | 3ª vez | 1,534.0 | 58.8 | 299.3 | 178.8 | 477.1 | 618.8 | 859.1 | 80 | 34.0 |
| Deslocamento | No início | 1,996.9 | 78.9 | 459.3 | 459.3 | 1,067.6 | 1,179.4 | 1,399.4 | 200 | 190.4 |
| | 1ª vez | 1,948.1 | 78.8 | 339.4 | 339.4 | 1,004.0 | 1,059.2 | 1,279.4 | 260 | 175.3 |
| | 2ª vez | 1,975.6 | 59.0 | 358.7 | 358.7 | 663.6 | 738.4 | 998.8 | 180 | 93.9 |
| | 3ª vez | 1,467.6 | 39.1 | 278.7 | 199.0 | 408.4 | 518.7 | 778.7 | 80 | 30.5 |
| Rotação | No início | 1,925.9 | 78.6 | 418.6 | 418.6 | 951.6 | 1,079.4 | 1,239.5 | 220 | 63.2 |
| | 1ª vez | 2,016.7 | 79.0 | 478.6 | 478.6 | 991.7 | 1,118.6 | 1,299.4 | 320 | 250.7 |
| | 2ª vez | 1,795.2 | 78.7 | 398.7 | 399.2 | 640.9 | 819.2 | 978.9 | 220 | 264.9 |
| | 3ª vez | 1,433.3 | 39.0 | 299.0 | 198.7 | 413.6 | 598.7 | 819.0 | 120 | 34.3 |

O zoom out começou a se mover e a operação de adição a ser refletida mais rapidamente. O momento em que todos os blocos de mapa se completaram foi 59,6 milissegundos mais lento do que no início, enquanto a conclusão da exibição permaneceu quase a mesma. Discutiremos posteriormente o impacto das mudanças no escopo desenhado no destino e no nível de detalhe dos edifícios.

A seguir, os indicadores mais lentos. Os valores de medição são organizados em ordem crescente, e a classificação arredondada para cima de 95% das tentativas é designada como P95. Com 6 e 9 tentativas, o P95 coincide com o valor máximo.

| Operação | Etapa | Início do movimento | Ação adicional | Maior intervalo | Todos os blocos | Exibição concluída |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | No início | 98.9 | 197.7 | 6,140 | 599.5 | 6,959.2 |
| | 1ª vez | 139.0 | 84.9 | 140 | 839.0 | 1,099.0 |
| | 2ª vez | 118.4 | 64.3 | 200 | 798.8 | 1,038.8 |
| | 3ª vez | 59.3 | 38.2 | 80 | 638.8 | 898.5 |
| Deslocamento | No início | 99.4 | 215.0 | 360 | 1,478.9 | 1,718.9 |
| | 1ª vez | 79.4 | 435.7 | 6,160 | 1,238.8 | 7,418.5 |
| | 2ª vez | 79.4 | 118.3 | 260 | 799.4 | 1,039.4 |
| | 3ª vez | 59.0 | 41.1 | 80 | 578.8 | 819.1 |
| Rotação | No início | 99.4 | 74.9 | 6,160 | 1,239.2 | 7,474.7 |
| | 1ª vez | 98.8 | 367.1 | 400 | 1,298.6 | 1,478.6 |
| | 2ª vez | 98.7 | 304.3 | 260 | 878.7 | 1,019.2 |
| | 3ª vez | 59.0 | 64.4 | 160 | 639.0 | 859.0 |

Em algumas tentativas, o horário de exibição do quadro final foi registrado cerca de 6,2 segundos após o estado `idle`. O valor permanece incluído na tabela acima. Um caso de rotação também ocorreu durante a terceira execução (`6fd2ed6`). A causa não foi identificada e não pode ser considerado resolvido na versão final.

Substituímos a ordem de execução para a 3ª vez, 2ª vez, 1ª vez e início, medindo normalmente e com adição em duas tentativas cada. O tempo de conclusão da exibição do deslocamento foi, na ordem, 809.0, 908.9, 1,318.7 e 1,248.9 milissegundos, a operação de adição foi 43.1, 53.8, 97.9 e 197.7 milissegundos. A redução na 3ª vez foi reproduzida. Às vezes, apenas a 1ª vez resulta em tempo de conclusão mais lento que o do início. No momento em que medimos o processamento na 3ª vez em ordem inversa, ainda permanecia a diferença lateral dos edifícios mencionada posteriormente. As operações normais são `cabde22` e as de adição são `2caf658`.

## Primeira etapa — gerar menos imagens que não chegam à tela

Chamamos de pai o tile mais grosseiro que contém a área de um tile, e de filho o tile que desenha essa parte com mais detalhe. O pai que nunca foi usado no destino estava atrasando o desenho do filho e as próximas operações.

Portanto, não solicitamos pais adicionais dentro da faixa onde podemos manter a exibição nas imagens locais, e reavaliamos se o pai é necessário no momento em que o filho chega. Continuamos a solicitar apenas os tiles do nível de zoom especificado e os pais para preencher espaços vazios. Após a recepção, priorizamos locais sem imagem de substituição, processando-os na ordem de proximidade ao centro da tela. Se a perspectiva mudar durante o processo, interrompemos o tratamento de qualquer vista que se tornou inútil.

| Operação | Número de novas solicitações | Número de tiles concluídos mas não utilizados | Destes, blocos pai | Tempo gasto em imagens não utilizadas | Número de interrupções |
| --- | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | 42.5 → 32 | 13 → 1 | 12 → 0 | 110.4 → 7.7 | 8.5 → 3 |
| Deslocamento | 20 → 14 | 4 → 0 | 4 → 0 | 62.0 → 0.0 | 0 → 0 |
| Rotação | 14 → 10 | 3.5 → 0 | 3.5 → 0 | 84.8 → 0.0 | 0 → 0 |

Esta tabela agrega apenas as tentativas que registraram o processamento por bloco de mapa. A esquerda da seta é a mediana de cada 2 tentativas antes da alteração, e a direita é a mediana de cada 9 tentativas após a alteração. O processamento de blocos de mapa no thread principal após a notificação de interrupção tem mediana de 0 milissegundos tanto antes quanto depois, e nenhuma redução foi verificada aqui.

Os dados recebidos com deslocamento diminuíram de 5.15 MB para 4.31 MB. Os novos blocos de mapa adicionados à renderização ao fazer zoom para fora foram 19 antes da alteração e 27 após a alteração. A oportunidade de reutilizar pais desenhados previamente no ponto de início diminuiu, tornando a conclusão da exibição de zoom para fora e rotação mais lenta. Com deslocamento, desenhar múltiplas imagens consecutivamente aumentou o intervalo de exibição mais longo de 200 milissegundos para 260 milissegundos.

## Segunda etapa — reduzir o custo de desenhar os contornos dos edifícios

Usei os mesmos 6 blocos reais da área urbana em todos os testes. No nível de zoom 14, X está entre 14424 e 14426, Y entre 6478 e 6479, totalizando 1,987,898 bytes, 14.359 feições e 4.020 candidatos de rótulos. Excluí a comunicação e a seleção de blocos das medições e comparei a mediana das 9 vezes restantes, excluindo a primeira, entre 10 execuções.

Ao medir separadamente os detalhes da renderização, o processo de agrupar contornos de edifícios ocupou 61.193 vezes em uma única medição, totalizando 295,5 milissegundos. Em contraste, o cálculo das áreas dos edifícios levou 11,4 milissegundos, o processo de desenhar linhas como estradas ocorreu 1.525 vezes em 2,1 milissegundos, e a extração de intervalos para colocar nomes de estradas foi realizada 268 vezes em 0,6 milissegundos. Como a medição dos detalhes adiciona carga ao registro, a próxima comparação omitiu o registro.

| Implementação | Tempo de execução de 6 blocos de mapa | Desses, o tempo de renderização | Aumento do heap da thread principal (MB) |
| --- | ---: | ---: | ---: |
| Ao final da primeira execução | 481.6 | 382.8 | 48.3 |
| Criar formas opcionais conforme necessário | 509.9 | 415.9 | 46.5 |
| Omitir o tratamento de duplicação de contornos cortados nas bordas dos blocos | 372.6 | 273.4 | 51.4 |
| Usar os dois acima em conjunto | 371.2 | 273.1 | 46.7 |
| Usar em conjunto, agrupando 128 contornos de cada vez | 287.5 | 184.6 | 58.1 |
| Utilize em conjunto e agrupe 32 contornos de cada vez | 226.1 | 142.3 | 46.5 |

O aumento do heap foi calculado a partir das medições de uso de memória. É a diferença entre o valor máximo observado durante o processamento e o valor inicial. Considera-se 1 MB como 1.000.000 de bytes.

Para reduzir a sobrecarga de adicionar contornos um por um em caminhos de desenho longos, adotamos um método que cria grupos de 32 contornos e depois os combina. A ordem de preenchimento por cor e desenho da borda externa é mantida. Na determinação de cliques, a forma do edifício correspondente é restaurada a partir da lista de coordenadas comum. Em testes com 400 edifícios, o número de vezes que o ponto inicial do contorno era especificado caiu de 1.600 para 802. O tempo cumulativo de desenho durante o deslocamento real também diminuiu de 615,5 milissegundos para 278,7 milissegundos.

Os outros 3 planos foram interrompidos na fase de prototipagem. A tabela abaixo apresenta medições de dois conjuntos com a ordem alterada. O tempo é o total de 6 imagens, e a memória é o mesmo aumento de heap do conjunto superior.

| Condições | Tempo necessário (direção direta/inversa) | Aumento (MB, direção direta/inversa) | Razão da decisão |
| --- | ---: | ---: | --- |
| Método de renderização adotado | 239.1 / 249.4 | 47.5 / 47.0 | Critério de comparação |
| Preservar o escopo das feições durante o decodificação | 231.0 / 209.1 | 49.5 / 49.4 | Aumenta cerca de 2 MB, e o tempo gasto no cálculo do escopo original é curto |
| Agrupar estradas que não se sobrepõem | 203.9 / 235.8 | 53.7 / 50.7 | Na experimentação com apenas estradas, o número de linhas desenhadas caiu de 1.000 para 32, mas o tempo necessário aumentou de 1,0 milissegundo para 1,1 milissegundo |
| Criar a imagem de fundo antes de preparar os nomes das estradas | 238.1 / 235.5 | 50.4 / 49.5 | Não foi possível verificar a vantagem de ter um tempo de recorte curto e exibir o fundo e os nomes das estradas separadamente |

## Terceira etapa — processar as entradas e renderizar os blocos em paralelo

### Dividir o processamento dos blocos em intervalos

No thread principal, estabelecemos um limite superior para o tempo usado no processamento dos blocos de mapa, somando todas as vistas que usam a mesma fonte. Imediatamente após a atualização da vista, o guia é de 5 milissegundos, após 80 milissegundos, o guia é de 12 milissegundos. Verificamos o tempo decorrido e a presença de interrupções para cada corte de camada e grupo de feições. Ao reiniciar, mesmo que a localização das coordenadas mude devido à expansão da memória, usamos novas referências e não exibimos imagens em processo de desenho.

Ao registrar um único deslocamento detalhadamente, a renderização foi suspensa em 69 vezes, mantendo simultaneamente no máximo 3 Canvas. O tempo total de espera foi de 1,124 milissegundos. Os tempos de espera simultânea de múltiplos blocos de mapa também foram incluídos individualmente. Ao dividir o processamento, os deslocamentos adicionais foram refletidos mais rapidamente, mas a conclusão de todas as imagens foi atrasada.

### Número de Web Workers e distribuição de tarefas

Os Web Workers podem executar processamentos em paralelo com o thread principal que atualiza a tela. As sequências de bytes recebidas são mantidas em cache e copiadas para o Worker. O que o Worker usa para renderização de fundo é a área de desenho fora da tela, `OffscreenCanvas`. O thread principal recebe imagens, sequências de coordenadas, candidatos a rótulos e números de contornos de edifícios, para seleção de feições e disposição de rótulos. As propriedades das feições são lidas conforme necessário.

A seguir, os resultados da solicitação simultânea das mesmas 6 imagens. Diferente da comparação da segunda vez, medimos o tempo até que a imagem e as informações de seleção estejam completas, passando pela fonte real. O tempo de inicialização é o valor máximo do tempo de inicialização do Worker observado na primeira solicitação. Para a primeira vez e exceto para a inicialização, são as medianas das 9 solicitações subsequentes.

| Divisão | Primeira vez | Inicialização | Após a inicialização | Processamento no Main | Transmissão e recebimento | Máximo do Heap (MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Divisão no Main | 691.2 | — | 277.2 | 238.5 | 0.0 | 138.7 |
| 1 Worker, apenas decodificação | 803.5 | 53.6 | 311.1 | 137.2 | 163.2 | 149.8 |
| 1 Worker, incluindo a renderização | 634.8 | 63.4 | 267.7 | 3.6 | 44.1 | 44.9 |
| 2 Workers, incluindo a renderização | 632.5 | 65.7 | 187.0 | 3.7 | 46.0 | 44.9 |

O processamento principal refere-se ao tempo medido para decodificação, armazenamento de coordenadas e renderização. A transmissão inclui o tempo de ida e volta desde a preparação do envio até a recepção, abrangendo o tempo de espera pela execução. Ambos são acumulados por bloco de mapa, como ocorrem em paralelo, a soma não corresponde ao tempo total necessário. Foram enviadas 6 réplicas para o Worker, totalizando 1,987,898 bytes, e retornadas 11,498,136 bytes de lista de coordenadas. Ao mover apenas a decodificação, a transferência de atributos tornou-se pesada, ao mover até a renderização, essa carga foi reduzida.

O máximo do heap é o valor máximo do heap JavaScript observado a partir do thread principal. Para investigar a carga incluindo os Workers, a execução foi repetida em ordem inversa com 4 configurações. A memória em uso foi lida a cada 80 milissegundos para cada processo de renderização do Chrome via `/proc` no Linux, selecionando-se o processo com o maior valor de memória anônima residente (RssAnon). A tabela a seguir apresenta o máximo da memória residente total desse processo (VmHWM) e o máximo do RssAnon observado. A unidade é 1 MiB, equivalente a 1.048.576 bytes.

| Divisão | Tempo de execução de 6 blocos de mapa | Máximo de memória residente (MiB) | Máximo de memória anônima (MiB) |
| --- | ---: | ---: | ---: |
| Divisão no Main | 241.9 | 397.5 | 276.5 |
| 1 Worker, apenas decodificação | 306.5 | 511.3 | 391.1 |
| 1 Worker, incluindo a renderização | 269.2 | 368.6 | 249.7 |
| 2 Workers, incluindo a renderização | 157.4 | 470.4 | 337.6 |

Ao aumentar de um para dois os Workers usados na renderização, o tempo necessário para 6 blocos de mapa diminuiu, mas o valor máximo de memória residente aumentou em aproximadamente 102 MiB. O processo inclui o processamento do lado do navegador e não inclui a memória de GPU de processos separados. Os valores medidos são para um processo por configuração, o consumo isolado apenas dos Workers não pode ser separado.

Testamos o deslocamento no mapa com as mesmas 4 configurações, antes de alterar a posição dos rótulos. Para cada uma das 3 primeiras, fizemos 3 testes normais e 3 com uma ação adicional. Com 2 Workers para renderização, fizemos 9 testes normais e 6 com uma ação adicional.

| Divisão | Visualização inicial | Ação adicional | Todos os blocos | Exibição concluída | Maior intervalo | Transmissão e recebimento |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Divisão no Main | 2,323.9 | 64.6 | 979.2 | 1,279.2 | 60 | 0.0 |
| 1 Worker, apenas decodificação | 2,197.3 | 63.5 | 939.0 | 1,199.0 | 60 | 430.1 |
| 1 Worker, incluindo a renderização | 1,882.5 | 50.3 | 738.7 | 1,018.7 | 60 | 100.4 |
| 2 Workers, incluindo a renderização | 1,562.1 | 85.9 | 639.1 | 898.5 | 80 | 121.8 |

Defina como padrão dois Workers para que o mapa se monte mais rapidamente, os atrasos nas operações adicionais foram tratados na etapa seguinte. É possível especificar `workerCount: 1` ou `workerCount: 0` na [configuração da fonte MVT](sources-and-layers.md). Se for 0 ou se não for possível iniciar o Worker, o processamento será dividido e executado na thread principal.

### Imagens e rótulos usados durante o deslocamento

Mesmo usando dois Workers, o primeiro quadro de movimento levou de 1 a 2 milissegundos para selecionar blocos de mapa, de 20 a 33 milissegundos para o posicionamento de rótulos e de 5 a 37 milissegundos para preparar os caracteres. Durante o deslocamento, restringimos-nos aos nomes já visíveis e aos principais nomes de locais e estações, recalculando suas posições de acordo com a vista atual. Na versão final, ao registrar detalhadamente duas tentativas para cada caso, o posicionamento inicial reduziu-se para 1 a 2 milissegundos e a preparação de caracteres para 1 a 6 milissegundos. Após a estabilização, avalia-se todos os candidatos antes de notificar `idle`. Houve exemplos em que, ao final da rotação, o posicionamento levou 42 milissegundos e a preparação de caracteres 40 milissegundos, permanecendo como fatores de interrupção prolongada.

Além disso, ao medir a entrada contínua, a mediana entre a entrada do deslocamento e a exibição foi de 95,7 milissegundos. Como uma versão preliminar conseguiu reduzir para 57,7 milissegundos ao adiar a renderização detalhada de áreas cobertas por imagens existentes, decidimos esperar 80 milissegundos a partir da última entrada se houver uma imagem no centro do bloco de mapa recebido durante a operação do ponteiro. Para permitir que o processamento seja retomado mesmo após um arrasto longo, estabelecemos um limite de 300 milissegundos no tempo de adiamento por vez. Não fazemos esperar outras camadas necessárias para a renderização ou áreas sem imagens.

### Diferenças na exibição de edifícios à esquerda e à direita ao reduzir o zoom

Na gravação após a conclusão da exibição, havia um bloco de mapa com edifícios no lado esquerdo inferior, na área de Kiyosu, e um intervalo sem edifícios no lado direito inferior, na área de Yada e Kachigawa. Projetando as coordenadas (130, 540) e (670, 540) na superfície terrestre, com a origem no canto superior esquerdo de 800×600 pixels, a distância da câmera para ambas é de aproximadamente 17,95 km.

Nesta fonte de distribuição, a inclusão dos contornos dos edifícios começa a partir do nível de zoom 13. Para a coordenada à esquerda, foi selecionado `13/7209/3239`, e para a direita, `12/3606/1619`. No lado direito, também havia 1.221 contornos em `13/7212/3239`. O número de contornos inclui também buracos nos edifícios, portanto difere do número de telhados.

Ao determinar o nível de zoom do bloco de mapa, incluía-se o desvio lateral e a profundidade na direção da linha de visão. Mesmo com a mesma profundidade na direção da linha de visão, a condição para que apenas um lado alternasse para uma imagem mais grosseira era satisfeita dependendo da relação de posição entre a borda do bloco de mapa e a localização da câmera.

No [processo de seleção dos blocos](../../globe-map/native/raster.c), passamos a calcular a distância projetando a posição de cada bloco em um plano vertical alinhado à inclinação da câmera. Isso exclui o deslocamento lateral e preserva a distância em direção ao horizonte, permitindo manter imagens de menor resolução ao fundo. Fizemos [testes de regressão](../../globe-map/tests/mvt-viewport.test.ts) em 8 direções, variando a orientação em passos de 45 graus. Após a redução do zoom, os blocos à esquerda, ao centro e à direita no primeiro plano ficaram no nível 13. Para o fundo, foram selecionados blocos com resolução menor.

A tabela compara os resultados antes (`2caf658`) e depois (`dab4c17`) dessa correção. Os valores da terceira etapa no início do relatório já incluem a correção.

| Operação | Novos blocos de mapa para o destino (quantidade) | Volume recebido (MB) | Todos os blocos | Exibição concluída | Maior intervalo | Ação adicional |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | 27 → 30 | 3.97 → 4.12 | 578.7 → 618.8 | 818.7 → 859.1 | 80 → 80 | 29.1 → 34.0 |
| Deslocamento | 14 → 14 | 4.31 → 4.31 | 518.7 → 518.7 | 778.7 → 778.7 | 80 → 80 | 48.2 → 30.5 |
| Rotação | 10 → 10 | 4.47 → 4.47 | 578.7 → 598.7 | 798.5 → 819.0 | 100 → 120 | 28.6 → 34.3 |

No zoom out, o número de imagens para o destino aumentou em 3 e o tempo de finalização da visualização atrasou 40,4 milissegundos. Priorizamos o efeito de manter os prédios das ruas à mesma distância na frente. No deslocamento e rotação, tanto a quantidade de blocos de mapa para o destino quanto o volume recebido não mudaram, portanto não podemos atribuir todas as diferenças entre as tentativas apenas a esta correção.

## Operações consecutivas e retorno ao ponto original

[Programa de medição](../../globe-map/tests/manual/measure-mvt.ts) aberto no Chrome via Playwright MCP, envia 40 entradas a cada 12 milissegundos. Sem aguardar a próxima renderização, avança 28 vezes e depois move-se 12 vezes na direção oposta. O zoom contínuo é feito com a roda, o deslocamento com arrastar e a rotação com arrastar enquanto segura a tecla Shift. A interpolação da vista está desativada e cada operação foi realizada em 3 tentativas.

Abaixo estão os tempos desde o momento do evento de entrada até o recebimento pelo aplicativo, o envio das instruções de renderização e a exibição no navegador. Cada coluna mostra a mediana/P95/máximo para todo o conjunto de eventos recebidos. Dos 120 eventos enviados, o número que realmente chegou ao navegador é indicado como "Recebido", e o número agrupado com outras entradas de renderização diferentes é mostrado como "Número agrupado". Não houve ausência de tempos de exibição para as entradas recebidas.

| Operação | Condições | Recebido | Número agrupado | Até o recebimento | Até o envio | Até a exibição |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Antes da alteração | 75 | 19 | 77.6 / 297.7 / 349.5 | 96.6 / 307.9 / 353.5 | 138.2 / 402.3 / 414.2 |
| Zoom | Após a alteração | 113 | 45 | 29.6 / 48.7 / 103.5 | 41.6 / 66.8 / 108.2 | 75.3 / 113.2 / 143.2 |
| Deslocamento | Antes da alteração | 52 | 6 | 8.1 / 21.7 / 64.1 | 20.8 / 55.8 / 71.3 | 63.2 / 110.2 / 138.3 |
| Deslocamento | Após a alteração | 87 | 18 | 8.3 / 14.1 / 14.5 | 15.3 / 32.9 / 47.7 | 48.3 / 76.2 / 93.3 |
| Rotação | Antes da alteração | 57 | 11 | 8.2 / 21.2 / 40.0 | 27.0 / 81.1 / 87.0 | 99.3 / 165.3 / 188.2 |
| Rotação | Após a alteração | 85 | 24 | 9.2 / 14.2 / 24.6 | 17.1 / 47.7 / 71.5 | 84.3 / 137.2 / 149.2 |

Na operação com a roda, o número de entradas agrupadas pelo navegador difere mesmo para a mesma sequência de instruções. O número de novos blocos de mapa imediatamente antes de retornar ao ponto original após uma operação de zoom era de 16 antes da alteração e de 24 depois. Os resultados quando o destino do deslocamento é fixado estão mostrados em "Resultados por Operação".

Antes de corrigir a exibição dos edifícios à esquerda e à direita, ao medir novamente o estado anterior, a mediana do tempo até a exibição foi de 196,2 milissegundos para zoom, 56,3 milissegundos para deslocamento e 88,2 milissegundos para rotação. O P95 do deslocamento foi de 113,2 milissegundos na remedição e de 76,2 milissegundos na versão final. Com um número pequeno de tentativas, existem diferenças influenciadas pelas condições de execução, como a mediana da rotação.

Após a operação, retornei ao ponto original e alterei a orientação em apenas 0.05 graus. Com essa pequena rotação, o número de solicitações para novos blocos de mapa foi zero em todos os casos. Abaixo estão as medianas do tempo entre cada comando e a exibição.

| Operação anterior | Retornar ao ponto original (antes → depois) | Pequena rotação (antes → depois) |
| --- | ---: | ---: |
| Zoom | 136.5 → 117.5 | 80.1 → 90.4 |
| Deslocamento | 113.2 → 106.9 | 81.1 → 88.9 |
| Rotação | 97.1 → 98.7 | 73.4 → 69.9 |

Com pequena rotação usando apenas o cache, houve um atraso de cerca de 8 a 10 milissegundos após o zoom e após o deslocamento. Essas tentativas não exigem renderização de novos blocos, portanto não se espera redução no tempo de processamento via Worker.

## Verificação da qualidade da imagem e do funcionamento

Além das medições de tempo, criamos vídeos das três operações normais. Definimos uma cor distinta para a superfície antes do carregamento e detectamos os quadros em que a superfície é exposta durante o deslocamento e o quadro em que o ponto inicial reaparece em toda a tela. Anteriormente, a superfície poderia ser visível com zoom out e rotação. Após exibir o primeiro mapa, cobrimos imediatamente a nova área que entrou na tela com uma imagem local e mantivemos um fade ao alternar para imagens mais detalhadas.

Após a correção, foram verificados os quadros intermediários com 10 quadros ao reduzir o zoom, 9 ao deslocar e 7 ao girar, sem detectar exposição da superfície ou reaparecimento da tela inicial. Ao deslocar amplamente, em trechos com apenas imagens de baixa resolução, o mapa parece temporariamente quase monocromático, enquanto estradas detalhadas e nomes aparecem posteriormente. A última imagem foi reduzida para 80×60 pixels, e a média das diferenças absolutas de cada componente RGB, comparada com a gravação anterior, foi de 3,00, 0,72 e 0,71, respectivamente, na faixa de 0 a 255. Foi confirmado visualmente que, ao reduzir o zoom, prédios também aparecem no lado direito. A gravação também sofre influência da compressão.

Com o Playwright MCP, operamos `examples/osm` e `examples/many-icons`, verificando a troca de mapas, o zoom, o deslocamento e o rastreamento de ícones. Estamos testando os resultados de renderização com ou sem Worker, a seleção de nomes de estradas e edifícios, a interrupção de processamento, a inversão da ordem de conclusão, erros ao iniciar e durante a execução, além do compartilhamento e liberação em múltiplas vistas.

Executamos `npm run check` e `npm test -- --reporter=verbose`, incluindo a construção e análise estática de C. Na execução final, 4.351 testes passaram, 5 foram ignorados e 0 falharam. Os ignorados foram reprodução de gravações externas, 3 relacionados à sobreposição de rasters e comparação de desempenho de relevo. No teste de instalação do pacote em outro aplicativo, não foi possível obter o resultado de inicialização do mapa na primeira execução completa. A reexecução isolada e a última execução completa tiveram sucesso, e a causa da falha inicial não pôde ser identificada.

## Reprodução

Prepare uma árvore de trabalho pré-compilada e execute-a na raiz do repositório. As medições padrão são de 300 milissegundos para fade e 180 milissegundos para interpolação da perspectiva. Altere o `globe-map` no final para o diretório do pacote do alvo, dependendo da implementação a ser comparada, e separe os destinos de saída com `MVT_RUN`. Os resultados serão salvos em `artifacts/mvt-perf/` e subdiretórios.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts

MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180

MVT_RECORD=1 MVT_TRIALS=10 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 0 decode 1 2
do
  MVT_WORKERS=$count MVT_TRIALS=10 MVT_RUN=tile-$count node "$driver" tile city globe-map
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_RUN=map-$count node "$driver" transition city globe-map 300 180
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_FOLLOWUP=1 MVT_RUN=extra-$count node "$driver" transition city globe-map 300 0
done
```

`MVT_RECORD=1` obtém uma vez apenas os blocos de mapa que não estão disponíveis localmente. `MVT_WORKERS=decode` é destinado exclusivamente a medições. Para registrar separadamente os detalhes do processamento, adicione `MVT_DISPLAY_TRACE=1`. Em movimentos normais, é possível verificar a distribuição de tempo dentro do quadro e o número de chamadas por camada, sem especificar os 6 blocos de medição.
