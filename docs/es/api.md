# Resumen de la API pública

Si es su primer mapa, siga el tutorial para mostrar un globo y añadir marcadores y líneas. Si ya tiene un mapa, busque la tarea que le interesa en la tabla. [Tutorial](./tutorial.md)

## Relación entre datos y visualización

Registre como «fuente» los orígenes de distribución de las teselas del mapa y las coordenadas de los puntos en el `GlobeData` devuelto por `createGlobeData()`. El `GlobeMap` devuelto por `data.createGlobeMap(canvas, options)` es una «vista» que corresponde a un solo lienzo. Al agregar «capas» a la vista, se determina cómo dibujar cada fuente. También es posible dibujar la misma fuente como líneas en una vista y como relleno en otra.

| Tarea | API | Guía |
| --- | --- | --- |
| Consultar las capas antes de abrir el mapa | `readMvtMetadata` | [Teselas vectoriales](./sources-and-layers.md) |
| Cargar teselas de elevación para la vista | `map.createTerrainProvider` | [Terreno](./terrain-and-heights.md) |
| Importar objetos GeoJSON | `convertGeoJson`, `source.replaceGeometry` | [Vectores](./vector-layers.md) |
| Filtrar objetos y unir líneas | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [Teselas vectoriales](./sources-and-layers.md) |
| Seleccionar iconos y etiquetas | `map.setSymbolLayout`, `map.pickSymbol` | [Puntos e iconos](./points-and-icons.md) |
| Animar y resaltar edificios | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [Teselas vectoriales](./sources-and-layers.md) |
| Medir llamadas de dibujo y tiempo de GPU | `view.startGpuMeasurement`, `view.resources` | [Renderizado](./rendering.md) |
| Superponer teselas de mapa y mostrar atribuciones | `data.addSource`, `map.addLayer`, `map.getAttributions` | [Fuentes y capas](./sources-and-layers.md) |
| Actualizar las coordenadas y atributos de un punto y cambiar su icono | `updateMany` de la fuente de puntos, `observePoint`, y `setFeatureStyles` de la capa de iconos | [Puntos e iconos](./points-and-icons.md) |
| Dibujar carreteras y edificios, y leer sus atributos al hacer clic | `replaceFeatures` de la fuente vectorial, `pickExtrusion` de la capa y `pickBuilding` del mapa de teselas | [Entidades geográficas proporcionadas por el usuario](./vector-layers.md) · [Entidades geográficas dentro de las teselas distribuidas](./sources-and-layers.md#consultar-los-atributos-de-las-entidades-cargadas) |
| Mover la vista y asociar la posición en pantalla con la latitud y longitud | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [Vista y gestos](./view-and-controls.md) |
| Animar cambios de posición o de aspecto | `interpolation` en el valor actualizado y `getPointState` de la fuente de puntos | [Interpolación](./interpolation.md) |
| Leer elevaciones y asignar alturas al terreno y a los puntos | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [Terreno y elevación](./terrain-and-heights.md) |
| Registrar observaciones y mostrar el estado en un instante dado | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [Historial y línea de tiempo](./timeline.md) |
| Elegir la iluminación, el cielo estrellado y la calidad de imagen | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [Configuración de renderizado y mediciones](./rendering.md) |

Las fuentes registradas se enumeran con `data.getSources()` y se obtienen con `data.getSource(id)` si se conoce el ID. `map.getLayers()` devuelve las capas de esa vista en orden de abajo a arriba, y `map.getLayer(id)` devuelve una sola capa. Al cerrar el mapa, llame a `map.release()`, y cuando haya terminado de usar todas las vistas compartidas, libere los datos con `data.release()`.

## Suscribirse a los cambios de la vista

Suscríbase a los eventos con `map.on(eventName, listener)`. Use `viewchange` para sincronizar la interfaz con la vista, `render` para ejecutar una tarea en cada fotograma e `idle` para esperar a que terminen las solicitudes del área visible. El evento `error` indica fallos como los de descarga de teselas. Los eventos `contextlost` y `contextrestored` indican la pérdida y recuperación del contexto WebGL.

Los cambios en la lista de capas se reciben mediante `layerschange`. Muestra el valor actual de `map.getAttributions()` en la columna de atribución y vuelve a leerlo cuando llegue `attributionschange`. Esta notificación se envía cuando cambia la atribución mostrada, por ejemplo al cambiar de capas o al cargar la configuración de distribución de teselas (TileJSON). Los cambios en la fuente de datos compartidos se reciben con `data.on('sourceschange', ...)`. Llamando a la función devuelta por `on` se puede cancelar la suscripción.

`observeLayers()` y `observeAttributions()` devuelven `getSnapshot()` para leer el valor actual y `subscribe()` para suscribir a los cambios. El siguiente ejemplo muestra la lista de capas una sola vez al principio y la actualiza solo cuando cambia el orden o la configuración.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// Llamar a stop() al cerrar la lista.
```

## Módulos de importación

| Módulo | API pública principal |
| --- | --- |
| `globe-map` | Funciones para crear datos geográficos `createGlobeData`, manejar rejillas de altura y tiempos de reproducción, y tipos TypeScript como `GlobeMap` y `PointInput`. [Definiciones públicas](../../globe-map/src/index.ts) |
| `globe-map/controls` | `attachPointerControls` habilita el arrastre, la rueda y los gestos táctiles. Use `touch` en `PointerControlsOptions` para configurar el desplazamiento de la página, el umbral de rotación y los avisos de toque. [Operaciones de puntero](./view-and-controls.md#controles-del-puntero) |
| `globe-map/react` | Utilice `GlobeDataProvider`, `GlobeView` y los hooks para compartir datos y controlar el mapa desde los componentes de React. [Mostrar un mapa en React](./react.md) |
| `globe-map/benchmark` | Con `createBenchmark` puede reproducir las mismas condiciones de renderizado. Para medir el rendimiento de un mapa de su propia aplicación, utilice `createObservedGlobeData`. [Medir el renderizado](./rendering.md#medir-el-renderizado-en-las-mismas-condiciones) |
