# Display a map in React

Import two components from `globe-map/react` in your React app. `GlobeDataProvider` passes geographic data to its children. Each `GlobeView` creates a canvas to draw that data. To try these examples, run `npm install globe-map` in an app that uses React and React DOM.

## Add a map to a page

Place this component on a page to display a globe centered on Japan. `GlobeDataProvider` prepares the data, and `controls` enables drag, wheel and touch gestures. Set the height in CSS.

```tsx
import { GlobeDataProvider, GlobeView } from 'globe-map/react';

export const MapPanel = () => (
  <GlobeDataProvider>
    <GlobeView
      initialOptions={{ view: { lng: 137, lat: 35, z: 12_000_000, bearing: 0 }, antialias: false }}
      style={{ width: '100%', height: 320 }}
      aria-label="Globe centered on Japan"
      controls
    />
  </GlobeDataProvider>
);
```

Omit `controls` or set it to `false` for a display-only map. With `controls={true}`, one finger pans the map. To scroll the page vertically with one finger over the map, replace `controls` in the example above with this prop.

```tsx
controls={{ touch: { mode: 'cooperative', rotate: false } }}
```

This enables two-finger pan and pinch zoom with rotation and tilt disabled. Pass a function to `touch.onTap` to select a location. `GlobeView` accepts the [same settings as `attachPointerControls`](./view-and-controls.md#touch-gestures).

## Prepare and display map data

To display roads and place names, register the map data provider as a source and add a layer to the view that specifies how to draw it. This example uses OpenStreetMap raster tiles in a single view. Add `<div id="root"></div>` to your app's HTML and put this code in `main.tsx` to run in the browser.

Call `useGlobeSession()` in a child of `GlobeView` to access that view's map. In this example, `CreditLinks` subscribes to `map.observeAttributions()` and updates the links and text to match the credits for the visible layers. See [React's useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore).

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
        aria-label="Map of the area around the train station"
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

Use `value={data}` to pass the data with its registered sources to the provider. When `onMapChange` receives the initialized map, add the layer to start loading tiles for the visible area. If your app created `data`, release it after closing all the views that use it. If you omit `value` as in the first example, the provider releases the data for you. See [Tiles and attribution](./sources-and-layers.md) and [React's createRoot](https://react.dev/reference/react-dom/client/createRoot).

## Put two maps on the same page

Two views under one provider share sources while keeping their own camera settings and layers. To show the same tiles in both views in the previous example, add a layer that uses the same `osm` source in each view's `onMapChange`. For separate geographic data, wrap each view in its own provider.

This example puts a globe centered on Tokyo and an overview of the world on the same page.

Import `GlobeView` from `globe-map/react`.
The Tokyo view has `controls` enabled, so you can move the camera with drag, wheel and touch gestures.
Scrolling the wheel over the overview scrolls the page. You can toggle `controls` while the map is on screen.

```tsx
import { GlobeDataProvider, GlobeView, useGlobeSession } from 'globe-map/react';

const Status = () => {
  const session = useGlobeSession();
  if (session.status === 'error') return <p>{String(session.error)}</p>;
  if (session.status === 'loading') return <p>Preparing the map…</p>;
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
      aria-label="Tokyo area"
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
      aria-label="Overview"
    />
  </GlobeDataProvider>
);
```

Set the dimensions in CSS. Props such as `className`, `id`, `aria-label`, and `onClick` pass through to each canvas.

Components like `Status` that you place inside `GlobeView` can access that map.
In the HTML, they appear immediately after the canvas. To lay out a map and its legend as a unit, put the legend inside `GlobeView` and wrap the view in an element such as `section`.

## Control the map

`useGlobeSession()` returns the state of the nearest parent `GlobeView`.
The status is `loading` during initialization, `ready` when you can control the map through `session.map`, `error` if initialization fails, and `closed` after release.
To wait for tiles to finish loading, subscribe to the map's `idle` event.

`initialOptions` supplies the settings used when the map is created.
Once the map is on screen, use `map.setView(...)` to move the camera and `map.setQuality(...)` to change image quality.
To recreate the map with different initial settings such as antialiasing, give `GlobeView` a different `key`.

Use `onMapChange` to control the map from an external component such as a toolbar.
It receives a `GlobeMap` when the map is ready and `null` when the map is released.
`GlobeView` takes care of releasing the map.

## Subscribe to point updates

`usePointState` subscribes to changes in the fields you select for a point displayed in that `GlobeView`. If two views are playing back different times, each returns the position and attributes at its own time.
Include `height` to get the height with that view's terrain and corrections applied.
Place the following component inside `GlobeView` to display the name of `bus` from that map's `vehicles` source.
Changes to position alone won't cause the name to render again. Source IDs are unique within the data supplied by the provider.

```tsx
import { usePointState } from 'globe-map/react';

const BusName = () => {
  const point = usePointState('vehicles', 'bus', ['attributes']);
  if (point.status === 'error') return <p>{String(point.error)}</p>;
  if (point.status === 'unprepared') return <p>Waiting for the source…</p>;
  if (!point.snapshot) return <p>No vehicle registered.</p>;
  return (
    <output>{String(point.snapshot.attributes?.name ?? 'Unnamed')}</output>
  );
};
```

Once the data is ready, `useGlobeData()` returns the `GlobeData` from the nearest provider. The subscription starts when you use its `addSource` method to add a `points` or `vector` source.
While the source exists, `status` is `ready`. If the point hasn't been registered, `snapshot` is `undefined`. See [Register points](./points-and-icons.md).

Use `usePointSourceEffect` to apply incoming updates to registered vehicles.
Place a single component directly under the provider to send each update to multiple views. In this example, your app supplies the `subscribe` function.
It returns an unsubscribe function when the subscription starts and calls `receive` once for each update that arrives while the subscription is active.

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

In the last argument, list the values whose changes should restart the subscription.
A dependency change, removal of the source, or unmounting the component ends the subscription.
After that, attempts to update through the old `commands` return `false`.
Recreating the source with the same ID starts a subscription on the new source.

## Render on the server

The HTML generated on the server includes the canvas and child components in the `loading` state.
WebGL and WebAssembly (Wasm) initialize after the browser hydrates the HTML.
If the browser saves the page in its back/forward cache, the same map remains available when it restores the page. See [React's hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot).
