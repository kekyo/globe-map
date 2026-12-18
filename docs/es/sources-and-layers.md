# Usar teselas ráster y vectoriales

La unidad para distribuir el mapa dividiéndolo en un área determinada se llama «tesela». En globe-map hay dos tipos de teselas disponibles.

![tiling](../../images/tiling.png)

- Las teselas ráster son imágenes de mapa ya renderizadas. Basta pegar la imagen sobre la superficie terrestre para mostrar el mismo mapa que el origen. Para cambiar la paleta de colores se necesita otra imagen.
- Las teselas vectoriales contienen la forma y los atributos de las entidades geográficas. Al renderizarlas en el navegador se pueden elegir el ancho y el color de las líneas de las carreteras, el tamaño de la fuente de los nombres de lugares, etc.

El formato `XYZ` para identificar coordenadas especifica cada tesela mediante el número de columna `x` que aumenta de oeste a este, el número de fila `y` que aumenta de norte a sur, y el nivel de zoom `z`.

> El `z` de la tesela es el nivel de zoom, y la `view.z` de la cámara es la altura en metros.

## Mostrar teselas ráster

Parta del ejemplo del tutorial en el que dibujó un cuadrado sobre el ecuador. Coloque debajo del cuadrado una tesela ráster de cuatro colores. Guarde el PNG de ejemplo en `public/tiles/0/0/0.png` en la aplicación Vite. El navegador lo carga desde `/tiles/0/0/0.png`. [Dibujar un cuadrado en el globo](./tutorial.md#dibujar-un-cuadrado-en-el-globo) · [Tesela de cuatro colores](../../globe-map/tests/fixtures/public/tiles/0/0/0.png)

Añada el siguiente código al final de `main.ts`. La fuente `raster-xyz` especifica la ubicación de las teselas ráster y el sistema de proyección, mientras que la capa `raster` indica la fuente a visualizar. Si pasa un ID de capa existente como segundo argumento a `addLayer`, se añadirá justo debajo de ella.

```ts
const imagery = data.addSource({
  id: 'imagery',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: '/tiles/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
  attributions: [{ text: 'globe-map Imagen de muestra' }],
});
const tiles = map.addLayer(
  { id: 'base-tiles', type: 'raster', source: imagery },
  'square-fill',
);
```

Al arrastrar, la tesela de cuatro colores gira con el globo y el cuadrado queda encima. Para un mapa real, adapte `urlTemplate`, el tamaño en píxeles de cada lado de la imagen, el intervalo de zoom y la atribución a los datos del proveedor. En el nivel de zoom 0, `web-mercator` usa una columna y una fila y excluye los polos. La proyección `equirectangular` espacia uniformemente las longitudes y latitudes y cubre ambos polos con dos columnas y una fila en el nivel 0.

En el área donde por primera vez llegan las teselas ráster, las imágenes aparecen desde la superficie inferior, y cuando llegan teselas detalladas, se cambia de la imagen gruesa a la detallada en la misma ubicación de la superficie. El tiempo de transición se puede especificar por capa `raster` y `mvt`. El valor predeterminado es 300 milisegundos. Por ejemplo, `addLayer({ id: 'base-tiles', type: 'raster', source: imagery, tileFadeDurationMs: 0 })` cambia en el fotograma en el que llegan las imágenes.

Para superponer imágenes de nubes sobre el cielo, especifique la altura en metros desde la superficie de referencia en la capa del ráster que dibuja la imagen, como `setPlacement({ mode: 'constant', heightMeters: 2000 })`. Puede volver a la visualización que sigue la superficie terrestre con `setPlacement({ mode: 'terrain' })`. Cuando se leen las configuraciones de colocación desde un archivo de configuración, puede pasarlas a `validateRasterPlacement(value)` de `globe-map` para verificar el modo y la altura antes de aplicarlas a la capa.

## Visibilidad de las capas y atribución

La declaración de «atribución» consiste en identificar las organizaciones o entidades que proporcionan la información del mapa.
La gestión y el mantenimiento de la información del mapa pueden involucrar a muchas personas, y con frecuencia se exige publicar la información de atribución.
En globe-map, es posible gestionar esta información por cada fuente.

El estado de visualización y la opacidad pueden modificarse por capa. El objetivo de la columna de atribución son las capas visibles con una opacidad mayor que 0. `map.getAttributions()` devuelve dichas atribuciones, agrupando aquellas con el mismo texto y destino de enlace.

Coloque la columna de atribución inmediatamente después del elemento `canvas` en `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

Añade el siguiente código a `main.ts`. Al ocultar las teselas mediante un botón, aparecerá la superficie azul y desaparecerá la atribución de la imagen de muestra.

```ts
tiles.setState({ opacity: 0.8 });
const toggle = document.createElement('button');
toggle.textContent = 'Cambiar teselas';
toggle.onclick = () => tiles.setState({ visible: !tiles.getState().visible });

const credit = document.querySelector<HTMLElement>('#attribution')!;
const showCredits = () => {
  credit.replaceChildren();
  for (const { text, url } of map.getAttributions()) {
    if (credit.firstChild) credit.append(' ');
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      credit.append(link);
    } else credit.append(text);
  }
  credit.hidden = !credit.firstChild;
};
showCredits();
const stopCredits = map.on('attributionschange', showCredits);
canvas.after(toggle);
```

Para cada fuente, se especifica el texto a mostrar mediante `text`. Si se especifica una URL HTTP o HTTPS en `url`, en este ejemplo el texto se convierte en un enlace. Para eliminar la columna de atribuciones, se puede cancelar la suscripción mediante `stopCredits()`.

Para reordenar capas posteriormente, utilice `map.moveLayer('base-tiles', 'square-fill')`. Varias capas pueden utilizar la misma fuente. Al eliminar también la fuente, primero elimine las capas que la referencian en cada vista con `map.removeLayer(...)` y luego llame a `data.removeSource(...)`.

## Cambiar a imágenes con diferentes horas

En mapas cuyas imágenes cambian según la hora, como los de lluvia, puede usar `setContext` en la fuente `raster-xyz` para cambiar las imágenes sin sustituir la capa. En este ejemplo, el proveedor ofrece las imágenes en `/rain/time/{z}/{x}/{y}.png`, donde `time` representa la hora de la imagen.

```ts
const showRain = (stamp: string) => imagery.setContext({
  urlTemplate: `/rain/${encodeURIComponent(stamp)}/{z}/{x}/{y}.png`,
  cacheKey: stamp,
});
showRain('1200');
```

La combinación de la URL y `cacheKey` identifica las imágenes reutilizables. Si no hay ninguna imagen para un instante dado, use `setContext(null)` para interrumpir la visualización y las solicitudes. Para cambiar de proveedor, incluida la proyección, el intervalo de zoom y la atribución, lea la configuración actual con `getConfiguration()` y pase la nueva configuración completa a `setConfiguration(...)`. El cambio afecta a todas las vistas que usan esa fuente.

| Objetivo de la carga | Operación de fuentes ráster |
| --- | --- |
| Recuperarse de errores de comunicación | Volver a solicitar con `retry()` las teselas necesarias que no se pudieron cargar |
| Recargar las imágenes del momento actual desde la fuente | `reload()` descarta la imagen actual y actualiza el caché HTTP |
| Vacía el caché de las imágenes cargadas | `clearCache('all')` descarta las imágenes de todos los momentos. Si se omite el argumento, el objetivo será el momento actual |

## Cargar teselas vectoriales

Mapbox Vector Tile (MVT) es un formato que registra la geometría y atributos de entidades geográficas como carreteras y edificios, separados por capas. Al instalar globe-map, puede cargar MVT v2 distribuido en formato XYZ de Web Mercator.

Después de añadir la tesela de cuatro colores, registre el proveedor de teselas vectoriales con `data.addSource(...)` y añada la capa al mapa con `map.addLayer(...)`. El ejemplo lee la URL de las teselas, el intervalo de zoom, los nombres de las capas y la atribución de la configuración TileJSON de la Fundación OpenStreetMap. [Ejemplo del tutorial](./tutorial.md#mostrar-un-mapa-con-teselas-vectoriales) · [TileJSON oficial](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

```ts
const osm = data.addSource({
  id: 'osm', type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});
