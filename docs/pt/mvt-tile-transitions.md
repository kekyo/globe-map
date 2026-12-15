# Latência das interações durante o carregamento de novos blocos vetoriais

Ao parar o mapa e deslocar para o leste, foram necessários 78,6 milissegundos para que a tela começasse a se mover e 1.319,3 milissegundos para que o mapa no destino se estabilizasse. Ao deslocar novamente enquanto os blocos estavam sendo carregados, foram necessários 228,8 milissegundos adicionais para que as operações extras fossem refletidas na tela. Todos os valores são medianas obtidas ao recuperar blocos vetoriais (MVT) de um servidor na rede local.

Na [medição anterior](rendering-performance.md), movemos a vista levemente e medimos cada operação em 48 quadros. Ao repetir o mesmo procedimento verificando o número de solicitações de blocos duas vezes, constatamos que, durante a preparação antes da medição, foram solicitadas 2 imagens ao fazer zoom e 3 ao girar. Durante a medição, não houve nenhuma solicitação de obtenção em nenhuma das duas operações.

## Do ponto de início até o destino

Para cada operação, o mapa foi recriado, solicitando 28 blocos de mapa no ponto de início. Após a conclusão da leitura e renderização, e após receber o evento `idle` indicando que o mapa ficou estático, uma das seguintes operações foi realizada.

- Para reduzir o zoom, aumentamos a altitude de 4.200 para 16.800 metros.
- No deslocamento (pan), a longitude foi alterada para 0,08 graus a leste.
- Na rotação, a orientação foi alterada de 0 graus para 90 graus.

Medimos o tempo desde a chamada de `setView` para alterar a perspectiva até o momento em que o Chromium relatou a exibição de cada quadro. O tempo para que entradas de mouse ou toque cheguem ao aplicativo não está incluído. O tempo de movimento da perspectiva (interpolação) foi definido em 180 milissegundos e o tempo de troca gradual dos blocos de mapa (fade) foi definido em 300 milissegundos.

As duas tabelas a seguir mostram a mediana de 9 medições para cada operação. A unidade de tempo é milissegundos para todos os itens abaixo.

| Operação | Início do movimento | Chegada ao destino | Todos os blocos | Exibição concluída | Maior intervalo entre quadros |
| --- | ---: | ---: | ---: | ---: | ---: |
| Redução do zoom | 78.5 | 298.4 | 559.0 | 818.5 | 80 |
| Deslocamento | 78.6 | 458.5 | 1,098.8 | 1,319.3 | 200 |
| Rotação | 78.9 | 398.8 | 999.2 | 1,158.9 | 220 |

«Todos os blocos» indica o instante em que a vista de destino começa a usar todos os blocos do quadro final. Durante a transição, cada bloco conta quando sua opacidade passa de 0. Não medimos a cobertura por pixel. «Exibição concluída» é o instante de apresentação do quadro em que o mapa emite `idle`, depois do fim das transições e do carregamento das áreas vizinhas. O maior intervalo é a maior diferença entre os instantes de exibição de dois quadros consecutivos em cada teste.

## Exibição de novos blocos de mapa

O número de novas requisições é a quantidade de blocos de mapa que não foram solicitados no ponto de origem. Blocos de mapa necessários apenas durante o deslocamento, excluindo duplicatas com as mesmas coordenadas, também são contados. Execuções em que nenhum novo bloco de mapa foi utilizado no destino são tratadas como erros.

Medimos o tempo desde o início da operação até que a primeira peça seja exibida e até que a imagem da última peça seja gerada para os blocos de mapa novos utilizados no destino. Após a geração da imagem, leva mais tempo para que ela seja refletida no mapa e exibida na tela.

| Operação | Número de novas requisições | Novos blocos usados no destino | Exibição do primeiro bloco | Última imagem pronta |
| --- | ---: | ---: | ---: | ---: |
| Redução do zoom | 44 | 19 | 218.7 | 435.8 |
| Deslocamento | 20 | 14 | 458.5 | 1,020.9 |
| Rotação | 14 | 10 | 398.8 | 886.4 |

## Ação adicional durante o carregamento

Desativando a interpolação da perspectiva, definimos inicialmente 90% da quantidade de deslocamento. No primeiro quadro em que a perspectiva se moveu e o carregamento dos blocos de mapa começou, verificamos o estado de carregamento e definimos os 10% restantes. A tabela mostra o tempo entre a segunda chamada de `setView` e a exibição da perspectiva de destino. Realizamos 6 medições para cada operação.

| Operação | Mínimo | Mediana | Máximo |
| --- | ---: | ---: | ---: |
| Redução do zoom | 39.7 | 57.4 | 177.4 |
| Deslocamento | 208.3 | 228.8 | 264.8 |
| Rotação | 39.6 | 50.0 | 97.1 |

Todos os 6 deslocamentos ultrapassaram 200 milissegundos. Desses, em 3 casos, apenas o decodificação dos blocos e a renderização das imagens levaram entre 128,1 e 178,2 milissegundos até enviar a ordem de renderização da próxima perspectiva após a operação adicional.

## Detalhamento dos intervalos com interrupção na renderização

Medimos nove vezes a operação normal e verificamos o intervalo mais longo entre o momento em que o aplicativo terminou de enviar um comando de renderização e o momento em que terminou de enviar o próximo comando de renderização. Diferenciamos isso do intervalo entre atualizações da tela, pois o navegador pode retornar o mesmo instante de exibição para múltiplos quadros.

