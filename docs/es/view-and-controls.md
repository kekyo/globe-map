# Cambio de perspectiva y coordenadas de la superficie

Se especifica la posición de la cámara con longitud `lng`, latitud `lat` y altura `z`. La longitud y latitud están en grados, y la altura en metros. En el siguiente ejemplo, se utilizan el `map` y el `canvas` de `main.ts`, donde se dibujó un cuadrado en el tutorial. [Dibujar un cuadrado en el globo terráqueo](./tutorial.md#dibujar-un-cuadrado-en-el-globo)

## Mover la cámara

Basta con pasar a `setView` las propiedades que desea cambiar. Este ejemplo baja la cámara y la gira 25° en sentido horario desde el norte. El ángulo `pitch` indica la inclinación hacia el horizonte. A 0° la cámara apunta directamente hacia abajo. El intervalo permitido depende de la altitud.

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

El punto de vista inicial se mostrará en la posición especificada desde el primer fotograma. `setView`, `rotateBy`, `tiltBy` y `scaleAltitude` alcanzan el objetivo por defecto en 180 milisegundos. Si se especifica el mismo elemento durante el proceso, se dirigirá desde el valor de visualización actual hacia el nuevo objetivo. `getView()` devuelve el valor de visualización actual, por ejemplo, `getViewInterpolationState().bearing.target` devuelve la dirección del objetivo.

Para cambiar el tiempo, especifique `cameraMotion: { durationMs: 250 }` al crear el mapa. Especificar `cameraMotion: false` hace que las operaciones sin interpolación explícita se reflejen inmediatamente. También se puede elegir la acción inmediata para cada elemento con `map.setView({ bearing: { value: 90, interpolation: null } })`.

Para ampliar o reducir alrededor de un punto específico de la superficie, pase la escala y la posición en pantalla como en `map.zoomBy(0.5, { x, y })`. Con una escala de 0.5, la altura se reduce a la mitad. Si la altura calculada queda por debajo de la altura mínima del mapa, se detendrá en la altura mínima. Para cambiar la altura manteniendo las coordenadas geográficas, utilice `map.scaleAltitude(0.5)`.

Cuando se establezcan límites superior e inferior para la altura, ambos deben especificarse en metros al crear el mapa, como `limits: { minAltitude: 200, maxAltitude: 8_000_000 }`. Para moverse a altitudes conocidas desde botones como "Acercar hasta el bloque", utilice `map.zoomTo(1200)`, y para rotar en ángulos constantes, use `map.rotateBy(15)` o `map.tiltBy(5)`.

`panBy` y `orientBy` mueven el punto de la superficie terrestre agarrado hasta una posición especificada en la pantalla. `zoomTo` y `zoomBy` mantienen el punto de la superficie terrestre justo debajo del puntero en cada fotograma. El zoom interpola la altura de forma logarítmica. Girar la rueda de forma continua multiplica la siguiente magnificación por la altura objetivo hasta ese momento. Cuando ya no se puede seguir una posición especificada con el horizonte o el límite de latitud, se mueve dentro del rango de seguimiento disponible.

## Controles del puntero

El siguiente control de operación se habilita con `attachPointerControls(map, canvas)` en el tutorial.

| Operación | Movimiento del mapa |
| --- | --- |
| Arrastrar la superficie terrestre | El punto capturado sigue al puntero |
| Rueda | Zoom in y out centrado en la posición del puntero |
| Arrastrar la superficie terrestre manteniendo presionada Shift | Cambiar la orientación centrado en el punto visible en el centro de la pantalla |
| Arrastrar hacia arriba y abajo manteniendo presionada Ctrl | Arrastre hacia arriba para inclinar la cámara hacia el horizonte y hacia abajo para volver a mirar en vertical |
| Rueda manteniendo presionada Ctrl | Cambiar la altura manteniendo la latitud y longitud de la perspectiva |

Al hacer un desplazamiento (pan) y rotar con Shift + arrastre, si se mueve rápidamente y se suelta, se desliza brevemente y se detiene. Incluso al inclinar y rotar el mapa, el punto de la superficie terrestre que estaba en el centro cuando se inició el arrastre permanece en el centro debido a la inercia mientras gira. La velocidad se calcula a partir de la hora y la posición registradas en los eventos del ratón. Cuando hay menos entradas recientes, durante ajustes finos o después de detener y soltar el puntero, se detiene en esa posición. La distancia de deslizamiento se limita según la distancia realmente movida justo antes de soltar. El deslizamiento termina con el siguiente arrastre o cambio de enfoque. Para detener solo la inercia mientras se usa la interpolación de cámara, especifique `cameraMotion: { inertia: false }` al crear el mapa.

Las teclas asignadas al arrastre y al desplazamiento con la rueda pueden modificarse por vista. Se especifican teclas separadas para la rotación y la inclinación. Si se presionan ambas y se arrastra, la acción de la tecla presionada primero continuará hasta que se suelte el puntero. Si no se conoce el orden de pulsación, la inclinación tendrá prioridad. Las teclas disponibles son `Shift`, `Control`, `Alt` y `Super`. Para la tecla Command o la tecla Windows, se especifica `Super`.

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

En el `GlobeView` de React, se pueden pasar las mismas configuraciones a la propiedad `controls`.

Para detener temporalmente las interacciones, llame a `controls.release()` devuelto por `attachPointerControls`. Las llamadas a `setView` y `zoomTo` desde otros componentes siguen siendo válidas. Para reanudar las operaciones con el puntero, vuelva a llamar a `attachPointerControls` en el mismo lienzo.

### Gestos táctiles

`attachPointerControls(map, canvas)` usa el modo `direct` de forma predeterminada. Arrastre con un dedo para desplazar el mapa. Si lo suelta con rapidez, el mapa sigue moviéndose brevemente. Con dos dedos se sujeta el punto de la superficie que queda entre ambos.

- Separe los dedos para acercarse y júntelos para alejarse. Mueva el punto medio para desplazar el mapa mientras cambia el zoom o gira.
- Para inclinar la vista, empiece moviendo ambos dedos juntos hacia arriba, en dirección al horizonte, o hacia abajo para volver a la vista cenital. Levante los dedos antes de pasar de la inclinación a otro gesto.
- El mapa gira solo en la medida en que el giro de los dedos supera los 15°. Un giro de 20° mueve el mapa 5°. A partir de ahí se pueden hacer pequeños ajustes en sentido contrario. La rotación se pausa si la separación es inferior a 48 píxeles CSS y se detiene al levantar los dedos.

Indique en `touch.rotationThreshold` un ángulo en grados igual o superior a cero. Asigne `false` a `touch.rotate`, `touch.zoom` o `touch.pitch` para desactivar por separado la rotación, el zoom con dos dedos o la inclinación.

### Desplazamiento de la página

En una página larga puede elegir `cooperative` para cada mapa. Deslice un dedo en vertical para recorrer la página. Para mover el mapa, apoye dos dedos antes de que empiece el desplazamiento. [Si el navegador ya desplaza la página](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior), levante los dedos y vuelva a apoyarlos. La inclinación está desactivada de forma predeterminada para permitir el desplazamiento vertical del mapa. Actívela con `pitch: true`.

Este ejemplo consulta la superficie en el punto tocado. `onTap` recibe las coordenadas en píxeles CSS desde la esquina superior izquierda del área de contenido del canvas.

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

Dos toques en un intervalo de hasta 300 ms y a una distancia de hasta 24 píxeles CSS reducen la altitud a la mitad en torno al segundo toque. Se aplican la misma altitud mínima y la misma interpolación de cámara que en `zoomBy`.

El dedo puede moverse hasta 4 píxeles CSS sin desplazar el mapa. Un toque simple llama a `onTap` una vez al terminar el plazo para el doble toque. Los dobles toques, los arrastres y los gestos con dos dedos no generan esta llamada. Con `doubleTapZoom: false` se desactiva el zoom por doble toque y se notifica cada toque al levantar el dedo.

## Consultar un punto al hacer clic

`pickSurface` devuelve la longitud, latitud y altitud de la superficie renderizada en la posición de la pantalla. Si apunta al espacio exterior o fuera del lienzo, devuelve `null`. El siguiente ejemplo es útil en un lienzo sin bordes, sin márgenes internos y sin transformaciones CSS.

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // Gestione la selección táctil en onTap.
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

Las coordenadas de pantalla tienen el origen en la esquina superior izquierda del área de renderizado del lienzo, y la unidad es píxeles CSS. Para obtener solo latitud y longitud, utilice `unproject`; para obtener la posición en pantalla a partir de latitud y longitud, utilice `project`. `project` también devuelve `null` si el punto no es visible.

Para vincular otro UI a los cambios de perspectiva, puede recibir la perspectiva modificada mediante `map.on('viewchange', listener)`. Llamando a la función de valor de retorno, se puede cancelar la suscripción.

Para interfaces de usuario que desean mostrar simultáneamente el objetivo y la posición actual del desplazamiento, se puede utilizar `map.observeViewInterpolation()`. Lea `z.current` y `z.target` con `getSnapshot()` y suscríbase a sus cambios con `subscribe`. Si desea actualizar las coordenadas de pantalla para el siguiente renderizado justo después de cambiar el tamaño de visualización del lienzo, puede llamar a `map.resize()`.
