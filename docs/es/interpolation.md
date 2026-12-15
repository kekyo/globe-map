# Interpolar el movimiento de los puntos

Si el intervalo para actualizar la posición es largo, el icono saltará a la siguiente coordenada. Al especificar el tiempo de interpolación, se calculan las posiciones a mostrar durante ese intervalo y el icono se mueve suavemente. Se puede elegir entre `feedback`, que predice la posición hasta la coordenada especificada, y `feedforward`, que predice la siguiente posición utilizando la cantidad de movimiento desde la última vez.

## Mover las dos flechas

Se utilizan `points` e `icons` hasta "Colocar un marcador en un punto". Al agregar el siguiente ejemplo, las flechas superior e inferior se moverán simultáneamente desde la misma longitud. Se puede reproducir tantas veces como se desee con el botón. [Preparación del marcador](./points-and-icons.md#colocar-un-marcador-en-un-punto)

```ts
const moveMarkers = () => {
  points.replace([
    { id: 'arrival', lng: -16, lat: 6, z: 0 },
    { id: 'prediction', lng: -16, lat: -6, z: 0 },
  ]);
  const startMs = performance.now();
  points.updateMany([
    { id: 'arrival', lng: { value: 0, interpolation: { mode: 'feedback', durationMs: 1600 } } },
    { id: 'prediction', lng: { value: 0, interpolation: { mode: 'feedforward', durationMs: 1600 } } },
  ], startMs);
};

const replay = document.createElement('button');
replay.textContent = 'Volver a reproducir';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

Dado que la entrada anterior era 16° Oeste y la entrada actual es 0° de longitud, esto representa un desplazamiento de 16° hacia el este. La flecha superior se detiene en la entrada actual (0° de longitud), mientras que la flecha inferior se detiene en 16° de longitud este, sumando la misma cantidad de desplazamiento una vez más. Ambos son interpolaciones lineales de 1 600 milisegundos.

![Dos flechas se mueven desde 16° Oeste hacia el este. La flecha superior se detiene en 0° de longitud, mientras que la flecha inferior avanza hasta 16° de longitud este.](../../images/interpolation.webp)

| Flecha | Al inicio | Después de 800 milisegundos | Después de 1 600 milisegundos |
| --- | --- | --- | --- |
| Arriba (`feedback`) | 16° Oeste | 8° Oeste | 0° |
| Abajo (`feedforward`) | 16° Oeste | 0° | 16° E |

## Configuración de la hora de actualización y la interpolación

El segundo argumento de `updateMany` es medido en milisegundos con el mismo reloj que `performance.now()`. Si se omite, se utiliza la hora actual. Si se pasan las siguientes coordenadas a mitad de camino, se dirigirá desde la posición de visualización actual hacia el nuevo punto final.

Si se pasa solo el valor numérico para el mismo elemento en el mismo punto, se hereda la configuración de interpolación anterior. En el siguiente ejemplo, se desactiva la interpolación de la flecha superior y se desplaza inmediatamente a 8° de longitud oeste. Las coordenadas en visualización se pueden verificar con `current` de `getPointState`.

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

También se puede usar el mismo formato para la altura de la cámara o la opacidad de las capas. Por ejemplo, `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })` hace que las flechas se vuelvan semitransparentes en medio segundo. El método para mostrar posiciones pasadas especificando la fecha y hora de observación se trata en la guía de historial. [Operar la línea de tiempo](./timeline.md)

## Seleccionar una ruta sobre la superficie del globo terráqueo

Para desplazamientos de larga distancia, puede elegir interpolar la longitud y la latitud por separado o moverse a lo largo del arco de un gran círculo que pasa por dos puntos. Un gran círculo es el círculo resultante de cortar la esfera con un plano que pasa por el centro de la Tierra. A continuación se muestra un ejemplo en el que se combina la longitud y la latitud de `arrival` en `horizontal` y se mueve a lo largo del arco del gran círculo más corto.

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

`easing` especifica la variación de la velocidad durante el movimiento. Aquí se mueve lentamente cerca del punto inicial y final. Al actualizar con `horizontal`, se omiten los mismos valores de `lng` y `lat` de la actualización. La altura `z` puede actualizarse de forma independiente. Si desea añadir altura en medio del trayecto, especifique la altura a añadir en el punto medio de la trayectoria en metros en la configuración de interpolación de `z`, como `path: { type: 'arc', height: 1000 }`.