O decodificação inclui o processamento de ler cada camada MVT e salvar coordenadas e outros dados. A renderização dos blocos de mapa inclui o processamento de desenhar o mapa no Canvas e preparar candidatos para rótulos. Ambos são tempos processados de forma síncrona no thread principal. Não inclui o tempo de espera para comunicações ou para converter imagens com `createImageBitmap`.

| Operação | Intervalo de transmissão mais longo | Decodificação | Renderização do bloco de mapa | Proporção ocupada pelas duas operações |
| --- | ---: | ---: | ---: | ---: |
| Redução do zoom | 96.1 | 37.7 | 34.8 | 73.9% |
| Deslocamento | 179.5 | 21.2 | 129.9 | 93.1% |
| Rotação | 199.3 | 48.1 | 124.4 | 89.5% |

Calculamos os tempos e o percentual em cada teste e depois tomamos a mediana de cada coluna. Por isso, somar os tempos de decodificação e renderização da tabela e dividir pelo intervalo dá um resultado diferente do percentual indicado. Do início do deslocamento até o fim da exibição, a mediana de 9 testes foi de 635,4 ms para renderizar os blocos e de 239,9 ms para decodificá-los.

## Influência da fonte de distribuição dos blocos e das configurações de exibição

Comparou-se o tempo até a conclusão da exibição, alterando a fonte de distribuição ou as configurações no mesmo ponto. A primeira linha é a mediana de 9 tentativas, as demais são medianas de 3 tentativas cada. Na distribuição local, 100 blocos foram armazenados na memória local, obtidos de um servidor na LAN e retornados via HTTP. Para comparação, também foi medido o caso em que um pequeno bloco vetorial `tokyo-bay.mvt` é usado repetidamente em todas as coordenadas, como na vez anterior.

| Condições | Redução do zoom | Deslocamento | Rotação |
| --- | ---: | ---: | ---: |
| Obter blocos de mapa reais na LAN | 818.5 | 1,319.3 | 1,158.9 |
| Distribuir blocos de mapa reais localmente | 846.2 | 1,359.2 | 1,159.3 |
| Usar repetidamente pequenos blocos de mapa | 819.1 | 858.9 | 759.1 |
| Desativar apenas o fade na LAN | 569.1 | 1,178.8 | 1,058.5 |
| Desativar apenas a interpolação na LAN | 678.6 | 1,439.3 | 1,198.6 |
| Desativar interpolação e fade na LAN | 388.3 | 1,242.8 | 1,058.5 |
| Obter da LAN com o código anterior (`61455c9`) | 898.5 | 1,445.6 | 1,171.8 |

Mesmo distribuindo blocos de mapa reais localmente, o intervalo de exibição mais longo foi de 200 milissegundos com deslocamento e 220 milissegundos com rotação. Mesmo desativando tanto a interpolação quanto o fade, o mesmo intervalo de tempo foi observado. Não foram realizadas medições para isolar apenas o tempo de resposta do servidor. O tempo de conclusão da exibição com deslocamento variou entre 1,177.0 e 1,619.2 milissegundos nas configurações padrão, e não é possível avaliar o efeito da melhoria apenas pela diferença na mediana em relação ao estado anterior.

O que queremos priorizar para verificação com pan e rotação é permitir refletir a próxima perspectiva enquanto estamos desenhando blocos de mapa que chegam continuamente. Por exemplo, podemos pensar em limitar o número de blocos de mapa processados por quadro ou evitar o desenho de blocos de mapa que se tornam desnecessários quando a perspectiva muda. Mesmo que a reflexão de operações adicionais seja mais rápida, o mapa pode terminar mais lentamente, portanto precisamos comparar ambos os tempos.

## Procedimento de reprodução

Medido em Linux, Node.js 24.15.0, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti. A tela tem 800×600 pixels, o ponto inicial está em 136.8815° leste, 35.167° norte, com inclinação de 25 graus. Os edifícios são renderizados em plano, e o relevo e o antialiasing estão desativados. O cache HTTP do navegador não é utilizado, mas o cache dentro do mapa está ativo.

O código do mapa medido é `feature/render-performance-3` (`3d763f9`). Expandimos o [programa de medição](../../globe-map/tests/manual/measure-mvt.ts) em `feature/mvt-tile-transitions`. Preparamos os pacotes de dependência e um Chromium capaz de exibir a tela, executando-o a partir da raiz da árvore de trabalho.

`MVT_SERVER_URL` deve conter a URL de um TileJSON que especifica o destino de distribuição dos blocos vetoriais. Se a especificação for omitida, utiliza-se um pequeno bloco local.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
MVT_TRIALS=3 MVT_RUN=normal node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 180
MVT_TRIALS=3 MVT_RUN=follow MVT_FOLLOWUP=1 node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 0
```

O último argumento é, na ordem, o tempo de fade e da interpolação da perspectiva. `MVT_TRIALS` é o número de tentativas por operação, e a ordem de execução das 3 operações muda a cada vez. `MVT_RUN` é o nome para separar e guardar os resultados. Adicionando `MVT_VIDEO=1`, é possível gravar em vídeo. As tentativas gravadas foram excluídas desta contagem.

Em `artifacts/mvt-perf/`, o arquivo `trials.json` registra os tempos de cada teste, `observations-*.json` registra as coordenadas solicitadas e o conteúdo desenhado em cada quadro, e `timeline.json` registra os instantes de apresentação no Chromium. Quando esse dado não está disponível, o valor é `null`. Nos 99 testes, foi possível obter os instantes de apresentação dos 2.179 quadros.
