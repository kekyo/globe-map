# Relevo do terreno e altura dos pontos

Registre a grade de altitude usando `data.registerTerrain(...)` e passe o valor de retorno para `map.setTerrain(...)`, fazendo com que os blocos de mapa sejam renderizados seguindo o relevo do terreno. Os ícones dos pontos podem ser posicionados na altura medida a partir do plano de referência, acima da superfície do terreno ou a uma distância especificada a partir da superfície.

## Criando uma colina com a grade de altitude

Adicione ao `main.ts` até o ponto "Colocar um marcador em um ponto". Neste exemplo, atribui-se altitude a 5 pontos ao norte/sul e 5 pontos a leste/oeste, criando uma colina de 2 400 m de altura no centro. Como a superfície do terreno é vista de cima e de um ângulo oblíquo, a câmera é posicionada ao sul da colina. [Preparação do marcador](./points-and-icons.md#colocar-um-marcador-em-um-ponto)

```ts
import { heightGridSamplesFromRows } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setGroundColor('#88a873');
map.setView({ lng: 0, lat: -0.123, z: 7600, bearing: 0, pitch: 60 });
map.setLighting({ mode: 'fixed', directionToLight: [-1, 0.45, 0.38], ambient: 0.16, softness: 0.12 });
const hill = data.registerTerrain({
  sourceId: 'example', id: 'hill', revision: '1',
  verticalReference: 'sphere', unit: 'meters', tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  bounds: { west: -0.08, north: 0.08, east: 0.08, south: -0.08 },
  ...heightGridSamplesFromRows([
    [0,    0,    0,    0, 0],
    [0,  400,  850,  400, 0],
    [0, 1000, 2400, 1000, 0],
    [0,  400,  850,  400, 0],
    [0,    0,    0,    0, 0],
  ]),
});
map.setTerrain(hill);
```

Ao exibir a mesma colina em múltiplas vistas, passe o mesmo registro para cada `setTerrain(hill)`. Após a seleção na última vista, pode liberar o registro com `hill.release()`. As vistas selecionadas continuam a referenciar a altitude.

A `heightGridSamplesFromRows()` organiza as altitudes linha por linha, do norte para o sul, e, em cada linha, do oeste para o leste. Ao alinhar o comprimento de cada linha, o tamanho da grade é determinado pelo número de linhas e colunas. A altitude de 0 m é escrita como `0` e os dados ausentes como `null`. Com `sampleLocation: 'nodes'`, os pontos da grade externos ficam nas bordas externas do intervalo especificado.

`verticalReference` é o nome da superfície de referência usada para medir a altura. O exemplo `'sphere'` refere-se à esfera de referência do globo terrestre e é o valor padrão ao criar mapas. Antes de passar a grade, alinhe as altitudes para valores em metros na mesma referência do mapa.

## Alinhar ícones ao terreno

Desenhe uma linha branca atravessando a colina na superfície do terreno e alinhe a extremidade inferior da seta com a altura do ponto. A seta à esquerda será exibida a 3.300 m acima da superfície de referência, a do centro na superfície do terreno no topo da montanha e a da direita a 900 m acima da superfície do terreno naquele ponto.

```ts
const transect = data.addSource({ id: 'transect', type: 'vector' });
transect.replaceFeatures([{
  id: 'crossing',
  geometry: { type: 'line', vertices: [-0.08, -0.04, 0, 0.04, 0.08].map(lng => ({ lng, lat: 0 })) },
}]);
map.addLayer({ id: 'profile', type: 'line', source: transect, paint: { color: '#f7e9bc', width: 2 } }, 'markers');
icons.setStyle({ anchor: [0.5, 1] });
points.replace([
  { id: 'absolute', lng: -0.025, lat: 0, z: 3300, placement: { mode: 'absolute' } },
  { id: 'ground',   lng:  0,     lat: 0, z: 0,    placement: { mode: 'clamp-to-terrain' } },
  { id: 'above',    lng:  0.025, lat: 0, z: 900,  placement: { mode: 'relative-to-terrain' } },
]);

const stopHeight = map.on('render', () => {
  const height = map.getPointView(points).getPointHeight('above');
  if (height?.status === 'resolved') {
    console.log(height.inputMeters, height.position?.z);
    stopHeight();
  }
});
```

![A linha branca segue o declive da colina. A seta central toca a linha do topo da montanha, enquanto as setas esquerda e direita estão em posições mais altas que a linha.](../../images/terrain-heights.png)

O primeiro valor no console é a entrada de 900 m, o próximo valor é a altura da posição de exibição com a altura da superfície terrestre adicionada. `clamp-to-terrain` posiciona na superfície terrestre durante a renderização, independentemente do `z` de entrada. A altura da superfície no ponto indicado por `map.pickSurface` pode ser verificada. Para retornar à esfera original, chame `map.setTerrain(null)`. [Verificar o ponto clicado](./view-and-controls.md#consultar-um-ponto-ao-clicar)

## Carregar a altitude a partir dos blocos de mapa

Informe a área de cobertura e a função de download em `map.createTerrainProvider(...)`. Ao mover a câmera, o mapa escolhe os blocos necessários e atualiza o terreno. O [exemplo do OSM](../../examples/osm/mountain-terrain.ts) carrega primeiro a área ao redor da montanha selecionada. Cada pixel de um PNG Terrarium contém uma altitude. Consulte os [dados de elevação em japonês](../../examples/osm/data/README_ja.md).

O exemplo busca os blocos em `/terrain/` no mesmo servidor. `z` indica o nível de zoom, `x` a coluna a partir do oeste e `y` a linha a partir do norte. Em `minimumMeters` e `maximumMeters`, indique os limites da altitude antes da correção, inclusive nas áreas que ainda não foram carregadas.

```ts
const terrain = map.createTerrainProvider({
  sourceId: 'mountains',
  tilingScheme: 'web-mercator',
  tileSize: 256,
  sampleLocation: 'cell-centers',
  minZoom: 0,
  maxZoom: 8,
  bounds: { west: -180, east: 180, north: 85.05, south: -85.05 },
  minimumMeters: -12000,
  maximumMeters: 10000,
  verticalReference: 'sphere',
  encoding: 'terrarium',
  load: async ({ z, x, y }, signal) => {
    const response = await fetch(`/terrain/${z}/${x}/${y}.png`, { signal });
    if (response.status === 204 || response.status === 404) return null;
    if (!response.ok) throw new Error(`Elevation HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
});
const stop = terrain.observeState().subscribe(() => {
  const { loading, ready, noData, failed, error } = terrain.getState();
  console.log({ loading, ready, noData, failed, error });
});
```

Passe o `signal` recebido por `load` para `fetch` para cancelar as solicitações desnecessárias. Retorne `null` se não houver dados e lance uma exceção se a solicitação falhar. `noData` também inclui os blocos sem pixels válidos.

Se houver falha na rede, use `terrain.retry()` para recarregar a área atual. O mapa continua usando as altitudes disponíveis. Se a entrega de um resultado falhar, a nova tentativa envia o mesmo resultado. `terrain.getState().limited` vale `true` quando o limite de blocos ou de memória afeta a cobertura ou a resolução.

`encoding` também aceita `terrain-rgb`, `gsi-png` e `gsi-txt`. Se a referência de entrada `verticalReference` diferir da referência do mapa, indique o modelo de correção descrito abaixo, por exemplo `correction: { model, toReference: 'sphere' }`. `toReference` é a referência do mapa. O mapa corrige as alturas antes de completar as bordas com os blocos vizinhos.

Chame `stop()` para cancelar as notificações e `terrain.release()` para remover o terreno. Trocar o terreno ou fechar o mapa também interrompe os downloads. Para selecionar os blocos manualmente, use `map.getSurfaceTileRequests(...)` ou `map.getTerrainTileRequests(...)` se quiser considerar o intervalo de alturas do terreno registrado.

`data.heightGrids` inclui `createPng` para carregar PNGs obtidos, `createTxt` e `createJson` para ler texto ou JSON de altitude. As grades podem ser alinhadas à mesma referência ou as fronteiras de blocos de mapa adjacentes podem ser interpoladas antes de serem passadas ao mapa via `registerTerrain`. Para gerenciar solicitações de download e tentativas de reexecução por bloco de mapa, mantenha o status de aquisição com `createAcquisition` e atualize os blocos de mapa necessários com `map.updateTerrainAcquisition`. A comunicação de rede é responsabilidade do aplicativo. [Grades públicas](../../globe-map/src/height-grid-factory-types.ts)

Para preparar a grade antes de criar o canvas, passe a fábrica criada com `createHeightGridFactory()` para `createGlobeData({ heightGridFactory: factory })`. Se quiser liberar as grades por unidade de trabalho na mesma memória, use `createHeightGridScope(factory)`.

## Sobrepor dados com referências de altura diferentes

Quando a altura representada por um ponto e o plano de referência onde a vista desenha a superfície do terreno diferem, registre a correção usando `data.registerHeightCorrection(...)`. Especifique o plano de referência e o ID da correção em `placement.reference` e `placement.correctionId` do ponto, e aplique a correção a essa vista usando `map.setHeightCorrections([...])`. Ao usar uma grade de correção, uma diferença em metros é adicionada com base nas coordenadas de latitude e longitude do ponto.

A função `heightGridSamplesFromRows()` também pode ser usada para grades de correção. Ao criar um modelo de correção com `data.heightGrids.createModel(geometry)`, passe os valores de correção no mesmo formato para `writeRows(rows)` do construtor retornado. Para modelos que também possuem pontos de grade nas bordas, prepare cada linha incluindo a margem especificada (`halo`).

Para alternar simultaneamente a superfície de referência, o relevo e as correções, use `map.setHeightScene({ verticalReference, terrain, corrections })`. Ao verificar a altura na visualização, leia o `position` apenas após o `status` de `map.getPointView(points).getPointHeight(id)` se tornar `'resolved'`. Para validar os valores, unidades e superfície de referência dos dados originais antes de passá-los ao mapa, use `validatePointHeight`; para verificar se as unidades estão alinhadas e podem ser exibidas, use `evaluatePointHeight`. [Publicação de altura e posicionamento](../../globe-map/src/height.ts)
