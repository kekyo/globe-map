# Tutorial

En este tutorial usará TypeScript y Vite para mostrar un globo terráqueo y añadir marcadores a un mapa de OpenStreetMap.
Prepare el proyecto en un directorio vacío.

1. Ejecute `npm init -y` para generar la estructura básica del proyecto.
2. Instale las herramientas de desarrollo con `npm install -D vite typescript`. Consulte la [guía de Vite](https://vite.dev/guide/).
3. Añada globe-map al proyecto con `npm install globe-map`.

## Dibujar un cuadrado en el globo

Cree `index.html` y `main.ts` en el mismo directorio. El siguiente CSS hace que el lienzo tenga el mismo tamaño que la ventana y muestre el globo terráqueo en toda la página.

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>The globe</title>
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
    </style>
  </head>
  <body>
    <canvas id="globe" aria-label="The globe"></canvas>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

Cree el globo terráqueo en `main.ts` y dibuje un cuadrado en el centro.

En globe-map, una «fuente» es un objeto que contiene datos como la posición y la forma.
Registre la fuente en un `GlobeData` independiente del lienzo.
En este ejemplo, primero se registran las coordenadas del cuadrado en la fuente vectorial `region` y después se crea una vista para mostrar los datos.
A continuación, añada una «capa» que haga referencia a esa fuente y especifique cómo dibujar líneas, rellenos, etc.

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Genere un GlobeData para gestionar los datos de forma centralizada
const data = await createGlobeData();
// Genere una fuente vectorial que proporcione un conjunto de puntos de coordenadas
const region = data.addSource({ id: 'region', type: 'vector' });
// Definir las coordenadas de los vértices del cuadrado
region.replaceFeatures([{
  id: 'square',
  geometry: {
    type: 'polygon',
    outer: [
      { lng: -8, lat: -8 }, { lng: 8, lat: -8 },
      { lng:  8, lat:  8 }, { lng: -8, lat: 8 },
    ],
  },
}]);

// Genere un objeto GlobeMap asociado a la posición de visualización
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  // Posición inicial de la cámara, etc.
  view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
  antialias: false,
  // Definición de luces (no es obligatorio, pero al definirlas se obtiene una iluminación más natural)
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});
// Especifique el color de la superficie terrestre
map.setGroundColor('#397ea1');
// Añadir a este mapa una capa para rellenar el cuadrado
map.addLayer({
  id: 'square-fill',
  type: 'fill',
  source: region,
  paint: { color: '#ff9858' },
});

// Habilite la interacción mediante el puntero del ratón
const controls = attachPointerControls(map, canvas);

