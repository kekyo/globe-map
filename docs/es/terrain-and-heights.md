# Relieve del terreno y altura de los puntos

Registre la cuadrícula de altitud con `data.registerTerrain(...)` y pase su valor de retorno a `map.setTerrain(...)`, y las teselas se renderizarán siguiendo el relieve del terreno. Los iconos de los puntos pueden colocarse a la altura medida desde el plano de referencia, sobre la superficie terrestre o a una distancia especificada desde la superficie.

## Crear una colina con la cuadrícula de altitud

Añádalo al `main.ts` que ejecuta hasta "Colocar un marcador en un punto". En este ejemplo, se asignan altitudes a 5 puntos al norte-sur y 5 puntos al este-oeste, creando una colina de 2 400 m de altura en el centro. Para ver la superficie terrestre desde una perspectiva diagonal superior, la cámara se coloca al sur de la colina. [Preparación del marcador](./points-and-icons.md#colocar-un-marcador-en-un-punto)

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

Al mostrar la misma colina en múltiples vistas, pase el mismo registro a cada `setTerrain(hill)`. Después de que la última vista haya sido seleccionada, puede liberar el registro con `hill.release()`. Las vistas seleccionadas pueden seguir consultando la elevación.

`heightGridSamplesFromRows()` ordena las elevaciones fila por fila de norte a sur, y dentro de cada fila de oeste a este. Al igualar la longitud de cada fila, el tamaño de la cuadrícula se determina a partir del número de filas y columnas. La elevación de 0 m se escribe como `0` y los valores faltantes como `null`. Con `sampleLocation: 'nodes'`, los puntos de la cuadrícula exteriores se colocan en los bordes del rango especificado.

`verticalReference` es el nombre de la superficie de referencia para medir la altura. El valor de ejemplo `'sphere'` es la esfera de referencia del globo terráqueo y es el valor predeterminado al crear mapas. Asegúrese de alinear los valores de elevación a metros en la misma referencia que el mapa antes de pasarlos a la cuadrícula.

## Alinear los iconos con el terreno

Dibuje una línea blanca que atraviesa la colina sobre la superficie terrestre y alinee la parte inferior de la flecha con la altura del punto. La flecha de la izquierda se mostrará a 3 300 m desde la superficie de referencia, la central en la superficie terrestre de la cima de la montaña y la derecha a 900 m por encima de la superficie terrestre de ese punto.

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

![La línea blanca sigue la pendiente de la colina. La flecha central toca la línea de la cima y las flechas izquierda y derecha están por encima de la línea.](../../images/terrain-heights.png)

El primer valor del consola es el ingresado de 900 m, el siguiente valor es la altura de la posición de visualización sumando la altura de la superficie terrestre. `clamp-to-terrain` coloca en la superficie terrestre durante el renderizado independientemente del `z` de entrada. Se puede consultar la altura de la superficie terrestre del punto indicado con `map.pickSurface`. Para volver a la esfera original, se llama a `map.setTerrain(null)`. [Consultar el punto clicado](./view-and-controls.md#consultar-un-punto-al-hacer-clic)

## Cargar la elevación desde las teselas ráster

Indique la zona de cobertura y la función de descarga en `map.createTerrainProvider(...)`. Al mover la cámara, el mapa selecciona las teselas necesarias y actualiza el terreno. El [ejemplo de OSM](../../examples/osm/mountain-terrain.ts) carga primero los alrededores de la montaña elegida. Cada píxel del PNG Terrarium contiene una elevación. Consulte los [datos de elevación en japonés](../../examples/osm/data/README_ja.md).

El ejemplo obtiene las teselas de `/terrain/` en el mismo servidor. `z` indica el nivel de zoom, `x` la columna desde el oeste e `y` la fila desde el norte. En `minimumMeters` y `maximumMeters` indique los límites de elevación antes de la corrección, incluidas las zonas aún sin cargar.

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

Pase a `fetch` el `signal` que recibe `load` para cancelar las solicitudes innecesarias. Devuelva `null` si faltan datos y lance una excepción si falla la solicitud. `noData` también cuenta las teselas sin píxeles válidos.

Si falla la conexión, `terrain.retry()` vuelve a descargar la zona actual. El mapa sigue usando las elevaciones disponibles. Si falló la entrega de un resultado, se vuelve a entregar el mismo. `terrain.getState().limited` vale `true` cuando los límites de memoria o de teselas afectan a la cobertura o la resolución.

`encoding` también admite `terrain-rgb`, `gsi-png` y `gsi-txt`. Si la referencia de entrada `verticalReference` difiere de la del mapa, indique el modelo de corrección descrito más adelante, por ejemplo `correction: { model, toReference: 'sphere' }`. `toReference` es la referencia del mapa. Las alturas se corrigen antes de completar los bordes entre teselas vecinas.

Llame a `stop()` para dejar de recibir avisos y a `terrain.release()` para retirar el terreno. Cambiar de terreno o cerrar el mapa también detiene las descargas. Para elegir teselas manualmente, use `map.getSurfaceTileRequests(...)` o `map.getTerrainTileRequests(...)` si desea tener en cuenta el intervalo de alturas del terreno registrado.

`data.heightGrids` incluye `createPng` para cargar los PNG obtenidos, `createTxt` y `createJson` para leer el texto o JSON de elevación. Puede alinear las cuadrículas a la misma referencia o interpolar los límites de las teselas adyacentes antes de pasarlas al mapa mediante `registerTerrain`. Para gestionar las solicitudes de descarga y los reintentos por tesela, mantenga el estado de adquisición con `createAcquisition` y actualice las teselas necesarias con `map.updateTerrainAcquisition`. La aplicación gestiona la comunicación de red. [Cuadrículas públicas](../../globe-map/src/height-grid-factory-types.ts)

Para preparar la cuadrícula antes de crear el lienzo, pase la fábrica creada con `createHeightGridFactory()` a `createGlobeData({ heightGridFactory: factory })`. Si desea liberar las cuadrículas por unidad de trabajo en la misma memoria, puede usar `createHeightGridScope(factory)`.

## Superponer datos con referencias de altura diferentes

Si la altura representada por el punto y el plano de referencia en el que el globo terráqueo dibuja la superficie del terreno son diferentes, registre la corrección con `data.registerHeightCorrection(...)`. Especifique el plano de referencia y el ID de la corrección en `placement.reference` y `placement.correctionId` del punto, y aplique la corrección a esa vista con `map.setHeightCorrections([...])`. Al utilizar una cuadrícula de corrección, se añade una diferencia en metros según la latitud y longitud del punto.

También se puede usar `heightGridSamplesFromRows()` para las rejillas de corrección. Al crear un modelo de corrección con `data.heightGrids.createModel(geometry)`, pase los valores de corrección en el mismo formato a `writeRows(rows)` del constructor devuelto. Para modelos que también tienen puntos de rejilla en los alrededores, prepare cada fila incluyendo el margen especificado (`halo`).

Para cambiar conjuntamente la superficie de referencia, el terreno y las correcciones, utilice `map.setHeightScene({ verticalReference, terrain, corrections })`. Al verificar la altura durante la visualización, lea el `position` solo después de que el `status` de `map.getPointView(points).getPointHeight(id)` sea `'resolved'`. Para verificar los valores, unidades y superficie de referencia de los datos originales antes de pasarlos al mapa, utilice `validatePointHeight`, y para determinar si las unidades están alineadas y son visualizables, utilice `evaluatePointHeight`. [Publicación de altura y colocación](../../globe-map/src/height.ts)
