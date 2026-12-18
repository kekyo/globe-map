# Mostrar iconos y etiquetas en puntos

Registra el ID y las coordenadas del punto en la fuente `points` y renderiza imágenes en la capa `icons`. Superponer múltiples capas en la misma fuente permite mostrar imágenes de diferentes tamaños y orientaciones en el mismo punto.

## Colocar un marcador en un punto

Si agregas el siguiente ejemplo al final de `main.ts` del tutorial que dibuja un cuadrado en el ecuador, aparecerá una flecha amarilla a la izquierda del cuadrado. Este ejemplo dibuja la flecha en el navegador. Si tienes una imagen local, puedes pasar su URL al parámetro `image` de `addIcon`. [Dibuja un cuadrado en el globo terráqueo](./tutorial.md#dibujar-un-cuadrado-en-el-globo)

```ts
const symbol = document.createElement('canvas');
symbol.width = symbol.height = 24;
const pen = symbol.getContext('2d')!;
pen.fillStyle = '#ffeb74';
pen.beginPath();
pen.moveTo(12, 1);
pen.lineTo(22, 22);
pen.lineTo(12, 17);
pen.lineTo(2, 22);
pen.closePath();
pen.fill();
const arrow = await data.addIcon({ id: 'arrow', image: pen.getImageData(0, 0, 24, 24) });

const points = data.addSource({ id: 'vehicles', type: 'points' });
points.add([{ id: 'vehicle', lng: -16, lat: 4, z: 0 }]);
const icons = map.addLayer({
  id: 'markers', type: 'icons', source: points,
  style: { image: arrow, width: 24, height: 24, mode: 'billboard' },
});
```

El `billboard` predeterminado está orientado hacia la pantalla, mientras que el `surface` sigue la superficie terrestre. Las unidades para `width` y `height` son píxeles CSS por defecto. Especifique `sizeUnit: 'meters'` para dibujar en tamaño real. La posición dentro de la imagen superpuesta a las coordenadas del mapa se especifica con `anchor`, donde `[0.5, 0.5]` es el centro y `[0.5, 1]` es el centro del borde inferior.

## Mover un punto

Al especificar el mismo ID para actualizar la posición, la flecha se desplaza a la derecha del cuadrado. La orientación de la flecha puede modificarse en la capa. La `rotation` de cada punto es un ángulo en sentido horario.

Al rotar las flechas con una dirección geográfica, especifique un ángulo horario con el norte como 0 grados en `rotation`. Por ejemplo, una flecha que avanza hacia el este tiene `rotation: 90`. La orientación del billboard se puede seleccionar con `rotationAlignment`.

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })` resta la dirección de la cámara a la dirección de avance. Si el este está arriba en la pantalla, una flecha que avanza hacia el este mirará hacia arriba y mantendrá el ángulo incluso si se cambia la inclinación del mapa.
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })` proyecta la dirección de avance de cada punto en la pantalla. Incluso cuando se inclina el mapa, la punta de la flecha apunta en la dirección de avance en la pantalla.

El valor predeterminado `rotationAlignment: 'image'` rota basándose en la dirección superior de la imagen.

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

Para eliminar puntos, use `points.remove(['vehicle'])`. Para ocultar los iconos manteniendo los puntos, especifique `icons.setState({ visible: false })`.

## Listar los nombres de los puntos

La información asociada a entidades geográficas, como los nombres, puede guardarse en las `attributes` del punto. El siguiente ejemplo establece un nombre y suscribe a los cambios para que también sean visibles en la lista situada al lado del mapa.

```ts
points.update({ id: 'vehicle', attributes: { name: 'Vehículo de patrulla' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// Llamar a stopName() al cerrar la lista.
```

Al agregar `current` a los elementos suscritos, también se reciben los cambios de las coordenadas de visualización. Para leer una sola vez, utilice `getPointState(id)`, y para leer múltiples IDs a la vez, utilice `getPointStates(ids)`. Si está reproduciendo un historial desde un mapa, realice la misma operación sobre `map.getPointView(points)`. [Línea de tiempo](./timeline.md)

Los nombres de los puntos y sus coordenadas se comparten entre vistas. Los colores y las orientaciones se configuran por capa. `icons.setStyle(...)` modifica los valores predeterminados de la capa, mientras que `setFeatureStyles(...)` añade configuraciones solo a los puntos especificados. Con `getFeatureStyle(id)` se leen los valores en uso, y con `clearFeatureStyles([id])` se restablecen los puntos a su visualización predeterminada.

## Actualizar múltiples coordenadas a la vez

Al aplicar cambios distintos a múltiples puntos, pase una lista con el ID y los elementos a modificar para cada punto a `points.updateMany(...)`. El siguiente ejemplo actualiza simultáneamente las coordenadas de los vehículos de reparto y la altura de sus garajes.

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

