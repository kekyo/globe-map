# Mostrar un mapa con React

En una aplicación React, se cargan dos componentes desde `globe-map/react`. `GlobeDataProvider` pasa los datos geográficos a los hijos y `GlobeView` crea un solo lienzo para dibujar esos datos. El ejemplo de este capítulo puede probarse añadiendo la biblioteca con `npm install globe-map` a una aplicación que utilice React y React DOM.

## Colocar el mapa en la página

Al colocar este componente en la página, aparecerá un globo centrado en Japón. `GlobeDataProvider` prepara los datos y `controls` habilita el arrastre, la rueda y los gestos táctiles. La altura se especifica mediante CSS.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="Globo terráqueo cerca de Japón"
      controls
    />
  </GlobeDataProvider>
);
```

Omita `controls` o asígnele `false` para mostrar un mapa sin controles. Con `controls={true}` puede mover el mapa con un dedo. Para desplazar la página verticalmente con un dedo sobre el mapa, sustituya `controls` en el ejemplo anterior por esta propiedad.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

Así se puede mover el mapa y cambiar el zoom con dos dedos. La rotación y la inclinación quedan desactivadas. Pase una función a `touch.onTap` para seleccionar una ubicación. `GlobeView` admite [los mismos ajustes que `attachPointerControls`](./view-and-controls.md#gestos-táctiles).

## Preparar los datos y superponerlos al mapa

Para mostrar carreteras y nombres de lugares, regístrese el proveedor de datos del mapa como «fuente» y especifique el método de renderizado como «capa» en la vista. A continuación, un ejemplo de una pantalla completa que utiliza ráster tiles de OpenStreetMap. Coloque `<div id="root"></div>` en el HTML de la aplicación y escriba el siguiente código en `main.tsx` para ejecutarlo en el navegador.

Al llamar a `useGlobeSession()` como hijo de `GlobeView`, se puede obtener el mapa de esa vista. Los `CreditLinks` de este ejemplo suscriben `map.observeAttributions()` y actualizan los enlaces y el texto según las atribuciones de las capas visibles. [useSyncExternalStore de React](https://react.dev/reference/react/useSyncExternalStore)

```tsx
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { createGlobeData, type GlobeMap } from 'globe-map';
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const data = await createGlobeData();
const osm = data.addSource({
  id: 'osm', type: 'raster-xyz', tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256, minZoom: 0, maxZoom: 19,
  attributions: [{ text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' }],
});

const CreditLinks = ({ map }: { map: GlobeMap }) => {
  const { subscribe, getSnapshot } = map.observeAttributions();
  const credits = useSyncExternalStore(subscribe, getSnapshot);
  if (!credits.length) return null;
  return (
    <div style={{ position: 'absolute', right: 0, bottom: 0, background: 'white' }}>
      {credits.map(({ text, url }) => (
        <span key={JSON.stringify([text, url])}>
          {url ? <a href={url}>{text}</a> : text}{' '}
        </span>
      ))}
    </div>
  );
};

const MapCredits = () => {
  const { map } = useGlobeSession();
  return map ? <CreditLinks map={map} /> : null;
};

const root = createRoot(document.getElementById('root')!);
root.render(
  <GlobeDataProvider value={data}>
    <div style={{ position: 'relative' }}>
      <GlobeView
        initialOptions={{ view: { lng: 136.8815, lat: 35.1709, z: 3000, bearing: 0 }, antialias: false }}
        style={{ display: 'block', width: '100%', height: 320 }}
        aria-label="Mapa de los alrededores de la estación de tren"
        controls
        onMapChange={(map) => {
          if (map) map.addLayer({ id: 'basemap', type: 'raster', source: osm });
        }}
      >
        <MapCredits />
      </GlobeView>
    </div>
  </GlobeDataProvider>
);

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  root.unmount();
  data.release();
});
```

Pase al Provider los datos con las fuentes registradas mediante `value={data}`. Cuando `onMapChange` reciba el mapa listo para usar, añada las capas para empezar a cargar las teselas del área visible. Si la aplicación creó `data`, debe liberarlo después de cerrar todas las vistas que lo usan. Si omite `value`, como en el primer ejemplo, el Provider libera los datos. [Teselas y atribución](./sources-and-layers.md) · [createRoot de React](https://react.dev/reference/react-dom/client/createRoot)

## Colocar dos mapas en la misma página

Si coloca dos vistas bajo un único Provider, puede compartir la fuente mientras selecciona perspectivas y capas individuales. En el ejemplo anterior, si desea mostrar el mismo tesela en ambas vistas, agregue una capa que haga referencia al mismo `osm` en el `onMapChange` de cada vista. Si también desea separar los datos geográficos, envuelva cada vista con un Provider distinto.

En el siguiente ejemplo, se colocan lado a lado un globo terráqueo y una vista general alrededor de Tokio.

Dado que `GlobeView` está definido en `globe-map/react`, importe y haga referencia a él.
En el mapa de Tokio, `controls` permite mover la cámara con el arrastre, la rueda y los gestos táctiles.
Al girar la rueda sobre el mapa completo, la página se desplazará. Los `controls` también pueden activarse mientras están visibles.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>Preparando el mapa.</p>;
  return null;
};

export const Maps = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 139.7, lat: 35.7, z: 200_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 320 }}
      aria-label="Alrededor de Tokio"
      controls
    >
      <Status />
    </GlobeView>
    <GlobeView
      initialOptions={{
        antialias: false,
        view: { lng: 0, lat: 0, z: 20_000_000, bearing: 0 },
      }}
      style={{ width: '100%', height: 180 }}
      aria-label="Mapa completo"
    />
  </GlobeDataProvider>
);
```

