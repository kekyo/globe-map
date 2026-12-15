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

## Consultar un punto al hacer clic

`pickSurface` devuelve la longitud, latitud y altitud de la superficie renderizada en la posición de la pantalla. Si apunta al espacio exterior o fuera del lienzo, devuelve `null`. El siguiente ejemplo es útil en un lienzo sin bordes, sin márgenes internos y sin transformaciones CSS.

```ts
canvas.addEventListener('click', (event) => {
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