Si las coordenadas de un mismo grupo de puntos llegan repetidamente como columnas de longitud y latitud, registre primero el orden con `createCoordinateBatch(ids)` para evitar pasar el ID en cada actualización.

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

Si solo se pasa la longitud, se mantienen la latitud y la altura. Si se elimina un punto y se recrea con el mismo ID, las actualizaciones que usan el registro anterior devolverán `false`. Para actualizar ese punto, cree un nuevo registro.

## Seguir un punto en movimiento con la cámara

Se puede mostrar el punto en el centro del mapa mientras se actualizan sus coordenadas geográficas y orientación. En el siguiente ejemplo, durante un segundo, la flecha se mueve y gira 90 grados, y la orientación de la cámara también cambia junto con la flecha.

```ts
const t = performance.now();
const smooth = { mode: 'feedback', durationMs: 1000 } as const;
map.setCameraTracking({ source: points, id: 'vehicle', headingLayer: icons });
points.update({
  id: 'vehicle',
  lng: { value: 18, interpolation: smooth },
  lat: { value: 5, interpolation: smooth },
}, t);
icons.setFeatureStyles([{
  id: 'vehicle', rotation: { value: 180, interpolation: smooth },
}], t);
```

Si solo se sigue la posición, se omite `headingLayer`. El mapa utiliza valores interpolados en cada fotograma, por lo que también puede seguir el mismo punto entre entradas. La referencia de seguimiento son las coordenadas geográficas sobre la esfera de referencia de la Tierra. La altitud y la inclinación se pueden ajustar desde el lado de la cámara. Si se abren múltiples mapas, se puede seleccionar un destino de seguimiento por vista. Se puede desactivar con `map.setCameraTracking(null)`. Si se elimina el punto que se está siguiendo, el seguimiento no se reanuda incluso si se usa el mismo ID más tarde.

## Añadir a la flecha otra imagen y una línea de referencia

La posición fija en el mapa dentro de una imagen se denomina ancla. En el siguiente ejemplo, se coloca una pequeña flecha a 36 píxeles a la derecha del centro de cada flecha, y ambas se conectan con una línea. Dado que la ancla es el extremo inferior de la imagen principal, al rotar la imagen principal, el punto de inicio de la línea también se mueve. El método de especificación es el mismo tanto si se usa la misma imagen dos veces como si se registran imágenes distintas.

```ts
icons.setStyle({ anchor: [0.5, 1] });
icons.setLinkedImages([{
  id: 'pointer', image: arrow, width: 12, height: 12,
  mode: 'billboard', origin: { at: 'center' },
  distance: 36, bearing: 90, order: 1,
  leaderLine: { width: 2, color: [1, 1, 1, 1] },
}]);
const smoothOrbit = { mode: 'feedback', durationMs: 1200 } as const;
icons.updateLinkedImage('pointer', {
  bearing: { value: 180, interpolation: smoothOrbit },
  rotation: { value: 90, interpolation: smoothOrbit },
});
```

`bearing` es la dirección en la que se coloca el hijo respecto al padre, y `rotation` es el ángulo de rotación alrededor del propio ancla del hijo. Si el hijo es `billboard` o `billboard-perspective`, se especifica la dirección con 0 grados hacia arriba de la pantalla y en sentido horario. Incluso inclinándose el mapa, si se hace girar al hijo una vuelta completa a la misma distancia, en la pantalla dibujará un círculo. Si el hijo es `surface`, gira sobre el plano de la imagen padre, por lo que al inclinar el mapa, la trayectoria a lo largo de la superficie se verá contraída en la dirección de profundidad.

También se pueden especificar interpolaciones distintas para la distancia (`distance`) y la opacidad (`opacity`). Para establecer el origen en el ancla del padre, pase `origin: { at: 'anchor' }`; para establecer otro subimagen como padre, pase `origin: { image: 'pointer', at: 'center' }`. La distancia y el ancho de línea están en las mismas unidades que `sizeUnit` de la capa.

Para cambiar el tamaño de la imagen hija, use `icons.updateLinkedImage('pointer', { width: 18, height: 18 })`. En imágenes con línea de referencia, el grosor de la línea también puede modificarse mediante `leaderLineWidth`. Aunque se cambien el tamaño de la imagen y el grosor de la línea, se mantiene la distancia entre padre e hijo y la rotación en curso.