El tamaño se especifica con CSS. `className`, `id`, `aria-label`, `onClick` y otros se pasan a cada lienzo.

Los componentes escritos como hijos de `GlobeView`, como `Status`, pueden hacer referencia a ese mapa.
En el HTML, los lienzos aparecerán uno tras otro. Si desea agrupar el mapa y la leyenda, envuelva ambos en un `GlobeView` rodeado de `section` u otro elemento similar.

## Manipular el mapa

`useGlobeSession()` devuelve el estado del `GlobeView` más cercano como padre.
`loading` indica inicialización en curso, `ready` significa que el mapa en `session.map` está listo para ser manipulado, `error` indica fallo en la inicialización y `closed` indica que ha sido liberado.
Para esperar a que se complete la carga de las teselas, suscríbase al evento `idle` del mapa.

`initialOptions` son las configuraciones al crear el mapa.
Para cambiar la perspectiva durante la visualización, utilice `map.setView(...)`, y para cambiar la calidad de imagen, utilice `map.setQuality(...)`.
Si desea recrear el mapa cambiando configuraciones iniciales como el antialiasing, especifique otro `key` en `GlobeView`.

Para operar desde herramientas fuera del mapa, utilice `onMapChange`.
El argumento es `GlobeMap` cuando el mapa está listo y `null` cuando se libera.
La eliminación del mapa la realiza `GlobeView`.

## Recibir actualizaciones de puntos

`usePointState` suscribe a los cambios en los elementos especificados entre los puntos mostrados en ese `GlobeView`. Cuando se reproduce en dos pantallas con momentos diferentes, devuelve la posición y los atributos para cada momento.
Al especificar `height`, también se obtiene la altura que refleja el terreno y las correcciones seleccionadas en esa vista.
Colocar los siguientes componentes como hijos de `GlobeView` permite mostrar el nombre de `bus` desde la fuente `vehicles` de ese mapa.
Incluso si solo cambia la posición, la representación del nombre no se vuelve a renderizar. El ID de la fuente es único dentro de los datos que proporciona el Provider.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>Esperando la fuente.</p>;
  if (!point.snapshot) return <p>El vehículo no está registrado.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'Nombre no configurado')}</output>
  );
};
```

`useGlobeData()` devuelve el `GlobeData` del Provider más cercano una vez que esté listo. Al añadir una fuente `points` o `vector` con su `addSource`, se inicia la suscripción.
Mientras exista la fuente objetivo, el `status` será `ready` y, si no se ha registrado el punto, el `snapshot` será `undefined` [(registrar el punto)](./points-and-icons.md).

Para reflejar las actualizaciones recibidas desde el exterior en los vehículos registrados, utilice `usePointSourceEffect`.
Colocar un componente de recepción directamente debajo del Provider permite que una sola entrada llegue a múltiples vistas. La `subscribe` del siguiente ejemplo es la función de recepción proporcionada por la aplicación.
Al iniciar la suscripción, devuelve una función para cancelar la suscripción y llama a `receive` cada vez que recibe una actualización durante la suscripción.

```tsx
import type { PointUpdate } from 'globe-map';
import { usePointSourceEffect } from 'globe-map/react';

type Subscribe = (receive: (update: PointUpdate) => void) => () => void;

const VehicleFeed = ({ subscribe }: { subscribe: Subscribe }) => {
  usePointSourceEffect(
    'vehicles',
    (commands) =>
      subscribe((update) => {
        commands.updateMany([update]);
      }),
    [subscribe]
  );
  return null;
};
```

El último argumento debe listar los valores que se deben volver a recibir cuando cambien.
La recepción se cancela independientemente de si cambia un valor dependiente, se elimina una fuente o se produce un desmontaje.
Si se intenta actualizar con los antiguos `commands` después de la cancelación, el valor de retorno es `false`.
Al recrear una fuente con el mismo ID, la recepción comienza con la nueva fuente.

## Renderizado en el servidor

El HTML generado en el servidor incluye un canvas y componentes hijos en estado `loading`.
La inicialización de WebGL y Wasm ocurre después de que el navegador haya cargado este HTML.
Si la página se almacena en la caché de navegación hacia atrás/hacia adelante del navegador, se puede utilizar el mismo mapa después de la restauración [React hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