// Cuando se abandona la página, si se guarda en la caché de retroceso/avance, mantenga el mapa
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    controls.release();
    map.release();
    data.release();
  }
});
```

Para mostrar los mismos datos en otro lienzo, llame a `createGlobeMap` nuevamente desde el mismo `data`.
Si pasa el mismo `region` a cada vista para agregar capas, se reflejará en ambas al actualizar las coordenadas del cuadrado una sola vez.

> Este ejemplo no utiliza React, pero las operaciones básicas después de mostrar el globo terráqueo son las mismas.
> Para más información sobre React, consulte el [Capítulo de React](./react.md).

El `lng` y `lat` de `view` son longitud y latitud (grados), `z` es la altura de la cámara (metros) y `bearing` es la dirección con el norte como 0 grados.
El perímetro del cuadrado se define colocando una secuencia completa de pares de longitud `lng` y latitud `lat` en `outer`. El último vértice se conecta automáticamente al primero. En este ejemplo, se omite la altura del vértice `z`, por lo que el cuadrado se dibuja sobre la superficie terrestre.

Ejecutando `npx vite` y abriendo la URL resultante, se observa un globo terráqueo azul con un cuadrado naranja adherido a la superficie en el centro.

![Globo terráqueo azul con estrellas de fondo. En el centro se ve un cuadrado naranja.](../../images/first-globe.png)

Arrastre la superficie para girar el globo junto con el cuadrado. Gire la rueda para acercar o alejar la vista en torno al punto bajo el puntero.
Aunque no hay otras entidades geográficas y es difícil de ver, estamos rotando el globo terráqueo y acercando o alejando la cámara.

## Mostrar el mapa mundial de OpenStreetMap

Ahora sabemos que globe-map puede renderizar cuadrados en un globo terráqueo.
Existen muchos tipos de APIs para el renderizado, pero aquí mostraremos un mapa de OpenStreetMap.
Usaremos "teselas ráster", que dividen el mapa en una cuadrícula según el nivel de zoom y distribuyen cada celda como una imagen.

> Al utilizar las teselas oficiales de OpenStreetMap, debe mostrar la atribución en el mapa. [Política de uso de teselas](https://operations.osmfoundation.org/policies/tiles/)
> En el formato de tesela ráster, la información de atribución no se suministra automáticamente, por lo que debe proporcionarse manualmente, como en el siguiente `attributions`.
> Además, se explicará en una sección posterior cómo mostrar esto automáticamente en la página.

Elimine de `main.ts` las instrucciones `const region = data.addSource(...)` y `region.replaceFeatures(...)` que definen el cuadrado.
A continuación, reemplazamos `map.setGroundColor(...)` hasta `map.addLayer(...)` del cuadrado con el siguiente código.
El color del terreno se ajusta al color del mar de las teselas.

```typescript
// Generar la fuente de teselas ráster de OpenStreetMap
const rasterSource = data.addSource({
  id: 'osm',
  // Usar teselas ráster
  type: 'raster-xyz',
  // Establecer la proyección de las teselas ráster en web-mercator
  tilingScheme: 'web-mercator',
  // Acceder a las teselas ráster con este formato de URL
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Número de píxeles por lado de la imagen de la tesela
  tileSize: 256,
  // Niveles de zoom mínimo y máximo
  minZoom: 0,
  maxZoom: 19,
  // Información de atribución
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Añadir como capa
map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});

// Especificar las coordenadas de visualización inicial de la cámara
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
// Especifique el color de la superficie terrestre
map.setGroundColor('#aad3df');
```

Al hacer zoom con la rueda, se cargan automáticamente las imágenes del mapa ajustadas al área de visualización.
Mantenga pulsada la tecla Ctrl y arrastre para inclinar la cámara y dar sensación de profundidad incluso con teselas ráster planas.
La proyección en perspectiva vertical se mantiene en todos los niveles de zoom. Incluso cuando la superficie parece plana, quizá perciba la curvatura de la Tierra.

![Vista de los alrededores de la estación de Nagoya, en Japón, al acercar e inclinar la cámara.](../../images/openstreetmap-detail.png)

[Datos cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

`minZoom` y `maxZoom` indican el rango de zoom de las teselas proporcionadas por la fuente.
Si usted prepara sus propias teselas, ajuste su rango y `urlTemplate` al proveedor.

## Mostrar un mapa con teselas vectoriales

Con las teselas ráster, tanto el color de las carreteras como el texto de los nombres de lugares están renderizados en la imagen del proveedor.
Por lo tanto, a menos que se modifique la imagen del mapa suministrada, no es posible cambiar ni personalizar la paleta de colores de elementos como el terreno, el mar o las carreteras.

Por el contrario, las «teselas vectoriales» contienen las coordenadas de puntos, líneas y polígonos que representan entidades geográficas como carreteras y edificios, así como los atributos de dichas entidades.
Dado que el renderizado se realiza en el navegador, es posible cambiar el color y el ancho de las carreteras utilizando la misma tesela, o añadir altura a los edificios.

globe-map también soporta el renderizado de puntos, líneas y polígonos en su interior, y además puede cargar directamente ciertos formatos de tesela vectorial como capas.
Aquí, cambiamos para obtener datos de tesela vectorial (formato MVT) desde un servidor publicado por OpenStreetMap, mostrando así el globo terráqueo.

Reemplazamos el ejemplo de tesela de imagen `const rasterSource = data.addSource(...)` y `map.addLayer(...)` con el siguiente código.
La configuración de la perspectiva y el color de la superficie terrestre sigue siendo válida.

> Las teselas vectoriales (TileJSON) proporcionados por OpenStreetMap también incluyen información de atribución, por lo que no es necesario proporcionar `attributions` manualmente.

```ts
// Generar una fuente de teselas vectoriales de OpenStreetMap
const vectorSource = data.addSource({
  id: 'osm',
  // Utilizar teselas vectoriales MVT
  type: 'mvt-xyz',
  // Configuración de distribución que incluye la URL de las teselas, el rango de zoom y la atribución
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
});