const basemap = map.addLayer({ id: 'osm-map', type: 'mvt', source: osm, fallbackHeightMeters: 5 });
```

Utilizamos Web Workers para dibujar las teselas en paralelo con el procesamiento de entrada del navegador. Si el número de procesadores lógicos reportados por el navegador es 8 o más, utilizamos como máximo 4 Workers por fuente por defecto. Si es menor a 8 o si no se conoce el número, el límite es de 2.

Al especificar un entero entre 0 y 4 para `workerCount` en `data.addSource(...)`, se puede establecer un límite por fuente. Cuando se abran múltiples mapas, intente `workerCount: 1` o `workerCount: 2` para reducir el uso de memoria. Si se especifica `workerCount: 0` o no se pueden iniciar los Workers, el procesamiento de las teselas se realizará en fragmentos en el hilo principal.

Después de mostrar el primer mapa, las áreas nuevas que entran en la vista mediante desplazamiento o zoom mostrarán inmediatamente las imágenes disponibles localmente. Cuando lleguen imágenes detalladas, se realizará una transición con desvanecimiento desde la imagen de baja resolución en la misma ubicación.

El objetivo del renderizado para `type: 'mvt'` son todas las capas de la fuente de distribución. Si no hay una lista de capas, se rellenan las áreas, se dibujan las líneas y se representan los puntos con símbolos utilizando los nombres y formas incluidas en la tesela. Al girar el globo terráqueo, los nombres de lugares mantienen su orientación horizontal en la pantalla, mientras que los nombres de las carreteras cambian de orientación siguiendo las carreteras. En zonas congestionadas, se evita la superposición de etiquetas.

Durante el desplazamiento, se prioriza la visualización de los nombres de lugares principales, nombres de estaciones y los nombres que ya eran visibles. Cuando la vista se detiene, se seleccionan nuevamente las etiquetas desde todos los candidatos dentro del rango de visualización. Cuando hay muchos nombres nuevos para mostrar, se muestran en varias fotogramas.

La ubicación predeterminada de los nombres de las entidades geográficas es el punto medio a lo largo de la longitud de la entidad geográfica dentro de la tesela visible. Con `labelLayout` se pueden seleccionar la posición y la orientación de forma independiente. Por ejemplo, `basemap.setLabelLayout({ placement: 'visible', rotation: 'viewport' })` muestra el nombre de la entidad geográfica de forma horizontal en el punto medio del segmento de la entidad geográfica que se ve más largo en la pantalla. `placement: 'fixed'` fija el nombre de la entidad geográfica en el punto medio dentro de la tesela y lo oculta si ese punto queda oculto. `rotation: 'map'` alinea el nombre de la entidad geográfica con la orientación de la entidad geográfica y el nombre del punto con la dirección este-oeste de ese punto. `setLabelLayout({})` restaura la configuración predeterminada de colocación.

El servicio `shortbread_v1` de la Fundación OpenStreetMap ofrece 26 capas. Las entidades varían según la ubicación y el nivel de zoom. El mar está disponible desde el nivel 0, las carreteras desde el 5 y los edificios y las direcciones en el 14. Si amplía más, se vuelven a dibujar las carreteras y los textos a la nueva escala a partir de las geometrías ya cargadas. [Especificación de capas de Shortbread](https://shortbread-tiles.org/schema/1.0/) · [TileJSON oficial](https://vector.openstreetmap.org/shortbread_v1/tilejson.json)

Cuando use las teselas oficiales de OpenStreetMap, incluya en el mapa un enlace al aviso de derechos de autor. El campo `attribution` de TileJSON puede contener texto y enlaces. Cuando globe-map carga la atribución del proveedor, actualiza el elemento de atribución que añadió antes. Hasta entonces, o si la configuración del proveedor no contiene texto que pueda mostrarse, se usa el valor de `attributions` de la fuente. [El campo attribution de TileJSON](https://github.com/mapbox/tilejson-spec/blob/master/3.0.0/README.md#34-attribution) · [Política de uso de teselas vectoriales de la Fundación OSM](https://operations.osmfoundation.org/policies/vector/)

Si usa directamente la URL de la tesela, reemplace `tileJsonUrl` por `urlTemplate: 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'`. En este caso, también especifique el rango de zoom y la atribución en la fuente. En este servidor, establezca `minZoom: 0`, `maxZoom: 14` y registre el texto y el enlace de OpenStreetMap en `attributions`.

