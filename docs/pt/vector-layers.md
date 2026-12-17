# Desenhar estradas e edifícios

Para desenhar linhas e superfícies, passe o ID da feição e seus atributos, os vértices e a ordem de conexão dos vértices para a fonte `vector`. Referenciando a mesma fonte na camada `line`, você pode desenhar estradas, referenciando na camada `fill`, pode desenhar lotes e fachadas externas de edifícios.

## Sobrepor estradas e edifícios

Adicione o exemplo a seguir ao final do `main.ts` do tutorial que desenha um quadrado no equador. Oculte o quadrado e visualize as estradas e edifícios de um ângulo oblíquo superior. [Desenhar um quadrado no globo terrestre](./tutorial.md#desenhar-um-quadrado-no-globo)

```ts
import type { VectorFeatureInput } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setView({ lng: 0, lat: -0.010, z: 1600, bearing: 0, pitch: 35 });
const district = data.addSource({ id: 'district', type: 'vector' });
const features: VectorFeatureInput[] = [
  {
    id: 'tower', properties: { height: 220 },
    geometry: {
      type: 'polygon',
      outer: [
        { lng: -0.001, lat: -0.001 }, { lng:  0.001, lat: -0.001 },
        { lng:  0.001, lat:  0.001 }, { lng: -0.001, lat:  0.001 },
      ],
    },
  },
  {
    id: 'street',
    geometry: {
      type: 'line',
      vertices: [{ lng: -0.008, lat: -0.002 }, { lng: 0.008, lat: -0.002 }],
    },
  },
];
district.replaceFeatures(features);
const buildings = map.addLayer({
  id: 'buildings', type: 'fill', source: district,
  extrusion: { heightProperty: 'height' },
  paint: { color: '#ff9858' },
});
map.addLayer({
  id: 'streets', type: 'line', source: district,
  paint: { lines: 'lines', width: 4, color: '#fff1a3', dash: [3, 2] },
});
```

Ao substituir uma por uma estrada ou edifício em `replaceFeatures()`, todos os feições da fonte são substituídos por essa lista. Cada feição recebe um `id` único. As `properties` são opcionais. Os vértices são especificados em graus com longitude `lng` e latitude `lat`, e se a altura for conhecida, `z` é especificado em metros.

![Tela mostrando um edifício laranja visto de cima e de lado. Uma linha tracejada amarela atravessa a frente do edifício.](../../images/road-and-building.png)

A periferia do edifício é listada sequencialmente com os vértices de uma volta completa em `outer`. A periferia é fechada automaticamente. Para cortar pátios internos, passe a lista de vértices para cada pátio em `holes` do mesmo polígono. Se houver múltiplas linhas ou superfícies em uma única feição, você pode especificar esses arrays em `geometry`.

Especificar `'lines'` em `paint.lines` desenha apenas as estradas como linhas. Passe o nome de um atributo com altura (metros) para `heightProperty` do edifício. Omitir `extrusion` resulta em preenchimento plano.

## Investigar o edifício selecionado

Ao passar a posição no canvas em pixels CSS para `pickExtrusion`, é possível obter o ID do edifício visível naquele local. Em locais onde não há edifício correspondente, `undefined` é retornado. No exemplo a seguir, ao clicar em um edifício, a altura é exibida no console.

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## Alterar a cor e a altura dos edifícios

Adicionando as duas linhas seguintes ao `buildings` criado no exemplo acima, a cor dos edifícios muda para azul e o telhado de `tower` sobe de 220 m para 330 m.

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

A escala de altura pode ser especificada para toda a camada usando `setExtrusionScale` ou para edifícios individuais usando `setFeatureExtrusionScale`. Se ambos forem usados, as escalas são multiplicadas. A escala individual pode ser removida usando `clearFeatureExtrusionScale('tower')`. Como o atributo `height` da feição mantém seu valor original, ele continuará exibindo 220 m ao clicar.

## Ler a forma e os atributos da feição

`district.getFeatureIds(offset, limit)` retorna os IDs na ordem de registro. Se você precisa ler apenas as propriedades, use `getFeatureProperties(id)`, e se também precisa dos vértices e caminhos, use `getFeature(id)`. Para verificar apenas o número de itens e o estado de atualização sem ler a geometria, use `getGeometryState()`.

Para remover todas as feições, chame `district.replaceFeatures([])`. Se também quiser substituir os pontos usados para ícones, passe uma lista de pontos como segundo argumento. Os `pointIds` de cada feição devem conter os IDs dos pontos correspondentes. Se o segundo argumento for omitido, os pontos atuais serão mantidos. Se houver erros na entrada, como IDs de feição duplicados, as feições e pontos anteriores permanecerão.

## Desenhar pontos, linhas e polígonos GeoJSON juntos

O GeoJSON descreve coordenadas e propriedades em JSON. Passe a `convertGeoJson` uma geometria, uma feição `Feature` ou uma coleção `FeatureCollection` já lida. É possível consultar o resultado antes de criar o mapa. Este exemplo adiciona uma rua e uma parada a `district`. Para exibir a parada, use uma [camada de ícones](./points-and-icons.md) com a mesma fonte.

```ts
import { convertGeoJson } from 'globe-map';

const controller = new AbortController();
const result = await convertGeoJson({
  type: 'Feature',
  id: 'main',
  properties: { name: 'Main Street' },
  geometry: {
    type: 'GeometryCollection',
    geometries: [
      { type: 'LineString', coordinates: [[-0.008, -0.002], [0.008, -0.002]] },
      { type: 'Point', coordinates: [0, -0.002] },
    ],
  },
}, controller.signal);
district.replaceGeometry(result.data, result.points);
```

Informe a longitude e a latitude em graus, seguidas da altura opcional em metros. Pontos sem altura acompanham o terreno. O primeiro anel do polígono define o contorno externo e os demais delimitam aberturas, como pátios. Repita a primeira posição no final de cada anel.

O número `7` e a string `'7'` são identificadores distintos. A conversão gera identificadores únicos quando faltam. `district.getFeature('main')` retorna as propriedades originais, os traçados e os identificadores dos pontos. Os pontos também recebem as propriedades do tipo string, número, booleano ou `null`.

Em uma `GeometryCollection` ou geometria de várias partes, `component` lista os índices a partir de zero, de fora para dentro. Consulte `result.data.paths` para linhas e anéis e `result.pointComponents` para pontos, na ordem de `result.points`. No exemplo, a parada tem `component` igual a `[1]`. `result.ignored` conta as geometrias vazias ou com valor `null`.

Use `controller.abort()` para interromper uma conversão longa. Não altere os dados durante a conversão. Em caso de cancelamento, coordenadas inválidas ou identificadores repetidos, as geometrias e os pontos anteriores permanecem no mapa.

## Atualize regiões e listas de coordenadas de uma vez

Se você estiver preparando dados para cada região, pode registrá-los como pares de nome do grupo e lista de feições. Para registrar os `features` preparados no exemplo acima como "centro da cidade", escreva da seguinte maneira.

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

Ao atualizar, passe todas as regiões que devem ser exibidas. Para regiões sem alterações, passe o mesmo objeto da vez anterior para reutilizar as formas registradas. Para regiões com feições alteradas, passe um novo objeto. Cores e larguras de linha podem ser especificadas por nome de grupo usando `setGroupPaints()`.

Se você já possui uma lista de coordenadas, pode passá-la diretamente para `replaceGeometry({ features, paths, coordinates })`. O `coordinates` é um `Float64Array` com longitude, latitude e altitude na ordem, a omissão da altitude é representada por `NaN`. Cada item de `paths` deve especificar o índice da feição `feature`, o tipo `kind` (linha, perímetro ou buraco), a posição inicial por vértice `start` e a quantidade `count`. Tanto perímetros quanto buracos devem incluir o primeiro vértice no final para fechamento. Este formato também é usado ao passar coordenadas de tile projetadas. [Tipo público de lista de coordenadas e coordenadas de tile](../../globe-map/src/vector-types.ts)

Ao carregar as configurações de renderização salvas, os valores podem ser verificados usando `validateVectorPaint` do `globe-map`.