// Añadir como capa
map.addLayer({
  id: 'osm-map',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters: 5
});
```

Esta fuente de distribución expone la configuración de distribución en el formato TileJSON.
Al especificar esa URL en `tileJsonUrl`, globe-map cargará la URL de las teselas, el rango de zoom y la atribución.
Hay múltiples capas dentro de cada tesela que representan el mar, las carreteras, los ríos, etc.
[TileJSON de OpenStreetMap](https://vector.openstreetmap.org/shortbread_v1/tilejson.json).

`type: 'mvt'` renderiza todas las capas del origen de distribución en un mapa de colores claros, mostrando carreteras, edificios y nombres de lugares.
Para oscurecerlo, añada `theme: 'dark'` a `addLayer()`.

Si los edificios en los datos MVT no tienen un atributo de altura, se renderizarán con la altura especificada mediante `fallbackHeightMeters` (metros).
Al ampliar hasta el nivel de manzanas y inclinar la vista, se pueden ver los laterales de los edificios [(Especificación de la altura de los edificios)](./sources-and-layers.md#especificar-la-altura-de-los-edificios).

Las imágenes muestran la misma zona con teselas ráster a la izquierda y teselas vectoriales de tema claro a la derecha.

![Comparación mostrando las vías y las calles circundantes de la estación de Nagoya, representadas a la izquierda con una tesela ráster y a la derecha con una tesela vectorial](../../images/openstreetmap-raster-vector.png)

[Datos cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Colocar un marcador en un punto de coordenadas

Se pueden superponer marcadores en cualquier mapa, ya sea ráster o vectorial, siguiendo el mismo procedimiento.
Cree un directorio `public` en su aplicación Vite y guarde la imagen del pin como `public/pin.svg`. [Imagen de pin de ejemplo](../../globe-map/assets/drop-pin.svg)

Añada el siguiente código al final de `main.ts`.
Registre puntos en la fuente `points` y especifique la imagen y el tamaño de visualización a usar en cada punto en la capa `icons`.
Al centrar la vista entre los dos puntos, verá un marcador rojo abajo a la izquierda y otro arriba a la derecha.

```ts
// Ubicación del marcador
const landmarks = [
  { id: 'station', lng: 136.8815, lat: 35.1709, z: 10, attributes: { name: 'Nagoya station' } },
  { id: 'castle', lng: 136.8997, lat: 35.1848, z: 10, attributes: { name: 'Nagoya castle' } },
];

// Registre la ubicación del marcador en GlobeData
const places = data.addSource({ id: 'places', type: 'points' });
places.add(landmarks);

// Registre el icono del marcador en GlobeData
const pin = await data.addIcon({ id: 'pin', image: './pin.svg' });

// Especifique la ubicación, el color y la disposición del icono del marcador y regístrelo como una capa.
map.addLayer({
  id: 'landmark-pins', type: 'icons', source: places,
  style: { image: pin, width: 24, height: 32, anchor: [0.5, 1], color: [0.85, 0.1, 0.12, 1] },
});

