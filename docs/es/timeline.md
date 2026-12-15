# Usar la línea de tiempo (función experimental)

> Esta funcionalidad es aún experimental. La API puede ser modificada sin previo aviso.

La línea de tiempo permite seguir la ubicación más reciente de las entidades geográficas o seleccionar momentos pasados para reproducir el movimiento. Los proveedores se encargan de la búsqueda, visualización y notificaciones de cambios en el historial. Aunque se cambie el destino de almacenamiento del historial, la operación de reproducción desde la aplicación permanece igual.

## Seleccionar el destino de almacenamiento del historial

Aunque se comparta `GlobeData` para gestionar los datos geográficos, `PointView` para gestionar la visualización de las entidades geográficas es independiente para cada mapa. Al abrir el mismo historial en dos mapas, en uno se puede seguir la ubicación más reciente y en el otro se pueden examinar las observaciones pasadas.

```text
Visualización por mapa PointTimelineDisplay
└─ Operaciones comunes a todos los proveedores PointTimelineProvider
   ├─ Implementación integrada en memoria
   ├─ Adaptador estándar
   │  └─ Pasar registros externos con TypeScript PointTimelineSource
   └─ Proveedor externo que implementa el procesamiento de visualización
```

| Lugar y método para registrar las observaciones | Implementación seleccionada |
| --- | --- |
| La aplicación registra en bloque las observaciones locales | Historial en memoria confirmado `PointHistory` |
| La aplicación registra mientras recibe las observaciones | Historial en memoria en tiempo de recepción `PointLiveHistory` |
| El servidor registra de forma autónoma y la aplicación obtiene solo la cantidad necesaria para la visualización | `PointTimelineSource` y adaptador estándar |
| Realiza decodificación e interpolación de forma autónoma según el formato de distribución | Proveedores externos que implementan directamente `PointTimelineProvider` |

La implementación integrada evalúa el historial en la memoria de WebAssembly (WASM). Si los datos externos pueden pasarse como valores de TypeScript, el adaptador estándar puede encargarse de la transferencia y liberación hacia WASM. La aplicación no necesita saber cuándo el proveedor externo registra las observaciones.

[Demo del cronómetro](../../examples/timeline/) se inicia ejecutando `npm run dev --workspace=examples/timeline` en la raíz del repositorio. El mapa de la izquierda muestra la posición más reciente y el de la derecha la posición de reproducción. Las fuentes externas son servidores simulados que funcionan en Web Workers dentro del navegador.

## Mostrar la posición en el momento especificado