### Especificar la altura de los edificios

En las capas `building` y `buildings`, se utiliza `render_height` o `height` para la altura del techo. La altura de la base se define con `render_min_height` o `min_height`, siendo 0 m el valor por defecto si no se especifica. Ambas representan la altura sobre el terreno. Por ejemplo, si el techo está a 95 m y la base a 15 m, la fachada se extiende desde los 15 m hasta los 95 m sobre el terreno. [Atributos de edificios de OpenMapTiles](https://openmaptiles.org/schema/#building)

![Mapa con vista en perspectiva de la estación de Nagoya, mostrando los techos y fachadas de edificios con una altura de 5 m](../../images/openstreetmap-vector-buildings.png)

[Datos cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

El modo predeterminado para los edificios es `"extruded"`. Para cada grupo se decide si se muestra en 3D según la distancia a la cámara y la altura de los edificios. Si las sombras están activadas, también se tiene en cuenta su longitud. A igual altura, se muestran en 3D primero los edificios más cercanos al centro de la pantalla si la cámara apunta hacia abajo, o los del primer plano si está inclinada. Al desplazar el mapa se repite el cálculo.

Los edificios lejanos que aparecen pequeños en altura y sombra en la pantalla, o los edificios que no caben en la memoria disponible para la representación tridimensional, se dibuja solo su contorno sobre la superficie terrestre. Se pueden seleccionar tanto en una u otra representación mediante `pickBuilding`.

Para mostrar todos los edificios en plano, especifique `buildingMode: "flat"` al crear la capa o llame a `basemap.setBuildingMode("flat")`. Ambos dibujan la silueta del edificio sobre la superficie terrestre dejando las patios interiores. Se puede volver a la visualización tridimensional con `basemap.setBuildingMode("extruded")`.

Para edificios sin altura registrada, se puede especificar una altura predeterminada mediante `fallbackHeightMeters`. Si no se omite, el valor es 0 m y la forma del edificio se pinta sobre la superficie terrestre. Si existe un atributo de altura, se utiliza ese valor. El ejemplo anterior usa una altura fija, por lo que los edificios de Shortbread sin altura registrada tendrán uniformemente 5 m. [Capa de edificios de Shortbread](https://shortbread-tiles.org/schema/1.0/#layer-buildings)

Para lograr una representación estimada similar a la del demo de OSM, especifique una altura de referencia positiva y `fallbackHeightMode: 'density'`. La altura de referencia se duplicará como máximo según el área ocupada por los edificios en la tesela original, y la altura de cada edificio se ajustará entre 0.5 y 1.5 veces ese valor. Los colores también varían ligeramente por edificio. Los edificios que se extienden al borde de la tesela original se renderizan con la altura de referencia y el color base especificados para coincidir con la representación de la tesela adyacente. En ambos modos, se añadirá un borde alrededor del perímetro y los patios interiores.

En los edificios con altura estimada, se utiliza la altura de referencia común especificada con `fallbackHeightMeters` al determinar el rango de representación en 3D. El tejado, las fachadas y las sombras se dibujan según la altura estimada de cada edificio.

El `height` devuelto por `pickBuilding` contiene la altura del tejado `roofMeters` y la altura de la base `baseMeters` en metros. En los edificios con altura estimada, `estimated` es `true`. También se puede obtener la altura configurada en la vista plana. Si no hay una altura válida como entidad tridimensional, `height` se omite.

### Seleccionar el tema y las capas visibles

El tema predeterminado es `'light'`. Se puede cambiar a oscuro con `basemap.setTheme('dark')`. Para especificar colores y anchos de línea, pase el tema como objeto. El siguiente ejemplo basa el tema en oscuro, pone las carreteras en naranja y especifica las propiedades para los nombres de lugares en orden: nombre en inglés, nombre local. Este tema también se puede guardar como JSON.

```ts
basemap.setTheme({
  base: 'dark',
  layers: {
    streets: { lineColor: '#eea85b', lineWidth: 3 },
    place_labels: { textColor: '#ffefd4', labelFields: ['name_en', 'name'] },
  },
});
```

Especifique el nombre de la capa del origen de datos en la clave `layers`. Para las áreas, utilice `fillColor`; para las líneas, `lineColor` y `lineWidth`; para los puntos, `pointColor` y `pointRadius`; y para el texto, `textColor` y `textSize`. Para cambiar el color de fondo de todo el tema, especifique `background`. Los colores se expresan en `#rrggbb`, mientras que el ancho, el radio y el tamaño de la fuente se miden en píxeles.

Para filtrar la visualización, utilice `filter`. Si omite `include`, todas las capas serán objeto del filtro, las capas listadas en `exclude` se eliminarán de ese conjunto. Asegúrese de que los nombres coincidan exactamente con los nombres de las capas del proveedor. Al crear un mapa, puede especificar `theme` y `filter` en `addLayer()`, y durante la visualización puede aplicar cambios a la misma capa.

```ts
basemap.setFilter({ exclude: ['addresses', 'pois'] }); // Excluir direcciones e instalaciones
basemap.setFilter({ include: ['ocean', 'water_polygons', 'water_lines'] }); // Solo cuerpos de agua
basemap.setFilter(null); // Volver a todas las capas
```

### Dibujar algunas entidades geográficas individualmente

Para separar las carreteras del mapa, agregue una capa de visualización que haga referencia a la misma fuente. `sourceLayer` es el nombre de la capa del origen de distribución y `id` es el nombre de la capa de visualización asignado por la aplicación. El siguiente ejemplo elimina solo las líneas de las carreteras del mapa base y superpone una línea roja sobre ellas. Los nombres de las carreteras permanecen en el mapa base porque están contenidos en `street_labels`.

```ts
basemap.setFilter({ exclude: ['streets'] });
const roads = map.addLayer({
  id: 'highlighted-roads', type: 'line', source: osm, sourceLayer: 'streets',
  paint: { lines: 'lines', color: '#bb3838', width: 3 },
});
```

`roads.setState({ visible: false })` oculta solo las carreteras. Al pintar áreas individualmente, especifique `fill`; al colocar imágenes únicas en puntos, especifique `icons`. El mapa base y las capas individuales comparten las solicitudes de teselas de la misma fuente.

### Consultar los atributos de las entidades cargadas

`getFeatureIds(sourceLayer, offset, limit)` devuelve los IDs de las entidades geográficas ya cargadas desde la capa especificada. `offset` es el número de elementos a saltar desde el principio y `limit` es el número de elementos a obtener de una vez (máximo 1 000). En el siguiente ejemplo, cuando la carga y el renderizado del mapa se estabilizan, selecciona una carretera y muestra sus propiedades en la consola.

```ts
const visible = map.getMvtFeatures(osm);
map.on('idle', () => {
  const [id] = visible.getFeatureIds('streets', 0, 1);
  if (id === undefined) return;
  const road = visible.getFeature('streets', id);
  if (road) console.log(road.originalId, road.properties);
});
```

Con `map.getMvtFeatures(osm)` se pueden consultar las teselas que utiliza la vista para su visualización. Para consultar las teselas de todas las vistas que comparten datos, utilice `osm.getFeatureIds()` y `osm.getFeature()` de la fuente. Las carreteras que cruzan teselas reciben un ID diferente por tesela. El ID original registrado por el proveedor en MVT se puede obtener con `originalId`. Para las entidades geográficas cuyo ID original está omitido, el valor es `undefined`.

Para controlar individualmente la forma de renderizar los caracteres, cree imágenes de texto a partir de `properties.name` devuelto por `getFeature()` y regístrelas con `data.addIcon()`. Asignar esa imagen a cada punto en `pointIds` de la entidad geográfica es lo que hace `setFeatureStyles()` de la capa `icons`. Si desea mostrar nombres de carreteras a lo largo de las líneas, registre la ruta con `data.createLineLabelPath()` y pásela junto con las imágenes de texto a `setLineLabels()`. Cuando utilice rutas MVT, convierta las coordenadas de tesela a latitud y longitud siguiendo el `space` de la entidad geográfica. [Colocación de iconos e imágenes de texto](./points-and-icons.md)

Con `osm.getState()` se puede verificar si está en proceso de carga mediante `loading` y el contenido del error mediante `error`. Una vez que la comunicación se restablezca, llamar a `osm.retry()` volverá a cargar las teselas y las configuraciones de distribución necesarias para la visualización que fallaron en su obtención.

`basemap.pickBuilding({ x, y })` selecciona edificios a partir de las coordenadas de píxeles CSS en el lienzo. El `footprintId` del valor de retorno identifica individualmente la huella de cada edificio incluido en la tesela vectorial. Si la huella es la misma, se devuelve el mismo ID independientemente de si se selecciona el techo, el lateral o la vista plana. En patios interiores o zonas sin edificios, se devuelve `undefined`.

En algunos teselas, las formas exteriores de múltiples entidades geográficas se agrupan en una sola entidad. En ese caso, cada forma exterior tiene un `footprintId` diferente, mientras que el `id` y las atribuciones de la entidad original son comunes. Para consultar las atribuciones originales, pase `sourceLayer` e `id` a `getFeature()`. Las edificaciones divididas en teselas de distribución adyacentes reciben un ID de forma exterior distinto por tesela.

```ts
const hit = basemap.pickBuilding(point);
if (hit) {
  const feature = map.getMvtFeatures(osm).getFeature(hit.sourceLayer, hit.id);
  console.log(hit.footprintId, feature?.properties, feature?.originalId);
}
```

## Consultar y filtrar teselas vectoriales

`readMvtMetadata` lee TileJSON sin descargar teselas. Al cambiar de servicio, cancele la solicitud anterior con `controller.abort()`. Si falta `metadata.layers`, el servicio omitió la lista. Una lista vacía indica que no hay capas disponibles. Cada intervalo de zoom es la intersección de los del servicio y la capa. Pase `metadata` a la fuente para reutilizarlo.

```ts
import { readMvtMetadata } from 'globe-map';

const controller = new AbortController();
const metadata = await readMvtMetadata(tileJsonUrl, controller.signal);
for (const [name, range] of metadata.layers ?? []) {
  console.log(name, range.minZoom, range.maxZoom);
}
const source = data.addSource({ id: 'streets', type: 'mvt-xyz', metadata });
```

Para dibujar las vías de tren por separado, exclúyalas del mapa base. El ancho aumenta linealmente de 2 píxeles en el nivel 10 a 6 en el 14 y se mantiene en esos extremos fuera del intervalo. Los puentes pasan por encima de las vías y los túneles por debajo, con trazos discontinuos desde el nivel 14.

```ts
const rail = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]];
basemap.setTheme({ layers: { transportation: {
  filter: ['!', rail],
  lineWidth: ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 6],
  bridgeFilter: ['==', ['get', 'brunnel'], 'bridge'],
  tunnelFilter: ['==', ['get', 'brunnel'], 'tunnel'],
} } });
const trains = map.addLayer({
  id: 'railways', type: 'line', source: osm, sourceLayer: 'transportation',
  filter: rail, joinBy: ['name', 'class'],
  paint: { lines: 'lines', color: '#606060', width: 2, dash: [4, 2] },
});
```

Use `setFeatureFilter` en una capa `line`, `fill` o `icons` para cambiar la selección sin volver a cargar las teselas. Pase `null` para quitar el filtro. Una expresión inválida conserva la selección previa. `getDisplayedFeatureIds()` devuelve los ID que cumplen la condición y el tipo de geometría. `getMvtFeatures` permite consultar los originales.

`get` devuelve `null` si falta el atributo. `coalesce` elige el primer valor no nulo. `geometry-type` devuelve `point`, `line` o `polygon`. `zoom` indica el nivel visible. Las comparaciones conservan los tipos. Use `in` con una lista `literal`, `all` para exigir todas las condiciones, `any` para aceptar cualquiera y `!` para negar. (`==`, `!=`, `>`, `>=`, `<`, `<=`)

`joinBy` une extremos sin bifurcaciones cuyos atributos coinciden y mantiene la continuidad de los trazos. Cada ruta de `getJoinedLines()` contiene los `featureIds` ordenados y los `vertices` geográficos. Pase los vértices a `data.createLineLabelPath`, llame a `setLineLabels` y libere su referencia. La capa conserva la suya. [MVT](../../globe-map/tests/mvt-inspector.html)

## Altura y selección de edificios

Al invertir la transición se parte de la altura visible. `getBuildingScale()` varía de 0 en planta a 1 a altura completa. Pase el `footprintId` de `pickBuilding` a `setBuildingHighlight` para resaltar solo ese contorno en la vista actual. Pase `null` para quitar el resaltado.

```ts
basemap.setBuildingMode('flat', { mode: 'feedback', durationMs: 500 });
const building = basemap.pickBuilding(point);
if (building) basemap.setBuildingHighlight(building.footprintId, '#ff9900');
```
