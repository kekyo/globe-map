# Public API overview

If you're building your first map, follow the [tutorial](./tutorial.md) to display a globe and add pins and a line. If you already have a map, find the task you want to perform in the table below.

## How data and views fit together

`createGlobeData()` returns a `GlobeData` object. Register tile providers and point coordinates with it as sources. The `GlobeMap` returned by `data.createGlobeMap(canvas, options)` is a view tied to one canvas. Each layer you add to the view specifies which source to use and how to draw it. For example, you can draw the same source as outlines in one view and filled shapes in another.

| Task | API | Guide |
| --- | --- | --- |
| Inspect source layers before opening the map | `readMvtMetadata` | [Vector tiles](./sources-and-layers.md) |
| Load elevation tiles for the current view | `map.createTerrainProvider` | [Terrain](./terrain-and-heights.md) |
| Import GeoJSON features | `convertGeoJson`, `source.replaceGeometry` | [Vectors](./vector-layers.md) |
| Filter features and join lines | `setFeatureFilter`, `getDisplayedFeatureIds`, `getJoinedLines` | [Vector tiles](./sources-and-layers.md) |
| Pick icons and labels | `map.setSymbolLayout`, `map.pickSymbol` | [Points and icons](./points-and-icons.md) |
| Animate and highlight buildings | `setBuildingMode`, `getBuildingScale`, `setBuildingHighlight` | [Vector tiles](./sources-and-layers.md) |
| Measure draw calls and GPU time | `view.startGpuMeasurement`, `view.resources` | [Rendering](./rendering.md) |
| Add map tiles and display attribution | `data.addSource`, `map.addLayer`, `map.getAttributions` | [Sources and layers](./sources-and-layers.md) |
| Update point coordinates and attributes and change icons | `updateMany` and `observePoint` on a point source, `setFeatureStyles` on an icon layer | [Points and icons](./points-and-icons.md) |
| Draw roads and buildings and read their attributes on click | `replaceFeatures` on a vector source, `pickExtrusion` on a layer, `pickBuilding` on a vector tile map | [Your own features](./vector-layers.md) and [features in tiles](./sources-and-layers.md#inspect-the-attributes-of-loaded-features) |
| Move the camera and convert between screen and geographic coordinates | `map.setView`, `map.project`, `map.unproject`, `map.pickSurface` | [View and controls](./view-and-controls.md) |
| Animate changes in position or appearance | `interpolation` on an update value, `getPointState` on a point source | [Interpolation](./interpolation.md) |
| Load elevations and set heights for the surface and points | `heightGridSamplesFromRows`, `data.heightGrids`, `data.registerTerrain`, `map.setHeightScene` | [Terrain and heights](./terrain-and-heights.md) |
| Record observations and display the state at a given time | `data.createPointHistory`, `data.createPointLiveHistory`, `map.getPointView`, `data.createRecordTimeQuery` | [History and timeline](./timeline.md) |
| Configure lighting, stars, and image quality | `map.setLighting`, `map.setStars`, `map.setQuality`, `map.getRenderingInfo` | [Rendering settings and measurements](./rendering.md) |

Use `data.getSources()` to list all registered sources or `data.getSource(id)` to retrieve one by ID. `map.getLayers()` returns the layers in that view from bottom to top. `map.getLayer(id)` returns a single layer. Call `map.release()` when you close a map. Once you're done with all the views that share the data, call `data.release()` to release the data too.

## Respond to changes in the view

Subscribe to events with `map.on(eventName, listener)`. Use `viewchange` to keep your UI in sync with the camera, `render` to run code after each frame, and `idle` to wait for requests in the visible area to settle. Listen for `error` to handle failures such as tile fetch errors. The `contextlost` and `contextrestored` events tell you when the WebGL context is lost and restored.

Subscribe to `layerschange` for changes to the layer list. To display attribution, read `map.getAttributions()` initially and again on `attributionschange`. This event fires when the visible attribution changes, for example when you switch layers or load a tile provider's metadata (TileJSON). Use `data.on('sourceschange', ...)` to track changes to shared sources. Call the function returned by `on` to unsubscribe.

`observeLayers()` and `observeAttributions()` each return an object with `getSnapshot()` to read the current value and `subscribe()` to listen for changes. This example displays the layer list once, then updates it only when the layers or their order change.

```ts
const layers = map.observeLayers();
const showLayers = () => console.log(layers.getSnapshot().map(layer => layer.id));
showLayers();
const stop = layers.subscribe(showLayers);
// Call stop() when you close the list.
```

## Import paths

| Import path | Main exports |
| --- | --- |
| `globe-map` | `createGlobeData` for geographic data, functions for height grids and playback time, and TypeScript types such as `GlobeMap` and `PointInput`. See the [public declarations](../../globe-map/src/index.ts). |
| `globe-map/controls` | `attachPointerControls` enables drag, wheel and touch gestures. Use `touch` in `PointerControlsOptions` to configure page scrolling, the rotation threshold and tap notifications. [Pointer controls](./view-and-controls.md#pointer-controls). |
| `globe-map/react` | `GlobeDataProvider`, `GlobeView`, and hooks let you share data and control a map from React components. See [Display a map in React](./react.md). |
| `globe-map/benchmark` | Use `createBenchmark` to reproduce the same rendering conditions or `createObservedGlobeData` to measure your app's own map. See [Measure rendering under repeatable conditions](./rendering.md#measure-rendering-under-repeatable-conditions). |