Utilizamos el mapa creado con [Colocar marcadores en un punto](./points-and-icons.md#colocar-un-marcador-en-un-punto) y la fuente `points`. Especifique la fecha y hora como el tiempo Unix en milisegundos UTC (tiempo universal coordinado). Primero, creamos un historial de un punto que estaba a 16° oeste a mediodía y a 16° este 10 segundos después.

```ts
const startUtc = Date.UTC(2026, 0, 1, 12);
const endUtc = startUtc + 10_000;
const observations = [-16, 16].map((lng, index) => ({
  kind: 'sample' as const, id: 'vehicle', utcTimeMs: startUtc + index * 10_000,
  endUtcTimeMs: null, segment: 'trip',
  point: { id: 'vehicle', lng, lat: 0, z: 0, attributes: {} },
}));
const track = data.createPointHistory(observations);
const pointView = map.getPointView(points);
const options = { interpolation: { maxGapMs: 10_000 } };
let display = pointView.createTimelineDisplay(track, options);
const showTime = (utcTimeMs: number) => display.seek(utcTimeMs);

const slider = document.createElement('input');
slider.type = 'range';
slider.min = '0';
slider.max = '10000';
slider.step = '1';
slider.value = '5000';
slider.setAttribute('aria-label', 'Tiempo transcurrido desde el inicio (milisegundos)');
slider.oninput = () => showTime(startUtc + Number(slider.value));
canvas.after(slider);
showTime(startUtc + Number(slider.value));
```

La primera visualización es a las 12:00:05. La flecha aparece en el meridiano 0 y se mueve hacia los lados al mover el control deslizante. `maxGapMs` es el límite superior del intervalo de observación que la aplicación permite para la interpolación. En este ejemplo, conecta dos observaciones que pertenecen al mismo intervalo `'trip'`. En una muestra normal, si se omite la interpolación, se muestra el valor de la observación inmediatamente anterior.

Al cargar archivos divididos, inicie la carga con `data.beginPointHistory()` y pase cada parte a `append()`. `finish()` devuelve un historial confirmado.

## Cambiar a un historial externo con el mismo control deslizante

Este es un ejemplo que devuelve asincrónicamente los dos elementos anteriores en lugar del origen de distribución. Implementa la búsqueda y lectura de horas, y pasa el resultado al adaptador estándar mediante `data.createPointTimelineProvider()`. Para la posición más reciente, utiliza una lista de puntos evaluados, para la visualización histórica, emplea registros de observación que incluyen el contexto anterior y posterior a la posición de reproducción.

```ts
import type { PointTimelineSource } from 'globe-map';

const source: PointTimelineSource = {
  getRange: async () => ({ startUtcTimeMs: startUtc, endUtcTimeMs: endUtc }),
  getLatestTime: async () => endUtc,
  getAdjacentRecordTime: async (time, direction) => {
    const times = [startUtc, endUtc];
    return direction === 'next'
      ? times.find(t => t > time) ?? null
      : times.reverse().find(t => t < time) ?? null;
  },
  read: async ({ time, interest }, signal) => {
    signal.throwIfAborted();
    if (time === null) {
      return {
        kind: 'snapshot', utcTimeMs: endUtc, status: 'ready',
        rows: [{
          point: observations[1].point,
          record: { id: 'vehicle', lifetime: 1,
            observedUtcTimeMs: endUtc, interpolation: null },
        }],
      };
    }
    if (time < startUtc || time > endUtc || interest.time.kind !== 'range') {
      return { kind: 'snapshot', utcTimeMs: time, status: 'out-of-range', rows: [] };
    }
    return {
      kind: 'window', clock: 'event', generation: 1, records: observations,
      range: {
        startUtcTimeMs: Math.max(startUtc, interest.time.startUtcTimeMs),
        endUtcTimeMs: Math.min(endUtc, interest.time.endUtcTimeMs),
      },
    };
  },
};
const remote = data.createPointTimelineProvider(source, { windowMs: 10_000 });
display.release();
display = pointView.createTimelineDisplay(remote, options);
display.subscribe(state => {
  console.log(state.status, state.requestedTime, state.displayedTime);
  if (state.status === 'error') console.error(state.error);
});
showTime(startUtc + Number(slider.value));
```

El control deslizante apunta al mismo momento, una vez finalizada la obtención, aparecen las flechas en la misma ubicación. Lo que cambia es el historial utilizado para la visualización. El proceso no incluye la copia de registros entre destinos de almacenamiento. Llamando a `display.followLatest()`, se sigue el valor más reciente del historial. Mover el control deslizante devuelve la visualización al momento especificado.

`seek()` devuelve el estado en el lugar. La evaluación también se completa en el lugar para el historial en memoria y los intervalos ya obtenidos. Si es necesario obtener datos desde el exterior, por favor reciba la finalización con `subscribe()`. Llamar a la función de valor de retorno detiene las notificaciones.

| Estado | Operaciones de la pantalla y la aplicación |
| --- | --- |
| `ready` | La visualización está confirmada. `count` es el número de puntos, `expiredCount` es el número de elementos con fecha de caducidad. Puede consultar las coordenadas, la altura, la hora de observación original y las horas de ambos extremos utilizadas en la interpolación con `getSelected(id)`. |
| `pending` | Durante la obtención, se mantiene la visualización anterior. `requestedTime` es el momento solicitado y es `null` durante el seguimiento más reciente. `displayedTime` es el momento actualmente visualizado. |
| `empty` | No hay puntos que coincidan con las condiciones especificadas. |
| `gap` | Hay datos faltantes en el registro. No se realiza interpolación cruzando los datos faltantes. |
| `out-of-range` | El momento especificado está fuera del rango de registro. |
| `error` | Se mantiene la visualización anterior debido a un fallo en la obtención o validación de entrada. Puede consultar `error` e intentar de nuevo con `refresh()`. |

## Botón de reproducción y marcas de la línea de tiempo

`createTimelineCalculation()` calcula la posición de reproducción. Al pulsar el botón, se reproduce desde la posición actual hasta la última observación a doble velocidad, al pulsarlo de nuevo, se reproduce desde el principio. La solicitud de fotogramas y la actualización del control deslizante son responsabilidad de la aplicación. En este ejemplo, no se superponen siguientes saltos durante la obtención, y al finalizar la obtención, se avanza a la posición correspondiente al tiempo transcurrido.

```ts
import { createTimelineCalculation, createTimelineMarksCalculation } from 'globe-map';

const playback = createTimelineCalculation(data.heightGrids);
const play = document.createElement('button');
play.textContent = 'Reproducir a 2×';
slider.after(play);
let frame = 0;
play.onclick = () => {
  cancelAnimationFrame(frame);
  const anchor = playback.start(startUtc, endUtc, startUtc + Number(slider.value));
  let clock: number | undefined;
  const tick = (now: number) => {
    clock ??= now;
    const { status } = display.getState();
    if (status === 'error') return;
    if (status !== 'pending') {
      const next = playback.advance(anchor.utcTimeMs, clock, now, 2, endUtc);
      slider.value = String(next.utcTimeMs - startUtc);
      showTime(next.utcTimeMs);
      if (!next.playing) return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
};
slider.addEventListener('input', () => cancelAnimationFrame(frame));
window.addEventListener('pagehide', () => cancelAnimationFrame(frame));

const marks = createTimelineMarksCalculation(data.heightGrids);
marks.prepare(startUtc, endUtc, 360, [
  { value: startUtc, label: '12:00:00' },
  { value: endUtc, label: '12:00:10' },
], 'Seleccionado');
console.table(marks.layout(startUtc + 5000));
marks.release();
```

En el ejemplo de las marcas, se colocan etiquetas en ambos extremos y en el momento de selección de un eje temporal de 360 píxeles CSS de ancho. El valor de retorno de `layout()` es el momento, el ancho y la posición de cada etiqueta. La cadena de texto y el estilo de las etiquetas se deciden en la aplicación.

## Buscar los momentos de registro anteriores y posteriores

Si buscas la siguiente grabación desde la posición de los 5 segundos desde el inicio, el control deslizante avanza hasta los 10 segundos, donde hay la segunda observación. Dado que las búsquedas externas pueden tardar, recibimos los resultados con `await`.

```ts
const nextTime = await display.getAdjacentRecordTime(startUtc + 5000, 'next');
if (nextTime !== null) {
  slider.value = String(nextTime - startUtc);
  showTime(nextTime);
}
```

La dirección de búsqueda se puede elegir entre `'previous'` y `'next'`. Se saltan las grabaciones con la misma hora especificada y se devuelve `null` cuando se agotan los candidatos. `getRange()` devuelve el rango de todo el historial mantenido, mientras que `getLatestTime()` devuelve la hora de la última observación. Si la fecha de caducidad de la observación es posterior a la última grabación, los extremos de ambos difieren.

Para buscar múltiples destinos de guardado juntos, pase la visualización de cada mapa a `combinePointTimelines([left, right])`. Se pueden obtener el momento más reciente, los momentos de registro anterior y posterior, y el rango que cubre todo, de las candidatas de cada historial. Solo con los extremos del rango no se puede saber si hay omisiones en el registro o si existen intervalos comunes a todo el historial.

Para consultar conjuntamente el historial en memoria y la programación de distribución, utilice `data.createRecordTimeQuery()`. Pasa una lista de fechas y horas o los valores de inicio, fin e intervalo a `data.createRecordTimeSchedule()` y busca junto con el historial devolviendo `{ kind: 'schedule', schedule }`. El `range` es el rango de registro, `latestTime` es la hora más reciente, `resolveRange` es el rango de visualización que incluye la hora seleccionada y `coverageBins` es la operación para consultar la distribución de los registros divididos por un ancho especificado. Cuando termines, llama a `release()` tanto para la búsqueda como para la programación de distribución. [Búsqueda de la hora de registro](../../globe-map/src/record-time-types.ts)

## Investigar las observaciones recibidas posteriormente

`receivedUtcTimeMs` indica cuándo se recibieron los datos y `eventUtcTimeMs` cuándo se hizo la observación. Con `clock: 'event'` puede consultar incluso las observaciones que llegan tarde por su hora original. En este ejemplo, la observación del segundo 5 llega en el segundo 11. Al crear una nueva visualización de la línea de tiempo, se cierra automáticamente la anterior de la misma vista.

```ts
cancelAnimationFrame(frame);
const budget = data.createPointLiveHistoryBudget(1024 * 1024);
const live = data.createPointLiveHistory({ clock: 'event', retentionMs: 60_000 }, budget);
const receive = (eventMs: number, receiptMs: number, lng: number) => {
  live.accept({
    eventUtcTimeMs: startUtc + eventMs, receivedUtcTimeMs: startUtc + receiptMs,
    points: [{ id: 'vehicle', lng, lat: 0, z: 0, attributes: {},
      observedUtcTimeMs: startUtc + eventMs }],
  });
};
receive(0, 0, -16);
receive(10_000, 10_000, 16);
display = pointView.createTimelineDisplay(live, options);
display.seek(startUtc + 2500);
console.log(display.getSelected('vehicle')?.point.lng);
receive(5000, 11_000, -3);
console.log(display.getSelected('vehicle')?.point.lng);
console.log(await display.getAdjacentRecordTime(startUtc + 2500, 'next'));
display.followLatest();
```

La longitud del momento 2.5 segundos cambia de 8 grados oeste a 9.5 grados oeste, y el siguiente registro cambia de 10 segundos a 5 segundos. La observación más reciente permanece en 10 segundos. Cuando llegan notificaciones de adición o corrección de registros, la visualización del momento especificado se reevalúa con el mismo momento. Mientras se sigue lo más reciente, se releen los valores más recientes.

Para fijar los resultados de observación en curso, llame a `display.pin()` después de completar la adquisición. Si llega una notificación de cambios mientras está fijado, `display.getState().stale` se establecerá en `true`. Para reflejar los cambios, desactive la fijación mediante `display.unpin()`.

`accept()` acepta todos los puntos de ese momento. Si solo llegan las diferencias de inserción, actualización y eliminación, utilice `acceptBatch()`. El período de retención y el límite de memoria pueden seleccionarse en la aplicación. Si busca según la hora de recepción, especifique `clock: 'arrival'`. Incluso mientras se detiene la grabación, los valores más recientes pueden cambiar.

### Terminar la reproducción

`pointView.followSource()` cierra la visualización del historial y devuelve el mapa a la fuente original `points`. Para cerrar solo la visualización, use `display.release()`. Ambos finalizan la suscripción a dicha visualización y la obtención de datos pendientes. Libere los historiales compartidos después de que el último usuario haya terminado de utilizarlos.

```ts
cancelAnimationFrame(frame);
play.remove();
slider.remove();
pointView.followSource();
playback.release();
track.release();
live.release();
budget.release();
```

## Crear proveedores externos en TypeScript

### Conectarse al proveedor de distribución

A partir de aquí, este es un ejemplo independiente que utiliza el [cliente de comunicación del demo](../../examples/timeline/providers/server-client.ts). Coloque la siguiente función en `examples/timeline/providers/source.ts`. Si utiliza su propia fuente, reemplace el destino de conexión de cada método. Pasa un `signal` al procesamiento de comunicación para poder cancelar la solicitud cuando ya no sea necesaria.

```ts
import type { PointTimelineSource } from 'globe-map';
import type { DemoServerClient } from './server-client.ts';

export const createSource = (client: DemoServerClient): PointTimelineSource => ({
  getRange: async signal => await client.getRange(signal),
  getLatestTime: async signal => await client.getLatestTime(signal),
  getAdjacentRecordTime: async (time, direction, signal) =>
    await client.getAdjacentRecordTime(time, direction, signal),
  read: async (request, signal) => await client.read(request, signal),
});
```

Conéctalo de la siguiente manera desde una aplicación que tenga preparada una vista y una fuente de entidades geográficas. El inicio del intervalo para probar el retraso en el demo es 0 milisegundos. Al centrar la vista en las cercanías de la estación de Nagoya, puedes verificar la entidad geográfica en el instante de 2.5 segundos.

```ts
import { createClient } from './providers/server-client.ts';
import { createSource } from './providers/source.ts';

const client = createClient();
const reader = createSource(client);
const provider = data.createPointTimelineProvider(reader, {
  windowMs: 10_000, maxBytes: 1024 * 1024,
});
const past = map.getPointView(points).createTimelineDisplay(provider, {
  interpolation: { maxGapMs: 10_000 },
});
past.seek(2500);
```

### Elegir el formato de los resultados

`read()` devuelve uno de los siguientes para cada solicitud. Si `request.time` es `null`, es seguimiento en tiempo real. `request.interest` es la región y el intervalo de tiempo objetivo, y `request.options` son las condiciones de visualización como interpolación y caducidad.

| Formato | Lo que devuelve el proveedor | Opciones en la demostración |
| --- | --- | --- |
| `PointTimelineSnapshot` | Todas las entidades geográficas e información de observación evaluadas para el momento y la región objetivo especificados. Cada ID se incluye solo una vez. | External / Snapshot |
| `PointTimelineWindow` | Registros de observación que permiten reconstruir intervalos continuos que incluyen el momento especificado. El adaptador estándar realiza la interpolación en WASM. | External / Window |

Al devolver una lista de puntos, el origen determina la interpolación y la caducidad. Distinga entre resultados sin puntos: `empty`, `gap` y `out-of-range`. Si falla la comunicación, lance una excepción.

Para la reproducción continua, es adecuado obtener datos por intervalos. `windowMs` es el ancho de tiempo para pre-cargar centrado en la posición de reproducción. Los intervalos devueltos deben ajustarse al rango solicitado y separarse en los cambios de la base de datos (ausencia de registros, referencia temporal (`clock`), y generación (`generation`) al reanudar el registro). Para el seguimiento en tiempo real, devuelva una lista de puntos.

Para los puntos presentes al inicio del intervalo, incluya la observación inmediatamente anterior y también los puntos sin marca de tiempo. Conserve las eliminaciones del intervalo, el orden entre observaciones simultáneas y la primera observación posterior necesaria para interpolar al final. Si un punto se eliminó y volvió a registrarse, use `lifetimes` para indicar a qué registro del punto corresponde la primera observación que envía. Si omite el campo, la numeración empieza en 1. Respete el `segment` que identifica la continuidad del movimiento, la caducidad, la hora de emisión y el método de interpolación originales.

El adaptador estándar mantiene por vista un solo intervalo. Si la historia supera el límite de `maxBytes`, se libera ese intervalo después de la visualización. Con `past.getCacheStats()` se pueden verificar el número de llamadas, el número de reutilizaciones, la cantidad almacenada y la capacidad total de memoria WASM.

### Añadir notificaciones de actualización

Después de crear el `reader` del ejemplo de conexión, añada el siguiente código y pase `updating` como primer argumento a `createPointTimelineProvider()`. La implementación del [demo](../../examples/timeline/providers/demo-source.ts) también recibe notificaciones de la misma manera.

```ts
import type { PointTimelineSource } from 'globe-map';

const updating: PointTimelineSource = {
  ...reader,
  subscribe: (interest, listener) => client.subscribe(interest, listener),
  subscribeIndex: listener => client.subscribeIndex(listener),
};
```

`subscribe()` inicia la suscripción antes de la primera lectura. El emisor debe llamar a `listener()` solo después de que pueda leer los registros modificados. Para poder modificar las condiciones de suscripción con `setInterest()` y cancelar la suscripción con `release()`, se habilita esta funcionalidad. Incluso durante la reconexión, las notificaciones permiten capturar cambios ocurridos durante la desconexión. En emisores que no envían notificaciones, la aplicación puede llamar a `past.refresh()`.

Si solo cambian la hora actual o el rango de registro fuera del mapa, puede notificar los cambios en los resultados de la búsqueda mediante cualquier `subscribeIndex()`. La aplicación puede suscribirse únicamente a esta notificación con `past.subscribeIndex?.(listener)`.

### Seleccionar las actualizaciones que afectan al mapa

Una tesela es una región rectangular de la superficie terrestre delimitada por latitudes y longitudes. `getTimelineTiles()` tiene en cuenta la inclinación y la rotación de la vista para seleccionar las teselas que cubren la superficie visible con un margen adicional. Añada el siguiente código después de crear `past` en el ejemplo de conexión.

```ts
import { getTimelineTiles } from 'globe-map';

import { flightId } from './server/simulator.ts';

const updateArea = () => {
  const tiles = getTimelineTiles(map, { maxTiles: 64 });
  past.setInterest({ tiles, trackedIds: [flightId] });
};
updateArea();
const offView = map.on('viewchange', updateArea);
const offIdle = map.on('idle', updateArea);
```

Los aviones visibles a través de la superficie terrestre se rastrean especificando sus IDs en `trackedIds`. Si no se puede restringir la región de manera segura, se puede suscribir a la configuración inicial de todo el mundo. Al cambiar el área, se obtiene una nueva lista, por lo que también se muestran los puntos que no se están moviendo.

El servidor notifica los cambios que afectan a las teselas y los intervalos de tiempo de la suscripción. También envía notificaciones cuando un punto sale del área o cuando la ruta cruza el área incluso si ambos extremos están fuera del área. En las correcciones y eliminaciones, se examinan las rutas antes y después del cambio. [Ejemplo de selección de destino](../../examples/timeline/server/subscriptions.ts)

Al finalizar, detenga la supervisión del mapa con `offView()` y `offIdle()`, y cierre la visualización con `past.release()`. Cuando no queden visualizaciones que utilicen un cliente de comunicación, llame a `client.release()`.

### Implementar la visualización en un proveedor propio

[Implementación de External / Custom](../../examples/timeline/providers/demo-provider.ts) implementa directamente `PointTimelineProvider`. Con `createDisplay(target)`, crea un `PointTimelineRenderer` para cada mapa, asumiendo la gestión de la búsqueda temporal, la obtención, la suscripción y la administración de las verificaciones y el almacenamiento en caché necesarios.

`render(request, signal)` pasa el resultado recibido directamente a la `target` de destino una sola vez. Para listas evaluadas, use `target.snapshot()`, y para historiales confirmados, use `target.history()`. Si desea pasar resultados seleccionados del historial en recepción, use `target.latest()` para el valor más reciente y `target.evaluation()` para evaluaciones en un momento específico. [Interfaz pública](../../globe-map/src/point-timeline-types.ts) · [Visualización del historial en recepción](../../globe-map/src/point-live-projection-types.ts)

El destino del renderizado es propiedad de la vista. El historial y los resultados de selección en WASM están limitados a aquellos creados con el mismo `GlobeData`. El destino del renderizado solo presta los resultados durante las llamadas síncronas. Libere cualquier historial o resultado de selección temporal creado por usted en `finally` y, al cerrar la vista, finalice las suscripciones y la comunicación mediante `release()` del renderizador.