Se renderizan primero las imágenes con un valor `order` más pequeño. La imagen principal es 0 y las líneas están detrás de las imágenes de ambos extremos. Los modos de visualización del padre y del hijo pueden seleccionarse por separado. `surface` dibuja las imágenes siguiendo la superficie terrestre. Tanto `billboard` como `billboard-perspective` se dibujan paralelos a la pantalla, pero el último refleja la dirección de la imagen según la perspectiva de la cámara desde cada punto. Cuando se desea colocar texto o símbolos diferentes para cada punto, se especifican las imágenes en las imágenes secundarias con la forma `featureImages: [{ id: 'vehicle', image: arrow }]`. Con `icons.setLinkedImages([])` se eliminan conjuntamente las imágenes secundarias y las líneas.

Para colocar texto sobre una imagen giratoria, especifique `mode: 'parent-image'` en la imagen del texto. En este modo, la dirección superior de la imagen padre sirve como referencia para `bearing` y `rotation`. Por ejemplo, con `bearing: 90`, el texto colocado a la derecha se mantendrá visible en el lado derecho de la imagen incluso mientras la imagen padre gira.

Las etiquetas superpuestas con fondo y texto de esta manera se agrupan por punto y se renderizan en orden desde las etiquetas más lejanas. Cuando dos etiquetas se superponen, el fondo delantero cubre el texto trasero. Si el fondo es semitransparente, el texto trasero se verá a través de él en proporción correspondiente. El `order` del texto determina el orden dentro de una sola etiqueta, mientras que el `order` del fondo decide el orden de superposición de la etiqueta completa con otras imágenes.

## Reducir la opacidad de los iconos con la distancia a la cámara

Especifique la distancia a partir de la cual comienza a desvanecerse (`startMeters`) y la distancia a la que desaparece completamente (`endMeters`) en metros para `icons.setDistanceFade`. Especifique un valor de distancia de inicio mayor o igual a 0 y un valor finito mayor que la distancia de inicio para la distancia de finalización.

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

En este ejemplo, los puntos dentro de 8 500 m de la cámara se muestran con la opacidad original, a la mitad a 9 250 m y transparentes a 10 000 m o más. Solo `vehicle` comienza a desvanecerse a partir de 4 250 m y desaparece a los 5 000 m.

La distancia incluye la diferencia de elevación entre la cámara y el punto. Cuando la cámara o el punto se mueven, la opacidad cambia según la posición de renderizado en cada vista. Las imágenes secundarias y las líneas de referencia que pertenecen al mismo punto también se multiplican por el mismo coeficiente de opacidad correspondiente. Se puede desactivar el desvanecimiento por distancia con `icons.setDistanceFade(null)`.

## Dibuja texto a lo largo de una línea

Para mostrar texto a lo largo de una carretera o ruta marítima, genere una imagen con el texto en horizontal y regístrela con `addIcon`. En este ejemplo se muestra «Ruta» al sur del cuadrado. `width` y `height` se expresan en píxeles CSS en pantalla. La ruta debe ser lo bastante larga para que quepa la etiqueta.

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('Ruta', 32, 12);
const caption = await data.addIcon({
  id: 'route-label', image: ink.getImageData(0, 0, 64, 24),
});
icons.setLineLabels([{
  image: caption, width: 64, height: 24,
  path: data.createLineLabelPath([
    { lng: -22, lat: -12 }, { lng: 0, lat: -15 }, { lng: 22, lat: -12 },
  ]),
}]);
```

Las etiquetas de ruta aparecen en el punto medio del segmento que se ve más largo en la pantalla y giran siguiendo las curvas de la ruta. Si se especifica `placement: 'fixed'` para cada etiqueta, se puede fijar su posición en el punto medio de toda la ruta proporcionada. Si el centro queda fuera de la pantalla o oculto por el relieve, esa etiqueta no se mostrará. Si se especifica `rotation: 'viewport'`, el texto se mantendrá horizontal en cualquier configuración.

La ruta devuelta por `data.createLineLabelPath` puede mostrarse en otras vistas que utilicen los mismos datos. `setLineLabels` reemplaza colectivamente las etiquetas de esa capa. Puede eliminarse mediante `icons.setLineLabels([])`.

![Flecha amarilla hacia la derecha y la palabra japonesa que significa «ruta» a lo largo del recorrido.](../../images/marker-and-label.png)

## Seleccionar iconos y etiquetas

`map.pickSymbol({ x, y })` recibe píxeles CSS desde la esquina superior izquierda del lienzo. Devuelve el símbolo en primer plano del último fotograma o `undefined`. `layerId` identifica la capa. Para `icon`, `id` identifica el punto. Para `line-label`, identifica la etiqueta o, en su defecto, la imagen. Con `sourceLayer` y `featureId` puede consultar el objeto MVT original.

Las capas del mismo `group` reservan espacio por `priority` descendente. El valor predeterminado es 0. En caso de empate gana la capa superior. Use `preferredId` para dar preferencia a un símbolo, omítalo para restablecer el orden o pase `null` para permitir superposiciones.

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' });
map.setSymbolLayout('towns', null);
```
