# Iluminación, cielo estrellado y calidad de renderizado

Puede fijar la dirección de la luz respecto a la cámara o especificar una fecha y hora para iluminar la superficie desde la dirección del sol. El siguiente ejemplo se añade a `main.ts`, que dibuja un cuadrado en el ecuador en el tutorial. [Dibujar un cuadrado en el globo terráqueo](./tutorial.md#dibujar-un-cuadrado-en-el-globo)

## Alternar entre día y noche

Orientado hacia el meridiano 0° cerca del ecuador, se compara la superficie a mediodía del 20 de marzo y a las 12 horas después. `utcTimeMs` especifica el tiempo Unix en milisegundos de la hora universal coordinada (UTC).

```ts
const noon = Date.UTC(2026, 2, 20, 12);
const midnight = noon + 12 * 60 * 60 * 1000;
map.setLighting({ mode: 'sunlight', utcTimeMs: noon, ambient: 0.12, softness: 0.2 });
map.setStars({ ...map.getStars(), brightness: 0.6 });

const changeTime = document.createElement('button');
changeTime.textContent = 'Alternar entre día y noche';
let isDay = true;
changeTime.onclick = () => {
  isDay = !isDay;
  map.setSunlightTime(isDay ? noon : midnight);
};
canvas.after(changeTime);
```

![Globo terráqueo visto desde la misma latitud y altitud. A la izquierda, mediodía con superficie azul brillante, a la derecha, 12 horas después con superficie oscura.](../../images/sunlight.png)

`ambient` es la luminosidad de las zonas donde la luz no incide directamente y `softness` es la suavidad de los límites entre luces y sombras. La hora y la fecha cambian cuando la aplicación llama a `setSunlightTime`. Aunque se mueva la perspectiva, la dirección del sol relativa a la hora y fecha especificada se mantiene. El `fixed` utilizado en el tutorial fija la luz según la orientación desde la cámara. Para dibujar el color original de la tesela tal cual es, utilice `map.setLighting({ mode: 'none' })`.

El cielo estrellado puede configurarse por separado de la iluminación de la superficie. `setStars` recibe un conjunto completo de configuraciones, por lo que al modificar solo algunas partes, herede los valores actuales mediante `getStars()`.

Para mostrar la configuración de iluminación en la pantalla, lea el valor actual con `getLighting()`. Si desea vincular el panel de configuración con el mapa, puede suscribirse a `observeLighting()` y `observeStars()`. Ambos notifican cuando cambian las configuraciones, por lo que no es necesario volver a escribir el panel de configuración cada vez que se mueve la cámara.

## Sombreado de edificios y sombras proyectadas por los edificios

Al establecer la iluminación en `fixed` o `sunlight`, las paredes y techos orientados hacia la luz se iluminan. Incluso las paredes orientadas en contra de la luz presentan diferencias de brillo según la orientación de la superficie. Funciona con edificios MVT y capas `fill` con altura especificada.

Para dibujar las sombras que los edificios proyectan sobre el suelo o edificios adyacentes, especifique `shadowStrength`. Incluso en el mismo edificio, las superficies donde la luz queda bloqueada, como las paredes de un patio interior, recibirán sombras.

```ts
map.setLighting({
  mode: 'fixed',
  directionToLight: [-0.6, 0.6, 1],
  ambient: 0.25,
  softness: 0.2,
  extrusionShading: true,
  shadowStrength: 0.75,
});
```

`shadowStrength` especifica la intensidad de la sombra en un rango de 0 a 1. El valor predeterminado es 0, en cuyo caso se omite el procesamiento para dibujar sombras. En 1, las superficies completamente bloqueadas por la luz conservan únicamente el brillo especificado con `ambient`.

Para dibujar con mayor detalle el contorno de las sombras, utilice `map.setQuality({ shadowQuality: 'high' })`. La imagen destinada a las sombras pasa de 1024×1024 píxeles a 2048×2048 píxeles, lo que incrementa el uso de memoria de la GPU y la carga de renderizado. Durante la visualización, puede volver al estándar con `map.setQuality({ shadowQuality: 'standard' })`. En el ejemplo de OSM, `Cast building shadows` muestra las sombras y `High-quality shadows` cambia la calidad de imagen.

Cuando desee colorear las paredes y los techos con colores fijos, establezca `extrusionShading` en `false`. Las paredes se volverán más oscuras que los techos, y la intensidad de las sombras proyectadas por los edificios seguirá ajustándose mediante `shadowStrength`.

## Calidad y tamaño de renderizado real

`setQuality` recibe los elementos que desea modificar. En el siguiente ejemplo, se establece el límite de la relación de píxeles utilizada en el renderizado a 1. Incluso en pantallas de alta densidad, el tamaño de visualización del globo terráqueo se define mediante CSS.

```ts
const stopInfo = map.on('render', () => {
  const info = map.getRenderingInfo();
  console.log(info.width, info.height, info.wasm, info.antialias);
  stopInfo();
});
map.setQuality({ maxPixelRatio: 1, textureFiltering: 'trilinear' });
```

`width` y `height` son el número real de píxeles del buffer de renderizado. `tileResolutionScale` es el factor que determina qué nivel de detalle de las teselas ráster se selecciona en relación con la pantalla. `geometryErrorPixels` especifica el error permitido en la pantalla al aproximar la superficie con triángulos. Cuanto más pequeño sea el valor, más detallada será la forma requerida.

`createGlobeData({ wasm: 'auto' })` selecciona `'simd'` si el navegador soporta SIMD para procesar múltiples valores en una sola instrucción, de lo contrario selecciona `'scalar'`. `'auto'` es el valor predeterminado. En cada vista que utiliza estos datos, se puede verificar el método seleccionado mediante `map.getRenderingInfo().wasm`.

Para controlar el efecto de sierra en los contornos, especifique `antialias` en las `options` de `data.createGlobeMap(canvas, options)`. Se aplica cuando el canvas obtiene por primera vez un contexto WebGL2. La renderización de múltiples muestras en globe-map requiere la extensión `OES_shader_multisample_interpolation`. El tutorial especifica `antialias: false`. [Especificación de extensiones WebGL](https://registry.khronos.org/webgl/extensions/OES_shader_multisample_interpolation/) · [Opciones de inicialización del globo terráqueo](../../globe-map/src/types.ts)

## Medir el renderizado en las mismas condiciones

Con `createBenchmark` en `globe-map/benchmark` puede medir múltiples fotogramas especificando el número de entidades geográficas, el número de actualizaciones y el movimiento de la cámara. Prepare un PNG utilizado en "Mostrar teselas ráster" en `public/tiles/0/0/0.png` y añada el siguiente ejemplo. También se desactiva el antialiasing con `getContext` en el lienzo de medición al principio. [Preparación de teselas de muestra](./sources-and-layers.md#mostrar-teselas-ráster)

```ts
import { createBenchmark } from 'globe-map/benchmark';

const benchCanvas = document.createElement('canvas');
benchCanvas.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(benchCanvas);
benchCanvas.getContext('webgl2', { alpha: false, antialias: false });

const session = await createBenchmark(benchCanvas, {
  wasm: 'scalar', pointCount: 200, updatedPointCount: 100,
  seed: 1, warmupFrames: 5, frames: 30, cameraMotion: true,
  reference: 'local-example',
  source: {
    tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
    tileSize: 256, minZoom: 0, maxZoom: 0,
  },
  onState: (state) => {
    if (state === 'completed' || state === 'aborted') {
      const report = session.getResult();
      console.log(report?.valid, report?.frames.length, report?.reason);
    }
  },
});
session.start();
window.addEventListener('pagehide', () => session.release(), { once: true });
```

Registra 30 fotogramas excluyendo los primeros 5. Al completar la ejecución, se mostrará `true` y `30` al inicio de la consola. Si se oculta la pestaña o se cambia el tamaño del canvas durante la medición, la grabación se interrumpirá y la razón se incluirá en el resultado. Al comparar, utilice la misma tesela, número de entidades geográficas, tamaño de pantalla y semilla de números aleatorios, y nombre el archivo `reference` con un nombre que identifique el entorno o la compilación.

Si desea medir las fuentes y las operaciones de cámara utilizadas realmente en la aplicación, utilice el mismo `globe-map/benchmark` con `createObservedGlobeData`. Registre los datos, cree una vista con `createObservedView` e inicie la grabación con `setRecording(true)` en el valor de retorno, así podrá recibir los valores de medición para cada fotograma mediante un callback. Con `resources()` puede verificar los recursos de memoria y de renderizado en ese momento. Si solo desea medir el cálculo del tiempo de reproducción y de las marcas de escala, puede utilizar `createObservedTimelineCalculation` y `createObservedTimelineMarksCalculation`. [Argumentos y valores de retorno de la API de medición](../../globe-map/src/benchmark.ts)

## Medir las órdenes de dibujo y el tiempo de GPU

Llame a `startGpuMeasurement()` en una vista creada con `createObservedView`. El ejemplo mide el primer renderizado en un lienzo nuevo. Cada vista puede medirse independientemente de `setRecording`.

```ts
import { createObservedGlobeData } from 'globe-map/benchmark';

const surface = document.createElement('canvas');
surface.style.cssText = 'display: block; width: 320px; height: 200px';
canvas.after(surface);
const dataset = await createObservedGlobeData();
const view = dataset.createObservedView(surface, {
  view: { lng: 0, lat: 0, z: 12000000, bearing: 0 },
}, () => {}, () => {});
try {
  const interval = view.startGpuMeasurement();
  await new Promise<void>((resolve) => {
    const off = view.map.on('idle', () => {
      off();
      resolve();
    });
  });
  const result = await interval.stop();
  console.log(result.drawArrays, result.drawElements, result.submitMs);
  console.log(result.peakTextureBytes, result.samples, result.status);
} finally {
  view.map.release();
  dataset.release();
}
```

`stop()` detiene el recuento de inmediato. Espere el resultado antes de iniciar otra medición. El límite predeterminado es de cinco segundos. Use `startGpuMeasurement(1000)` para reducirlo a un segundo.

| Métrica | Interpretación |
| --- | --- |
| Órdenes de dibujo | `drawArrays` y `drawElements` cuentan las órdenes normales. `drawArraysInstanced` y `drawElementsInstanced` cuentan las que dibujan varias instancias. |
| Tiempo de CPU | `submitMs` suma los milisegundos empleados en enviar las cuatro clases de órdenes. |
| Programas | `programCreations` cuenta los programas creados durante el intervalo y `programs` los que quedan al final. |
| Capacidad de texturas | `textureBytesAtStart`, `textureBytes` y `peakTextureBytes` indican los bytes iniciales, finales y máximos. |

La capacidad lógica se calcula con el tamaño y el formato de las texturas 2D RGBA8, RGBA32F, R32F y R32UI. Incluye los niveles de resolución reducida y la imagen de color de la escena. Excluye la profundidad y los búferes de renderizado. La memoria física de la GPU y la de WebAssembly se miden por separado. `view.resources().gpu` muestra la capacidad y los programas actuales incluso fuera de una medición.

`samples` contiene los fotogramas en orden. Cuando `status` es `ready`, `ms` indica el tiempo transcurrido en la GPU en milisegundos, incluidas las esperas entre órdenes. En los demás casos `ms` es `null` y `status` indica el motivo. Por ejemplo, `unsupported` indica que falta la [extensión de temporización de WebGL](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/), `disjoint` una discontinuidad del reloj y `timeout` que se agotó el tiempo de espera. Evite realizar otras consultas de tiempo simultáneas en el mismo contexto WebGL.

El valor habitual de `result.status` es `complete`. Si se pierde el contexto, pasa a `context-lost`. Si se cierra la vista, pasa a `released`. Ambos casos cancelan las consultas pendientes. Tras recuperar el contexto, puede iniciar otra medición.

## Relación de superposición entre edificios y etiquetas

Por defecto, si hay un edificio al frente, las partes de los nombres de lugares y carreteras que se superponen con el edificio quedan ocultas. El tamaño de la letra es constante en la pantalla. Los nombres de lugares y carreteras MVT y los símbolos de POI se orientan directamente hacia la cámara según la profundidad del punto colocado. Las imágenes alineadas a lo largo de la ruta con `setLineLabels()` siguen la profundidad a lo largo de la ruta. Los caracteres incluidos en las imágenes ráster se renderizan en la superficie terrestre junto con esa imagen.

Si un punto que indica una instalación o una dirección se encuentra dentro de un edificio dibujado en la misma capa base MVT, el texto y los símbolos serán visibles incluso si se superponen al techo o las paredes del edificio. Si hay otro edificio más cercano, las partes superpuestas quedarán ocultas. Para los puntos en patios interiores o en los límites de los edificios, así como para los puntos que pertenecen a múltiples edificios, se utiliza la relación de profundidad normal.

Si desea mostrar etiquetas frente a los edificios, incluso aquellas que deberían estar ocultas por el terreno o el horizonte, especifique `labelDepthMode: "overlay"` al crear el mapa. Para cambiarlo en un mapa en ejecución, use `map.setLabelDepthMode("overlay")` y vuelva al estado original con `"scene"`. En el ejemplo de OSM, puede alternar esta opción en la visualización vectorial seleccionando `Always show labels in front`.
