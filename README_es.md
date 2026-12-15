# globe-map

Biblioteca de JavaScript para mostrar un globo terráqueo en 3D en el navegador

![globe-map](./images/globe-map-128.png)

[![Project Status: WIP](https://www.repostatus.org/badges/latest/wip.svg)](https://www.repostatus.org/#wip)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/globe-map.svg)](https://www.npmjs.com/package/globe-map)

---

[English](./README.md) · [العربية](./README_ar.md) · Español · [Français](./README_fr.md) · [हिन्दी](./README_hi.md) · [日本語](./README_ja.md) · [한국어](./README_ko.md) · [Português](./README_pt.md) · [Русский](./README_ru.md) · [简体中文](./README_zh-CN.md)

> Esta página se tradujo automáticamente del japonés y puede contener errores. Agradecemos las correcciones que nos envíe mediante un pull request.

## ¿Qué es globe-map?

globe-map muestra un globo terráqueo interactivo en 3D en el navegador. Utiliza una proyección en perspectiva vertical (vertical near-sided perspective) que sitúa la cámara por encima de la Tierra. Puede observar la superficie desde arriba o en ángulo, como en Google Earth.

Con un poco de HTML y JavaScript puede incorporar el globo a su aplicación. Utilice el ratón para cambiar la longitud y la latitud del centro de la vista, acercar o alejar la cámara y girar el globo. Sobre la superficie puede superponer teselas, carreteras, edificios e iconos.

También puede mostrar directamente el mapa de OpenStreetMap.

![Globo centrado en Asia oriental. Se distinguen el archipiélago japonés y las islas del sudeste asiático.](./images/openstreetmap-globe.png)

[Datos cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

![Vías de tren y calles próximas a la estación de Nagoya, con teselas ráster a la izquierda y vectoriales a la derecha.](./images/openstreetmap-raster-vector.png)

[Datos cartográficos © OpenStreetMap contributors](https://www.openstreetmap.org/copyright)

globe-map facilita tareas habituales en los sistemas de información geográfica (SIG), como colocar iconos sobre entidades geográficas y dibujar carreteras y edificios. También puede registrar el movimiento de los puntos en una línea de tiempo y volver a ver el mapa tal como estaba en un momento anterior.

[Probar las demos en el navegador](https://kekyo.github.io/globe-map/)

Muchas bibliotecas de cartografía utilizan una API inmutable. La API imperativa de globe-map permite modificar rápidamente cada elemento del mapa. Puede cambiar coordenadas y propiedades visuales como el color, o interpolar valores para crear animaciones con poco coste de procesamiento.

### Características

- Funciona en navegadores modernos como Chromium y Firefox con JavaScript, WebGL2 y WebAssembly.
- El paquete npm incluye declaraciones de tipos para TypeScript. Bastan unas líneas de código para integrar un visor de mapas en una aplicación web.
- Dibuje la superficie, las carreteras y los edificios en capas independientes y ajuste su orden y opacidad.
- Represente el relieve con datos de elevación, muestre los edificios en 3D según su altura y obtenga el ID de un edificio al hacer clic en él.
- Oriente los iconos hacia la pantalla o alinéelos con la superficie. Coloque texto a lo largo de carreteras y rutas marítimas.
- Cubra la superficie con teselas ráster o dibuje el mapa directamente a partir de teselas vectoriales.
- Mueva la cámara arrastrando el ratón o usando la rueda. Consulte la longitud, la latitud y la altura del punto de la superficie bajo el puntero.
- Registre el movimiento de los puntos en una línea de tiempo y consulte sus posiciones en un instante determinado (función experimental).
- Integre el mapa en una página de React con el componente opcional.

### Requisitos

- Un navegador compatible con WebGL2 y WebAssembly. La mayoría de los navegadores modernos cumplen ambos requisitos.
- React es opcional. El componente admite React 18 y versiones posteriores.

---

## Instalación

Instale el [paquete npm de globe-map](https://www.npmjs.com/package/globe-map) en el directorio de su aplicación web.

```sh
npm install globe-map
```

## Inicio rápido

Este ejemplo muestra un mapa de OpenStreetMap. En el HTML, añada un lienzo para el mapa y un elemento vacío para la atribución. Defina las dimensiones del lienzo en CSS e indique el texto y el enlace de atribución al registrar la fuente de teselas.

### index.html

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { margin: 0; }
      #globe { display: block; width: 100vw; height: 100vh; }
      #attribution { position: fixed; right: 0; bottom: 0; background: white; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <!-- Aquí se muestra el globo. -->
    <canvas id="globe"></canvas>
    <div id="attribution" hidden></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

### main.ts

```ts
import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

// Cree una instancia de GlobeData para gestionar los datos compartidos.
const data = await createGlobeData();

// Añada una fuente de teselas ráster de OpenStreetMap.
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

// Cree un GlobeMap asociado a este lienzo.
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const map = await data.createGlobeMap(canvas, {
  view: { lng: 136.88515351281148, lat: 35.170400346340735, z: 12_000_000, bearing: 0 },
  antialias: false,
});
map.addLayer({
  id: 'osm-map', type: 'raster', source: osm,
});
const controls = attachPointerControls(map, canvas);

// Actualice la atribución según las capas visibles.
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

// Conserve el mapa si el navegador guarda la página en la caché de navegación.
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    stopCredits();
    controls.release();
    map.release();
    data.release();
  }
});
```

Consulte el [tutorial](./docs/es/tutorial.md) para seguir las instrucciones paso a paso.

## Probar las demos

La [galería de demos](https://kekyo.github.io/globe-map/) ofrece tres ejemplos interactivos. El encabezado de cada uno indica la versión de globe-map.

- [OpenStreetMap](https://kekyo.github.io/globe-map/osm/) permite desplazarse por el mapa y seleccionar una montaña para explorar su relieve.
- [Many icons](https://kekyo.github.io/globe-map/many-icons/) permite mover entre 1 y 100 000 flechas. Cambie el mapa de fondo y el método de actualización de coordenadas, muestre líneas de referencia o siga una flecha con la cámara. [Controles y mediciones en inglés](./examples/many-icons/README.md)
- [Timeline](https://kekyo.github.io/globe-map/timeline/) muestra las posiciones más recientes en el mapa de la izquierda mientras reproduce los movimientos pasados en el de la derecha.

Para probarlos en su equipo, ejecute `npm ci` y después `npm run build` en la raíz del repositorio. A continuación, inicie la demo que le interese.

| Demo | Comando |
| --- | --- |
| OpenStreetMap | `npm run dev` |
| Many icons | `npm run dev --workspace=examples/many-icons` |
| Timeline | `npm run dev --workspace=examples/timeline` |

---

## Documentación

- [Tutorial](./docs/es/tutorial.md)
- [Resumen de la API pública](./docs/es/api.md)
- [Mover la cámara y obtener coordenadas geográficas a partir de una posición en pantalla](./docs/es/view-and-controls.md)
- [Usar teselas ráster y vectoriales](./docs/es/sources-and-layers.md)
- [Mostrar iconos y etiquetas en puntos](./docs/es/points-and-icons.md)
- [Dibujar carreteras y edificios e identificar el edificio bajo el puntero](./docs/es/vector-layers.md)
- [Representar el relieve y colocar iconos sobre el terreno](./docs/es/terrain-and-heights.md)
- [Interpolar el movimiento de los puntos](./docs/es/interpolation.md)
- [Usar la línea de tiempo (función experimental)](./docs/es/timeline.md)
- [Ajustar la iluminación y el cielo estrellado, comprobar la calidad de imagen y medir el rendimiento](./docs/es/rendering.md)
- [Mostrar un mapa en React y recibir actualizaciones de los puntos](./docs/es/react.md)

### Informes de rendimiento del renderizado

- [Medición del renderizado de teselas vectoriales y del movimiento de la cámara](./docs/es/rendering-performance.md)
- [Latencia de las interacciones al cargar nuevas teselas vectoriales](./docs/es/mvt-tile-transitions.md)
- [Tiempo de respuesta y de visualización al cargar nuevas teselas vectoriales](./docs/es/mvt-rendering-performance.md)
- [Cadencia de los fotogramas y respuesta a las interacciones durante la carga de teselas vectoriales](./docs/es/mvt-frame-pacing.md)

---

## Acerca del proyecto

globe-map se basa en el trabajo realizado en [maplibre-gl-layers](https://github.com/kekyo/maplibre-gl-layers/) y [massive-sprites](https://github.com/kekyo/massive-sprites/). Si ha usado alguno de estos proyectos, la API de globe-map le resultará familiar.

## Licencia

[Licencia MIT](./LICENSE)
