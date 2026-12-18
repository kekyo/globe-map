# Visão geral da API pública

Se este for seu primeiro mapa, siga o tutorial para exibir o globo e adicionar marcadores e linhas ao mapa. Se você já tem um mapa, procure a tarefa desejada na tabela. [Tutorial](./tutorial.md)

## Relação entre dados e exibição

Registra-se como "fonte" no `GlobeData` retornado por `createGlobeData()` as fontes de distribuição de blocos de mapa e as coordenadas dos pontos. O `GlobeMap` retornado por `data.createGlobeMap(canvas, options)` é uma "vista" correspondente a um único canvas. Ao adicionar "camadas" à vista, determina-se como e quais fontes serão renderizadas. É possível também renderizar a mesma fonte como linhas em uma vista e como preenchimento em outra.

| O que deseja fazer | API a ser chamada | Como usar |
| --- | --- | --- |
| Consultar as camadas antes de abrir o mapa | `readMvtMetadata` | [Blocos vetoriais](./sources-and-layers.md) |
| Carregar os blocos de elevação da vista | `map.createTerrainProvider` | [Terreno](./terrain-and-heights.md) |
| Importar feições GeoJSON | `convertGeoJson`, `source.replaceGeometry` | [Vetores](./vector-layers.md) |
| Filtrar feições e unir linhas | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [Blocos vetoriais](./sources-and-layers.md) |
| Selecionar ícones e rótulos | `map.setSymbolLayout`, `map.pickSymbol` | [Pontos e ícones](./points-and-icons.md) |
| Animar e destacar edifícios | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [Blocos vetoriais](./sources-and-layers.md) |
| Medir chamadas de desenho e tempo de GPU | `view.startGpuMeasurement`, `view.resources` | [Renderização](./rendering.md) |
| Exibir atribuições sobrepondo blocos de mapa | `data.addSource`, `map.addLayer`, `map.getAttributions` | [Fontes e camadas](./sources-and-layers.md) |
| Atualizar as coordenadas e atributos de um ponto e alterar o ícone | `updateMany`, `observePoint` da fonte de pontos e `setFeatureStyles` da camada de ícones | [Pontos e ícones](./points-and-icons.md) |
| Desenhar estradas e edifícios e ler atributos ao clicar | `replaceFeatures` da fonte vetorial, `pickExtrusion` da camada e `pickBuilding` do mapa em blocos | [Feições preparadas por você](./vector-layers.md) · [Feições dentro de blocos distribuídos](./sources-and-layers.md#consultar-os-atributos-das-feições-carregadas) |
| Mover a vista e associar posições na tela com latitude e longitude | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [Vista e manipulação](./view-and-controls.md) |
| Animar mudanças de posição ou aparência | `interpolation` no valor atualizado e `getPointState` da fonte de pontos | [Interpolação](./interpolation.md) |
| Lê a altitude e atribui altura ao terreno e aos pontos | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [Terreno e Altitude](./terrain-and-heights.md) |
| Registra observações e exibe o estado em um momento específico | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [Histórico e Linha do Tempo](./timeline.md) |
| Escolhe a fonte de luz, o céu estrelado e a qualidade da imagem | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [Configurações de Renderização e Medições](./rendering.md) |

As fontes registradas podem ser listadas usando `data.getSources()` e obtidas pelo ID com `data.getSource(id)`. O método `map.getLayers()` retorna as camadas da vista na ordem de baixo para cima, enquanto `map.getLayer(id)` retorna uma única camada. Ao fechar o mapa, chame `map.release()`, e quando todas as vistas compartilhadas forem utilizadas, libere os dados também com `data.release()`.

## Receber notificações de mudanças na vista

Assine eventos com `map.on(eventName, listener)`. Use `viewchange` para sincronizar a interface com a vista, `render` para executar uma tarefa a cada quadro e `idle` para aguardar a conclusão das solicitações da área visível. O evento `error` indica falhas, por exemplo no carregamento de blocos. Os eventos `contextlost` e `contextrestored` indicam a perda e a restauração do contexto WebGL.

As alterações na lista de camadas são recebidas via `layerschange`. A coluna de atribuição exibe o valor atual de `map.getAttributions()` e é relida quando chega `attributionschange`. Esta notificação é enviada quando a exibição de atribuição muda devido à troca de camadas ou ao carregamento da configuração de distribuição de blocos de mapa (TileJSON). As alterações na fonte de dados compartilhados são recebidas via `data.on('sourceschange', ...)`. Chamar a função retornada por `on` cancela a assinatura.

`observeLayers()` e `observeAttributions()` retornam `getSnapshot()` para ler o valor atual e `subscribe()` para assinar as alterações. O próximo exemplo exibe a lista de camadas uma vez inicialmente e atualiza apenas quando a ordem ou a configuração mudam.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// Chame stop() ao fechar a lista.
```

## Módulos de importação

| Módulo | API pública principal |
| --- | --- |
| `globe-map` | Funções para criar dados geográficos com `createGlobeData`, lidar com grades de altitude e tempos de reprodução, e tipos TypeScript como `GlobeMap` e `PointInput`. [Definições públicas](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` ativa o arrasto, a roda do mouse e os gestos de toque. Use `touch` em `PointerControlsOptions` para configurar a rolagem da página, o ângulo inicial de rotação e as notificações de toque. [Operações de ponteiro](./view-and-controls.md#controles-do-ponteiro) |
| `globe-map/react` | Compartilhe dados usando `GlobeDataProvider`, `GlobeView` e ganchos, permitindo manipular o mapa a partir de componentes React. [Exibir o mapa em React](./react.md) |
| `globe-map/benchmark` | Recrie as mesmas condições de renderização com `createBenchmark`. Para medir o mapa do próprio aplicativo, use `createObservedGlobeData`. [Medir a renderização](./rendering.md#medir-a-renderização-nas-mesmas-condições) |
