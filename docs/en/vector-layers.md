# Draw roads and buildings

To draw lines and polygons, supply a `vector` source with feature IDs, attributes, vertices, and the order in which to connect the vertices. Use a `line` layer to draw roads and a `fill` layer to draw building footprints or walls from the same source.

## Overlay roads and buildings

Add this example to the end of `main.ts` from [Draw a square on the globe](./tutorial.md#draw-a-square-on-the-globe). It hides the square on the equator and tilts the camera to show a road and a building from above.

```ts
import type { VectorFeatureInput } from 'globe-map';

map.getLayer('square-fill')?.setState({ visible: false });
map.setView({ lng: 0, lat: -0.010, z: 1600, bearing: 0, pitch: 35 });
const district = data.addSource({ id: 'district', type: 'vector' });
const features: VectorFeatureInput[] = [
  {
    id: 'tower', properties: { height: 220 },
    geometry: {
      type: 'polygon',
      outer: [
        { lng: -0.001, lat: -0.001 }, { lng:  0.001, lat: -0.001 },
        { lng:  0.001, lat:  0.001 }, { lng: -0.001, lat:  0.001 },
      ],
    },
  },
  {
    id: 'street',
    geometry: {
      type: 'line',
      vertices: [{ lng: -0.008, lat: -0.002 }, { lng: 0.008, lat: -0.002 }],
    },
  },
];
district.replaceFeatures(features);
const buildings = map.addLayer({
  id: 'buildings', type: 'fill', source: district,
  extrusion: { heightProperty: 'height' },
  paint: { color: '#ff9858' },
});
map.addLayer({
  id: 'streets', type: 'line', source: district,
  paint: { lines: 'lines', width: 4, color: '#fff1a3', dash: [3, 2] },
});
```

Pass a list of roads and buildings to `replaceFeatures()` to replace all the features in the source. Give each feature a unique `id`. The `properties` field is optional. For each vertex, specify longitude `lng` and latitude `lat` in degrees and, if known, height `z` in meters.

![An oblique view of an orange building with a dashed yellow line running across the foreground.](../../images/road-and-building.png)

List the vertices in `outer` in order around the building's perimeter. The outline closes automatically. To cut out courtyards, pass a list of vertices for each courtyard in the same polygon's `holes`. If a feature has several lines or polygons, you can pass an array of them in `geometry`.

Set `paint.lines` to `'lines'` to draw only the road as a line. For buildings, set `heightProperty` to the name of the attribute that holds the height in meters. Omit `extrusion` for a flat fill.

## Inspect the building under the pointer

Pass a position on the canvas in CSS pixels to `pickExtrusion` to get the ID of the building visible there. It returns `undefined` if there is no building at that position. In this example, clicking the building prints its height to the console.

```ts
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const id = buildings.pickExtrusion({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (id !== undefined) console.log(id, district.getFeatureProperties(id)?.height);
});
```

## Change a building's color or height

Add these two lines to the example above. They change the color of the `buildings` layer to blue and raise the roof of `tower` from 220 m to 330 m.

```ts
buildings.setPaint({ color: '#629ed1' });
buildings.setFeatureExtrusionScale('tower', 1.5);
```

Use `setExtrusionScale` to scale heights for the entire layer and `setFeatureExtrusionScale` to scale one building. If you set both, their factors multiply. Call `clearFeatureExtrusionScale('tower')` to remove the individual scale factor. The feature's `height` attribute retains its original value, so clicking the building still displays 220 m.

## Read feature geometry and attributes

`district.getFeatureIds(offset, limit)` returns IDs in registration order. Use `getFeatureProperties(id)` for attributes alone or `getFeature(id)` if you also need vertices and paths. To check counts and update status without reading the geometry, use `getGeometryState()`.

Call `district.replaceFeatures([])` to clear all features. To replace the points used for icons at the same time, pass the list of points as the second argument. List the corresponding point IDs in each feature's `pointIds`. Omitting the second argument keeps the current points. If the input contains an error such as a duplicate feature ID, the previous features and points remain in place.

## Update districts or coordinate arrays in batches

If your data is organized by district, you can register each district as a group name paired with a list of features. This example registers `features` from above as the city center.

```ts
const center = { group: 'center', features };
district.replaceGeometryParts([center]);
```

On each update, include all the districts you want to display. For an unchanged district, pass the same object as before so globe-map can reuse the registered geometry. Pass a new object for any district whose features have changed. Use `setGroupPaints()` to specify colors and line widths by group name.

If you already have coordinate arrays, pass them directly to `replaceGeometry({ features, paths, coordinates })`. The `coordinates` field is a `Float64Array` of longitude, latitude, and height triples. Use `NaN` for an omitted height. Each entry in `paths` specifies the feature index (`feature`), the path type (`kind` for a line, outer ring, or hole), the starting vertex index (`start`), and the number of vertices (`count`). Close outer rings and holes by repeating the first vertex at the end. Use this format for projected tile coordinates too. See the [public types for coordinate arrays and tile coordinates](../../globe-map/src/vector-types.ts).

When loading saved rendering settings, you can check the values with `validateVectorPaint` from `globe-map`.