// Especificación de la posición de la cámara
map.setView({ lng: 136.8906, lat: 35.1778, z: 6500, bearing: 0, pitch: 0 });
```

`anchor: [0.5, 1]` es la especificación para alinear el centro del lado inferior de la imagen con el punto.
En este ejemplo se fija la altura `z` a 10 m sobre la esfera de referencia para que los marcadores sean visibles por encima de los edificios.
El método para ajustar la elevación se explica en la guía de altura [(Alinear iconos con la superficie terrestre)](./terrain-and-heights.md#alinear-los-iconos-con-el-terreno).

## Conectar dos puntos con una línea

Conectamos la estación de Nagoya y el castillo de Nagoya con una línea. Si pasamos la longitud y latitud de los marcadores secuencialmente a `vertices`, podemos dibujar una línea siguiendo la superficie terrestre.

```ts
// Registrar datos vectoriales en GlobeData
const connection = data.addSource({ id: 'connection', type: 'vector' });

// Registrar las coordenadas de dos puntos de línea recta en los datos vectoriales
connection.replaceFeatures([{
  id: 'station-to-castle',
  geometry: { type: 'line', vertices: landmarks.map(({ lng, lat }) => ({ lng, lat })) },
}]);

// Registrar los datos vectoriales como una de las capas
map.addLayer({
  id: 'connection-line', type: 'line', source: connection,
  paint: { lines: 'lines', width: 4, color: '#4632bc' },  // Especificar grosor y color
}, 'landmark-pins');
```

Al pasar el ID de la capa de pin como segundo argumento a `addLayer`, se inserta una línea púrpura entre el mapa y el pin. Al curvar a lo largo de una carretera, también ordene los vértices intermedios según el orden de la ruta. [Cómo dibujar líneas y polígonos](./vector-layers.md)

![Mapa con dos marcadores rojos, uno en la estación de Nagoya y otro en el castillo de Nagoya, unidos por una línea morada.](../../images/openstreetmap-markers-and-line.png)

[Datos cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

## Mostrar la información de atribución de los datos

No solo en OpenStreetMap, sino en muchos conjuntos de datos de mapas, puede haber la obligación de indicar explícitamente la información de atribución.
En globe-map, la información de atribución se suministra al proporcionar los datos y se trata como un tipo de metadatos.
De esta manera, es posible reflejar automáticamente la información de atribución en la página de la siguiente manera.

Primero, coloque el panel de atribución que se mostrará en la esquina inferior derecha del mapa justo después del `canvas` en `index.html`.

```html
<div id="attribution" hidden
     style="position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px"></div>
```

A continuación, agregue el siguiente código. `map.getAttributions()` devuelve las atribuciones de las capas visibles.
Muestre la información una vez al principio y, posteriormente, actualice el enlace y el texto cada vez que llegue un evento `attributionschange`.

```ts
// Obtenga la posición de visualización del div
const credit = document.querySelector<HTMLElement>('#attribution')!;

// Muestre la información de atribución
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

// Refleje cuando la información de atribución se actualice
const stopCredits = map.on('attributionschange', showCredits);
```

Al liberar el mapa con `pagehide`, llame a `stopCredits()` antes de `controls.release()` para cancelar la suscripción.

---

## Ejecutar el ejemplo de OSM del repositorio

El repositorio de globe-map contiene un ejemplo de código completo para mostrar OpenStreetMap.
Clona el repositorio y ejecuta los siguientes comandos en la raíz del repositorio.
`npm ci` es necesario solo la primera vez.

```sh
npm ci
npm run dev
```

Con `Map type` puedes alternar entre imágenes de teselas y teselas vectoriales de tonos claros y oscuros. [Código fuente del demo](../../examples/osm/main.ts)

Para avanzar en el movimiento de puntos, la carga de terreno y el intercambio de datos en múltiples vistas, puede buscar las APIs según el propósito. [Resumen de la API pública](./api.md)
