# Dibujar carreteras y edificios

Para dibujar líneas y superficies, pase el ID y las propiedades de las entidades geográficas, los vértices y el orden de conexión de los vértices a una fuente `vector`. Si hace referencia a la misma fuente en una capa `line`, podrá dibujar carreteras, y en una capa `fill`, podrá dibujar lotes de edificios y muros exteriores.

## Superponer carreteras y edificios

Añada el siguiente ejemplo al final de `main.ts`, que dibuja un cuadrado en el ecuador en el tutorial. Oculte el cuadrado y observe las carreteras y los edificios desde un ángulo oblicuo superior. [Dibujar un cuadrado en el globo terráqueo](./tutorial.md#dibujar-un-cuadrado-en-el-globo)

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

Al añadir una carretera o edificio a la vez con `replaceFeatures()`, se reemplaza todo el conjunto de entidades geográficas de la fuente con esa lista. Cada entidad geográfica debe tener un `id` único. Las `properties` son opcionales. Los vértices se especifican en grados con longitud `lng` y latitud `lat`, y si se conoce la altura, se especifica `z` en metros.

![Pantalla que muestra un edificio de color naranja visto desde arriba y ligeramente de lado. Una línea discontinua amarilla cruza la parte delantera del edificio.](../../images/road-and-building.png)

El perímetro exterior de un edificio se define ordenando secuencialmente los vértices de una vuelta completa en `outer`. El perímetro exterior se cierra automáticamente. Para recortar un patio interior, pase la secuencia de vértices de cada patio a `holes` del mismo polígono. Si un objeto geográfico tiene múltiples líneas o superficies, puede especificar esos arrays en `geometry`.

Al especificar `'lines'` en `paint.lines`, se renderizan solo las líneas de las carreteras. Para el `heightProperty` de un edificio, pase el nombre de un atributo que tenga altura (metros). Si se omite `extrusion`, se produce un relleno plano.

## Investigar el edificio seleccionado

Al pasar la posición del canvas en píxeles CSS a `pickExtrusion`, se obtiene el ID del edificio visible en ese lugar. Si no hay ningún edificio en la ubicación correspondiente, se devuelve `undefined`. En el siguiente ejemplo, al hacer clic en un edificio, se muestra su altura en la consola.

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## Cambiar el color y la altura de los edificios

Al agregar las siguientes dos líneas a los `buildings` creados en el ejemplo anterior, el color de los edificios cambiará a azul y el techo de `tower` subirá de 220 m a 330 m.

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

La escala de altura puede especificarse para toda la capa mediante `setExtrusionScale` o para edificios individuales mediante `setFeatureExtrusionScale`. Si se utilizan ambos, las escalas se multiplican. La escala individual puede desactivarse con `clearFeatureExtrusionScale('tower')`. Como la propiedad `height` de la entidad geográfica conserva su valor original, al hacer clic seguirá mostrando 220 m.

## Leer la forma y las propiedades de la entidad geográfica

`district.getFeatureIds(offset, limit)` devuelve los IDs en orden de registro. Si solo necesita leer las propiedades, use `getFeatureProperties(id)`, y si también necesita vértices y rutas, use `getFeature(id)`. Para verificar solo el conteo y el estado de actualización sin leer la geometría, puede usar `getGeometryState()`.

Para eliminar todas las entidades geográficas, llame a `district.replaceFeatures([])`. Si también desea reemplazar los puntos para los iconos, pase una lista de puntos como segundo argumento. Los `pointIds` de cada entidad geográfica deben contener los IDs de los puntos correspondientes. Si se omite el segundo argumento, se heredan los puntos actuales. Si hay errores en la entrada, como IDs de entidades geográficas duplicados, las entidades geográficas y los puntos anteriores se mantendrán.

## Dibujar puntos, líneas y polígonos de GeoJSON

GeoJSON describe coordenadas y propiedades en JSON. Pase una geometría, una entidad `Feature` o una colección `FeatureCollection` ya leídas a `convertGeoJson` para consultar el resultado incluso antes de crear el mapa. El ejemplo añade una carretera y una parada a `district`. Muestre la parada con una [capa de iconos](./points-and-icons.md) vinculada a la misma fuente.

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

Indique longitud y latitud en grados, seguidas de la altura opcional en metros. Los puntos sin altura siguen el terreno. El primer anillo de un polígono delimita el exterior y los demás definen huecos, como patios. Repita la primera posición al final de cada anillo.

El número `7` y la cadena `'7'` son identificadores distintos. Si falta un identificador, se genera uno único. `district.getFeature('main')` devuelve las propiedades originales, los trazados y los identificadores de los puntos. Los puntos también reciben las propiedades de tipo cadena, número, booleano o `null`.

En una `GeometryCollection` o una geometría de varias partes, `component` enumera los índices desde cero, del nivel exterior al interior. Consulte `result.data.paths` para líneas y anillos, y `result.pointComponents` para puntos, en el orden de `result.points`. En el ejemplo, `component` vale `[1]` para la parada. `result.ignored` cuenta las geometrías vacías o con valor `null`.

Puede interrumpir una conversión larga con `controller.abort()`. No modifique la entrada durante el proceso. Si se cancela o hay coordenadas incorrectas o identificadores duplicados, se conservan las geometrías y los puntos anteriores.

## Actualizar de manera conjunta regiones y columnas de coordenadas

Si se prepara los datos por región, se pueden registrar como pares de nombre de grupo y lista de entidades geográficas. Para registrar los `features` preparados en el ejemplo anterior como el centro de la ciudad, escríbalo de la siguiente manera.

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

Al actualizar, pase todas las regiones que se deben mostrar. Para las regiones sin cambios, pase el mismo objeto que la vez anterior para reutilizar las formas registradas. Para las regiones donde se han modificado entidades geográficas, pase un nuevo objeto. El color y el grosor de línea se pueden especificar por nombre de grupo mediante `setGroupPaints()`.

Si ya tiene una lista de coordenadas disponible, puede pasarla directamente a `replaceGeometry({ features, paths, coordinates })`. `coordinates` es un `Float64Array` con longitud, latitud y altura en ese orden, donde la altura omitida se representa con `NaN`. Cada elemento de `paths` especifica el índice de la entidad geográfica `feature`, el tipo de línea/perímetro/orificio `kind`, la posición de inicio por vértice `start` y la cantidad `count`. Tanto los perímetros como los orificios cierran incluyendo el primer vértice al final. Este formato también se utiliza cuando se pasan coordenadas proyectadas de teselas. [Tipos públicos de secuencias de coordenadas y geometrías de teselas](../../globe-map/src/vector-types.ts)

Al cargar la configuración de renderizado guardada, los valores pueden verificarse mediante `validateVectorPaint` de `globe-map`.
